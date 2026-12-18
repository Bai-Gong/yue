import {
  AudioLines, ChevronRight, Circle, Crosshair, Mic, Minus, MousePointer2, Music2,
  Pause, Play, Plus, Redo2, Repeat2, Scissors, Search, SkipBack, SlidersHorizontal, Square, Undo2, X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  editAsset, formatTime, insertAudio, newAsset, newClip, newId, newProject, newTrack, parseProject,
  renderAudio, replaceAsset, scheduleAudio, serializeProject, sessionDuration, sliceAudio,
  type Asset, type AudioSchedule, type Clip, type Marker, type Project, type Range, type Track,
} from "./audio";
import * as desktop from "./desktop";
import { type EffectSettings } from "./effects/audioEffects";
import { EffectsPanel } from "./effects/EffectsPanel";
import { EnvelopePlot } from "./effects/EnvelopePlot";
import { createExample } from "./example";
import { Timeline, Waveform } from "./Timeline";
import { Mixer, PanelTitle, WorkspaceHeader, type Workspace } from "./WorkspaceControls";
import { Publish } from "./Publish";

type Mode = "wave" | "mix";
type Inspector = "track" | "effects";
type Edit = Parameters<typeof editAsset>[2];
type Clipboard = { kind: "wave"; buffer: AudioBuffer } | { kind: "clip"; clip: Clip; media: Asset };
const noMeters = new Map<string, AnalyserNode>();

function ToolButton({ label, children, onClick, disabled, active, className = "" }: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  className?: string;
}) {
  return <button type="button" className={`icon-button ${className}`} title={label} aria-label={label} disabled={disabled}
    aria-pressed={active} onClick={onClick}>{children}</button>;
}

function TrackInspector({ track, clip, asset, onTrack, onClip, onCrossfade, onRemove, onAudition }: {
  track: Track | undefined;
  clip: Clip | undefined;
  asset: Asset | undefined;
  onTrack: (patch: Partial<Track>) => void;
  onClip: (patch: Partial<Clip>) => void;
  onCrossfade: () => void;
  onRemove: () => void;
  onAudition: () => void;
}) {
  if (!track) return <p className="inspector-empty">选择轨道查看混音设置。</p>;
  return <div className="track-inspector">
    <section className="inspector-section">
      <p className="inspector-filename"><Music2 size={14} />{clip?.label ?? asset?.name ?? track.name}</p>
      <label className="number-label">音量 / dB <input type="number" aria-label="轨道音量" min={-60} max={12} step={0.5} value={track.gain}
        onChange={event => onTrack({ gain: Math.max(-60, Math.min(12, Number(event.target.value))) })} /></label>
      <label className="number-label">声像 <input type="range" aria-label="轨道声像" min={-1} max={1} step={0.01} value={track.pan}
        onChange={event => onTrack({ pan: Number(event.target.value) })} /></label>
      {clip && asset ? <>
        <label className="number-label">入点 / 秒 <input type="number" aria-label="剪辑开始时间" min={0} step={0.05} value={clip.start}
          onChange={event => onClip({ start: Math.max(0, Number(event.target.value)) })} /></label>
        <label className="number-label">持续时间 <input type="number" aria-label="剪辑持续时间" min={0.001} step={0.05}
          max={asset.buffer.duration - clip.offset} value={Number(clip.length.toFixed(3))}
          onChange={event => onClip({ length: Math.max(1 / asset.buffer.sampleRate, Math.min(asset.buffer.duration - clip.offset, Number(event.target.value))) })} /></label>
        <label className="number-label">淡入 / 秒 <input type="number" aria-label="剪辑淡入" min={0} max={clip.length} step={0.1} value={Number(clip.fadeIn.toFixed(3))}
          onChange={event => onClip({ fadeIn: Math.max(0, Math.min(clip.length, Number(event.target.value))) })} /></label>
        <label className="number-label">淡出 / 秒 <input type="number" aria-label="剪辑淡出" min={0} max={clip.length} step={0.1} value={Number(clip.fadeOut.toFixed(3))}
          onChange={event => onClip({ fadeOut: Math.max(0, Math.min(clip.length, Number(event.target.value))) })} /></label>
        <div className="clip-actions">
          <button className="subtle-button" type="button" onClick={onCrossfade}>交叉淡化</button>
          <button className="subtle-button" type="button" onClick={onAudition}>试听</button>
          <button className="subtle-button" type="button" onClick={onRemove}>移除</button>
        </div>
      </> : <label className="number-label">轨道名称 <input type="text" value={track.name} onChange={event => onTrack({ name: event.target.value })} /></label>}
    </section>
  </div>;
}

interface Playback {
  graph: AudioSchedule;
  frame: number;
}

function TransportMeter({ analysers }: { analysers: AnalyserNode[] }) {
  const [levels, setLevels] = useState([0, 0]);
  useEffect(() => {
    if (!analysers.length) {
      setLevels([0, 0]);
      return;
    }
    const buffer = new Float32Array(analysers[0].fftSize);
    const timer = window.setInterval(() => setLevels(analysers.map(analyser => {
      analyser.getFloatTimeDomainData(buffer);
      let peak = 0;
      for (const sample of buffer) peak = Math.max(peak, Math.abs(sample));
      return Math.max(0, Math.min(100, (60 + 20 * Math.log10(peak)) / 60 * 100));
    })), 45);
    return () => window.clearInterval(timer);
  }, [analysers]);
  return <div className="transport-meter" aria-label="输出电平">
    {levels.map((level, channel) => <div key={channel}><span>{channel ? "R" : "L"}</span><i>
      <b style={{ clipPath: `inset(0 ${100 - level}% 0 0)` }} />
    </i></div>)}
  </div>;
}

