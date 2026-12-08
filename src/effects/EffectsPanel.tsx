import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import {
  calculateLoudnessMatch,
  defaultEffects,
  effectPresets,
  equalizerResponse,
  orderedEnvelope,
  renderAudioEffects,
  roomDecay,
  type AudioMeasurements,
  type EffectSettings,
} from './audioEffects'
import { runAudioWorker } from './runWorker'
import { EnvelopePlot } from './EnvelopePlot'
import { frequencyAt, frequencyPosition, spectrumBounds, type RepairRequest, type SpectralRange, type TimeRange } from './spectral'
import './effects.css'

export interface BatchEffectActions {
  chooseInputs(): Promise<string[]>
  chooseOutputDirectory(): Promise<string | null>
  openAudio(path: string): Promise<AudioBuffer>
  writeAudio(path: string, buffer: AudioBuffer): Promise<void>
}

export interface EffectsPanelProps {
  settings: EffectSettings
  onChange(settings: EffectSettings): void
  audio: AudioBuffer | null
  onReplaceAudio(buffer: AudioBuffer): void
  analyser?: AnalyserNode | null
  channelAnalysers?: readonly AnalyserNode[]
  onRenderAudio?: () => Promise<AudioBuffer>
  analysisRevision?: unknown
  position?: number
  duration?: number
  selection?: TimeRange | null
  batch?: BatchEffectActions
}

function formatDb(value: number): string {
  return Number.isFinite(value) ? value.toFixed(1) : '−∞'
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function LevelMeter({ analysers }: { analysers: readonly AnalyserNode[] }) {
  const [level, setLevel] = useState(-Infinity)
  const [peak, setPeak] = useState(-Infinity)
  const peakHold = useRef(-Infinity)
  useEffect(() => {
    if (!analysers.length) {
      setLevel(-Infinity)
      return
    }

    const windows = analysers.map((analyser) => new Float32Array(analyser.fftSize))
    const timer = window.setInterval(() => {
      let current = 0
      for (let channel = 0; channel < analysers.length; channel += 1) {
        analysers[channel].getFloatTimeDomainData(windows[channel])
        for (const sample of windows[channel]) current = Math.max(current, Math.abs(sample))
      }
      const db = 20 * Math.log10(current)
      setLevel((previous) => Math.max(db, previous - 3))
      if (db > peakHold.current) {
        peakHold.current = db
        setPeak(db)
      }
    }, 45)
    return () => window.clearInterval(timer)
  }, [analysers])

  const meterPosition = (db: number) => Math.max(0, Math.min(100, (db + 60) / 60 * 100))
  return (
    <div className="yue-level">
      <div className="yue-level-caption">
        <span>实时电平</span>
        <span className={level >= 0 ? 'yue-clipping' : ''}>{formatDb(level)} dBFS</span>
      </div>
      <div className="yue-meter" role="meter" aria-label="实时电平" aria-valuemin={-60}
        aria-valuemax={0} aria-valuenow={Math.max(-60, Math.min(0, level))}>
        <div className="yue-meter-fill" style={{ clipPath: `inset(0 ${100 - meterPosition(level)}% 0 0)` }} />
        {Number.isFinite(peak) && <div className="yue-meter-peak" style={{ left: `${Math.min(99.5, meterPosition(peak))}%` }} />}
      </div>
      <div className="yue-meter-scale"><span>−60</span><span>−36</span><span>−18</span><span>−6</span><span>0</span></div>
      <div className="yue-level-caption">
        <span className={peak >= 0 ? 'yue-clipping' : ''}>峰值保持 {formatDb(peak)} dBFS</span>
        <button type="button" onClick={() => { peakHold.current = -Infinity; setPeak(-Infinity) }}>清零</button>
      </div>
    </div>
  )
}

interface SliderProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange(value: number): void
}

function Slider({ label, value, min, max, step = 1, unit = '', onChange }: SliderProps) {
  return (
    <label className="yue-effect-slider">
      <span>{label}<output>{value}{unit && ` ${unit}`}</output></span>
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)} />
    </label>
  )
}

