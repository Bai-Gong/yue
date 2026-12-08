import type { WorkerRequest, WorkerResponse } from './effectsWorker'

type AudioWork =
  | Pick<Extract<WorkerRequest, { type: 'measure' }>, 'type'>
  | Pick<Extract<WorkerRequest, { type: 'spectrum' }>, 'type' | 'width' | 'height'>
  | Pick<Extract<WorkerRequest, { type: 'repair' }>, 'type' | 'repair'>

type AudioResult = Exclude<WorkerResponse, { type: 'error' }>

export function runAudioWorker<Type extends AudioWork['type']>(
  audio: AudioBuffer,
  request: Extract<AudioWork, { type: Type }>,
  signal?: AbortSignal,
): Promise<Extract<AudioResult, { type: Type }>['result']>
export function runAudioWorker(
  audio: AudioBuffer,
  request: AudioWork,
  signal?: AbortSignal,
): Promise<AudioResult['result']> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const worker = new Worker(new URL('./effectsWorker.ts', import.meta.url), { type: 'module' })
    const dispose = () => {
      signal?.removeEventListener('abort', abort)
      worker.terminate()
    }
    const abort = () => {
      dispose()
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
    worker.onerror = (event) => {
      dispose()
      reject(new Error(event.message || '音频处理未完成'))
    }
    worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      dispose()
      if (data.type === 'error') {
        reject(new Error(data.message))
      } else if (data.type === request.type) {
        resolve(data.result)
      } else {
        reject(new Error('音频处理返回了意外结果'))
      }
    }
    try {
      const channels = Array.from({ length: audio.numberOfChannels }, (_, channel) =>
        audio.getChannelData(channel).slice(),
      )
      worker.postMessage({ ...request, channels, sampleRate: audio.sampleRate }, channels.map((channel) => channel.buffer))
    } catch (error) {
      dispose()
      reject(error)
    }
  })
}
