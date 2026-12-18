import type { Modules } from './renderer.js'
import RenderWorker from './render.worker?worker&inline'
import type { FromWorker, Output, ToWorker } from './loop.js'

// В автономной сборке Vite встраивает код воркера в основной скрипт.
// Второй холст передаётся только один раз и дальше принадлежит воркеру.
export function connectWorker(
  canvas: HTMLCanvasElement, modules: Modules,
  receive: (event: Output) => void, image: (blob: Blob | null, size: number) => void,
  failure: (message: string) => void,
) {
  return new Promise<Worker | null>(resolve => {
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' ||
        typeof canvas.transferControlToOffscreen !== 'function') {
      resolve(null)
      return
    }
    let worker: Worker | undefined
    let ready = false, closed = false
    const timer = setTimeout(() => fail('Истекло время запуска Worker'),8000)
    function fail(message: string) {
      if (closed) return
      closed = true
      clearTimeout(timer)
      worker?.terminate()
      if (ready) failure(message)
      else {
        console.warn('Web Worker недоступен.',message)
        resolve(null)
      }
    }
    try {
      worker = new RenderWorker()
      worker.onerror = event => {
        event.preventDefault()
        fail(event.message)
      }
      worker.onmessageerror = () => fail('Ошибка передачи данных')
      worker.onmessage = ({data}: MessageEvent<FromWorker>) => {
        if (closed) return
        switch (data.type) {
          case 'ready':
            ready = true
            clearTimeout(timer)
            resolve(worker!)
            break
          case 'error': fail(data.message); break
          case 'image': image(data.blob,data.size); break
          default: receive(data)
        }
      }
      const surface = canvas.transferControlToOffscreen()
      const init: ToWorker = {type:'init', canvas:surface, modules}
      worker.postMessage(init,[surface])
    } catch (error) {
      fail(String(error))
    }
  })
}
