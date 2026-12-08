import { connectEffects, defaultEffects, disconnectEffects, effectRenderTail, updateEffects, type EffectSettings } from "./effects/audioEffects";

export interface AudioData {
  sampleRate: number;
  channels: number;
  samples: number[];
}

export interface Marker {
  id: string;
  time: number;
  name: string;
}

export interface Asset {
  id: string;
  name: string;
  buffer: AudioBuffer;
  markers: Marker[];
  settings: EffectSettings;
}

export interface Clip {
  id: string;
  asset: string;
  label?: string;
  start: number;
  offset: number;
  length: number;
  fadeIn: number;
  fadeOut: number;
}

export interface Track {
  id: string;
  name: string;
  color: string;
  gain: number;
  pan: number;
  mute: boolean;
  solo: boolean;
  clips: Clip[];
}

export interface Project {
  name: string;
  assets: Asset[];
  tracks: Track[];
  markers: Marker[];
  settings: EffectSettings;
}

export interface Range {
  start: number;
  end: number;
}

export const colors = ["teal", "purple", "amber", "blue"];
export const newId = () => crypto.randomUUID();

export function newTrack(index: number, name = `轨道 ${index + 1}`): Track {
  return { id: newId(), name, color: colors[index % colors.length], gain: 0, pan: 0, mute: false, solo: false, clips: [] };
}

export function newAsset(name: string, buffer: AudioBuffer): Asset {
  return { id: newId(), name, buffer, markers: [], settings: structuredClone(defaultEffects) };
}

export function newClip(asset: Asset, start: number): Clip {
  return { id: newId(), asset: asset.id, start, offset: 0, length: asset.buffer.duration, fadeIn: 0, fadeOut: 0 };
}

export function newProject(): Project {
  return { name: "未命名工程", assets: [], tracks: [newTrack(0), newTrack(1)], markers: [], settings: structuredClone(defaultEffects) };
}

export function fromAudioData(data: AudioData): AudioBuffer {
  if (!Number.isInteger(data.channels) || data.channels < 1 || data.channels > 32 ||
      !Number.isFinite(data.sampleRate) || !Array.isArray(data.samples) ||
      !data.samples.length || data.samples.length % data.channels !== 0) {
    throw new Error("音频数据不完整");
  }
  const buffer = new AudioBuffer({ sampleRate: data.sampleRate, length: data.samples.length / data.channels, numberOfChannels: data.channels });
  for (let channel = 0; channel < data.channels; channel++) {
    const values = buffer.getChannelData(channel);
    for (let frame = 0; frame < values.length; frame++) {
      values[frame] = data.samples[frame * data.channels + channel];
    }
  }
  return buffer;
}

export function toAudioData(buffer: AudioBuffer): AudioData {
  const channels = buffer.numberOfChannels;
  const samples = new Array<number>(buffer.length * channels);
  for (let channel = 0; channel < channels; channel++) {
    const values = buffer.getChannelData(channel);
    for (let frame = 0; frame < values.length; frame++) {
      samples[frame * channels + channel] = values[frame];
    }
  }
  return { sampleRate: buffer.sampleRate, channels, samples };
}

export function serializeProject(project: Project): string {
  return JSON.stringify({ ...project, version: 1, assets: project.assets.map(asset => ({ ...asset, buffer: toAudioData(asset.buffer) })) });
}

export function parseProject(contents: string): Project {
  const project = JSON.parse(contents) as Omit<Project, "assets"> & {
    version: number;
    assets: (Omit<Asset, "buffer"> & { buffer: AudioData })[];
  };
  if (project?.version !== 1 || typeof project.name !== "string" || !Array.isArray(project.assets) ||
      !Array.isArray(project.tracks) || !Array.isArray(project.markers)) {
    throw new Error("无法读取此工程格式");
  }
  const assets = project.assets.map(asset => ({ ...asset, settings: asset.settings ?? defaultEffects, buffer: fromAudioData(asset.buffer) }));
  const assetById = new Map(assets.map(asset => [asset.id, asset]));
  for (const track of project.tracks) {
    if (!Array.isArray(track.clips) || !Number.isFinite(track.gain) || !Number.isFinite(track.pan)) {
      throw new Error("工程中的轨道数据不完整");
    }
    for (const clip of track.clips) {
      const asset = assetById.get(clip.asset);
      if (!asset || ![clip.start, clip.offset, clip.length, clip.fadeIn, clip.fadeOut].every(Number.isFinite) ||
          clip.start < 0 || clip.offset < 0 || clip.length <= 0 || clip.offset + clip.length > asset.buffer.duration + 0.0001) {
        throw new Error("工程中的剪辑数据不完整");
      }
    }
  }
  return { name: project.name, assets, tracks: project.tracks, markers: project.markers, settings: project.settings ?? defaultEffects };
}

export function sessionDuration(tracks: Track[]): number {
  return tracks.reduce((end, track) => track.clips.reduce((latest, clip) => Math.max(latest, clip.start + clip.length), end), 0);
}

