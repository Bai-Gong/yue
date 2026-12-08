export interface AudioMeasurements {
  peakDbfs: number
  rmsDbfs: number
  truePeakDbtp: number
  integratedLufs: number
  momentaryMaxLufs: number
  loudnessRangeLu: number | null
  isShort: boolean
}

type Biquad = readonly [b0: number, b1: number, b2: number, a1: number, a2: number]
const absoluteGate = 10 ** ((-70 + 0.691) / 10)

function weightingFilters(sampleRate: number): [Biquad, Biquad] {
  const k = Math.tan(Math.PI * 1681.974450955533 / sampleRate)
  const q = 0.7071752369554196
  const high = 10 ** (3.999843853973347 / 20)
  const band = high ** 0.4996667741545416
  const shelfDenominator = 1 + k / q + k * k
  const shelf: Biquad = [
    (high + band * k / q + k * k) / shelfDenominator,
    2 * (k * k - high) / shelfDenominator,
    (high - band * k / q + k * k) / shelfDenominator,
    2 * (k * k - 1) / shelfDenominator,
    (1 - k / q + k * k) / shelfDenominator,
  ]

  const cutoff = Math.tan(Math.PI * 38.13547087602444 / sampleRate)
  const pole = cutoff / 0.5003270373238773
  const highpassDenominator = 1 + pole + cutoff * cutoff
  return [shelf, [
    1, -2, 1,
    2 * (cutoff * cutoff - 1) / highpassDenominator,
    (1 - pole + cutoff * cutoff) / highpassDenominator,
  ]]
}

function loudness(energy: number): number {
  return -0.691 + 10 * Math.log10(energy)
}

function gatedMean(energies: readonly number[], threshold: number): number {
  let sum = 0
  let count = 0
  for (const energy of energies) {
    if (energy > threshold) {
      sum += energy
      count += 1
    }
  }
  return count ? sum / count : 0
}

function movingMeans(steps: Float64Array, count: number, frames: number): number[] {
  const means: number[] = []
  let energy = 0
  for (let index = 0; index < steps.length; index += 1) {
    energy += steps[index] - (index >= count ? steps[index - count] : 0)
    if (index >= count - 1) means.push(Math.max(0, energy) / frames)
  }
  return means
}

function loudnessRange(energies: readonly number[]): number | null {
  // EBU Tech 3342 gates three-second loudness blocks before choosing percentiles.
  const relativeGate = gatedMean(energies, absoluteGate) / 100
  const gated = energies.filter((energy) => energy > Math.max(absoluteGate, relativeGate))
  if (gated.length < 2) return null
  gated.sort((left, right) => left - right)
  const lower = gated[Math.round((gated.length - 1) * 0.10)]
  const upper = gated[Math.round((gated.length - 1) * 0.95)]
  return loudness(upper) - loudness(lower)
}

// Four polyphase interpolation filters from ITU-R BS.1770-5, Annex 2.
const truePeakCoefficients = [
  [28, 180, -322, 544, -974, 2250, 15928, -1676, 780, -436, 244, -136],
  [-478, 480, -848, 1460, -2728, 7620, 12776, -3282, 1664, -954, 542, -310],
  [-310, 542, -954, 1664, -3282, 12776, 7620, -2728, 1460, -848, 480, -478],
  [-136, 244, -436, 780, -1676, 15928, 2250, -974, 544, -322, 180, 28],
].map((phase) => Float64Array.from(phase, (coefficient) => coefficient / 16_384))
const filterBound = Math.max(...truePeakCoefficients.map((phase) =>
  phase.reduce((total, coefficient) => total + Math.abs(coefficient), 0),
))

const edgeRadius = 16
const edgePhases = [0.25, 0.5, 0.75].map((fraction) => {
  const coefficients = Float64Array.from({ length: edgeRadius * 2 + 1 }, (_, index) => {
    const offset = index - edgeRadius - fraction
    const phase = Math.PI * offset / (edgeRadius + 1)
    const window = 0.42 + 0.5 * Math.cos(phase) + 0.08 * Math.cos(2 * phase)
    return Math.sin(Math.PI * 0.97 * offset) / (Math.PI * offset) * window
  })
  const scale = 1 / coefficients.reduce((sum, coefficient) => sum + coefficient, 0)
  return coefficients.map((coefficient) => coefficient * scale)
})

function edgeTruePeak(channel: Float32Array, begin: number, end: number): number {
  let peak = 0
  for (let index = begin; index < end; index += 1) {
    for (const phase of edgePhases) {
      let value = 0
      for (let tap = 0; tap < phase.length; tap += 1) {
        const i = index + tap - edgeRadius
        const mirrored = i < 0 ? -i : i >= channel.length ? 2 * (channel.length - 1) - i : i
        value += phase[tap] * (channel[mirrored] ?? 0)
      }
      peak = Math.max(peak, Math.abs(value))
    }
  }
  return peak
}