function EffectRow({ title, subtitle, enabled, expanded, selected = expanded, onExpand, onToggle, children }: {
  title: string
  subtitle: string
  enabled: boolean
  expanded: boolean
  selected?: boolean
  onExpand(): void
  onToggle(enabled: boolean): void
  children: ReactNode
}) {
  const controls = useId()
  return (
    <section className={`yue-chain-effect${selected ? ' yue-chain-effect-selected' : ''}`}>
      <div className="yue-chain-row">
        <button type="button" className="yue-chain-label" aria-label={title} aria-expanded={expanded} aria-controls={controls} onClick={onExpand}>
          <span className="yue-chain-caret" aria-hidden="true">{expanded ? '⌄' : '›'}</span>
          <strong>{title}</strong>
          <span className="yue-chain-subtitle">{subtitle}</span>
        </button>
        <button type="button" className="yue-chain-toggle" aria-label={`启用${title}`} aria-pressed={enabled}
          title={enabled ? `旁路${title}` : `启用${title}`} onClick={() => onToggle(!enabled)} />
      </div>
      {expanded && <div className="yue-chain-controls" id={controls}>{children}</div>}
    </section>
  )
}

function EqualizerPlot({ sampleRate, settings }: { sampleRate: number; settings: EffectSettings }) {
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const graphContext = useRef<OfflineAudioContext | null>(null)
  const { highDb, lowDb, midDb, midFrequency, eqEnabled } = settings
  useEffect(() => {
    const graphic = canvas.current
    const draw = graphic?.getContext('2d')
    if (!graphic || !draw) return
    const rate = Math.min(192_000, Math.max(8_000, sampleRate))
    if (graphContext.current?.sampleRate !== rate) graphContext.current = new OfflineAudioContext(1, 1, rate)
    const { width, height } = graphic
    const high = Math.min(20_000, rate / 2)
    const first = 40
    const padding = 5
    const ratio = high / first
    const frequencies = Float32Array.from({ length: 150 }, (_, index) => first * ratio ** (index / 149))
    const hzX = (hz: number) => padding + Math.log(hz / first) / Math.log(ratio) * (width - 2 * padding)
    const dbY = (db: number) => Math.max(1, Math.min(height - 1, height / 2 - db * height / 44))

    draw.clearRect(0, 0, width, height)
    draw.lineWidth = 1
    for (const hz of [50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000]) {
      if (hz > high) continue
      draw.strokeStyle = '#37383b'
      draw.beginPath()
      draw.moveTo(hzX(hz), 0)
      draw.lineTo(hzX(hz), height)
      draw.stroke()
    }
    for (const db of [-18, -12, -6, 0, 6, 12, 18]) {
      draw.strokeStyle = db === 0 ? '#5a5b5f' : '#37383b'
      draw.beginPath()
      draw.moveTo(0, dbY(db))
      draw.lineTo(width, dbY(db))
      draw.stroke()
    }

    const values = equalizerResponse(graphContext.current, { ...defaultEffects, highDb, lowDb, midDb, midFrequency }, frequencies)
    draw.strokeStyle = eqEnabled ? '#90cdec' : '#85858e'
    draw.lineWidth = 2
    draw.beginPath()
    values.forEach((db, index) => draw.lineTo(hzX(frequencies[index]), dbY(db)))
    draw.stroke()
    draw.fillStyle = draw.strokeStyle
    for (const hz of [160, midFrequency, 5_800]) {
      if (hz >= high) continue
      const index = Math.round(Math.log(hz / first) / Math.log(ratio) * (values.length - 1))
      draw.beginPath()
      draw.arc(hzX(hz), dbY(values[index]), 3.3, 0, 2 * Math.PI)
      draw.fill()
    }
  }, [eqEnabled, highDb, lowDb, midDb, midFrequency, sampleRate])

  return (
    <figure className="yue-eq-figure">
      <canvas className="yue-eq-plot" width={420} height={142} role="img" ref={canvas}
        aria-label={`均衡响应，低频 ${lowDb} dB，中频 ${midDb} dB，高频 ${highDb} dB${eqEnabled ? '' : '，当前旁路'}`} />
      <figcaption>低频 160 Hz <span>中心 {midFrequency} Hz</span> 高频 5.8 kHz</figcaption>
    </figure>
  )
}

