import { invoke, isTauri } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { fromAudioData, toAudioData, type AudioData } from "./audio";

export const audioExtensions = ["wav", "flac", "mp3", "m4a", "aac"] as const;
export type AudioFormat = typeof audioExtensions[number];
const projectExtensions = ["yue"];

export const fileName = (path: string) => path.split(/[/\\]/).at(-1) ?? path;

export const chooseAudio = () => open({ title: "导入音频", multiple: true, filters: [{ name: "音频", extensions: [...audioExtensions] }] });
export const chooseProject = () => open({ title: "打开工程", filters: [{ name: "百工·乐工程", extensions: projectExtensions }] });
export const saveProjectAs = (defaultPath: string) => save({
  title: "保存工程", defaultPath, filters: [{ name: "百工·乐工程", extensions: projectExtensions }],
});
export const saveAudioAs = (defaultPath: string, format: AudioFormat) => save({
  title: "导出音频",
  defaultPath,
  filters: [{ name: format.toUpperCase(), extensions: [format] }],
});

export function withExtension(path: string, extensions: readonly string[], fallback: string): string {
  const extension = fileName(path).split(".").at(-1)?.toLowerCase();
  return extension && extensions.includes(extension) ? path : `${path}.${fallback}`;
}

export const audioPath = (path: string, format: AudioFormat) => {
  const extension = fileName(path).split(".").at(-1)?.toLowerCase();
  const stem = audioExtensions.some(item => item === extension) ? path.slice(0, -(extension!.length + 1)) : path;
  return `${stem}.${format}`;
};
export const projectPath = (path: string) => withExtension(path, projectExtensions, "yue");
type PcmResponse = ArrayBuffer | number[];

function decodePcm(response: PcmResponse): AudioBuffer {
  const bytes = Array.isArray(response) ? Uint8Array.from(response).buffer : response;
  const data = new DataView(bytes);
  if (data.byteLength < 12) throw new Error("音频数据不完整");
  const sampleRate = data.getUint32(0, true);
  const channels = data.getUint32(4, true);
  const frames = (data.byteLength - 8) / (4 * channels);
  if (!Number.isInteger(frames) || frames < 1 || channels < 1 || channels > 32) {
    throw new Error("音频数据不完整");
  }
  const buffer = new AudioBuffer({ sampleRate, length: frames, numberOfChannels: channels });
  for (let channel = 0; channel < channels; channel++) {
    const values = buffer.getChannelData(channel);
    for (let frame = 0; frame < frames; frame++) {
      values[frame] = data.getFloat32(8 + 4 * (channels * frame + channel), true);
    }
  }
  return buffer;
}

export async function readAudio(path: string): Promise<AudioBuffer> {
  if (!isTauri()) return fromAudioData(await invoke<AudioData>("open_audio", { path }));
  return decodePcm(await invoke<PcmResponse>("open_audio_pcm", { path }));
}

export function writeAudio(path: string, audio: AudioBuffer, options: { bitrateKbps?: number } = {}): Promise<void> {
  const { bitrateKbps } = options;
  if (!isTauri()) return invoke("write_audio", { path, audio: toAudioData(audio), bitrateKbps });
  const encodedPath = new TextEncoder().encode(path);
  const pcmOffset = 4 + encodedPath.length;
  const channels = audio.numberOfChannels;
  const bytes = new Uint8Array(pcmOffset + 8 + audio.length * channels * 4);
  const data = new DataView(bytes.buffer);
  data.setUint32(0, encodedPath.length, true);
  bytes.set(encodedPath, 4);
  data.setUint32(pcmOffset, audio.sampleRate, true);
  data.setUint32(pcmOffset + 4, channels, true);
  for (let channel = 0; channel < channels; channel++) {
    const values = audio.getChannelData(channel);
    for (let frame = 0; frame < audio.length; frame++) {
      data.setFloat32(pcmOffset + 8 + 4 * (frame * channels + channel), values[frame], true);
    }
  }
  return invoke("write_audio_pcm", bytes, bitrateKbps ? { headers: { "x-yue-bitrate": String(bitrateKbps) } } : undefined);
}

export const startRecording = () => invoke<void>("start_recording");
export async function stopRecording(): Promise<AudioBuffer> {
  if (!isTauri()) return fromAudioData(await invoke<AudioData>("stop_recording"));
  return decodePcm(await invoke<PcmResponse>("stop_recording_pcm"));
}
export const readProject = (path: string) => invoke<string>("read_project", { path });
export const writeProject = (path: string, contents: string) => invoke<void>("write_project", { path, contents });
export const chooseOutputDirectory = () => open({ title: "选择导出文件夹", directory: true });
