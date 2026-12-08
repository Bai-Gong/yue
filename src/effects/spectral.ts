export interface TimeRange {
  start: number
  end: number
}

export interface SpectralRange extends TimeRange {
  low: number
  high: number
}

export type RepairRequest =
  | { kind: 'denoise'; amountDb: number; range: TimeRange }
  | { kind: 'declick'; range: TimeRange }
  | { kind: 'dehum'; frequency: 50 | 60; range: TimeRange }
  | { kind: 'spectral'; amountDb: number; range: SpectralRange }

class FourierFrames {
  readonly real: Float64Array
  readonly imaginary: Float64Array
  readonly window: Float64Array
  private readonly reversed: Uint32Array
  private readonly cosine: Float64Array
  private readonly sine: Float64Array

  constructor(readonly size: number) {
    this.real = new Float64Array(size)
    this.imaginary = new Float64Array(size)
    this.window = Float64Array.from(this.real, (_, index) =>
      0.5 - 0.5 * Math.cos(2 * Math.PI * index / size),
    )
    const bits = Math.log2(size)
    this.reversed = Uint32Array.from(this.real, (_, index) => {
      let reversed = 0
      for (let bit = 0; bit < bits; bit += 1) reversed = (reversed << 1) | ((index >> bit) & 1)
      return reversed
    })
    this.cosine = Float64Array.from(this.real.subarray(0, size / 2), (_, index) =>
      Math.cos(2 * Math.PI * index / size),
    )
    this.sine = Float64Array.from(this.cosine, (_, index) =>
      Math.sin(2 * Math.PI * index / size),
    )
  }

  read(source: Float32Array, start: number): void {
    for (let index = 0; index < this.size; index += 1) {
      this.real[index] = (source[start + index] ?? 0) * this.window[index]
    }
    this.imaginary.fill(0)
    this.transform()
  }

  transform(inverse = false): void {
    const { real, imaginary, size } = this
    for (let index = 0; index < size; index += 1) {
      const alternate = this.reversed[index]
      if (alternate > index) {
        const value = real[index]
        real[index] = real[alternate]
        real[alternate] = value
        const phase = imaginary[index]
        imaginary[index] = imaginary[alternate]
        imaginary[alternate] = phase
      }
    }

    for (let length = 2; length <= size; length *= 2) {
      const half = length / 2
      const stride = size / length
      for (let begin = 0; begin < size; begin += length) {
        for (let offset = 0; offset < half; offset += 1) {
          const index = begin + offset
          const partner = index + half
          const cosine = this.cosine[offset * stride]
          const sine = (inverse ? 1 : -1) * this.sine[offset * stride]
          const value = real[partner] * cosine - imaginary[partner] * sine
          const phase = real[partner] * sine + imaginary[partner] * cosine
          real[partner] = real[index] - value
          imaginary[partner] = imaginary[index] - phase
          real[index] += value
          imaginary[index] += phase
        }
      }
    }
  }

  power(bin: number): number {
    return this.real[bin] ** 2 + this.imaginary[bin] ** 2
  }

  scale(bin: number, gain: number): void {
    this.real[bin] *= gain
    this.imaginary[bin] *= gain
    if (bin > 0 && bin < this.size / 2) {
      this.real[this.size - bin] *= gain
      this.imaginary[this.size - bin] *= gain
    }
  }
}

export function spectrumBounds(sampleRate: number): [number, number] {
  return [Math.min(50, sampleRate / 4), Math.floor(sampleRate / 2)]
}

export function frequencyAt(position: number, sampleRate: number): number {
  const [low, high] = spectrumBounds(sampleRate)
  return high * (low / high) ** position
}

export function frequencyPosition(frequency: number, sampleRate: number): number {
  const [low, high] = spectrumBounds(sampleRate)
  return Math.log(frequency / high) / Math.log(low / high)
}

export function createSpectrogram(
  channels: readonly Float32Array[],
  sampleRate: number,
  width: number,
  height: number,
): Uint8ClampedArray {
  const frames = channels[0]?.length ?? 0
  const fft = new FourierFrames(2_048)
  const pixels = new Uint8ClampedArray(width * height)
  const bins = Float64Array.from({ length: height }, (_, row) =>
    frequencyAt(row / Math.max(1, height - 1), sampleRate) * fft.size / sampleRate,
  )
  const energy = new Float64Array(height)

  for (let column = 0; column < width; column += 1) {
    const center = Math.round(column / Math.max(1, width - 1) * Math.max(0, frames - 1))
    energy.fill(0)
    for (const channel of channels) {
      fft.read(channel, center - fft.size / 2)
      for (let row = 0; row < height; row += 1) {
        const bin = Math.floor(bins[row])
        const fraction = bins[row] - bin
        const first = fft.power(bin)
        const second = fft.power(Math.min(fft.size / 2, bin + 1))
        energy[row] += first + (second - first) * fraction
      }
    }
    for (let row = 0; row < height; row += 1) {
      const mean = energy[row] / Math.max(1, channels.length) / (fft.size / 4) ** 2
      const db = 10 * Math.log10(mean)
      pixels[row * width + column] = Math.max(0, (db + 85) * 255 / 85)
    }
  }
  return pixels
}