export function formatTime(seconds: number, milliseconds = true): string {
  const ms = Math.round(Math.max(0, seconds) * 1000);
  const minutes = Math.floor(ms / 60_000);
  const remainder = ms % 60_000;
  const body = `${String(minutes).padStart(2, "0")}:${String(Math.floor(remainder / 1000)).padStart(2, "0")}`;
  return milliseconds ? `${body}.${String(remainder % 1000).padStart(3, "0")}` : body;
}

export function editAsset(asset: Asset, selection: Range, action: "cut" | "trim" | "fadeIn" | "fadeOut" | "silence"): Asset {
  const { buffer } = asset;
  const start = Math.max(0, Math.round(selection.start * buffer.sampleRate));
  const end = Math.min(buffer.length, Math.round(selection.end * buffer.sampleRate));
  const selected = end - start;
  if (selected < 1) return asset;
  const length = action === "cut" ? buffer.length - selected : action === "trim" ? selected : buffer.length;
  if (length < 1) throw new Error("请保留至少一个采样");
  const edited = new AudioBuffer({ sampleRate: buffer.sampleRate, length, numberOfChannels: buffer.numberOfChannels });
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const original = buffer.getChannelData(channel);
    const output = edited.getChannelData(channel);
    if (action === "cut") {
      output.set(original.subarray(0, start));
      output.set(original.subarray(end), start);
    } else if (action === "trim") {
      output.set(original.subarray(start, end));
    } else {
      output.set(original);
      for (let frame = start; frame < end; frame++) {
        const fraction = (frame - start) / Math.max(selected - 1, 1);
        output[frame] *= action === "silence" ? 0 : action === "fadeIn" ? fraction : 1 - fraction;
      }
    }
  }
  const startTime = start / buffer.sampleRate;
  const endTime = end / buffer.sampleRate;
  let markers = asset.markers;
  if (action === "cut") {
    markers = markers.filter(marker => marker.time < startTime || marker.time >= endTime)
      .map(marker => marker.time < startTime ? marker : { ...marker, time: marker.time - (endTime - startTime) });
  } else if (action === "trim") {
    markers = markers.filter(marker => marker.time >= startTime && marker.time <= endTime)
      .map(marker => ({ ...marker, time: marker.time - startTime }));
  }
  return { ...asset, buffer: edited, markers };
}

export function sliceAudio(buffer: AudioBuffer, range: Range): AudioBuffer {
  const start = Math.min(buffer.length - 1, Math.max(0, Math.round(range.start * buffer.sampleRate)));
  const end = Math.max(start + 1, Math.min(buffer.length, Math.round(range.end * buffer.sampleRate)));
  if (start === 0 && end === buffer.length) return buffer;
  const slice = new AudioBuffer({ numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate, length: end - start });
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    slice.getChannelData(channel).set(buffer.getChannelData(channel).subarray(start, end));
  }
  return slice;
}

export async function insertAudio(asset: Asset, clipboard: AudioBuffer, range: Range): Promise<Asset> {
  const original = asset.buffer;
  const sampleRate = original.sampleRate;
  const channels = original.numberOfChannels;
  if (clipboard.sampleRate !== sampleRate || clipboard.numberOfChannels !== channels) {
    const context = new OfflineAudioContext(channels, Math.max(1, Math.round(clipboard.duration * sampleRate)), sampleRate);
    const source = context.createBufferSource();
    source.buffer = clipboard;
    source.connect(context.destination);
    source.start();
    clipboard = await context.startRendering();
  }
  const start = Math.min(original.length, Math.max(0, Math.round(range.start * sampleRate)));
  const end = Math.min(original.length, Math.max(start, Math.round(range.end * sampleRate)));
  const buffer = new AudioBuffer({ sampleRate, numberOfChannels: channels, length: original.length - (end - start) + clipboard.length });
  for (let channel = 0; channel < channels; channel++) {
    const old = original.getChannelData(channel);
    const output = buffer.getChannelData(channel);
    output.set(old.subarray(0, start));
    output.set(clipboard.getChannelData(channel), start);
    output.set(old.subarray(end), start + clipboard.length);
  }
  const markers = asset.markers.flatMap(marker => {
    const frame = marker.time * sampleRate;
    if (frame < start) return [marker];
    return frame < end ? [] : [{ ...marker, time: marker.time + (clipboard.length - (end - start)) / sampleRate }];
  });
  return { ...asset, buffer, markers };
}
export function replaceAsset(project: Project, asset: Asset): Project {
  return {
    ...project,
    assets: project.assets.map(item => item.id === asset.id ? asset : item),
    tracks: project.tracks.map(track => ({
      ...track,
      clips: track.clips.flatMap(clip => {
        if (clip.asset !== asset.id) return [clip];
        const length = Math.min(asset.buffer.duration - clip.offset, clip.length);
        return length > 0 ? [{ ...clip, length, fadeIn: Math.min(clip.fadeIn, length), fadeOut: Math.min(clip.fadeOut, length) }] : [];
      }),
    })),
  };
}