function SpectralEditor({ audio, busy, onRepair }: {
  audio: AudioBuffer
  busy: boolean
  onRepair(repair: RepairRequest): void
}) {
  const width = 300
  const height = 138
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const anchor = useRef<{ time: number; frequency: number } | null>(null)
  const extent = (audio: AudioBuffer): SpectralRange => {
    const [low, high] = spectrumBounds(audio.sampleRate)
    return { low, high, start: 0, end: audio.duration }
  }
  const [range, setRange] = useState<SpectralRange>(() => extent(audio))
  const [amountDb, setAmountDb] = useState(24)
  const [status, setStatus] = useState('')
  const [minFrequency, maxFrequency] = spectrumBounds(audio.sampleRate)

  useEffect(() => {
    const controller = new AbortController()
    setRange(extent(audio))
    setStatus('正在计算频谱…')
    void runAudioWorker(audio, { type: 'spectrum', width, height }, controller.signal).then((values) => {
      const context = canvas.current?.getContext('2d')
      if (!context) return
      const image = context.createImageData(width, height)
      for (let index = 0; index < values.length; index += 1) {
        const intensity = values[index] / 255
        const pixel = index * 4
        image.data[pixel] = 14 + 224 * intensity ** 1.7
        image.data[pixel + 1] = 18 + 181 * intensity
        image.data[pixel + 2] = 25 + 93 * Math.sin(intensity * Math.PI * 0.8)
        image.data[pixel + 3] = 255
      }
      context.putImageData(image, 0, 0)
      setStatus('')
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setStatus(describeError(error))
    })
    return () => controller.abort()
  }, [audio])

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    const x = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width))
    const y = Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height))
    return {
      time: Number((x * audio.duration).toFixed(3)),
      frequency: Math.round(frequencyAt(y, audio.sampleRate)),
    }
  }
  const sweep = (event: PointerEvent<HTMLDivElement>) => {
    if (!anchor.current) return
    const from = anchor.current
    const to = point(event)
    setRange({
      start: Math.min(from.time, to.time),
      end: Math.max(from.time, to.time),
      low: Math.min(from.frequency, to.frequency),
      high: Math.max(from.frequency, to.frequency),
    })
  }
  const updateNumber = (key: keyof SpectralRange, value: number) => {
    if (!Number.isFinite(value)) return
    const lower = key === 'start' || key === 'end' ? 0 : minFrequency
    const upper = key === 'start' || key === 'end' ? audio.duration : maxFrequency
    setRange((previous) => ({ ...previous, [key]: Math.max(lower, Math.min(value, upper)) }))
  }
  const top = frequencyPosition(range.high, audio.sampleRate) * 100
  const bottom = frequencyPosition(range.low, audio.sampleRate) * 100

  return (
    <div className="yue-spectral">
      <div className="yue-spectral-chart" onPointerDown={(event) => {
        if (busy || event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        anchor.current = point(event)
        sweep(event)
      }} onPointerMove={sweep} onPointerUp={(event) => {
        sweep(event)
        anchor.current = null
      }} onPointerCancel={() => { anchor.current = null }}>
        <canvas width={width} height={height} ref={canvas} aria-label="音频频谱，可拖出时间和频率范围" />
        <div className="yue-spectral-selection" style={{
          left: `${range.start / audio.duration * 100}%`,
          right: `${(1 - range.end / audio.duration) * 100}%`,
          top: `${top}%`,
          bottom: `${100 - bottom}%`,
        }} />
      </div>
      <div className="yue-meter-scale"><span>0 s</span><span>{audio.duration.toFixed(2)} s</span></div>
      {status && <p role="status">{status}</p>}
      <div className="yue-spectral-fields">
        <label>开始 (s)<input type="number" value={Number(range.start.toFixed(3))} min="0" max={audio.duration}
          step="0.001" onChange={(event) => updateNumber('start', event.currentTarget.valueAsNumber)} /></label>
        <label>结束 (s)<input type="number" value={Number(range.end.toFixed(3))} min="0" max={audio.duration}
          step="0.001" onChange={(event) => updateNumber('end', event.currentTarget.valueAsNumber)} /></label>
        <label>最低 (Hz)<input type="number" value={range.low} min={minFrequency} max={maxFrequency}
          onChange={(event) => updateNumber('low', event.currentTarget.valueAsNumber)} /></label>
        <label>最高 (Hz)<input type="number" value={range.high} min={minFrequency} max={maxFrequency}
          onChange={(event) => updateNumber('high', event.currentTarget.valueAsNumber)} /></label>
      </div>
      <Slider label="频段衰减" value={amountDb} min={3} max={48} unit="dB" onChange={setAmountDb} />
      <button type="button" disabled={busy || range.start >= range.end || range.low >= range.high}
        onClick={() => onRepair({ kind: 'spectral', amountDb, range })}>衰减频谱选区</button>
    </div>
  )
}

