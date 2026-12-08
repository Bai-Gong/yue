import { Music2, Plus } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { formatTime, type Asset, type Clip, type Marker, type Range, type Track } from "./audio";

interface WaveformProps {
  buffer: AudioBuffer;
  start: number;
  duration: number;
  separateChannels?: boolean;
  className?: string;
  colorChannels?: readonly string[];
  gain?: number;
}

export function Waveform({ buffer, start, duration, separateChannels, className, colorChannels, gain = 1 }: WaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const paint = () => {
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height) return;
      const scale = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.scale(scale, scale);
      const displayedChannels = separateChannels ? Math.min(buffer.numberOfChannels, 2) : 1;
      const channelHeight = height / displayedChannels;
      const frameStart = Math.floor(start * buffer.sampleRate);
      const framesPerPixel = duration * buffer.sampleRate / width;
      const color = getComputedStyle(canvas).color;
      for (let channel = 0; channel < displayedChannels; channel++) {
        const waveform = buffer.getChannelData(channel);
        const secondary = !separateChannels && buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : waveform;
        const baseline = (channel + 0.5) * channelHeight;
        ctx.fillStyle = colorChannels?.[channel] ?? color;
        ctx.globalAlpha = 0.24;
        ctx.fillRect(0, baseline, width, 1);
        ctx.globalAlpha = 0.9;
        for (let x = 0; x < width; x++) {
          const first = frameStart + Math.floor(x * framesPerPixel);
          if (first >= waveform.length) break;
          if (first < 0) continue;
          const last = Math.min(waveform.length, Math.max(first + 1, frameStart + Math.floor((x + 1) * framesPerPixel)));
          const step = Math.max(1, Math.floor((last - first) / 80));
          let minimum = 0;
          let maximum = 0;
          for (let i = first; i < last; i += step) {
            minimum = Math.min(minimum, waveform[i], secondary[i]);
            maximum = Math.max(maximum, waveform[i], secondary[i]);
          }
          const amplitude = channelHeight * (separateChannels ? 0.47 : 0.8) * gain;
          const top = Math.max(channel * channelHeight, baseline - maximum * amplitude);
          const bottom = Math.min((channel + 1) * channelHeight, baseline - minimum * amplitude);
          ctx.fillRect(x, top, 1.05, Math.max(0.6, bottom - top));
        }
      }
    };
    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    paint();
    return () => observer.disconnect();
  }, [buffer, start, duration, separateChannels, colorChannels, gain]);
  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}

interface CommonProps {
  view: Range;
  position: number;
  selection: Range | null;
  markers: Marker[];
  onScrub: (time: number) => void;
  onSelection: (range: Range | null) => void;
}

interface TimelineProps extends CommonProps {
  mode: "wave" | "mix";
  asset: Asset | undefined;
  assets: Asset[];
  tracks: Track[];
  trackId: string | null;
  clipId: string | null;
  onTrack: (id: string) => void;
  onClip: (trackId: string, id: string) => void;
  onMove: (fromTrack: string, toTrack: string, clip: Clip, start: number) => void;
  onDropAsset: (trackId: string, assetId: string, position: number) => void;
  onOpenClip: (assetId: string) => void;
  onTrackChange: (id: string, patch: Partial<Track>) => void;
  onAddTrack: () => void;
  onTrackRecord: (id: string) => void;
  armedTrackId: string | null;
}

function interval(duration: number): number {
  const goal = duration / 8;
  const scale = 10 ** Math.floor(Math.log10(goal || 1));
  const candidates = [1, 2, 2.5, 5, 10];
  return (candidates.find(value => value >= goal / scale) ?? 10) * scale;
}

function percent(value: number, view: Range): number {
  return Math.max(0, Math.min(100, ((value - view.start) / (view.end - view.start)) * 100));
}

function tickLabel(time: number, step: number): string {
  return step >= 1 ? formatTime(time, false) : formatTime(time).slice(0, -2);
}

interface DragClip {
  track: string;
  target: string;
  clip: Clip;
  start: number;
  x: number;
  width: number;
}

