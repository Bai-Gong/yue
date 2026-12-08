import { ArrowLeft, AudioLines, Check, ChevronDown, Download } from "lucide-react";
import { useEffect, useMemo, useState, type PointerEvent, type ReactNode } from "react";
import { formatTime, renderAudio, sessionDuration, type Asset, type Project, type Range } from "./audio";
import { type AudioFormat } from "./desktop";
import { runAudioWorker } from "./effects/runWorker";
import { type AudioMeasurements } from "./effects/audioEffects";
import { Waveform } from "./Timeline";
import { PanelTitle } from "./WorkspaceControls";

type Scope = "project" | "asset" | "selection";
const publishColors = ["#7EC5AF", "#74A9C6"];

const formats: Record<AudioFormat, string> = {
  wav: "Waveform Audio · WAV",
  flac: "无损压缩 · FLAC",
  mp3: "MPEG Layer III · MP3",
  m4a: "MPEG-4 音频 · M4A",
  aac: "高级音频编码 · AAC",
};

const presets: { name: string; description: string; format: AudioFormat }[] = [
  { name: "播客成品", description: "MP3 · 立体声 · 192 kbps", format: "mp3" },
  { name: "无损归档", description: "FLAC · 24-bit", format: "flac" },
  { name: "视频交接", description: "WAV · 48 kHz", format: "wav" },
  { name: "平台上传", description: "M4A · AAC-LC", format: "m4a" },
];

function bitrateOptions(format: AudioFormat) {
  if (format === "mp3") return [128, 160, 192, 256, 320];
  if (format === "m4a" || format === "aac") return [96, 128, 160, 192, 256];
  return [];
}

const defaultBitrate = (format: AudioFormat, channels: number) => channels === 2 ? 192 : format === "mp3" ? 128 : 96;

interface PublishProps {
  project: Project;
  asset?: Asset;
  selection: Range | null;
  selectionIsAsset: boolean;
  position: number;
  busy: boolean;
  playing: boolean;
  lastPath: string | null;
  transport: ({ duration, buffer }: { duration: number; buffer: AudioBuffer | null }) => ReactNode;
  onSeek: (position: number) => void;
  onStop: () => void;
  onBack: () => void;
  onExport: (name: string, format: AudioFormat, buffer: AudioBuffer, bitrateKbps?: number) => void;
  onStatus: (status: string) => void;
  onFormatStatus: (format: string) => void;
}

function SelectField({ label, children, value, onChange }: { label: string; children: ReactNode; value: string | number; onChange: (value: string) => void }) {
  return <label className="publish-field">{label}<span><select aria-label={label} value={value} onChange={event => onChange(event.currentTarget.value)}>{children}</select><ChevronDown size={13} /></span></label>;
}

function formatMeasure(value: number | undefined, unit: string) {
  if (value === undefined) return "—";
  return `${Number.isFinite(value) ? value.toFixed(1).replace("-", "−") : "−∞"} ${unit}`;
}