function EnvelopeEditor({ settings, position, duration, onChange }: Pick<EffectsPanelProps, 'settings' | 'position' | 'duration' | 'onChange'>) {
  const [gainDb, setGainDb] = useState(0)
  const [manualTime, setManualTime] = useState<number | null>(null)
  const time = manualTime ?? Math.max(0, Number((position ?? 0).toFixed(3)))
  const points = orderedEnvelope(settings.envelope)
  const valid = Number.isFinite(time) && time >= 0 && Number.isFinite(gainDb) && gainDb >= -60 && gainDb <= 24

  return (
    <div className="yue-envelope">
      <EnvelopePlot points={settings.envelope} duration={duration ?? 10} position={position} onSeek={(time) => setManualTime(Number(time.toFixed(3)))} />
      <div className="yue-effect-row">
        <label>时间 (s)<input type="number" min="0" step="0.001" value={time}
          onChange={(event) => setManualTime(event.currentTarget.valueAsNumber || 0)} /></label>
        <button type="button" disabled={position === undefined} onClick={() => setManualTime(null)}>跟随播放头</button>
      </div>
      <div className="yue-effect-row">
        <label>增益 (dB)<input type="number" min="-60" max="24" step="0.5" value={gainDb}
          onChange={(event) => setGainDb(event.currentTarget.valueAsNumber || 0)} /></label>
        <button type="button" disabled={!valid} onClick={() => onChange({
          ...settings, envelope: orderedEnvelope([...points, { time, gainDb }]),
        })}>{points.some((point) => point.time === time) ? '更新点' : '添加点'}</button>
      </div>
      {points.length > 0 && (
        <ul className="yue-envelope-points">
          {points.map((point) => <li key={point.time}>
            <button type="button" aria-label={`编辑 ${point.time.toFixed(3)} 秒的包络点`}
              onClick={() => { setManualTime(point.time); setGainDb(point.gainDb) }}>
              {point.time.toFixed(3)} s <span>{point.gainDb} dB</span>
            </button>
            <button type="button" aria-label={`移除 ${point.time.toFixed(3)} 秒的包络点`}
              onClick={() => onChange({ ...settings, envelope: points.filter((other) => other.time !== point.time) })}>移除</button>
          </li>)}
        </ul>
      )}
    </div>
  )
}

function BatchEffects({ batch, settings }: { batch: BatchEffectActions; settings: EffectSettings }) {
  const [progress, setProgress] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  const [running, setRunning] = useState(false)
  const stopped = useRef(false)
  useEffect(() => () => { stopped.current = true }, [])

  async function process() {
    setRunning(true)
    stopped.current = false
    setProgress('')
    setErrors([])
    try {
      const inputs = Array.from(new Set(await batch.chooseInputs()))
      if (!inputs.length) return
      const directory = await batch.chooseOutputDirectory()
      if (!directory) return

      const separator = directory.includes('\\') && !directory.includes('/') ? '\\' : '/'
      const outputRoot = directory.replace(/[\\/]+$/, '')
      const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '')
      const used = new Set<string>()
      let completed = 0
      for (const [index, path] of inputs.entries()) {
        if (stopped.current) break
        const file = path.split(/[\\/]/).pop() ?? '音频'
        const name = file.replace(/\.[^.]+$/, '') || '音频'
        const base = `${name}-乐-${stamp}`
        let output = `${base}.wav`
        let duplicate = 2
        while (used.has(output.toLocaleLowerCase())) output = `${base}-${duplicate++}.wav`
        used.add(output.toLocaleLowerCase())
        setProgress(`处理中 ${index + 1}/${inputs.length} · ${file}`)
        try {
          const audio = await batch.openAudio(path)
          const rendered = await renderAudioEffects(audio, settings)
          if (stopped.current) break
          await batch.writeAudio(`${outputRoot}${separator}${output}`, rendered)
          completed += 1
        } catch (error) {
          setErrors((previous) => [...previous, `${file} · ${describeError(error)}`])
        }
      }
      setProgress(`${stopped.current ? '已停止' : '处理结束'} · ${completed}/${inputs.length} 个 WAV 已保存`)
    } catch (error) {
      setProgress(describeError(error))
    } finally {
      setRunning(false)
    }
  }

  return <>
    <div className="yue-effect-row">
      <button type="button" disabled={running} onClick={() => { void process() }}>选择文件并批量处理</button>
      {running && <button type="button" onClick={() => { stopped.current = true }}>停止</button>}
    </div>
    {progress && <p role="status">{progress}</p>}
    {errors.length > 0 && <ul className="yue-batch-errors">{errors.map((error, index) => <li key={index}>{error}</li>)}</ul>}
  </>
}