function estimatedTruePeak(channels: readonly Float32Array[], initialPeak: number): number {
  // Most quiet blocks can be excluded using the FIR filter's absolute gain bound.
  const blockSize = 4_096
  let peak = initialPeak
  for (const channel of channels) {
    if (channel.length > edgeRadius * 2) {
      // Check reflected boundaries as well as zero padding. A file that starts
      // abruptly can otherwise miss a peak that appears during resampling.
      peak = Math.max(peak, edgeTruePeak(channel, 0, edgeRadius),
        edgeTruePeak(channel, channel.length - edgeRadius, channel.length - 1))
    }
    for (let begin = -11; begin < channel.length; begin += blockSize) {
      const end = Math.min(channel.length, begin + blockSize)
      let blockPeak = 0
      for (let index = Math.max(0, begin); index < Math.min(channel.length, end + 11); index += 1) {
        blockPeak = Math.max(blockPeak, Math.abs(channel[index]))
      }
      if (blockPeak * filterBound <= peak) continue

      // The overlap covers filter ringing at both boundaries of the file.
      for (let index = begin; index < end; index += 1) {
        for (const phase of truePeakCoefficients) {
          let sum = 0
          if (index >= 0 && index + 11 < channel.length) {
            for (let tap = 0; tap < phase.length; tap += 1) sum += phase[tap] * channel[index + tap]
          } else {
            for (let tap = 0; tap < phase.length; tap += 1) sum += phase[tap] * (channel[index + tap] ?? 0)
          }
          peak = Math.max(peak, Math.abs(sum))
        }
      }
    }
  }
  return peak
}

export function measureAudio(channels: readonly Float32Array[], sampleRate: number): AudioMeasurements {
  const [shelf, highpass] = weightingFilters(sampleRate)
  const frames = channels[0]?.length ?? 0
  const stepSize = Math.max(1, Math.round(sampleRate * 0.1))
  const steps = new Float64Array(Math.floor(frames / stepSize))
  let peak = 0
  let squareSum = 0
  let partialEnergy = 0

  channels.forEach((channel, channelIndex) => {
    // Web Audio speaker layouts put the surround pair at the end and the 5.1 LFE at index 3.
    const weight = channels.length === 6 && channelIndex === 3 ? 0
      : channels.length >= 4 && channels.length <= 6 && channelIndex >= channels.length - 2 ? 1.41 : 1
    let energy = 0
    let previousShelf = 0
    let olderShelf = 0
    let previousHighpass = 0
    let olderHighpass = 0
    let step = 0
    let nextStep = stepSize - 1

    for (let sample = 0; sample < channel.length; sample += 1) {
      const value = channel[sample]
      peak = Math.max(peak, Math.abs(value))
      squareSum += value * value
      if (!weight) continue

      const shelfOutput = shelf[0] * value + previousShelf
      previousShelf = shelf[1] * value - shelf[3] * shelfOutput + olderShelf
      olderShelf = shelf[2] * value - shelf[4] * shelfOutput
      const weighted = shelfOutput + previousHighpass
      previousHighpass = -2 * shelfOutput - highpass[3] * weighted + olderHighpass
      olderHighpass = shelfOutput - highpass[4] * weighted

      energy += weighted * weighted
      if (sample === nextStep) {
        steps[step] += weight * energy
        energy = 0
        step += 1
        nextStep += stepSize
      }
    }
    partialEnergy += weight * energy
  })

  const isShort = frames > 0 && steps.length < 4
  const energies = isShort
    ? [(steps.reduce((sum, energy) => sum + energy, partialEnergy)) / frames]
    : movingMeans(steps, 4, stepSize * 4)
  const relativeGate = gatedMean(energies, absoluteGate) / 10
  let maxEnergy = 0
  for (const energy of energies) maxEnergy = Math.max(maxEnergy, energy)

  return {
    peakDbfs: 20 * Math.log10(peak),
    rmsDbfs: 10 * Math.log10(frames ? squareSum / (frames * channels.length) : 0),
    truePeakDbtp: 20 * Math.log10(estimatedTruePeak(channels, peak)),
    integratedLufs: loudness(gatedMean(energies, Math.max(absoluteGate, relativeGate))),
    momentaryMaxLufs: loudness(maxEnergy),
    loudnessRangeLu: loudnessRange(movingMeans(steps, 30, stepSize * 30)),
    isShort,
  }
}

export interface LoudnessMatchOptions {
  currentOutputDb: number
  targetLufs: number
  maxTruePeakDbtp?: number
}

export interface LoudnessMatch {
  outputDb: number
  estimatedLufs: number
  estimatedTruePeakDbtp: number
  limitedBy: 'peak' | 'output' | null
}

/** Gain-only matching preserves dynamics and keeps the rendered peak inside the ceiling. */
export function calculateLoudnessMatch(
  measurement: AudioMeasurements,
  { currentOutputDb, targetLufs, maxTruePeakDbtp = -1 }: LoudnessMatchOptions,
): LoudnessMatch | null {
  if (![measurement.integratedLufs, measurement.truePeakDbtp, currentOutputDb, targetLufs, maxTruePeakDbtp]
    .every(Number.isFinite)) return null

  const desired = targetLufs - measurement.integratedLufs
  const peakLimit = maxTruePeakDbtp - measurement.truePeakDbtp
  const proposedOutput = currentOutputDb + Math.min(desired, peakLimit)
  const outputDb = Math.max(-60, Math.min(36, proposedOutput))
  const gain = outputDb - currentOutputDb
  return {
    outputDb,
    estimatedLufs: measurement.integratedLufs + gain,
    estimatedTruePeakDbtp: measurement.truePeakDbtp + gain,
    limitedBy: outputDb !== proposedOutput ? 'output' : peakLimit < desired ? 'peak' : null,
  }
}
