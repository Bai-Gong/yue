export {
  calculateLoudnessMatch, measureAudio, type AudioMeasurements, type LoudnessMatch, type LoudnessMatchOptions,
} from './loudness'

export interface GainPoint {
  time: number
  gainDb: number
}

export interface EffectSettings {
  eqEnabled: boolean
  lowDb: number
  midDb: number
  midFrequency: number
  highDb: number
  compressorEnabled: boolean
  thresholdDb: number
  ratio: number
  attackMs: number
  releaseMs: number
  reverbEnabled: boolean
  reverbMix: number
  reverbDecaySeconds?: number
  outputDb: number
  envelope: readonly GainPoint[]
}

export const defaultEffects: EffectSettings = {
  eqEnabled: false,
  lowDb: 0,
  midDb: 0,
  midFrequency: 1_500,
  highDb: 0,
  compressorEnabled: false,
  thresholdDb: -18,
  ratio: 3,
  attackMs: 10,
  releaseMs: 180,
  reverbEnabled: false,
  reverbMix: 12,
  reverbDecaySeconds: 0.5,
  outputDb: 0,
  envelope: [],
}

export const effectPresets: ReadonlyArray<{ name: string; settings: EffectSettings }> = [
  {
    name: '播客人声',
    settings: {
      ...defaultEffects,
      eqEnabled: true,
      lowDb: -4,
      midDb: -2,
      midFrequency: 340,
      highDb: 2,
      compressorEnabled: true,
      thresholdDb: -20,
    },
  },
  {
    name: '室内混响',
    settings: { ...defaultEffects, reverbEnabled: true, reverbMix: 22, reverbDecaySeconds: 1.4 },
  },
]

interface Timing {
  startAt?: number
  offset?: number
}

const impulses = new WeakMap<BaseAudioContext, Map<number, AudioBuffer>>()
const graphs = new WeakMap<AudioNode, { update(settings: EffectSettings): void; disconnect(): void }>()

export function dbToGain(db: number): number {
  return 10 ** (db / 20)
}

export function roomDecay(settings: EffectSettings): number {
  const duration = settings.reverbDecaySeconds ?? 1.4
  return Number.isFinite(duration) ? Math.max(0.2, Math.min(3, duration)) : 1.4
}

function roomImpulse(context: BaseAudioContext, seconds: number): AudioBuffer {
  const store = impulses.get(context) ?? new Map<number, AudioBuffer>()
  const cached = store.get(seconds)
  if (cached) return cached

  // A repeatable room response keeps the preview and the export consistent.
  const impulse = context.createBuffer(1, Math.ceil(context.sampleRate * seconds), context.sampleRate)
  const samples = impulse.getChannelData(0)
  let seed = 0x7153601
  for (let index = Math.floor(context.sampleRate * 0.014); index < samples.length; index += 1) {
    seed = Math.imul(1664525, seed) + 1013904223 | 0
    const decay = Math.exp(-6.9 * index / samples.length)
    samples[index] = (seed / 0x80000000) * decay
  }
  if (store.size >= 3) {
    const oldest = store.keys().next().value
    if (oldest !== undefined) store.delete(oldest)
  }
  store.set(seconds, impulse)
  impulses.set(context, store)
  return impulse
}

export function orderedEnvelope(points: readonly GainPoint[]): GainPoint[] {
  const unique = new Map<number, GainPoint>()
  for (const point of points) {
    if (Number.isFinite(point.time) && point.time >= 0 && Number.isFinite(point.gainDb)) {
      unique.set(point.time, point)
    }
  }
  return Array.from(unique.values()).sort((left, right) => left.time - right.time)
}

/** Interpolates linear gain, matching Web Audio's automation ramps. Points must be ordered. */
export function envelopeGainAt(points: readonly GainPoint[], time: number): number {
  if (points.length === 0) return 1
  const nextIndex = points.findIndex((point) => point.time > time)
  if (nextIndex === -1) return dbToGain(points[points.length - 1].gainDb)

  const previous = points[nextIndex - 1] ?? { time: 0, gainDb: 0 }
  const next = points[nextIndex]
  const ratio = (time - previous.time) / (next.time - previous.time)
  return dbToGain(previous.gainDb) + (dbToGain(next.gainDb) - dbToGain(previous.gainDb)) * ratio
}

function equalizerNodes(context: BaseAudioContext): [BiquadFilterNode, BiquadFilterNode, BiquadFilterNode] {
  const low = context.createBiquadFilter()
  const mid = context.createBiquadFilter()
  const high = context.createBiquadFilter()
  low.type = 'lowshelf'
  low.frequency.value = Math.min(160, context.sampleRate / 2)
  mid.type = 'peaking'
  mid.Q.value = 1
  high.type = 'highshelf'
  high.frequency.value = Math.min(5_800, context.sampleRate / 2)
  return [low, mid, high]
}

export function equalizerResponse(
  context: BaseAudioContext, settings: EffectSettings, frequencyHz: Float32Array<ArrayBuffer>,
): Float32Array<ArrayBuffer> {
  const nodes = equalizerNodes(context)
  const magnitude = new Float32Array(frequencyHz.length)
  const phase = new Float32Array(frequencyHz.length)
  const decibels = new Float32Array(frequencyHz.length)
  const gains = [settings.lowDb, settings.midDb, settings.highDb]
  nodes[1].frequency.value = Math.min(settings.midFrequency, context.sampleRate / 2)
  nodes.forEach((filter, index) => {
    filter.gain.value = gains[index]
    filter.getFrequencyResponse(frequencyHz, magnitude, phase)
    for (let point = 0; point < frequencyHz.length; point += 1) {
      decibels[point] += 20 * Math.log10(magnitude[point])
    }
  })
  return decibels
}