export function App() {
  const [project, setProject] = useState(createExample);
  const projectRef = useRef(project);
  const history = useRef<{ undo: Project[]; redo: Project[] }>({ undo: [], redo: [] });
  const [mode, setMode] = useState<Mode>("mix");
  const [publishing, setPublishing] = useState(false);
  const [publishSize, setPublishSize] = useState("");
  const [publishFormat, setPublishFormat] = useState("");
  const [lastExportPath, setLastExportPath] = useState<string | null>(null);
  const [clipboard, setClipboard] = useState<Clipboard | null>(null);
  const [assetSearch, setAssetSearch] = useState("");
  const [snap, setSnap] = useState(false);
  const [armedTrack, setArmedTrack] = useState<string | null>(null);
  const recordingTarget = useRef<{ track: string; start: number } | null>(null);
  const [assetId, setAssetId] = useState<string | null>(() => project.assets[0]?.id ?? null);
  const [trackId, setTrackId] = useState<string | null>(() => project.tracks[0]?.id ?? null);
  const [clipId, setClipId] = useState<string | null>(() => project.tracks[0]?.clips[1]?.id ?? null);
  const [inspector, setInspector] = useState<Inspector>("track");
  const [position, setPosition] = useState(18.42);
  const editPosition = useRef(0);
  const [selection, setSelection] = useState<Range | null>(null);
  const [zoom, setZoom] = useState(1);
  const [origin, setOrigin] = useState(0);
  const [loop, setLoop] = useState(false);
  const loopRef = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [analysers, setAnalysers] = useState<AnalyserNode[]>([]);
  const [trackMeters, setTrackMeters] = useState<ReadonlyMap<string, AnalyserNode>>(noMeters);
  const [savedProject, setSavedProject] = useState(project);
  const playback = useRef<Playback | null>(null);
  const playRequest = useRef(0);
  const context = useRef<AudioContext | null>(null);

  const asset = project.assets.find(item => item.id === assetId) ?? project.assets[0];
  const track = project.tracks.find(item => item.id === trackId) ?? project.tracks[0];
  const clip = track?.clips.find(item => item.id === clipId);
  const clipAsset = clip && project.assets.find(item => item.id === clip.asset);
  const markers = mode === "wave" ? asset?.markers ?? [] : project.markers;
  const duration = mode === "wave" ? asset?.buffer.duration ?? 0 : sessionDuration(project.tracks);
  const canPublish = project.assets.length > 0 && !recording;
  const extent = mode === "wave" ? Math.max(0.1, duration) : Math.max(10, Math.ceil((duration + 3) / 5) * 5);
  const viewDuration = extent / zoom;
  const viewStart = Math.min(origin, Math.max(0, extent - viewDuration));
  const view = { start: viewStart, end: viewStart + viewDuration };
  const dirty = project !== savedProject;

  function commit(next: Project) {
    const previous = projectRef.current;
    if (next === previous) return;
    history.current.undo = [...history.current.undo.slice(-24), previous];
    history.current.redo = [];
    projectRef.current = next;
    setProject(next);
  }

  function stop() {
    playRequest.current += 1;
    const running = playback.current;
    playback.current = null;
    if (running) {
      cancelAnimationFrame(running.frame);
      running.graph.stop();
      setAnalysers([]);
      setTrackMeters(noMeters);
    }
    setPlaying(false);
  }

  function scrub(value: number) {
    if (playback.current) stop();
    setPosition(Math.max(0, Math.min(mode === "wave" ? duration : extent, value)));
  }

  function seek(value: number) {
    scrub(value);
    if (value < view.start || value > view.end) setOrigin(Math.max(0, value - viewDuration / 2));
  }

  function undo(redo = false) {
    const source = redo ? history.current.redo : history.current.undo;
    const destination = redo ? history.current.undo : history.current.redo;
    const frame = source.pop();
    if (!frame) return;
    stop();
    destination.push(projectRef.current);
    projectRef.current = frame;
    setProject(frame);
    setSelection(null);
  }

  function changeLoop() {
    loopRef.current = !loopRef.current;
    setLoop(loopRef.current);
  }

  async function perform(action: () => Promise<void>) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError("");
    try {
      await action();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  useEffect(() => {
    if (!recording) return;
    const start = performance.now();
    const timer = setInterval(() => setElapsed((performance.now() - start) / 1000), 50);
    return () => clearInterval(timer);
  }, [recording]);

  function setWorkspace(next: Mode, selectedAsset?: string) {
    stop();
    if (publishing) {
      setPublishing(false);
      setPosition(editPosition.current);
    }
    setMode(next);
    setInspector(next === "wave" ? "effects" : "track");
    if (selectedAsset) setAssetId(selectedAsset);
    if (next !== mode || (selectedAsset && selectedAsset !== asset?.id)) {
      setPosition(0);
      setSelection(null);
      setZoom(1);
      setOrigin(0);
    }
  }

  function installProject(next: Project, path: string | null) {
    setWorkspace("mix");
    history.current = { undo: [], redo: [] };
    projectRef.current = next;
    setProject(next);
    setSavedProject(next);
    setSavedPath(path);
    setAssetId(next.assets[0]?.id ?? null);
    setTrackId(next.tracks[0]?.id ?? null);
    setClipId(null);
    setPosition(0);
    setSelection(null);
    setZoom(1);
    setOrigin(0);
    setAssetSearch("");
    setArmedTrack(null);
    setLastExportPath(null);
  }

  function showWorkspace(next: Workspace) {
    if (next === "publish") {
      if (!publishing) {
        stop();
        setNotice("");
        editPosition.current = position;
        setPosition(0);
        setPublishing(true);
      }
    } else {
      setWorkspace(next);
    }
  }

  function confirmDiscard(): boolean {
    return !dirty || window.confirm("当前工程有未保存的更改。继续打开其他工程？");
  }

  function openProject() {
    if (!confirmDiscard()) return;
    void perform(async () => {
      const path = await desktop.chooseProject();
      if (typeof path !== "string") return;
      installProject(parseProject(await desktop.readProject(path)), path);
      setNotice(`已打开 ${desktop.fileName(path)}`);
    });
  }

  function saveProject(saveAs = false) {
    void perform(async () => {
      const filename = savedPath && !saveAs ? savedPath : await desktop.saveProjectAs(savedPath ?? `${project.name}.yue`);
      if (!filename) return;
      const path = desktop.projectPath(filename);
      const snapshot = projectRef.current;
      const saved = savedPath === path ? snapshot : { ...snapshot, name: desktop.fileName(path).replace(/\.yue$/i, "") };
      await desktop.writeProject(path, serializeProject(saved));
      if (projectRef.current === snapshot && saved !== snapshot) {
        projectRef.current = saved;
        setProject(saved);
      }
      setSavedProject(saved);
      setSavedPath(path);
      setNotice(`已保存 ${desktop.fileName(path)}`);
    });
  }

  function openWave(id: string) {
    setWorkspace("wave", id);
  }

  function importAudio() {
    void perform(async () => {
      const chosen = await desktop.chooseAudio();
      const paths = Array.isArray(chosen) ? chosen : chosen ? [chosen] : [];
      const imported: Asset[] = [];
      const failed: string[] = [];
      for (const path of paths) {
        try {
          imported.push(newAsset(desktop.fileName(path), await desktop.readAudio(path)));
        } catch (problem) {
          failed.push(`${desktop.fileName(path)}：${String(problem)}`);
        }
      }
      if (imported.length) {
        const next = projectRef.current;
        commit({ ...next, assets: [...next.assets, ...imported] });
        setAssetId(imported[0].id);
        if (mode === "wave" || !next.assets.length) openWave(imported[0].id);
        setNotice(`已导入 ${imported.length} 个音频文件`);
      }
      if (failed.length) throw new Error(failed.join("\n"));
    });
  }

  function exportAudio(name: string, format: desktop.AudioFormat, buffer: AudioBuffer, bitrateKbps?: number) {
    void perform(async () => {
      const filename = await desktop.saveAudioAs(desktop.audioPath(name, format), format);
      if (!filename) return;
      const path = desktop.audioPath(filename, format);
      await desktop.writeAudio(path, buffer, { bitrateKbps });
      setLastExportPath(path.replace(/[/\\][^/\\]+$/, "") || path);
      setNotice(`已导出 ${desktop.fileName(path)}`);
    });
  }

  function record() {
    void perform(async () => {
      if (recording) {
        setRecording(false);
        const buffer = await desktop.stopRecording();
        const take = newAsset(`录音 ${new Date().toLocaleTimeString("zh-CN", { hour12: false }).replaceAll(":", "-")}.wav`, buffer);
        const current = projectRef.current;
        const target = recordingTarget.current;
        recordingTarget.current = null;
        if (target && current.tracks.some(item => item.id === target.track)) {
          const recordingClip = newClip(take, target.start);
          const tracks = current.tracks.map(item => item.id === target.track ? { ...item, clips: [...item.clips, recordingClip] } : item);
          commit({ ...current, assets: [...current.assets, take], tracks });
          setWorkspace("mix");
          selectClip(target.track, recordingClip.id);
        } else {
          commit({ ...current, assets: [...current.assets, take] });
          openWave(take.id);
        }
        setNotice(`已录制 ${formatTime(buffer.duration)}`);
      } else {
        stop();
        await desktop.startRecording();
        recordingTarget.current = mode === "mix" && armedTrack ? { track: armedTrack, start: position } : null;
        setElapsed(0);
        setRecording(true);
        setNotice("正在录音");
      }
    });
  }

  async function startPlayback(audition?: Clip, preview?: AudioBuffer) {
    const total = preview?.duration ?? duration;
    if (recording || !total || (!preview && mode === "wave" && !asset)) return;
    if (playing && !audition) {
      stop();
      return;
    }
    stop();
    const request = ++playRequest.current;
    try {
      const audioContext = context.current ??= new AudioContext();
      await audioContext.resume();
      if (request !== playRequest.current) return;
      const selected = preview ? null : audition ? { start: audition.start, end: audition.start + audition.length } : selection;
      const selectedEnd = selected ? Math.min(selected.end, total) : total;
      const selectedStart = selected ? Math.min(selected.start, selectedEnd) : 0;
      const useSelected = selected && selectedEnd > selectedStart;
      const range = useSelected ? { start: selectedStart, end: selectedEnd } : { start: 0, end: total };
      const firstStart = audition || position < range.start || position >= range.end ? range.start : position;
      const output = audioContext.createGain();
      const stereo = audioContext.createGain();
      stereo.channelCount = 2;
      stereo.channelCountMode = "explicit";
      const splitter = audioContext.createChannelSplitter(2);
      output.connect(audioContext.destination);
      output.connect(stereo).connect(splitter);
      const meters = [audioContext.createAnalyser(), audioContext.createAnalyser()];
      meters.forEach((meter, channel) => {
        meter.fftSize = 2048;
        splitter.connect(meter, channel);
      });
      const waveId = mode === "wave" ? asset?.id : undefined;
      const renderedSource = preview && newAsset("发布预览", preview);
      function startCycle(start: number) {
        let latest = projectRef.current;
        if (audition && track) latest = { ...latest, tracks: [{ ...track, clips: [audition], mute: false }] };
        const media = renderedSource || (waveId ? latest.assets.find(item => item.id === waveId) : undefined);
        const current = { start, end: range.end };
        const clock = audioContext.currentTime;
        const graph = scheduleAudio(audioContext, latest, media, current, output, clock, mode === "mix" && !preview);
        const running: Playback = { graph: {
          ...graph,
          stop: () => { graph.stop(); output.disconnect(); stereo.disconnect(); splitter.disconnect(); },
        }, frame: 0 };
        playback.current = running;
        setTrackMeters(graph.meters);
        const advance = () => {
          if (playback.current !== running) return;
          const now = start + audioContext.currentTime - clock;
          if (now >= range.end) {
            if (loopRef.current && !audition) {
              graph.stop();
              startCycle(range.start);
            } else {
              stop();
              setPosition(range.end);
            }
            return;
          }
          setPosition(now);
          running.frame = requestAnimationFrame(advance);
        };
        running.frame = requestAnimationFrame(advance);
      }
      try {
        startCycle(firstStart);
      } catch (problem) {
        output.disconnect();
        stereo.disconnect();
        splitter.disconnect();
        throw problem;
      }
      setAnalysers(meters);
      setPlaying(true);
      setError("");
    } catch (problem) {
      stop();
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  }

  function zoomBy(multiplier: number) {
    const next = Math.max(1, Math.min(64, zoom * multiplier));
    const anchor = position >= view.start && position <= view.end ? position : (view.start + view.end) / 2;
    const relative = (anchor - view.start) / viewDuration;
    setOrigin(Math.max(0, Math.min(extent - extent / next, anchor - relative * extent / next)));
    setZoom(next);
  }

  function edit(action: Edit) {
    if (!asset || !selection || mode !== "wave") return;
    try {
      stop();
      const next = editAsset(asset, selection, action);
      commit(replaceAsset(projectRef.current, next));
      if (action === "cut" || action === "trim") {
        setSelection(null);
        setPosition(action === "trim" ? 0 : Math.min(selection.start, next.buffer.duration));
      }
      setError("");
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  }

  function addMarker() {
    if (mode === "wave" && !asset) return;
    const current = projectRef.current;
    const marker: Marker = { id: newId(), time: position, name: `标记 ${markers.length + 1}` };
    if (mode === "wave" && asset) {
      commit({ ...current, assets: current.assets.map(media => media.id === asset.id ? { ...media, markers: [...media.markers, marker] } : media) });
    } else {
      commit({ ...current, markers: [...current.markers, marker] });
    }
  }

  function changeMarker(id: string, name: string | null) {
    const change = (items: Marker[]) => items.flatMap(marker => marker.id !== id ? [marker] : name === null ? [] : [{ ...marker, name }]);
    const current = projectRef.current;
    if (mode === "wave" && asset) {
      commit({ ...current, assets: current.assets.map(media => media.id === asset.id ? { ...media, markers: change(media.markers) } : media) });
    } else {
      commit({ ...current, markers: change(current.markers) });
    }
  }

  function addTrack() {
    const current = projectRef.current;
    const added = newTrack(current.tracks.length);
    commit({ ...current, tracks: [...current.tracks, added] });
    selectTrack(added.id);
  }

  function selectTrack(id: string) {
    if (track?.id !== id) setClipId(null);
    setTrackId(id);
  }

  function selectClip(id: string, selected: string) {
    setTrackId(id);
    setClipId(selected);
    setInspector("track");
  }

  function addClip(target: string, id: string, time: number) {
    const current = projectRef.current;
    const media = current.assets.find(item => item.id === id);
    if (!media) return;
    const newMedia = newClip(media, snap ? Math.round(time * 10) / 10 : time);
    const targetTrack = current.tracks.find(item => item.id === target);
    const destination = targetTrack ?? newTrack(current.tracks.length);
    const updated = { ...destination, clips: [...destination.clips, newMedia] };
    stop();
    commit({ ...current, tracks: targetTrack ? current.tracks.map(item => item.id === target ? updated : item) : [...current.tracks, updated] });
    if (mode === "wave") setWorkspace("mix");
    selectClip(destination.id, newMedia.id);
  }

  function changeTrack(id: string, patch: Partial<Track>) {
    const current = projectRef.current;
    const tracks = current.tracks.map(item => item.id === id ? { ...item, ...patch } : item);
    commit({ ...current, tracks });
    playback.current?.graph.setTracks(tracks);
  }

  function moveClip(from: string, to: string, media: Clip, start: number) {
    if (snap) start = Math.round(start * 10) / 10;
    if (from === to && media.start === start) return;
    stop();
    const current = projectRef.current;
    const tracks = current.tracks.map(item => {
      if (item.id === from && item.id === to) return { ...item, clips: item.clips.map(part => part.id === media.id ? { ...part, start } : part) };
      if (item.id === from) return { ...item, clips: item.clips.filter(part => part.id !== media.id) };
      if (item.id === to) return { ...item, clips: [...item.clips, { ...media, start }] };
      return item;
    });
    commit({ ...current, tracks });
    selectClip(to, media.id);
  }

  function changeClip(patch: Partial<Clip> | null) {
    if (!track || !clip) return;
    stop();
    const adjusted = patch && { ...clip, ...patch };
    if (adjusted) {
      adjusted.fadeIn = Math.min(adjusted.fadeIn, adjusted.length);
      adjusted.fadeOut = Math.min(adjusted.fadeOut, adjusted.length);
    }
    changeTrack(track.id, { clips: track.clips.flatMap(item => item.id !== clip.id ? [item] : adjusted ? [adjusted] : []) });
    if (!patch) setClipId(null);
  }

  function crossfade() {
    if (!track || !clip) return;
    const end = clip.start + clip.length;
    const adjacent = track.clips.filter(item => {
      const itemEnd = item.start + item.length;
      return item.id !== clip.id && (
        (item.start < clip.start && itemEnd > clip.start && itemEnd < end) ||
        (item.start > clip.start && item.start < end && itemEnd > end)
      );
    });
    if (!adjacent.length) {
      setError("将同一轨道中前段的结尾与后段的开头重叠，再设置交叉淡化。");
      return;
    }
    const length = (item: Clip) => Math.min(end, item.start + item.length) - Math.max(clip.start, item.start);
    const match = adjacent.sort((a, b) => length(b) - length(a))[0];
    const overlap = length(match);
    const first = clip.start <= match.start ? clip : match;
    const second = first === clip ? match : clip;
    stop();
    changeTrack(track.id, { clips: track.clips.map(item => item.id === first.id ? { ...item, fadeOut: overlap } :
      item.id === second.id ? { ...item, fadeIn: overlap } : item) });
    setError("");
    setNotice(`已设置 ${overlap.toFixed(2)} 秒交叉淡化`);
  }

  function changeEffects(settings: EffectSettings) {
    const current = projectRef.current;
    if (mode === "wave" && asset) {
      commit({ ...current, assets: current.assets.map(item => item.id === asset.id ? { ...item, settings } : item) });
    } else {
      commit({ ...current, settings });
    }
    playback.current?.graph.setEffects(settings);
  }

  function replaceEffectAudio(buffer: AudioBuffer) {
    stop();
    const current = projectRef.current;
    if (mode === "wave" && asset) {
      commit(replaceAsset(current, { ...asset, buffer }));
    } else {
      const mixed = newAsset(`${current.name} · 处理后.wav`, buffer);
      commit({ ...current, assets: [...current.assets, mixed] });
      openWave(mixed.id);
    }
  }

  async function renderForEffects() {
    const target = mode === "wave" ? asset : undefined;
    if (duration <= 0) throw new Error("当前没有可测量的音频");
    return renderAudio(project, target, { start: 0, end: duration });
  }

  function newDocument() {
    if (recording || pending || !confirmDiscard()) return;
    installProject(newProject(), null);
    setNotice("");
  }

  function copySelection(cut = false) {
    if (mode === "wave" && asset && selection) {
      setClipboard({ kind: "wave", buffer: sliceAudio(asset.buffer, selection) });
      if (cut) edit("cut");
      else setNotice("已复制音频选区");
    } else if (mode === "mix" && clip && clipAsset) {
      setClipboard({ kind: "clip", clip, media: clipAsset });
      if (cut) changeClip(null);
      else setNotice("已复制剪辑");
    }
  }

  function pasteSelection() {
    if (!clipboard || publishing) return;
    if (mode === "mix" && clipboard.kind === "clip") {
      const current = projectRef.current;
      const target = track ?? newTrack(current.tracks.length);
      const source = current.assets.find(media => media.id === clipboard.media.id && media.buffer === clipboard.media.buffer);
      const media = source ?? { ...clipboard.media, id: newId() };
      const copy = { ...clipboard.clip, id: newId(), asset: media.id, start: position };
      const tracks = current.tracks.some(item => item.id === target.id)
        ? current.tracks.map(item => item.id === target.id ? { ...item, clips: [...item.clips, copy] } : item)
        : [...current.tracks, { ...target, clips: [copy] }];
      stop();
      commit({ ...current, tracks, assets: source ? current.assets : [...current.assets, media] });
      selectClip(target.id, copy.id);
      setNotice("已粘贴剪辑");
    } else if (mode === "wave" && asset && clipboard.kind === "wave") {
      void perform(async () => {
        const range = selection ?? { start: position, end: position };
        const next = await insertAudio(asset, clipboard.buffer, range);
        const current = projectRef.current;
        if (!current.assets.includes(asset)) throw new Error("音频已改动，请重新粘贴");
        stop();
        commit(replaceAsset(current, next));
        setSelection(null);
        setPosition(Math.min(next.buffer.duration, range.start + clipboard.buffer.duration));
        setNotice("已粘贴音频");
      });
    }
  }

  useEffect(() => {
    const shortcuts = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      const command = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (command && key === "s") { event.preventDefault(); saveProject(event.shiftKey); }
      else if (command && key === "z") { event.preventDefault(); undo(event.shiftKey); }
      else if (command && key === "o" && !recording) { event.preventDefault(); event.shiftKey ? importAudio() : openProject(); }
      else if (command && key === "e" && canPublish) { event.preventDefault(); showWorkspace("publish"); }
      else if (command && key === "c" && !publishing) { event.preventDefault(); copySelection(); }
      else if (command && key === "x" && !publishing) { event.preventDefault(); copySelection(true); }
      else if (command && key === "v" && !publishing) { event.preventDefault(); pasteSelection(); }
      else if (!publishing && event.code === "Space" && !(target instanceof HTMLButtonElement)) { event.preventDefault(); void startPlayback(); }
      else if (!publishing && key === "m" && !command) addMarker();
      else if (!publishing && (key === "delete" || key === "backspace")) { event.preventDefault(); mode === "wave" ? edit("cut") : changeClip(null); }
      else if (key === "escape") { setSelection(null); setError(""); }
    };
    window.addEventListener("keydown", shortcuts);
    return () => window.removeEventListener("keydown", shortcuts);
  });

  const settings = mode === "wave" && asset ? asset.settings : project.settings;
  const effectAudio = mode === "wave" ? asset?.buffer ?? null : null;
  const undoAvailable = history.current.undo.length > 0;
  const redoAvailable = history.current.redo.length > 0;
  const isWave = mode === "wave";
  const canCopy = !publishing && (isWave ? !!selection : !!clip);
  const canPaste = !publishing && (isWave ? clipboard?.kind === "wave" && !!asset : clipboard?.kind === "clip");
  const displayedAssets = project.assets.filter(media => media.name.toLocaleLowerCase().includes(assetSearch.trim().toLocaleLowerCase()));
  const primaryFormat = isWave && asset ? `${asset.buffer.sampleRate.toLocaleString("zh-CN")} Hz · ${asset.buffer.numberOfChannels === 1 ? "单声道" : `${asset.buffer.numberOfChannels} 声道`}` : "48,000 Hz · 立体声";
  const chip = navigator.platform.includes("Mac") ? "⌘" : "Ctrl+";
  const menus = [
    { label: "文件", entries: [
      { label: "新建工程", disabled: recording || pending, action: newDocument },
      { label: "打开工程", shortcut: `${chip}O`, disabled: recording || pending, action: openProject },
      { label: "保存工程", shortcut: `${chip}S`, disabled: pending, action: () => saveProject() },
      { label: "工程另存为", disabled: pending, action: () => saveProject(true) },
      { label: "导出音频", shortcut: `${chip}E`, disabled: !canPublish, action: () => showWorkspace("publish") },
    ] },
    { label: "编辑", entries: [
      { label: "撤销", shortcut: `${chip}Z`, disabled: !undoAvailable, action: () => undo() },
      { label: "重做", disabled: !redoAvailable, action: () => undo(true) },
      { label: "剪切", shortcut: `${chip}X`, disabled: !canCopy, action: () => copySelection(true) },
      { label: "复制", shortcut: `${chip}C`, disabled: !canCopy, action: () => copySelection() },
      { label: "粘贴", shortcut: `${chip}V`, disabled: !canPaste, action: pasteSelection },
    ] },
    { label: "素材", entries: [
      { label: "导入素材", disabled: pending, action: importAudio },
      { label: "打开素材波形", disabled: !asset, action: () => asset && openWave(asset.id) },
      { label: "将素材放入编排", disabled: !asset || publishing, action: () => asset && addClip(track?.id ?? "", asset.id, position) },
      { label: "添加标记", shortcut: "M", disabled: publishing, action: addMarker },
    ] },
    { label: "效果", entries: [
      { label: isWave ? "显示素材效果" : "显示主输出效果", action: () => { showWorkspace(mode); setInspector("effects"); } },
      { label: "交叉淡化", disabled: publishing || isWave || !clip, action: crossfade },
    ] },
    { label: "窗口", entries: [
      { label: "波形", action: () => showWorkspace("wave") },
      { label: "编排", action: () => showWorkspace("mix") },
      { label: "混音出版", disabled: !canPublish, action: () => showWorkspace("publish") },
    ] },
    { label: "帮助", entries: [
      { label: "快捷键", action: () => setNotice("空格：播放 · M：标记 · 删除键：移除剪辑或选区") },
    ] },
  ];

  const transport = ({ time = duration, buffer }: { time?: number; buffer?: AudioBuffer | null } = {}) => {
    const preview = buffer !== undefined;
    const available = preview ? !!buffer : !!time;
    return <div className="transport-controls">
      <ToolButton label="跳到开头" disabled={recording} onClick={() => { if (preview) { stop(); setPosition(0); } else seek(0); }}><SkipBack size={15} /></ToolButton>
      <ToolButton label={playing ? "暂停" : "播放"} disabled={!available || recording}
        onClick={() => void startPlayback(undefined, buffer ?? undefined)} className="play-button">
        {playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
      </ToolButton>
      <ToolButton label="停止" disabled={recording} onClick={() => { stop(); setPosition(preview ? 0 : selection?.start ?? 0); }}><Square size={13} /></ToolButton>
      <ToolButton label={recording ? "停止录音" : "录音"} active={recording} disabled={pending || preview} onClick={record} className="record-button">
        {recording ? <Mic size={15} /> : <Circle size={10} fill="currentColor" />}
      </ToolButton>
      <ToolButton label="选区循环" active={loop} onClick={changeLoop}><Repeat2 size={16} /></ToolButton>
    </div>;
  };

  return <div className={`app-shell${publishing ? " publishing-shell" : ""}`}>
    <WorkspaceHeader workspace={publishing ? "publish" : mode} name={`${project.name}.yue`} dirty={dirty}
      canPublish={canPublish} menus={menus} onWorkspace={showWorkspace} onCloseProject={newDocument} />
    {publishing ? <Publish key={savedPath ?? project.name} project={project} asset={asset} selection={selection} selectionIsAsset={isWave}
      position={position} playing={playing} busy={pending} lastPath={lastExportPath} onStatus={setPublishSize} onFormatStatus={setPublishFormat}
      onSeek={time => { stop(); setPosition(time); }} onStop={() => { stop(); setPosition(0); }} onBack={() => showWorkspace(mode)}
      onExport={exportAudio} transport={({ duration: time, buffer }) => transport({ time, buffer })} /> :
      <main className={`workspace workspace-${mode}`}>
        <nav className="tool-rail" aria-label="编辑工具">
          <ToolButton label="选择波形" active={isWave} onClick={() => showWorkspace("wave")}><MousePointer2 size={17} /></ToolButton>
          <ToolButton label={isWave ? "剪切当前选区" : "交叉淡化剪辑"} disabled={isWave ? !selection : !clip}
            onClick={() => isWave ? copySelection(true) : crossfade()}><Scissors size={17} /></ToolButton>
          <ToolButton label="轨道编排" active={!isWave} onClick={() => showWorkspace("mix")}><AudioLines size={18} /></ToolButton>
          <ToolButton label={recording ? "停止录音" : "录音"} active={recording} onClick={record}><Mic size={17} /></ToolButton>
          <ToolButton label="放大波形" disabled={zoom >= 64} onClick={() => zoomBy(2)}><Search size={17} /></ToolButton>
          <ToolButton label="循环选区" active={loop} onClick={changeLoop}><Repeat2 size={17} /></ToolButton>
          <ToolButton label="效果链" active={inspector === "effects"} onClick={() => setInspector(inspector === "effects" && !isWave ? "track" : "effects")}><SlidersHorizontal size={17} /></ToolButton>
        </nav>
        <aside className="library" aria-label="音频素材与标记">
          <section className="library-media">
            <PanelTitle detail={`${project.assets.length} 项`}>素材</PanelTitle>
            <label className="asset-search"><Search size={13} /><input type="search" aria-label="搜索素材" placeholder="搜索素材" value={assetSearch} onChange={event => setAssetSearch(event.currentTarget.value)} /></label>
            <div className="media-list">
              {displayedAssets.map(media => <button key={media.id} type="button"
                className={`media-item${asset?.id === media.id ? " media-current" : ""}`} draggable
                onDragStart={event => { event.dataTransfer.setData("application/x-yue-asset", media.id); event.dataTransfer.effectAllowed = "copy"; }}
                onClick={() => isWave ? openWave(media.id) : setAssetId(media.id)}
                onDoubleClick={() => openWave(media.id)} title={`${media.name} · 双击打开波形`}>
                <span className={`media-icon media-${project.assets.indexOf(media) % 4}`}><AudioLines size={16} /></span>
                <span className="media-info"><strong>{media.name}</strong><small>{formatTime(media.buffer.duration)}</small></span>
              </button>)}
              {!displayedAssets.length && <p className="muted-copy">{assetSearch ? "没有匹配的素材" : "导入音频，或录制一段声音。"}</p>}
            </div>
            <button className="subtle-button library-add" type="button" disabled={pending} onClick={importAudio}><Plus size={14} />导入素材</button>
            <button className="subtle-button library-place" type="button" disabled={!asset || pending}
              onClick={() => asset && addClip(track?.id ?? "", asset.id, position)}>放入多轨</button>
          </section>
          <section className="library-markers">
            <PanelTitle detail={`${markers.length} 项`}>标记</PanelTitle>
            <div className="marker-list">
              {markers.slice().sort((a, b) => a.time - b.time).map(marker => <div className="marker-row" key={marker.id}>
                <button className="marker-time" type="button" title="跳转到标记" onClick={() => seek(marker.time)}><i />{formatTime(marker.time)}</button>
                <input aria-label="标记名称" value={marker.name} title={marker.name} onChange={event => changeMarker(marker.id, event.target.value)} />
                <button type="button" title="删除标记" aria-label={`删除 ${marker.name}`} onClick={() => changeMarker(marker.id, null)}><X size={12} /></button>
              </div>)}
              {!markers.length && <p className="muted-copy">暂无标记</p>}
            </div>
            <button className="subtle-button library-add" type="button" onClick={addMarker}><Plus size={14} />添加标记</button>
          </section>
        </aside>
        <section className="editor" aria-label={isWave ? "波形编辑器" : "多轨编排编辑器"}>
          <PanelTitle detail={isWave ? (asset?.buffer.numberOfChannels === 1 ? "单声道" : "波形") : "自由编辑"} active>
            {isWave ? asset?.name ?? "波形编辑" : `${project.name} · 多轨序列`}
          </PanelTitle>
          <div className="editor-tool-strip">
            {isWave ? <>
              <button className="subtle-button" type="button" disabled={!selection} onClick={() => copySelection(true)}>剪切</button>
              <button className="subtle-button" type="button" disabled={!selection} onClick={() => edit("trim")}>保留选区</button>
              <button className="subtle-button" type="button" disabled={!selection} onClick={() => edit("fadeIn")}>淡入</button>
              <button className="subtle-button" type="button" disabled={!selection} onClick={() => edit("fadeOut")}>淡出</button>
              <button className="subtle-button" type="button" disabled={!selection} onClick={() => edit("silence")}>静音</button>
            </> : <>
              <button className="subtle-button" type="button" onClick={addTrack}><Plus size={12} />添加轨道</button>
              <button className="subtle-button" type="button" disabled={!clip} onClick={crossfade}>交叉淡化</button>
              <button className="subtle-button" type="button" disabled={!clip} onClick={() => { if (clip) { setSelection({ start: clip.start, end: clip.start + clip.length }); seek(clip.start); } }}>选择片段</button>
            </>}
            <div className="edit-controls">
              <ToolButton label="撤销" disabled={!undoAvailable} onClick={() => undo()}><Undo2 size={14} /></ToolButton>
              <ToolButton label="重做" disabled={!redoAvailable} onClick={() => undo(true)}><Redo2 size={14} /></ToolButton>
              <span className="button-divider" />
              <ToolButton label="缩小时间线" disabled={zoom <= 1} onClick={() => zoomBy(0.5)}><Minus size={14} /></ToolButton>
              {isWave && <ToolButton label="缩放到选区" disabled={!selection || selection.end <= selection.start}
                onClick={() => {
                  if (!selection) return;
                  const next = Math.max(1, Math.min(64, extent / (selection.end - selection.start)));
                  setZoom(next);
                  setOrigin(Math.max(0, (selection.start + selection.end - extent / next) / 2));
                }}><Search size={14} /></ToolButton>}
              <ToolButton label="显示完整时间线" onClick={() => { setZoom(1); setOrigin(0); }}><Crosshair size={14} /></ToolButton>
              <ToolButton label="放大时间线" disabled={zoom >= 64} onClick={() => zoomBy(2)}><Plus size={14} /></ToolButton>
            </div>
            <button className="subtle-button option-toggle" type="button" aria-pressed={isWave ? loop : snap}
              onClick={() => isWave ? changeLoop() : setSnap(!snap)}>{isWave ? "循环选区" : "吸附"}</button>
          </div>
          <Timeline mode={mode} asset={asset} assets={project.assets} tracks={project.tracks} trackId={track?.id ?? null}
            clipId={clipId} view={view} position={position} selection={selection} markers={markers} armedTrackId={armedTrack}
            onScrub={scrub} onSelection={setSelection} onTrack={selectTrack} onClip={selectClip} onTrackRecord={id => { if (!recording) setArmedTrack(armedTrack === id ? null : id); }}
            onMove={moveClip} onDropAsset={addClip} onOpenClip={openWave} onTrackChange={changeTrack} onAddTrack={addTrack} />
          {isWave && !asset && <div className="empty-wave"><AudioLines size={32} /><button className="subtle-button" type="button" onClick={importAudio}>导入音频</button></div>}
          {!isWave && <button className="automation-lane" type="button" onClick={() => setInspector("effects")}>
            <span className="panel-title"><span>主输出音量包络</span><small>{project.settings.envelope.length} 个关键点</small></span>
            <EnvelopePlot className="automation-plot" points={project.settings.envelope} duration={duration} position={position} />
          </button>}
          <div className="editor-foot">
            {isWave ? <>
              <span>开始 <output>{formatTime(selection?.start ?? position)}</output></span>
              <span>结束 <output>{formatTime(selection?.end ?? position)}</output></span>
              <span>长度 <output>{formatTime(selection ? selection.end - selection.start : 0)}</output></span>
            </> : <span>{clip ? `选中 1 个片段 · ${formatTime(clip.length)}` : `序列时长 ${formatTime(duration)}`}</span>}
            <span>缩放 {Number(zoom.toFixed(2))}×</span>
          </div>
          {isWave && asset && <div className="wave-overview">
            <Waveform buffer={asset.buffer} start={0} duration={asset.buffer.duration} gain={1.28} />
            <div className="overview-view" style={{ left: `${100 * view.start / extent}%`, width: `${100 * (view.end - view.start) / extent}%` }} />
            <input type="range" aria-label="滚动时间线" min={0} max={Math.max(0, extent - viewDuration)} step={extent / 1000}
              value={view.start} disabled={zoom <= 1} onChange={event => setOrigin(Number(event.target.value))} />
          </div>}
          {!isWave && zoom > 1 && <input className="mix-scroll" type="range" aria-label="滚动时间线" min={0} max={Math.max(0, extent - viewDuration)}
            step={extent / 1000} value={view.start} onChange={event => setOrigin(Number(event.target.value))} />}
        </section>
        <aside className="inspector" aria-label={isWave ? "音频效果与响度" : "多轨混音器"}>
          {inspector === "track" && !isWave ? <>
            <section className="clip-inspector">
              <PanelTitle active detail={track ? `A${project.tracks.indexOf(track) + 1}` : undefined}>选中片段</PanelTitle>
              <div className="clip-inspector-content">
                <TrackInspector track={track} clip={clip} asset={clipAsset} onTrack={patch => track && changeTrack(track.id, patch)}
                  onClip={changeClip} onCrossfade={crossfade} onRemove={() => changeClip(null)} onAudition={() => clip && void startPlayback(clip)} />
              </div>
            </section>
            <Mixer tracks={project.tracks} activeId={track?.id} meters={trackMeters} masterMeter={analysers[0]}
              masterDb={project.settings.outputDb} onTrack={changeTrack} onSelect={selectTrack}
              onMaster={outputDb => changeEffects({ ...projectRef.current.settings, outputDb })} />
          </> : <>
            <div className="effects-heading"><PanelTitle active detail={isWave ? "音频文件" : "主输出"}>效果链</PanelTitle>
              {!isWave && <ToolButton label="返回混音器" onClick={() => setInspector("track")}><ChevronRight size={15} /></ToolButton>}
            </div>
            <div className="inspector-body">
              <EffectsPanel settings={settings} onChange={changeEffects} audio={effectAudio} onReplaceAudio={replaceEffectAudio}
                channelAnalysers={analysers} analysisRevision={project} duration={duration} position={position} selection={selection}
                onRenderAudio={duration ? renderForEffects : undefined}
                batch={{
                  chooseInputs: async () => {
                    const paths = await desktop.chooseAudio();
                    return Array.isArray(paths) ? paths : paths ? [paths] : [];
                  },
                  chooseOutputDirectory: async () => {
                    const path = await desktop.chooseOutputDirectory();
                    return typeof path === "string" ? path : path?.[0] ?? null;
                  },
                  openAudio: desktop.readAudio,
                  writeAudio: desktop.writeAudio,
                }} />
            </div>
          </>}
        </aside>
      </main>}
    {!publishing && <footer className="transport">
      <div className="readout"><output>{formatTime(recording ? elapsed : position)}</output><small>{recording ? "录音时间" : "播放头"}</small></div>
      {transport()}
      <div className="transport-output"><span>主输出</span><TransportMeter analysers={analysers} /></div>
    </footer>}
    <div className="statusbar">
      <span>{publishing ? publishFormat : `${primaryFormat} · 32-bit 浮点`}</span>
      <span className={recording ? "status-recording" : ""} role="status">
        {pending ? "处理中" : recording ? "录音中" : notice || (publishing ? publishSize : dirty ? "未保存" : savedPath ? "已保存" : project.name === "河岸夜谈 EP.08" ? "示例工程 · 合成音频" : "就绪")}
      </span>
    </div>
    {error && <div className="error-toast" role="alert"><span>{error}</span><ToolButton label="关闭提示" onClick={() => setError("")}><X size={17} /></ToolButton></div>}
  </div>;
}