function suppressClicks(input: Float32Array, start: number, end: number): Float32Array {
  const result = input.slice()
  for (let i = Math.max(start, 3); i < Math.min(end, input.length - 3); i += 1) {
    const center = (input[i - 1] + input[i + 1]) / 2
    const residual = Math.abs(input[i] - center)
    const shoulder = Math.max(
      Math.abs(input[i - 3] - input[i - 2]),
      Math.abs(input[i - 2] - input[i - 1]),
      Math.abs(input[i + 1] - input[i + 2]),
      Math.abs(input[i + 2] - input[i + 3]),
      Math.abs(input[i - 1] - input[i + 1]) / 2,
    )
    if (residual > Math.max(0.035, shoulder * 5)) result[i] = center
  }
  return result
}

function suppressHum(input: Float32Array, sampleRate: number, frequency: number): Float32Array {
  const result = input.slice()
  for (let harmonic = 1; harmonic <= 5; harmonic += 1) {
    const angle = 2 * Math.PI * harmonic * frequency / sampleRate
    const alpha = Math.sin(angle) / (2 * (12 * harmonic))
    const b0 = 1 / (1 + alpha)
    const b1 = -2 * Math.cos(angle) * b0
    const a2 = (1 - alpha) * b0

    // Run the notch in both directions to avoid a phase shift near the hum.
    for (const direction of [1, -1]) {
      let x1 = 0
      let x2 = 0
      let y1 = 0
      let y2 = 0
      const limit = direction > 0 ? result.length : -1
      for (let index = direction > 0 ? 0 : result.length - 1; index !== limit; index += direction) {
        const value = result[index]
        const output = b0 * (value + x2) + b1 * (x1 - y1) - a2 * y2
        result[index] = output
        x2 = x1
        x1 = value
        y2 = y1
        y1 = output
      }
    }
  }
  return result
}

function estimateNoise(input: Float32Array, fft: FourierFrames): Float64Array {
  const profile = new Float64Array(fft.size / 2 + 1)
  const positions: Array<{ offset: number; energy: number }> = []
  const frames = Math.min(240, Math.max(1, Math.floor(input.length / (fft.size / 2))))
  for (let frame = 0; frame < frames; frame += 1) {
    const offset = Math.floor(frame * Math.max(0, input.length - fft.size) / Math.max(1, frames - 1))
    let energy = 0
    for (let i = offset; i < Math.min(offset + fft.size, input.length); i += 4) energy += input[i] ** 2
    positions.push({ offset, energy })
  }
  positions.sort((left, right) => left.energy - right.energy)
  const quietFrames = Math.max(1, Math.ceil(positions.length * 0.15))
  for (let frame = 0; frame < quietFrames; frame += 1) {
    fft.read(input, positions[frame].offset)
    for (let bin = 0; bin < profile.length; bin += 1) profile[bin] += fft.power(bin) / quietFrames
  }
  return profile
}

function filterSpectrum(
  source: Float32Array,
  start: number,
  end: number,
  sampleRate: number,
  request: Extract<RepairRequest, { kind: 'spectral' | 'denoise' }>,
): Float32Array {
  const fft = new FourierFrames(request.kind === 'spectral' ? 2_048 : 1_024)
  const profile = request.kind === 'denoise' ? estimateNoise(source, fft) : null
  const hop = fft.size / 4
  const reduction = 10 ** (-request.amountDb / 20)
  const gains = new Float64Array(fft.size / 2 + 1).fill(1)
  const result = source.slice()
  result.fill(0, start, end)
  const band = request.kind === 'spectral'
    ? { low: request.range.low, high: request.range.high }
    : null
  const binSize = sampleRate / fft.size

  for (let offset = start - fft.size + hop; offset < end; offset += hop) {
    fft.read(source, offset)
    for (let bin = 0; bin < gains.length; bin += 1) {
      let gain = 1
      if (profile) {
        const residual = 1 - 1.25 * profile[bin] / (fft.power(bin) + 1e-12)
        const target = Math.sqrt(Math.max(reduction ** 2, residual))
        gain = 0.3 * gains[bin] + 0.7 * target
        gains[bin] = gain
      } else if (band) {
        // Feather the selected band's edges by one FFT bin.
        const frequency = bin * binSize
        const distance = Math.max(band.low - frequency, frequency - band.high, 0)
        gain = 1 - (1 - reduction) * Math.max(0, 1 - distance / binSize)
      }
      fft.scale(bin, gain)
    }
    fft.transform(true)
    for (let index = Math.max(start, offset); index < Math.min(end, offset + fft.size); index += 1) {
      const bin = index - offset
      // Four overlapping squared Hann windows sum to 1.5.
      result[index] += fft.real[bin] * fft.window[bin] / (fft.size * 1.5)
    }
  }
  return result
}

export function repairChannel(source: Float32Array, sampleRate: number, request: RepairRequest): Float32Array {
  const start = Math.max(0, Math.floor(request.range.start * sampleRate))
  const end = Math.min(source.length, Math.ceil(request.range.end * sampleRate))
  if (end <= start) return source.slice()

  if (request.kind === 'declick') return suppressClicks(source, start, end)
  const result = request.kind === 'dehum'
    ? suppressHum(source, sampleRate, request.frequency)
    : filterSpectrum(source, start, end, sampleRate, request)
  const feather = Math.max(1, Math.min(Math.round(sampleRate * 0.012), (end - start) / 4))
  for (let index = 0; index < source.length; index += 1) {
    const fadeIn = start === 0 ? 1 : (index - start) / feather
    const fadeOut = end === source.length ? 1 : (end - 1 - index) / feather
    const gain = index >= start && index < end ? Math.max(0, Math.min(fadeIn, fadeOut, 1)) : 0
    result[index] = source[index] + (result[index] - source[index]) * gain
  }
  return result
}
