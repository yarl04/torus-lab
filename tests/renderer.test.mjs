import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const binary = readFileSync(new URL('../public/torus.wasm', import.meta.url))
const module = new WebAssembly.Module(binary)
const api = new WebAssembly.Instance(module, { env: Math }).exports
const size = 240
function frame({ pitch = 0, roll = 0, radius = 0.42, gap = 0, view = 0, color = 0 } = {}) {
  const count = api.render(size, pitch, roll, radius, gap, view, color)
  assert.equal(count, 2 * 192 * 96 + (gap ? 192 : 0))
  return new Uint32Array(api.memory.buffer, api.framebuffer(), size*size).slice()
}

test('Адрес и ёмкость RGBA-буфера для максимального кадра', () => {
  const pointer = api.framebuffer()
  assert.equal(pointer % 4, 0)
  assert.ok(api.max_side() >= 1280)
  assert.ok(pointer + 4*api.max_side()**2 <= api.memory.buffer.byteLength)
  assert.deepEqual(WebAssembly.Module.imports(module).map(i => i.name).sort(), ['cos', 'sin'])
})

test('У кольца прозрачный центр. Площадь проекции совпадает с формулой', () => {
  const pixels = frame()
  const at = (x,y) => pixels[y*size+x] >>> 24
  assert.equal(at(size/2, size/2), 0)
  assert.equal(at(size-1, 0), 0)
  assert.equal(at(size/2, size/6), 255)
  const expected = 4*Math.PI*0.42 * (0.465*size/1.42)**2
  const area = pixels.reduce((sum, pixel) => sum + (pixel !== 0), 0)
  assert.ok(Math.abs(area/expected - 1) < 0.01)
})

test('Наклон меняет силуэт, повторный кадр воспроизводится без следов', () => {
  const ring = frame()
  const edge = frame({ pitch: Math.PI/2 })
  assert.notDeepEqual(edge, ring)
  assert.equal(edge[size/2*size + size/2] >>> 24, 255)
  assert.deepEqual(frame(), ring)
})

test('Разрез открывает две заполненные грани', () => {
  const pixels = frame({ pitch: -Math.PI/4, gap: Math.PI/2 })
  const scale = 0.465 * size / 1.42
  for (const sign of [-1, 1]) {
    const x = Math.floor(size/2 + sign * scale * Math.SQRT1_2)
    const y = Math.floor(size/2 + 0.5 * scale)
    const pixel = pixels[y*size+x]
    assert.equal(pixel >>> 24, 255)
    assert.ok((pixel & 255) > 200 && ((pixel >>> 16) & 255) < 100)
  }
})

test('Режимы и цвет меняют результат при неизменной геометрии', () => {
  const pixels = frame()
  for (const opts of [{view:1}, {view:2}, {color:1}, {color:2}, {color:3}]) {
    const changed = frame(opts)
    assert.notDeepEqual(pixels, changed)
    assert.deepEqual(pixels.map(x => x >>> 24), changed.map(x => x >>> 24))
  }
})

test('Некорректные данные отклоняются до записи пикселей', () => {
  const pixels = frame()
  const valid = [size, 0, 0, 0.42, 0, 0, 0]
  for (const [index, value] of [[0,0],[0,1281],[1,NaN],[2,Infinity],[3,1],[4,-1],[5,3],[6,4]]) {
    const args = [...valid]
    args[index] = value
    assert.equal(api.render(...args), 0)
  }
  assert.deepEqual(new Uint32Array(api.memory.buffer, api.framebuffer(), size**2), pixels)
})

test('При вращении с тем же вырезом Wasm вызывает sin/cos только для матриц', () => {
  let calls = 0
  const env = {
    sin(x) { calls++; return Math.sin(x) },
    cos(x) { calls++; return Math.cos(x) },
  }
  const renderer = new WebAssembly.Instance(module, {env}).exports
  renderer.render(128, -0.8, 0.5, 0.42, 0, 0, 0)
  assert.ok(calls > 4)
  calls = 0
  renderer.render(128, -0.6, 0.8, 0.42, 0, 0, 0)
  assert.equal(calls, 4)
})
