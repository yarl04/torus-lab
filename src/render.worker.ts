import { createRenderer } from './renderer.js'
import { createLoop, type ToWorker, type FromWorker } from './loop.js'

const send = (message: FromWorker) => self.postMessage(message)
let loop: ReturnType<typeof createLoop>
let surface: OffscreenCanvas

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  try {
    if (data.type === 'init') {
      if (typeof requestAnimationFrame !== 'function') throw new Error('Нет requestAnimationFrame в Worker')
      surface = data.canvas
      const renderer = createRenderer(surface,data.modules)
      for (const engine of ['wasm','simd'] as const) {
        if (data.modules[engine] && !renderer.available.includes(engine)) {
          throw new Error('В воркере не удалось запустить ' + engine)
        }
      }
      loop = createLoop(renderer,send)
      send({type:'ready'})
    } else if (data.type === 'png') {
      const size = surface.width
      surface.convertToBlob({type:'image/png'}).then(
        blob => send({type:'image',blob,size}),
        () => send({type:'image',blob:null,size}),
      )
    } else {
      loop(data)
    }
  } catch (error) {
    send({type:'error',message:String(error)})
  }
}