export function connectEffects(
  context: BaseAudioContext,
  input: AudioNode,
  output: AudioNode,
  settings: EffectSettings,
  timing: Timing = {},
): void {
  disconnectEffects(input)
  const [low, mid, high] = equalizerNodes(context)
  const compressor = context.createDynamicsCompressor()
  compressor.knee.value = 12
  const compressorDry = context.createGain()
  const compressorWet = context.createGain()
  const reverbDry = context.createGain()
  const reverbWet = context.createGain()
  const reverbSend = context.createGain()
  const room = context.createConvolver()
  const trim = context.createGain()
  const automation = context.createGain()
  const startAt = timing.startAt ?? context.currentTime
  const offset = timing.offset ?? 0

  input.connect(low)
  low.connect(mid).connect(high)
  high.connect(compressorDry).connect(reverbDry)
  high.connect(compressor).connect(compressorWet).connect(reverbDry)
  compressorDry.connect(reverbSend)
  compressorWet.connect(reverbSend)
  reverbSend.connect(room).connect(reverbWet).connect(trim)
  reverbDry.connect(trim)
  trim.connect(automation).connect(output)

  let first = true
  let lastDecay = 0
  let lastEnvelope: readonly GainPoint[] | undefined
  const update = (next: EffectSettings) => {
    const now = context.currentTime
    const set = (param: AudioParam, value: number) => {
      if (first) {
        param.setValueAtTime(value, now)
      } else {
        param.cancelScheduledValues(now)
        param.setTargetAtTime(value, now, 0.012)
      }
    }

    set(low.gain, next.eqEnabled ? next.lowDb : 0)
    set(mid.frequency, Math.min(next.midFrequency, context.sampleRate / 2))
    set(mid.gain, next.eqEnabled ? next.midDb : 0)
    set(high.gain, next.eqEnabled ? next.highDb : 0)
    set(compressor.threshold, next.thresholdDb)
    set(compressor.ratio, next.ratio)
    set(compressor.attack, next.attackMs / 1_000)
    set(compressor.release, next.releaseMs / 1_000)
    set(compressorDry.gain, next.compressorEnabled ? 0 : 1)
    set(compressorWet.gain, next.compressorEnabled ? 1 : 0)

    const wet = next.reverbEnabled ? next.reverbMix / 100 : 0
    const decay = roomDecay(next)
    if (wet > 0 && lastDecay !== decay) {
      room.buffer = roomImpulse(context, decay)
      lastDecay = decay
    }
    set(reverbSend.gain, wet > 0 ? 1 : 0)
    set(reverbDry.gain, 1 - wet)
    set(reverbWet.gain, wet)
    set(trim.gain, dbToGain(next.outputDb))

    if (lastEnvelope !== next.envelope) {
      const points = orderedEnvelope(next.envelope)
      const timelineTime = offset + Math.max(0, now - startAt)
      const begin = Math.max(now, startAt)
      if (!first && typeof automation.gain.cancelAndHoldAtTime === 'function') {
        automation.gain.cancelAndHoldAtTime(now)
      } else {
        automation.gain.cancelScheduledValues(now)
      }
      // Leave a short ramp when editing during playback to avoid steps in gain.
      const settledAt = first || begin > now ? begin : begin + 0.015
      automation.gain.linearRampToValueAtTime(envelopeGainAt(points, timelineTime + settledAt - begin), settledAt)
      for (const point of points) {
        const when = startAt + point.time - offset
        if (when > settledAt) automation.gain.linearRampToValueAtTime(dbToGain(point.gainDb), when)
      }
      lastEnvelope = next.envelope
    }
    first = false
  }

  const nodes = [low, mid, high, compressor, compressorDry, compressorWet, reverbDry, reverbWet, reverbSend, room, trim, automation]
  graphs.set(input, {
    update,
    disconnect() {
      input.disconnect(low)
      for (const node of nodes) node.disconnect()
    },
  })
  update(settings)
}

export function updateEffects(input: AudioNode, settings: EffectSettings): void {
  graphs.get(input)?.update(settings)
}

export function disconnectEffects(input: AudioNode): void {
  graphs.get(input)?.disconnect()
  graphs.delete(input)
}

export function effectRenderTail(settings: EffectSettings, sampleRate: number): number {
  const seconds = (settings.reverbEnabled && settings.reverbMix > 0 ? roomDecay(settings) : 0)
    + (settings.compressorEnabled ? 0.01 : 0)
  return Math.ceil(seconds * sampleRate)
}

export async function renderAudioEffects(
  audio: AudioBuffer,
  settings: EffectSettings,
): Promise<AudioBuffer> {
  const length = audio.length + effectRenderTail(settings, audio.sampleRate)
  const context = new OfflineAudioContext(audio.numberOfChannels, length, audio.sampleRate)
  const source = context.createBufferSource()
  source.buffer = audio
  connectEffects(context, source, context.destination, settings, { startAt: 0 })
  source.start(0)
  return context.startRendering()
}
