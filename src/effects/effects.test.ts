import { describe, expect, it } from 'vitest'
import { calculateLoudnessMatch, measureAudio } from './loudness'
import { createSpectrogram, frequencyPosition, repairChannel } from './spectral'

const sampleRate = 48_000
const tone = (frequency: number, length: number, amplitude = 1, phase = 0) =>
  Float32Array.from({ length }, (_, index) => amplitude * Math.sin(2 * Math.PI * frequency * index / sampleRate + phase))

function amplitude(samples: Float32Array, frequency: number, start: number, end: number): number {
  let sine = 0
  let cosine = 0
  for (let index = start; index < end; index += 1) {
    const phase = 2 * Math.PI * frequency * index / sampleRate
    sine += samples[index] * Math.sin(phase)
    cosine += samples[index] * Math.cos(phase)
  }
  return 2 * Math.hypot(sine, cosine) / (end - start)
}

describe('output loudness', () => {
  it('matches reference tone loudness and sums stereo channel energy', () => {
    const channel = tone(997, sampleRate * 3, 0.25)
    const mono = measureAudio([channel], sampleRate)
    const stereo = measureAudio([channel, channel], sampleRate)

    expect(mono.integratedLufs).toBeCloseTo(-15.05, 2)
    expect(mono.truePeakDbtp).toBeCloseTo(-12.04, 1)
    expect(stereo.integratedLufs - mono.integratedLufs).toBeCloseTo(3.01, 2)
  })

  it('gates silence and flags estimates for audio shorter than 400 ms', () => {
    const channel = tone(997, sampleRate * 2, 0.25)
    const withSilence = new Float32Array(sampleRate * 10)
    withSilence.set(channel)
    const silent = measureAudio([new Float32Array(sampleRate)], sampleRate)
    const short = measureAudio([channel.subarray(0, sampleRate / 4)], sampleRate)

    expect(silent.integratedLufs).toBe(-Infinity)
    expect(short.isShort).toBe(true)
    expect(short.integratedLufs).toBeCloseTo(-15.05, 1)
    expect(measureAudio([withSilence], sampleRate).integratedLufs).toBeGreaterThan(-16)
  })

  it('detects a peak between samples', () => {
    const result = measureAudio([tone(12_000, sampleRate, 0.82, Math.PI / 4)], sampleRate)
    expect(result.peakDbfs).toBeCloseTo(-4.73, 2)
    expect(result.truePeakDbtp).toBeCloseTo(-1.12, 1)
  })

  it('measures a ten-LU stereo loudness staircase', () => {
    const louder = tone(1_000, sampleRate * 8, 0.1)
    const quieter = tone(1_000, sampleRate * 8, 0.0316227766)
    const channel = new Float32Array(louder.length + quieter.length)
    channel.set(louder)
    channel.set(quieter, louder.length)
    expect(measureAudio([channel, channel], sampleRate).loudnessRangeLu).toBeCloseTo(10, 1)
  })

  it('matches a target with gain and identifies material limited by true peak', () => {
    const normal = measureAudio([tone(997, sampleRate, 0.25)], sampleRate)
    const fit = calculateLoudnessMatch(normal, { currentOutputDb: 0, targetLufs: -16 })
    expect(fit?.estimatedLufs).toBe(-16)
    expect(fit?.limitedBy).toBeNull()

    const quietWithPeak = { ...normal, integratedLufs: -31, truePeakDbtp: -4 }
    const capped = calculateLoudnessMatch(quietWithPeak, { currentOutputDb: -2, targetLufs: -16 })
    expect(capped).toEqual({ outputDb: 1, estimatedLufs: -28, estimatedTruePeakDbtp: -1, limitedBy: 'peak' })
    const silence = measureAudio([new Float32Array(sampleRate)], sampleRate)
    expect(calculateLoudnessMatch(silence, { currentOutputDb: 0, targetLufs: -16 })).toBeNull()
  })
})

describe('waveform repair', () => {
  it('reduces a selected frequency without changing the unselected time or other tone', () => {
    const low = tone(600, sampleRate, 0.4)
    const high = tone(3_000, sampleRate, 0.25)
    const input = low.map((sample, index) => sample + high[index])
    const repaired = repairChannel(input, sampleRate, {
      kind: 'spectral',
      amountDb: 30,
      range: { start: 0.25, end: 0.75, low: 500, high: 700 },
    })

    expect(repaired.subarray(0, 12_000)).toEqual(input.subarray(0, 12_000))
    expect(repaired.subarray(36_000)).toEqual(input.subarray(36_000))
    expect(amplitude(repaired, 600, 16_000, 32_000)).toBeLessThan(0.02)
    expect(amplitude(repaired, 3_000, 16_000, 32_000)).toBeCloseTo(0.25, 2)
  })

  it('removes mains hum and single-sample clicks', () => {
    const hum = tone(50, sampleRate, 0.3)
    const voice = tone(997, sampleRate, 0.4)
    const noisy = hum.map((sample, index) => sample + voice[index])
    const repaired = repairChannel(noisy, sampleRate, {
      kind: 'dehum', frequency: 50, range: { start: 0, end: 1 },
    })
    expect(amplitude(repaired, 50, 12_000, 36_000)).toBeLessThan(0.015)
    expect(amplitude(repaired, 997, 12_000, 36_000)).toBeCloseTo(0.4, 2)

    const impulse = new Float32Array(100)
    impulse[50] = 1
    expect(repairChannel(impulse, sampleRate, {
      kind: 'declick', range: { start: 0, end: 100 / sampleRate },
    })[50]).toBe(0)
  })

  it('uses quiet frames to reduce background noise without erasing the main tone', () => {
    let state = 42
    const input = Float32Array.from({ length: sampleRate * 2 }, (_, index) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      const noise = 0.05 * (state / 0x80000000 - 1)
      return index < sampleRate / 2 ? noise : noise + 0.35 * Math.sin(2 * Math.PI * 997 * index / sampleRate)
    })
    const result = repairChannel(input, sampleRate, {
      kind: 'denoise', amountDb: 18, range: { start: 0, end: 2 },
    })
    const energy = (signal: Float32Array) => signal.subarray(2_000, 22_000).reduce((sum, sample) => sum + sample * sample, 0)
    expect(energy(result)).toBeLessThan(energy(input) * 0.7)
    expect(amplitude(result, 997, 30_000, 72_000)).toBeCloseTo(0.35, 2)
  })

  it('plots a tone on the corresponding logarithmic frequency row', () => {
    const width = 8
    const height = 128
    const frequency = 1_500
    const spectrum = createSpectrogram([tone(frequency, sampleRate)], sampleRate, width, height)
    const toneRow = Math.round(frequencyPosition(frequency, sampleRate) * (height - 1))
    expect(spectrum[toneRow * width + 4]).toBeGreaterThan(230)
    expect(spectrum[(toneRow - 12) * width + 4]).toBeLessThan(50)
  })
})
