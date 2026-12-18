import type { Engine, Model, BufferUsage } from './renderer.js'

export const BLOCK = 60
export const WARMUP = 16
export const WINDOW = 120
export const names = { wasm: 'WebAssembly', simd: 'WebAssembly SIMD', ts: 'TypeScript' }
export const TIMER_MS = 8
export type Thread = 'main' | 'worker'
export type Variant = { engine: Engine, thread: Thread }
export type Timings = { renderMs: number, frameMs: number }
export type Sample = Timings & { intervalMs: number }
export type Scene = {
  model: Model, phase: number, speed: number, size: number,
  variants: Variant[]
}
export type Job = Variant & { pose: Model, block: number, index: number, step: number }
export type RecordFrame = Sample & { job: Job, started: number, ui: number[] }
export type Result = { scene: Scene, memory: Partial<Record<Thread,BufferUsage>>, frames: RecordFrame[] }
export type Probe = { deadline: number, delay: number }

// Для отдельного сравнения SIMD обе сборки работают в выбранном потоке.
export function configurations(
  first: Variant, available: readonly Engine[], worker: boolean, pairOnly = false,
): Variant[] {
  const engines = available.filter(e => !pairOnly || e !== 'ts')
  if (engines.includes(first.engine)) {
    engines.splice(engines.indexOf(first.engine),1)
    engines.unshift(first.engine)
  }
  const threads: Thread[] = [worker ? first.thread : 'main']
  if (worker && !pairOnly) threads.push(first.thread === 'main' ? 'worker' : 'main')
  return engines.flatMap(engine => threads.map(thread => ({engine,thread})))
}

function mean(values: number[]) {
  return values.reduce((sum, v) => sum + v, 0) / values.length
}
export function p95(values: number[]) {
  if (!values.length) throw new RangeError('Нет данных для p95')
  const sorted = [...values].sort((a,b) => a-b)
  return sorted[Math.ceil(sorted.length * 0.95) - 1]
}
export function summarize(samples: Sample[]) {
  if (!samples.length) throw new RangeError('Нет завершённых кадров')
  const intervals = samples.map(item => item.intervalMs)
  const frames = samples.map(item => item.frameMs)
  const interval = mean(intervals)
  return {
    fps: 1000 / interval, frame: mean(frames), p95Frame: p95(frames),
    render: mean(samples.map(item => item.renderMs)),
    interval, p95Interval: p95(intervals),
  }
}

// Во второй половине меняем порядок на обратный. Все варианты получают те же позы.
export function plan(scene: Scene): Job[][] {
  const order = [...scene.variants, ...[...scene.variants].reverse()]
  return order.map((variant, block) => {
    const jobs: Job[] = []
    for (let index = -WARMUP; index < BLOCK; index++) {
      const step = Math.floor(block / scene.variants.length)*BLOCK + index
      const t = step / 60 * scene.speed * 0.48
      const pose = {
        ...scene.model,
        roll: scene.model.roll + t,
        pitch: scene.model.pitch + 0.26*(Math.sin(2*(scene.phase+t)) - Math.sin(2*scene.phase)),
      }
      jobs.push({...variant, block, index, step, pose})
    }
    return jobs
  })
}

// Соседние отметки времени всегда принадлежат одному потоку.
// Последний интервал закрывается отдельным rAF без отрисовки.
export class Recorder {
  readonly frames: RecordFrame[] = []
  private pending?: { job: Job, timing: Timings, at: number, origin: number }
  frame(job: Job, timing: Timings, at: number, origin: number) {
    this.end(at)
    if (job.index >= 0) this.pending = {job, timing, at, origin}
  }
  end(at: number) {
    if (!this.pending) return
    const {job, timing, at: previous, origin} = this.pending
    this.frames.push({job, ...timing, started: origin+previous, intervalMs: at-previous, ui: []})
    this.pending = undefined
  }
}

// Относим таймер к кадру по плановому сроку срабатывания. У окна и воркера
// разные начала отсчёта performance.now(), поэтому используем время с timeOrigin.
export function assignProbes(frames: RecordFrame[], probes: Probe[]) {
  let index = 0
  for (const f of frames) {
    const end = f.started + f.intervalMs
    while (index < probes.length && probes[index].deadline < end) {
      const probe = probes[index++]
      if (probe.deadline >= f.started) f.ui.push(probe.delay)
    }
  }
}

export function toCSV({scene, memory, frames}: Result) {
  const lines = [
    'engine,thread,block,pose,size,radius,gap_rad,view,color,speed,pitch,roll,render_ms,frame_ms,interval_ms,buffer_bytes,active_pixel_bytes,wasm_linear_bytes,ui_timer_period_ms,ui_delay_samples_ms,simd_lanes',
  ]
  for (const {job, renderMs, frameMs, intervalMs, ui} of frames) {
    const {engine, thread, block, step, pose} = job
    const m = memory[thread]!
    lines.push([names[engine],thread,block+1,step+1,scene.size,
      pose.radius,pose.gap,pose.view,pose.color,scene.speed,pose.pitch,pose.roll,
      renderMs,frameMs,intervalMs,m[engine],m.activePixels,
      engine === 'wasm' ? m.linear : engine === 'simd' ? m.simdLinear : '',
      TIMER_MS, ui.join('|'), engine === 'simd' ? 4 : engine === 'wasm' ? 1 : ''].join(','))
  }
  return lines.join('\r\n')+'\r\n'
}
