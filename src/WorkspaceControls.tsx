import { AudioLines, Download, FileAudio, X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Track } from "./audio";

export type Workspace = "wave" | "mix" | "publish";

export interface MenuAction {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  action: () => void;
}

export function WorkspaceHeader({ workspace, name, dirty, canPublish, menus, onWorkspace, onCloseProject }: {
  workspace: Workspace;
  name: string;
  dirty: boolean;
  canPublish: boolean;
  menus: { label: string; entries: MenuAction[] }[];
  onWorkspace: (workspace: Workspace) => void;
  onCloseProject: () => void;
}) {
  const [menu, setMenu] = useState<string | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const outside = (event: MouseEvent) => {
      if (event.target instanceof Node && !bar.current?.contains(event.target)) setMenu(null);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setMenu(null); };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);
  const tabs: [Workspace, string][] = [["wave", "波形"], ["mix", "编排"], ["publish", "混音出版"]];
  return <header className="workspace-header">
    <div className="topbar" ref={bar}>
      <div className="brand"><div className="brand-mark"><AudioLines size={16} /></div><strong>百工·乐</strong></div>
      <nav className="main-menu" aria-label="应用菜单">
        {menus.map(({ label, entries }) => <div className="menu-group" key={label}>
          <button type="button" aria-expanded={menu === label} onClick={() => setMenu(menu === label ? null : label)}
            onMouseEnter={() => { if (menu) setMenu(label); }}>{label}</button>
          {menu === label && <div className="file-menu">
            {entries.map(item => <button type="button" key={item.label} disabled={item.disabled} onClick={() => {
              setMenu(null);
              item.action();
            }}>{item.label}{item.shortcut && <kbd>{item.shortcut}</kbd>}</button>)}
          </div>}
        </div>)}
      </nav>
    </div>
    <div className="workspace-navigation">
      <nav className="view-tabs" aria-label="工作区">
        {tabs.map(([id, label]) => <button type="button" key={id} aria-pressed={workspace === id} onClick={() => onWorkspace(id)}>{label}</button>)}
      </nav>
      <button type="button" className="primary-button" disabled={!canPublish} onClick={() => onWorkspace("publish")}><Download size={14} />导出音频</button>
    </div>
    <div className="document-row">
      <div className="document-tab">
        <FileAudio size={13} /><span title={name}>{name}{dirty ? " *" : ""}</span>
        <button type="button" aria-label="关闭当前工程" title="关闭当前工程" onClick={onCloseProject}><X size={13} /></button>
      </div>
    </div>
  </header>;
}

export function PanelTitle({ children, detail, active }: { children: ReactNode; detail?: string; active?: boolean }) {
  return <div className={`panel-title${active ? " panel-title-active" : ""}`}><span>{children}</span>{detail && <small>{detail}</small>}</div>;
}

interface MixerProps {
  tracks: Track[];
  activeId?: string;
  meters: ReadonlyMap<string, AnalyserNode>;
  masterMeter?: AnalyserNode;
  masterDb: number;
  onTrack: (id: string, patch: Partial<Track>) => void;
  onSelect: (id: string) => void;
  onMaster: (value: number) => void;
}

function MixerMeter({ analyser }: { analyser?: AnalyserNode }) {
  const meter = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = meter.current;
    if (!element) return;
    element.style.setProperty("--meter", "0%");
    if (!analyser) return;
    const buffer = new Float32Array(analyser.fftSize);
    let previous = 0;
    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(buffer);
      let peak = 0;
      for (const sample of buffer) peak = Math.max(peak, Math.abs(sample));
      const level = Math.max(0, Math.min(100, (60 + 20 * Math.log10(peak)) / 60 * 100));
      previous = Math.max(level, previous - 4);
      element.style.setProperty("--meter", `${previous}%`);
    }, 50);
    return () => window.clearInterval(timer);
  }, [analyser]);
  return <div className="mixer-meter" aria-hidden="true"><div ref={meter} /></div>;
}

function MixerChannel({ id, name, color, db, pan, mute, solo, active, master, analyser, onGain, onPan, onMute, onSolo, onSelect }: {
  id: string;
  name: string;
  color: string;
  db: number;
  pan?: number;
  mute?: boolean;
  solo?: boolean;
  active?: boolean;
  master?: boolean;
  analyser?: AnalyserNode;
  onGain: (value: number) => void;
  onPan?: (value: number) => void;
  onMute?: () => void;
  onSolo?: () => void;
  onSelect?: () => void;
}) {
  return <div className={`mixer-channel${active ? " mixer-active" : ""}${master ? " mixer-master" : ""}`}
    style={{ "--channel-color": color } as CSSProperties}>
    {onSelect ? <button className="mixer-channel-id" type="button" title={name} onClick={onSelect}>{id}</button> :
      <span className="mixer-channel-id">{id}</span>}
    {pan !== undefined && <label className="pan-control" title={`声像 ${Math.round(pan * 100)}`}>
      <span className="pan-knob" aria-hidden="true" style={{ rotate: `${pan * 120}deg` }} />
      <input type="range" aria-label={`${name}声像`} min={-1} max={1} step={0.01} value={pan}
        onChange={event => onPan?.(event.currentTarget.valueAsNumber)} />
    </label>}
    <div className="mixer-slider-row">
      <div className="fader"><input type="range" aria-label={`${name}音量推子`} min={-60} max={master ? 36 : 12} step={0.5}
        value={db} onChange={event => onGain(event.currentTarget.valueAsNumber)} /></div>
      <MixerMeter analyser={analyser} />
    </div>
    <output className="mixer-value">{db.toFixed(1)}</output>
    {!master && <div className="mixer-switches">
      <button type="button" title="静音" aria-label={`混音器 ${name}静音`} aria-pressed={mute} onClick={onMute}>M</button>
      <button type="button" title="独奏" aria-label={`混音器 ${name}独奏`} aria-pressed={solo} onClick={onSolo}>S</button>
    </div>}
    <div className="mixer-name" title={name}>{name}</div>
  </div>;
}

export function Mixer({ tracks, activeId, meters, masterMeter, masterDb, onTrack, onSelect, onMaster }: MixerProps) {
  return <section className="mixer-panel">
    <PanelTitle detail={`${tracks.length} 条轨道 + 主输出`}>轨道混音器</PanelTitle>
    <div className="mixer-channels">
      {tracks.map((track, index) => <MixerChannel key={track.id} id={`A${index + 1}`} name={track.name}
        color={`var(--clip-${track.color})`} db={track.gain} pan={track.pan} mute={track.mute} solo={track.solo}
        active={track.id === activeId} analyser={meters.get(track.id)} onSelect={() => onSelect(track.id)}
        onGain={gain => onTrack(track.id, { gain })} onPan={pan => onTrack(track.id, { pan })}
        onMute={() => onTrack(track.id, { mute: !track.mute })} onSolo={() => onTrack(track.id, { solo: !track.solo })} />)}
      <MixerChannel id="主输出" name="监听" color="var(--accent)" db={masterDb} analyser={masterMeter} master onGain={onMaster} />
    </div>
  </section>;
}