export function Publish({
  project, asset, selection, selectionIsAsset, position, busy, playing, lastPath, transport,
  onSeek, onStop, onBack, onExport, onStatus, onFormatStatus,
}: PublishProps) {
  const length = sessionDuration(project.tracks);
  const [scope, setScope] = useState<Scope>(() => length ? "project" : "asset");
  const [format, setFormat] = useState<AudioFormat>("mp3");
  const [sampleRate, setSampleRate] = useState(48_000);
  const [channels, setChannels] = useState(2);
  const [bitrate, setBitrate] = useState(192);
  const [fileStem, setFileStem] = useState<string | null>(null);
  const [rendered, setRendered] = useState<{ revision: object; buffer: AudioBuffer; measurement?: AudioMeasurements } | null>(null);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState("");
  const selectedAsset = scope === "asset" || (scope === "selection" && selectionIsAsset) ? asset : undefined;
  const sourceName = selectedAsset?.name.replace(/\.[^.]+$/, "") ?? project.name;
  const sourceLength = selectedAsset?.buffer.duration ?? length;
  const rangeStart = scope === "selection" && selection ? Math.min(sourceLength, selection.start) : 0;
  const rangeEnd = scope === "selection" && selection ? Math.min(sourceLength, selection.end) : sourceLength;
  const duration = Math.max(0, rangeEnd - rangeStart);
  const formatsName = format.toUpperCase();
  const rangeLabel = scope === "project" ? "整个工程" : scope === "asset" ? "当前素材" : "当前选区";
  const outputName = fileStem ?? `${sourceName}.${format}`;
  const bitrates = bitrateOptions(format);
  const channelLabel = channels === 1 ? "单声道" : "立体声";
  const revision = useMemo(() => ({ project, selectedAsset, rangeStart, rangeEnd, sampleRate, channels }),
    [project, selectedAsset, rangeStart, rangeEnd, sampleRate, channels]);
  const latest = rendered?.revision === revision ? rendered : null;
  const preview = latest?.buffer ?? null;
  const measurement = latest?.measurement;

  useEffect(() => {
    setRendered(null);
    setProblem("");
    const { project, selectedAsset, rangeStart, rangeEnd, sampleRate, channels } = revision;
    if (rangeEnd <= rangeStart) {
      setChecking(false);
      return;
    }
    const abort = new AbortController();
    setChecking(true);
    void renderAudio(project, selectedAsset, { start: rangeStart, end: rangeEnd }, { sampleRate, channels })
      .then(async buffer => {
        if (abort.signal.aborted) return;
        setRendered({ revision, buffer });
        const metrics = await runAudioWorker(buffer, { type: "measure" }, abort.signal);
        if (!abort.signal.aborted) setRendered({ revision, buffer, measurement: metrics });
      }).catch(error => {
        if (!abort.signal.aborted) setProblem(error instanceof Error ? error.message : String(error));
      }).finally(() => {
        if (!abort.signal.aborted) setChecking(false);
      });
    return () => { abort.abort(); };
  }, [revision]);

  useEffect(() => {
    const size = bitrates.length ? duration * bitrate * 125 : format === "wav" ? duration * sampleRate * channels * 3 + 68 : 0;
    onStatus(size ? `输出预计 ${size < 1_000_000 ? `${Math.round(size / 1000)} KB` : `${(size / 1_000_000).toFixed(1)} MB`}` : "");
    onFormatStatus(`${sampleRate / 1000} kHz · ${channelLabel} · ${formatsName}`);
  }, [duration, bitrate, format, sampleRate, channels, channelLabel, formatsName, bitrates.length, onStatus, onFormatStatus]);

  function configure(nextFormat: AudioFormat, nextChannels = channels, nextRate = sampleRate) {
    onStop();
    setFormat(nextFormat);
    setChannels(nextChannels);
    setSampleRate(nextRate);
    setBitrate(defaultBitrate(nextFormat, nextChannels));
    setFileStem(null);
  }

  const previewDuration = preview?.duration ?? duration;
  const ruler = Array.from({ length: 10 }, (_, index) => index * previewDuration / 10);
  function seekOnWave(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    onSeek(Math.max(0, Math.min(previewDuration, (event.clientX - bounds.left) / bounds.width * previewDuration)));
  }

  return <main className="publish-workspace" aria-label="混音出版">
    <aside className="publish-presets">
      <PanelTitle detail="本地导出">发布设置</PanelTitle>
      {presets.map(preset => <button type="button" key={preset.name} aria-pressed={format === preset.format}
        onClick={() => configure(preset.format, 2, 48_000)}>
        <AudioLines size={16} /><span><strong>{preset.name}</strong><small>{preset.description}</small></span>
      </button>)}
    </aside>
    <section className="publish-center">
      <div className="publish-preview">
        <PanelTitle detail={`${rangeLabel} · ${formatTime(duration)}`} active>发布预览</PanelTitle>
        <div className="publish-preview-body">
          <div className="publish-heading"><h1>{sourceName}</h1><p>{rangeLabel}预览 · {channelLabel}混缩</p></div>
          <div className={`publish-wave${playing ? " is-playing" : ""}`} onPointerDown={seekOnWave}>
            <div className="publish-grid" aria-hidden="true">{ruler.map((time, index) => <i key={index} style={{ left: `${index * 10}%` }}><span>{formatTime(time, false)}</span></i>)}</div>
            {preview && <Waveform buffer={preview} start={0} duration={previewDuration} separateChannels colorChannels={publishColors} />}
            {previewDuration > 0 && <div className="publish-head" style={{ left: `${Math.min(100, position / previewDuration * 100)}%` }} />}
            {!preview && <div className="publish-empty">{problem || (checking ? "正在生成发布预览…" : "当前范围没有音频")}</div>}
          </div>
          <div className="publish-playbar">
            <output>{formatTime(position)}</output>
            {transport({ duration: previewDuration, buffer: preview })}
            <span>剩余 {formatTime(Math.max(0, previewDuration - position))}</span>
          </div>
        </div>
      </div>
      <section className="publish-check">
        <PanelTitle detail={problem ? "检查失败" : checking ? "正在分析" : measurement ? "分析完成" : undefined}>发布检查</PanelTitle>
        <div className="publish-check-items">
          <div><Check size={14} /><span>综合响度<strong>{formatMeasure(measurement?.integratedLufs, "LUFS-I")}</strong></span></div>
          <div><Check size={14} /><span>真峰值<strong className={measurement && measurement.truePeakDbtp >= 0 ? "clipping" : ""}>{formatMeasure(measurement?.truePeakDbtp, "dBTP")}</strong></span></div>
          <div><Check size={14} /><span>输出布局<strong>{channelLabel} · {sampleRate / 1000} kHz</strong></span></div>
        </div>
        {problem && <div className="publish-error" role="alert">{problem}</div>}
      </section>
    </section>
    <aside className="publish-encoding">
      <PanelTitle detail={formatsName}>编码参数</PanelTitle>
      <div className="publish-form">
        <label className="publish-field">文件名<input value={outputName} onChange={event => setFileStem(event.currentTarget.value)} /></label>
        <SelectField label="导出范围" value={scope} onChange={value => { onStop(); setScope(value as Scope); setFileStem(null); }}>
          <option value="project" disabled={length <= 0}>整个工程</option>
          <option value="asset" disabled={!asset}>当前素材</option>
          <option value="selection" disabled={!selection}>当前选区</option>
        </SelectField>
        <SelectField label="格式" value={format} onChange={value => configure(value as AudioFormat)}>
          {(Object.entries(formats) as [AudioFormat, string][]).map(([extension, label]) => <option key={extension} value={extension}>{label}</option>)}
        </SelectField>
        <SelectField label="采样率" value={sampleRate} onChange={value => { onStop(); setSampleRate(Number(value)); }}>
          {[32_000, 44_100, 48_000].map(rate => <option key={rate} value={rate}>{rate.toLocaleString("zh-CN")} Hz</option>)}
        </SelectField>
        <SelectField label="声道" value={channels} onChange={value => configure(format, Number(value))}>
          <option value={1}>单声道</option><option value={2}>立体声</option>
        </SelectField>
        {!!bitrates.length && <SelectField label="音频码率" value={bitrate} onChange={value => setBitrate(Number(value))}>
          {bitrates.map(rate => <option key={rate} value={rate}>{rate} kbps</option>)}
        </SelectField>}
        <div className="publish-field">输出目录<output title={lastPath ?? "导出时选择"}>{lastPath || "导出时选择"}</output></div>
        <p className="publish-hint">导出后仍可编辑源工程</p>
      </div>
      <div className="publish-actions">
        <button type="button" className="subtle-button" onClick={onBack}><ArrowLeft size={14} />返回编辑</button>
        <button type="button" className="primary-button" disabled={!preview || !outputName.trim() || busy} onClick={() => {
          if (preview) onExport(outputName.trim(), format, preview, bitrates.length ? bitrate : undefined);
        }}><Download size={15} />导出 {formatsName}</button>
      </div>
    </aside>
  </main>;
}
