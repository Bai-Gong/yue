import { measureAudio, type AudioMeasurements } from './loudness'
import { createSpectrogram, repairChannel, type RepairRequest } from './spectral'

type AudioInput = {
  channels: Float32Array[]
  sampleRate: number
}

export type WorkerRequest = AudioInput & (
  | { type: 'measure' }
  | { type: 'spectrum'; width: number; height: number }
  | { type: 'repair'; repair: RepairRequest }
)

export type WorkerResponse =
  | { type: 'measure'; result: AudioMeasurements }
  | { type: 'spectrum'; result: Uint8ClampedArray }
  | { type: 'repair'; result: Float32Array[] }
  | { type: 'error'; message: string }

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
  postMessage: (response: WorkerResponse, transfer?: Transferable[]) => void
}

worker.onmessage = ({ data }) => {
  const { type, channels, sampleRate } = data
  try {
    if (type === 'measure') {
      worker.postMessage({ type, result: measureAudio(channels, sampleRate) })
    } else if (type === 'spectrum') {
      const result = createSpectrogram(channels, sampleRate, data.width, data.height)
      worker.postMessage({ type, result }, [result.buffer])
    } else {
      const result = channels.map((channel) => repairChannel(channel, sampleRate, data.repair))
      worker.postMessage({ type, result }, result.map((channel) => channel.buffer as ArrayBuffer))
    }
  } catch (error) {
    worker.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