export function Timeline({
  mode, asset, assets, tracks, trackId, clipId, view, position, selection, markers,
  onScrub, onSelection, onTrack, onClip, onMove, onDropAsset, onOpenClip, onTrackChange, onAddTrack, onTrackRecord, armedTrackId,
}: TimelineProps) {
  const span = view.end - view.start;
  const step = interval(span);
  const firstTick = Math.ceil(view.start / step) * step;
  const ticks = Array.from({ length: Math.max(0, Math.floor((view.end - firstTick + 0.00001) / step) + 1) }, (_, i) => firstTick + i * step);
  const playhead = position >= view.start && position <= view.end ? percent(position, view) : null;
  const selectionAnchor = useRef<number | null>(null);
  const clipDrag = useRef<DragClip | null>(null);
  const [drag, setDrag] = useState<DragClip | null>(null);
  const assetById = new Map(assets.map(item => [item.id, item]));

  function timeAt(clientX: number, element: HTMLElement): number {
    const rect = element.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return view.start + ratio * span;
  }

  function startSelection(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    const time = timeAt(event.clientX, event.currentTarget);
    selectionAnchor.current = time;
    event.currentTarget.setPointerCapture(event.pointerId);
    onSelection(null);
    onScrub(time);
  }

  function updateSelection(event: PointerEvent<HTMLElement>) {
    const anchor = selectionAnchor.current;
    if (anchor === null) return;
    const time = timeAt(event.clientX, event.currentTarget);
    if (Math.abs(time - anchor) <= span * 0.003) return;
    const range = { start: Math.min(time, anchor), end: Math.max(time, anchor) };
    onSelection(range);
    onScrub(range.start);
  }

  function startClip(event: PointerEvent<HTMLButtonElement>, track: Track, clip: Clip) {
    if (event.button !== 0) return;
    event.stopPropagation();
    onClip(track.id, clip.id);
    event.currentTarget.setPointerCapture(event.pointerId);
    clipDrag.current = { track: track.id, target: track.id, clip, start: clip.start, x: event.clientX, width: event.currentTarget.parentElement!.clientWidth };
  }

  function moveClip(event: PointerEvent<HTMLButtonElement>) {
    const previous = clipDrag.current;
    if (!previous || (!drag && Math.abs(event.clientX - previous.x) < 3 &&
        document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-lane]")?.dataset.lane === previous.track)) return;
    const lane = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-lane]");
    setDrag({
      ...previous,
      target: lane?.dataset.lane ?? previous.track,
      start: Math.max(0, Math.round((previous.clip.start + (event.clientX - previous.x) / previous.width * span) * 100) / 100),
    });
  }

  function finishClip(event: PointerEvent<HTMLButtonElement>) {
    const active = drag;
    clipDrag.current = null;
    setDrag(null);
    if (event.type === "pointerup" && active) onMove(active.track, active.target, active.clip, active.start);
  }

  function passSelection(track?: Track) {
    return {
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (track) onTrack(track.id);
        startSelection(event);
      },
      onPointerMove: updateSelection,
      onPointerUp: () => { selectionAnchor.current = null; },
      onPointerCancel: () => { selectionAnchor.current = null; },
    };
  }

  function overlay(includeMarkers = false) {
    return <div className="time-overlay" aria-hidden="true">
      {ticks.map(tick => <i className="time-gridline" key={tick} style={{ left: `${percent(tick, view)}%` }} />)}
      {selection && selection.end >= view.start && selection.start <= view.end && <i className="time-selection" style={{
        left: `${percent(selection.start, view)}%`,
        width: `${percent(selection.end, view) - percent(selection.start, view)}%`,
      }} />}
      {includeMarkers && markers.filter(marker => marker.time >= view.start && marker.time <= view.end).map(marker =>
        <i className="time-marker" key={marker.id} style={{ left: `${percent(marker.time, view)}%` }}><span>{marker.name}</span></i>)}
      {playhead !== null && <i className={includeMarkers ? "playhead playhead-ruler" : "playhead"} style={{ left: `${playhead}%` }} />}
    </div>;
  }

  function renderClip(track: Track, clip: Clip, preview = false) {
    const media = assetById.get(clip.asset);
    const end = clip.start + clip.length;
    if (!media || end <= view.start || clip.start >= view.end) return null;
    const left = percent(clip.start, view);
    const width = percent(end, view) - left;
    const visibleStart = Math.max(view.start, clip.start);
    const visibleDuration = Math.min(view.end, end) - visibleStart;
    const style = { left: `${left}%`, width: `${width}%` };
    const fadeInWidth = 100 * Math.max(0, Math.min(visibleDuration, clip.fadeIn - (visibleStart - clip.start))) / visibleDuration;
    const fadeOutWidth = 100 * Math.max(0, Math.min(visibleDuration, clip.fadeOut - (end - Math.min(view.end, end)))) / visibleDuration;
    return <button
      type="button"
      className={`clip clip-${track.color}${clip.id === clipId ? " clip-selected" : ""}${preview ? " clip-dragging" : ""}`}
      key={clip.id}
      style={style}
      aria-label={clip.label ?? media.name}
      title={`${clip.label ?? media.name} · ${formatTime(clip.start)}`}
      onPointerDown={event => startClip(event, track, clip)}
      onPointerMove={moveClip}
      onPointerUp={finishClip}
      onPointerCancel={finishClip}
      onClick={event => { if (event.detail === 0) onClip(track.id, clip.id); }}
      onDoubleClick={() => onOpenClip(media.id)}
    >
      <span className="clip-name"><Music2 size={11} />{clip.label ?? media.name}</span>
      <Waveform buffer={media.buffer} start={clip.offset + visibleStart - clip.start} duration={visibleDuration} gain={1.6} />
      {fadeInWidth > 0 && <span className="fade-indicator fade-left" style={{ width: `${fadeInWidth}%` }} />}
      {fadeOutWidth > 0 && <span className="fade-indicator fade-right" style={{ width: `${fadeOutWidth}%` }} />}
    </button>;
  }

  return <div className={`timeline timeline-${mode}`}>
    <div className="timeline-ruler">
      <div className="track-heading">{mode === "mix" ? "轨道" : "声道"}</div>
      <div className="timeline-ticks" {...passSelection()} aria-label="时间标尺">
        {ticks.filter(tick => percent(tick, view) < 94).map(tick => <span key={tick} style={{ left: `${percent(tick, view)}%` }}>{tickLabel(tick, step)}</span>)}
        {overlay(true)}
      </div>
    </div>
    <div className="timeline-body">
      {mode === "mix" ? <>
        {tracks.map((track, index) => <div key={track.id} className={`timeline-row${trackId === track.id ? " track-current" : ""}`} style={{ "--track-color": `var(--clip-${track.color})` } as CSSProperties}>
          <div className="track-control" onClick={() => onTrack(track.id)}>
            <button type="button" className="track-name" onClick={() => onTrack(track.id)} title={track.name}><small>A{index + 1}</small><span>{track.name}</span></button>
            <div className="track-switches">
              <button type="button" title="静音" aria-label={`${track.name}静音`} aria-pressed={track.mute} onClick={event => { event.stopPropagation(); onTrackChange(track.id, { mute: !track.mute }); }}>M</button>
              <button type="button" title="独奏" aria-label={`${track.name}独奏`} aria-pressed={track.solo} onClick={event => { event.stopPropagation(); onTrackChange(track.id, { solo: !track.solo }); }}>S</button>
              <button type="button" title="录音到该轨道" aria-label={`录音到${track.name}`} aria-pressed={armedTrackId === track.id} onClick={event => { event.stopPropagation(); onTrackRecord(track.id); }}>R</button>
            </div>
            <div className="track-values"><span>{track.gain.toFixed(1)} dB</span><span>{track.pan ? `${track.pan < 0 ? "L" : "R"} ${Math.round(Math.abs(track.pan) * 100)}` : "C"}</span></div>
          </div>
          <div className="track-lane" data-lane={track.id} {...passSelection(track)}
            onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; }}
            onDrop={event => {
              event.preventDefault();
              const id = event.dataTransfer.getData("application/x-yue-asset");
              if (id) onDropAsset(track.id, id, timeAt(event.clientX, event.currentTarget));
            }}>
            {track.clips.map(clip => renderClip(track, clip))}
            {drag?.target === track.id && renderClip(track, { ...drag.clip, id: "drag-preview", start: drag.start }, true)}
            {overlay()}
          </div>
        </div>)}
        <div className="timeline-row timeline-filler">
          <div className="track-control"><button type="button" className="add-track" onClick={onAddTrack}><Plus size={14} />新建轨道</button></div>
          <div className="track-lane" {...passSelection()}>{overlay()}</div>
        </div>
      </> : <div className="timeline-row wave-row">
        <div className="track-control wave-channel">{asset ? (asset.buffer.numberOfChannels > 1 ? "L / R" : "单声道") : null}</div>
        <div className="track-lane waveform-lane" {...passSelection()}>
          {asset && <Waveform buffer={asset.buffer} start={view.start} duration={span} separateChannels />}
          {asset?.buffer.numberOfChannels === 1 && <div className="amplitude-scale" aria-hidden="true">
            {["+1.0", "+0.5", "0", "−0.5", "−1.0"].map(value => <span key={value}>{value}</span>)}
          </div>}
          {overlay()}
        </div>
      </div>}
    </div>
  </div>;
}