const presetKey = 'yue.effect-presets.v1'
type Preset = { name: string; settings: EffectSettings }

function savedPresets(): Preset[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(presetKey) ?? '[]')
    return Array.isArray(data) ? data.filter((preset): preset is Preset =>
      typeof preset?.name === 'string' && preset.name.trim().length > 0
      && typeof preset.settings?.outputDb === 'number' && Array.isArray(preset.settings.envelope),
    ) : []
  } catch {
    return []
  }
}

const noAnalysers: readonly AnalyserNode[] = []

export function EffectsPanel({
  settings, onChange, audio, onReplaceAudio, analyser, channelAnalysers, onRenderAudio,
  analysisRevision, position, duration, selection, batch,
}: EffectsPanelProps) {
  const [expandedEffect, setExpandedEffect] = useState<'eq' | 'compressor' | 'reverb' | null>(null)
  const [measurement, setMeasurement] = useState<AudioMeasurements | null>(null)
  const [target, setTarget] = useState(-16)
  const [noiseDb, setNoiseDb] = useState(12)
  const [pending, setPending] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [spectralOpen, setSpectralOpen] = useState(false)
  const [presets, setPresets] = useState(savedPresets)
  const [presetName, setPresetName] = useState('')
  const [monoAnalyser, setMonoAnalyser] = useState<readonly AnalyserNode[]>(noAnalysers)
  const operation = useRef<AbortController | null>(null)
  const currentAudio = useRef(audio)
  const currentSettings = useRef(settings)
  const currentRevision = useRef(analysisRevision)
  currentAudio.current = audio
  currentSettings.current = settings
  currentRevision.current = analysisRevision

  useEffect(() => {
    setMonoAnalyser(analyser ? [analyser] : noAnalysers)
  }, [analyser])

  useEffect(() => () => operation.current?.abort(), [])

  useEffect(() => {
    setMeasurement(null)
  }, [analysisRevision, audio, settings])

  const change = <Key extends keyof EffectSettings>(key: Key, value: EffectSettings[Key]) => {
    onChange({ ...settings, [key]: value })
  }

  async function run(label: string, action: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setPending(label)
    setNotice('')
    try {
      await action(controller.signal)
    } catch (error) {
      if (!controller.signal.aborted) setNotice(describeError(error))
    } finally {
      if (operation.current === controller) operation.current = null
      if (!controller.signal.aborted) setPending(null)
    }
  }

  async function analyze(signal: AbortSignal, normalize: boolean) {
    const source = onRenderAudio ? await onRenderAudio() : audio && await renderAudioEffects(audio, settings)
    if (!source) throw new Error('先导入音频')
    const result = await runAudioWorker(source, { type: 'measure' }, signal)
    if (currentAudio.current !== audio || currentSettings.current !== settings
      || currentRevision.current !== analysisRevision) {
      throw new Error('音频或效果已改动，请重新测量')
    }
    if (!normalize) {
      setMeasurement(result)
      return
    }
    const match = calculateLoudnessMatch(result, { currentOutputDb: settings.outputDb, targetLufs: target })
    if (!match) throw new Error('音频电平过低，无法对齐响度')
    onChange({ ...settings, outputDb: match.outputDb })
    const estimate = `预计 ${formatDb(match.estimatedLufs)} LUFS-I，真峰值 ${formatDb(match.estimatedTruePeakDbtp)} dBTP。`
    setNotice(match.limitedBy === 'peak'
      ? `${estimate} 已达到 −1 dBTP 上限，可先压低较大的峰值。`
      : match.limitedBy === 'output' ? `${estimate} 输出增益已达到可调范围的边界。` : estimate)
  }

  function repair(request: RepairRequest) {
    if (!audio) return
    void run('正在修复…', async (signal) => {
      const channels = await runAudioWorker(audio, { type: 'repair', repair: request }, signal)
      if (currentAudio.current !== audio) throw new Error('音频已改动，请重新修复')
      const repaired = new AudioBuffer({ length: audio.length, numberOfChannels: audio.numberOfChannels, sampleRate: audio.sampleRate })
      channels.forEach((channel, index) => repaired.getChannelData(index).set(channel))
      onReplaceAudio(repaired)
      setNotice('已应用修复')
    })
  }

  function savePreset() {
    const name = presetName.trim()
    if (!name) return
    const next = [...presets.filter((preset) => preset.name !== name), { name, settings: { ...settings, envelope: [] } }]
    try {
      localStorage.setItem(presetKey, JSON.stringify(next))
      setPresets(next)
      setPresetName('')
      setNotice(`已保存预设「${name}」`)
    } catch (error) {
      setNotice(describeError(error))
    }
  }

  const range: TimeRange = selection && selection.end > selection.start ? selection : { start: 0, end: audio?.duration ?? 0 }
  const analyzable = Boolean(audio || onRenderAudio)
  const availablePresets = [...effectPresets, ...presets]

  return (
    <div className="yue-effects">
      <section className="yue-rack" aria-label="效果链">
        <div className="yue-chain">
          <EffectRow title="均衡器" subtitle="" enabled={settings.eqEnabled} expanded={expandedEffect === 'eq'} selected={!expandedEffect || expandedEffect === 'eq'}
            onExpand={() => setExpandedEffect(expandedEffect === 'eq' ? null : 'eq')} onToggle={(value) => change('eqEnabled', value)}>
            <Slider label="低频 160 Hz" min={-18} max={18} value={settings.lowDb} unit="dB" onChange={(value) => change('lowDb', value)} />
            <Slider label="中频" min={-18} max={18} value={settings.midDb} unit="dB" onChange={(value) => change('midDb', value)} />
            <Slider label="中频中心" min={180} max={6_000} step={10} value={settings.midFrequency} unit="Hz" onChange={(value) => change('midFrequency', value)} />
            <Slider label="高频 5.8 kHz" min={-18} max={18} value={settings.highDb} unit="dB" onChange={(value) => change('highDb', value)} />
          </EffectRow>
          <EffectRow title="动态压缩" subtitle={`阈值 ${settings.thresholdDb} dB · ${settings.ratio}:1`} enabled={settings.compressorEnabled}
            expanded={expandedEffect === 'compressor'} onExpand={() => setExpandedEffect(expandedEffect === 'compressor' ? null : 'compressor')}
            onToggle={(value) => change('compressorEnabled', value)}>
            <Slider label="阈值" min={-60} max={0} value={settings.thresholdDb} unit="dB" onChange={(value) => change('thresholdDb', value)} />
            <Slider label="压缩比" min={1} max={20} step={0.5} value={settings.ratio} unit=": 1" onChange={(value) => change('ratio', value)} />
            <Slider label="启动时间" min={0} max={100} value={settings.attackMs} unit="ms" onChange={(value) => change('attackMs', value)} />
            <Slider label="释放时间" min={20} max={1_000} step={10} value={settings.releaseMs} unit="ms" onChange={(value) => change('releaseMs', value)} />
          </EffectRow>
          <EffectRow title="房间混响" subtitle={`湿声 ${settings.reverbMix}% · ${roomDecay(settings)} s`} enabled={settings.reverbEnabled}
            expanded={expandedEffect === 'reverb'} onExpand={() => setExpandedEffect(expandedEffect === 'reverb' ? null : 'reverb')}
            onToggle={(value) => change('reverbEnabled', value)}>
            <Slider label="湿声比例" min={0} max={100} value={settings.reverbMix} unit="%" onChange={(value) => change('reverbMix', value)} />
            <label className="yue-reverb-time">衰减时间<select value={roomDecay(settings)}
              onChange={(event) => change('reverbDecaySeconds', Number(event.currentTarget.value))}>
              {Array.from(new Set([0.25, 0.5, 1.4, 2.5, roomDecay(settings)])).sort((left, right) => left - right)
                .map((time) => <option value={time} key={time}>{time} s</option>)}
            </select></label>
          </EffectRow>
          <EqualizerPlot sampleRate={audio?.sampleRate ?? 48_000} settings={settings} />
        </div>
      </section>
      <section className="yue-loudness">
        <header className="yue-rack-heading"><h3>响度与峰值</h3><span>EBU R128</span></header>
        <div className="yue-loudness-body">
          <div className="yue-loudness-readout">
            <strong>{measurement ? formatDb(measurement.integratedLufs) : '–'}</strong>
            <span>{measurement?.isShort ? 'LUFS · 短片估计' : 'LUFS-I'}</span>
          </div>
          <dl className="yue-measurements">
            <dt>真峰值</dt><dd>{measurement ? `${formatDb(measurement.truePeakDbtp)} dBTP` : '–'}</dd>
            <dt>响度范围</dt><dd>{measurement?.loudnessRangeLu != null ? `${formatDb(measurement.loudnessRangeLu)} LU` : '–'}</dd>
          </dl>
          <label className="yue-loudness-target">
            <span>目标响度</span>
            <input aria-label="目标响度 LUFS" type="number" min="-40" max="-5" step="0.5" value={Number.isFinite(target) ? target : ''}
              onChange={(event) => setTarget(event.currentTarget.valueAsNumber)} />
            <span>LUFS</span>
          </label>
          <div className="yue-loudness-actions">
            <button type="button" disabled={Boolean(pending) || !analyzable}
              onClick={() => { void run('正在分析…', (signal) => analyze(signal, false)) }}>{audio ? '分析当前文件' : '分析当前工程'}</button>
            <button type="button" disabled={Boolean(pending) || !analyzable || !(target >= -40 && target <= -5)}
              onClick={() => { void run('正在对齐…', (signal) => analyze(signal, true)) }}>对齐响度</button>
          </div>
          <Slider label="输出增益" min={-60} max={36} step={0.1} value={Number(settings.outputDb.toFixed(1))} unit="dB"
            onChange={(value) => change('outputDb', value)} />
        </div>
      </section>
      <details className="yue-effect-section">
        <summary>效果预设</summary>
        <div className="yue-effect-row yue-rack-presets">
            <label className="yue-preset-label">效果预设
              <select value="" onChange={(event) => {
                if (event.currentTarget.value === 'reset') onChange({ ...defaultEffects })
                else {
                  const preset = availablePresets[Number(event.currentTarget.value)]
                  if (preset) onChange({ ...defaultEffects, ...preset.settings, envelope: settings.envelope })
                }
              }}>
                <option value="" disabled>载入预设</option>
                {availablePresets.map((preset, index) => <option value={index} key={index}>{preset.name}</option>)}
                <option value="reset">重置全部效果</option>
              </select>
            </label>
        </div>
        <div className="yue-effect-row">
          <input aria-label="新预设名称" placeholder="新预设名称" value={presetName}
            onChange={(event) => setPresetName(event.currentTarget.value)} />
          <button type="button" disabled={!presetName.trim()} onClick={savePreset}>保存</button>
        </div>
      </details>
      <details className="yue-effect-section">
        <summary>实时电平</summary>
        <LevelMeter analysers={channelAnalysers?.length ? channelAnalysers : monoAnalyser} />
      </details>
      <details className="yue-effect-section">
        <summary>增益包络</summary>
        <EnvelopeEditor settings={settings} onChange={onChange} position={position} duration={duration ?? audio?.duration} />
      </details>
      <details className="yue-effect-section">
        <summary>降噪修复</summary>
        <Slider label="背景噪声衰减" min={3} max={30} value={noiseDb} unit="dB" onChange={setNoiseDb} />
        <div className="yue-effect-row yue-effect-wrap">
          <button type="button" disabled={!audio || Boolean(pending)} onClick={() => repair({ kind: 'denoise', amountDb: noiseDb, range })}>背景降噪</button>
          <button type="button" disabled={!audio || Boolean(pending)} onClick={() => repair({ kind: 'declick', range })}>消除咔嗒声</button>
          <button type="button" disabled={!audio || Boolean(pending)} onClick={() => repair({ kind: 'dehum', frequency: 50, range })}>去除 50 Hz 嗡声</button>
          <button type="button" disabled={!audio || Boolean(pending)} onClick={() => repair({ kind: 'dehum', frequency: 60, range })}>去除 60 Hz 嗡声</button>
        </div>
      </details>
      <details className="yue-effect-section" onToggle={(event) => setSpectralOpen(event.currentTarget.open)}>
        <summary>频谱编辑</summary>
        {audio && spectralOpen && <SpectralEditor audio={audio} busy={Boolean(pending)} onRepair={repair} />}
        {!audio && <p>在波形视图打开音频后可编辑频谱。</p>}
      </details>
      {batch && <details className="yue-effect-section">
        <summary>批量处理</summary>
        <BatchEffects batch={batch} settings={settings} />
      </details>}
      {(pending || notice) && <p className="yue-effect-status" role="status">{pending || notice}</p>}
    </div>
  )
}