function scheduleAsset(
  context: BaseAudioContext,
  asset: Asset,
  target: AudioNode,
  when: number,
  offset: number,
  duration: number,
): AudioBufferSourceNode {
  const source = context.createBufferSource();
  source.buffer = asset.buffer;
  connectEffects(context, source, target, asset.settings, { startAt: when, offset });
  source.start(when, offset, duration);
  return source;
}

function clipLevel(clip: Clip, at: number): number {
  return Math.min(1, clip.fadeIn > 0 ? at / clip.fadeIn : 1, clip.fadeOut > 0 ? (clip.length - at) / clip.fadeOut : 1);
}

export interface AudioSchedule {
  stop: () => void;
  setEffects: (settings: EffectSettings) => void;
  setTracks: (tracks: Track[]) => void;
  meters: Map<string, AnalyserNode>;
}

export function scheduleAudio(
  context: BaseAudioContext,
  project: Project,
  asset: Asset | undefined,
  range: Range,
  destination: AudioNode,
  origin: number,
  monitor = false,
): AudioSchedule {
  if (asset) {
    const source = scheduleAsset(context, asset, destination, origin, range.start, range.end - range.start);
    return {
      stop: () => { source.stop(); disconnectEffects(source); },
      setEffects: settings => updateEffects(source, settings),
      setTracks: () => {},
      meters: new Map(),
    };
  }
  const master = context.createGain();
  connectEffects(context, master, destination, project.settings, { startAt: origin, offset: range.start });
  const assetById = new Map(project.assets.map(item => [item.id, item]));
  const sources: AudioBufferSourceNode[] = [];
  const levels = new Map<string, { level: GainNode; pan: StereoPannerNode }>();
  const meters = new Map<string, AnalyserNode>();
  const gains: GainNode[] = [];
  function setTracks(tracks: Track[], immediate = false) {
    const solo = tracks.some(track => track.solo && !track.mute);
    const now = context.currentTime;
    for (const track of tracks) {
      const nodes = levels.get(track.id);
      if (!nodes) continue;
      const volume = track.mute || (solo && !track.solo) ? 0 : 10 ** (track.gain / 20);
      if (immediate) {
        nodes.level.gain.setValueAtTime(volume, now);
        nodes.pan.pan.setValueAtTime(track.pan, now);
      } else {
        nodes.level.gain.setTargetAtTime(volume, now, 0.012);
        nodes.pan.pan.setTargetAtTime(track.pan, now, 0.012);
      }
    }
  }
  for (const track of project.tracks) {
    const level = context.createGain();
    const pan = context.createStereoPanner();
    level.connect(pan).connect(master);
    if (monitor) {
      const meter = context.createAnalyser();
      meter.fftSize = 512;
      level.connect(meter);
      meters.set(track.id, meter);
    }
    levels.set(track.id, { level, pan });
    for (const clip of track.clips) {
      const media = assetById.get(clip.asset);
      const start = Math.max(range.start, clip.start);
      const end = Math.min(range.end, clip.start + clip.length);
      if (!media || end <= start) continue;
      const when = origin + start - range.start;
      const relativeStart = start - clip.start;
      const relativeEnd = end - clip.start;
      const gain = context.createGain();
      gain.gain.setValueAtTime(clipLevel(clip, relativeStart), when);
      const fadeInEnds = clip.fadeIn;
      const fadeOutStarts = clip.length - clip.fadeOut;
      const knots = fadeInEnds <= fadeOutStarts
        ? [fadeInEnds, fadeOutStarts]
        : [clip.fadeIn * clip.length / (clip.fadeIn + clip.fadeOut)];
      for (const point of [...new Set(knots), relativeEnd]) {
        if (point > relativeStart && point <= relativeEnd) {
          gain.gain.linearRampToValueAtTime(clipLevel(clip, point), when + point - relativeStart);
        }
      }
      gain.connect(level);
      gains.push(gain);
      sources.push(scheduleAsset(context, media, gain, when, clip.offset + relativeStart, end - start));
    }
  }
  setTracks(project.tracks, true);
  return {
    stop: () => {
      for (const source of sources) {
        source.stop();
        disconnectEffects(source);
      }
      for (const gain of gains) gain.disconnect();
      for (const { level, pan } of levels.values()) {
        level.disconnect();
        pan.disconnect();
      }
      disconnectEffects(master);
    },
    setEffects: settings => updateEffects(master, settings),
    setTracks: tracks => setTracks(tracks),
    meters,
  };
}

export function renderAudio(
  project: Project,
  asset: Asset | undefined,
  range: Range,
  options: { sampleRate?: number; channels?: number } = {},
): Promise<AudioBuffer> {
  const rate = options.sampleRate ?? asset?.buffer.sampleRate ?? 48_000;
  const tail = effectRenderTail(asset?.settings ?? project.settings, rate);
  const channels = options.channels ?? asset?.buffer.numberOfChannels ?? 2;
  const context = new OfflineAudioContext(channels, Math.max(1, Math.ceil((range.end - range.start) * rate) + tail), rate);
  scheduleAudio(context, project, asset, range, context.destination, 0);
  return context.startRendering();
}
