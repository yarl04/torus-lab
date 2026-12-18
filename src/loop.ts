import type { Modules, Engine, Model, Renderer, BufferUsage } from './renderer.js'
import type { Job, Timings } from './metrics.js'

type Live = {
  type: 'live', engine: Engine, model: Model, phase: number,
  speed: number, moving: boolean
}
export type Start = (Live | { type: 'block', jobs: Job[] }) & { id: number, size: number }
export type Command = Start | { type: 'stop' }
export type Drawn = {
  type: 'drawn', id: number, at: number, origin: number, pose: Model, phase: number,
  timing: Timings & { triangles: number }, index: number, memory?: BufferUsage
}
export type Output = Drawn | { type: 'end', id: number, at: number }
export type ToWorker = Command | { type: 'init', canvas: OffscreenCanvas, modules: Modules }
  | { type: 'png' }
export type FromWorker = Output | { type: 'ready' } | { type: 'error', message: string }
  | { type: 'image', blob: Blob | null, size: number }

export function advance(model: Model, phase: number, seconds: number, speed: number) {
  const delta = seconds * speed * 0.48
  model.pitch += 0.26 * (Math.sin(2*(phase + delta)) - Math.sin(2*phase))
  model.roll = (model.roll + delta) % (2*Math.PI)
  return (phase + delta) % (2*Math.PI)
}

// Общая реализация для окна и DedicatedWorker. Каждый поток сам планирует
// следующий кадр. Подтверждения и пересылка RGBA от окна не требуются.
export function createLoop(renderer: Renderer, emit: (event: Output) => void) {
  let handle: number | null = null
  let size = 0
  let task: Start | null = null
  let last = 0, index = 0

  function tick() {
    handle = null
    const current = task
    if (!current) return
    const at = performance.now()
    const { id } = current
    let pose: Model, engine: Engine, phase = 0
    if (current.type === 'block') {
      const job = current.jobs[index]
      if (!job) {
        task = null
        emit({type:'end',id,at})
        return
      }
      pose = job.pose
      engine = job.engine
    } else {
      pose = current.model
      engine = current.engine
      if (last && current.moving) {
        current.phase = advance(pose,current.phase,Math.min((at-last)/1000,0.1),current.speed)
      }
      phase = current.phase
    }
    last = at
    const timing = renderer.draw(engine,pose)
    const memory = index === 0 ? renderer.memory() : undefined
    emit({type:'drawn', id, at, origin:performance.timeOrigin, pose, phase, timing, index, memory})
    if (task !== current) return
    index++
    if (current.type === 'block' || current.moving) handle = requestAnimationFrame(tick)
  }

  return (command: Command) => {
    if (command.type === 'stop') {
      if (handle !== null) cancelAnimationFrame(handle)
      task = handle = null
      return
    }
    if (size !== command.size) {
      size = command.size
      renderer.resize(size)
    }
    task = command
    last = index = 0
    if (handle === null) handle = requestAnimationFrame(tick)
  }
}
