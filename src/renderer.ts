import { TypeScriptTorus } from './torus.js'

export type Engine = 'wasm' | 'simd' | 'ts'
export type Modules = Record<'wasm'|'simd', WebAssembly.Module | null>

export type Model = {
  pitch: number
  roll: number
  radius: number
  gap: number
  view: number
  color: number
}

interface TorusModule extends WebAssembly.Exports {
  memory: WebAssembly.Memory
  max_side(): number
  framebuffer(): number
  buffer_bytes(): number
  lanes(): number
  render(size: number, pitch: number, roll: number, r: number,
         gap: number, view: number, color: number): number
}

// Если браузер не поддерживает SIMD, ошибка компиляции отключит только эту сборку.
async function compileOne(id: string, file: string): Promise<WebAssembly.Module | null> {
  try {
    const embedded = document.getElementById(id)?.textContent?.trim()
    if (embedded) {
      return await WebAssembly.compile(Uint8Array.from(atob(embedded), c => c.charCodeAt(0)))
    }
    const response = await fetch(import.meta.env.BASE_URL + file)
    if (!response.ok) throw new Error('HTTP ' + response.status)
    return response.headers.get('content-type')?.split(';')[0] === 'application/wasm'
      ? await WebAssembly.compileStreaming(response)
      : await WebAssembly.compile(await response.arrayBuffer())
  } catch (error) {
    console.warn('Недоступен модуль ' + file, error)
    return null
  }
}

export async function compileWasm(): Promise<Modules> {
  const [wasm,simd] = await Promise.all([
    compileOne('wasm-data','torus.wasm'), compileOne('simd-data','torus-simd.wasm'),
  ])
  return {wasm,simd}
}

function instantiate(module: WebAssembly.Module | null, lanes: 1 | 4) {
  if (!module) return null
  try {
    const api = new WebAssembly.Instance(module,{env:{sin:Math.sin,cos:Math.cos}}).exports as TorusModule
    if (api.lanes() !== lanes) throw new Error('Неверный вариант Wasm')
    return api
  } catch (error) {
    console.warn('Не удалось создать экземпляр Wasm',error)
    return null
  }
}

export function createRenderer(
  canvas: HTMLCanvasElement | OffscreenCanvas, modules: Modules
) {
  const wasm = instantiate(modules.wasm,1)
  const simd = instantiate(modules.simd,4)
  const available: Engine[] = []
  if (wasm) available.push('wasm')
  if (simd) available.push('simd')
  available.push('ts')
  const ts = new TypeScriptTorus()
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas 2D недоступен')
  const ctx = context
  const images: Partial<Record<Engine,ImageData>> = {}

  function resize(size: number) {
    const max = Math.min(wasm?.max_side() ?? 1280,simd?.max_side() ?? 1280)
    if (!Number.isInteger(size) || size < 1 || size > max) {
      throw new RangeError('Размер кадра вне поддерживаемого диапазона')
    }
    canvas.width = canvas.height = size
    images.ts = new ImageData(ts.resize(size), size, size)
    for (const [engine,api] of [['wasm',wasm],['simd',simd]] as const) {
      if (!api) continue
      const rgba = new Uint8ClampedArray(api.memory.buffer, api.framebuffer(), size*size*4)
      images[engine] = new ImageData(rgba, size, size)
    }
    return images.ts.data.byteLength
  }

  function memory() {
    return {
      wasm: wasm?.buffer_bytes() ?? 0,
      simd: simd?.buffer_bytes() ?? 0,
      ts: ts.bufferBytes,
      linear: wasm?.memory.buffer.byteLength ?? 0,
      simdLinear: simd?.memory.buffer.byteLength ?? 0,
      activePixels: canvas.width * canvas.height * 8,
    }
  }

  function draw(engine: Engine, model: Model) {
    const image = images[engine]
    if (!image) throw new Error('Нет буфера ' + engine)
    const { pitch, roll, radius, gap, view, color } = model
    const size = canvas.width
    const api = engine === 'simd' ? simd : wasm
    const start = performance.now()
    const triangles = engine === 'ts' ? ts.render(model)
      : api!.render(size,pitch,roll,radius,gap,view,color)
    const rendered = performance.now()
    if (!triangles) throw new Error('Рендерер отклонил параметры кадра')
    ctx.putImageData(image, 0, 0)
    return { triangles, renderMs: rendered-start, frameMs: performance.now()-start }
  }
  return { resize, draw, memory, available }
}

export type Renderer = ReturnType<typeof createRenderer>
export type BufferUsage = ReturnType<Renderer['memory']>
