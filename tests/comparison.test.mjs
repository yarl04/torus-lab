import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { TypeScriptTorus } from '../.test-build/torus.js'
import { Recorder, BLOCK, WARMUP, plan, configurations, assignProbes, summarize, p95, toCSV } from '../.test-build/metrics.js'

const { instance } = await WebAssembly.instantiate(
  readFileSync(new URL('../public/torus.wasm', import.meta.url)), {env: Math}
)
const wasm = instance.exports
const model = { pitch: -0.78, roll: 0.55, radius: 0.42, gap: 0, view: 0, color: 0 }
const scene = { model, speed: 1.3, phase: 0.35, size: 720, variants: configurations({engine:'wasm',thread:'main'},['wasm','ts'],true) }

test('Пиксели совпадают с C с допуском на промежуточную точность чисел', () => {
  const ts = new TypeScriptTorus()
  for (const size of [240,480,720,1280]) {
    const actual = ts.resize(size)
    const expected = new Uint8ClampedArray(wasm.memory.buffer, wasm.framebuffer(), size*size*4)
    for (let i=0; i<6; i++) {
      const pose = {
        pitch: -0.8+i*0.15, roll: 0.55+i*0.5, radius: 0.2+0.12*i,
        gap: i%2 ? Math.PI/2 : 0, view: i%3, color: i%4,
      }
      const n = wasm.render(size,pose.pitch,pose.roll,pose.radius,pose.gap,pose.view,pose.color)
      assert.equal(ts.render(pose), n)
      let total = 0, outliers = 0
      for (let j=0; j<actual.length; j++) {
        const d = Math.abs(actual[j]-expected[j])
        total += d
        if (d > 3) outliers++
      }
      // На границе силуэта допустимы единичные различия покрытия пикселей.
      assert.ok(outliers / actual.length < 0.00005)
      assert.ok(total / actual.length < 0.01)
    }
  }
})

test('У TS переиспользуются массивы. У Wasm постоянный резерв', () => {
  const ts = new TypeScriptTorus()
  const a = ts.resize(480)
  const before = ts.bufferBytes
  assert.equal(a.buffer, ts.resize(480).buffer)
  assert.equal(ts.render(model), 36864)
  ts.resize(960)
  assert.equal(ts.bufferBytes-before, 8*(960**2-480**2))
  assert.equal(wasm.buffer_bytes(), 8*1280**2 + 2*97*32 + (193+97)*8)
  assert.ok(wasm.buffer_bytes() <= wasm.memory.buffer.byteLength)
  assert.equal(ts.render({...model, gap: -1}), 0)
  assert.throws(() => ts.resize(1281), RangeError)
})

test('p95 берёт элемент ближайшего ранга и не сортирует исходный массив', () => {
  const values = Array.from({length: 120}, (_,i) => 120-i)
  assert.equal(p95(values),114)
  assert.equal(values[0],120)
  assert.equal(p95([3]),3)
  assert.equal(p95([1,100,2]),100)
  assert.throws(() => p95([]))
})

test('FPS считается по реальным интервалам, p95 кадра по времени отрисовки', () => {
  assert.deepEqual(summarize([
    {renderMs: 1, frameMs: 3, intervalMs: 10},
    {renderMs: 3, frameMs: 5, intervalMs: 30},
  ]), {fps: 50, frame: 4, render: 2, interval: 20, p95Frame: 5, p95Interval: 30})
})

test('Восемь серий покрывают одни и те же 120 поз в четырёх режимах', () => {
  for (const first of scene.variants) {
    const variants = configurations(first,['wasm','ts'],true)
    const blocks = plan({...scene,variants})
    assert.equal(blocks.length,8)
    const order = blocks.map(([{engine,thread}]) => ({engine,thread}))
    assert.deepEqual(order,[...variants,...variants.toReversed()])
    assert.deepEqual(order[0],first)
    const poses = variants.map(v => blocks.flat().filter(j => j.engine===v.engine &&
      j.thread===v.thread && j.index>=0).map(j=>j.pose))
    for (const sequence of poses) {
      assert.equal(sequence.length,120)
      assert.deepEqual(sequence,poses[0])
      assert.deepEqual(sequence[0],model)
    }
  }
})

test('Нет OffscreenCanvas или Wasm — остаются доступные режимы', () => {
  const local = configurations({engine:'wasm',thread:'main'},['wasm','ts'],false)
  assert.deepEqual(local.map(v => v.engine),['wasm','ts'])
  assert.ok(local.every(v=>v.thread==='main'))
  assert.equal(plan({...scene,variants:local}).length,4)
  const ts = configurations({engine:'ts',thread:'worker'},['ts'],true)
  assert.deepEqual(ts.map(v => v.thread),['worker','main'])
  assert.ok(ts.every(v=>v.engine==='ts'))
  assert.equal(configurations({engine:'ts',thread:'main'},['ts'],false).length,1)
})

test('Границы серий, часы потоков, прогрев и CSV из 480 записей', () => {
  const recorder = new Recorder()
  let origin = 10000
  for (const jobs of plan(scene)) {
    assert.equal(jobs.length,BLOCK+WARMUP)
    let t = 0
    for (const job of jobs) {
      const warmup = job.index < 0
      recorder.frame(job,{renderMs:2,frameMs:warmup?85:4},t,origin)
      t += warmup ? 100 : job.engine === 'ts' ? 10 : 20
    }
    recorder.end(t)
    origin += t + 300
  }
  assert.equal(recorder.frames.length,480)
  for (const f of recorder.frames) {
    assert.equal(f.intervalMs, f.job.engine === 'ts' ? 10 : 20)
    assert.equal(f.frameMs,4)
  }
  assert.equal(recorder.frames[0].started,10000+WARMUP*100)
  const mem = {wasm:1234, ts:456, activePixels:100, linear:2048}
  const lines = toCSV({scene,frames:recorder.frames,memory:{main:mem,worker:mem}}).trim().split('\r\n')
  assert.equal(lines.length,481)
  assert.equal(lines[1].split(',').length,lines[0].split(',').length)
  assert.equal(lines.filter(l=>l.includes(',worker,')).length,240)
  assert.equal(lines.filter(l=>l.includes(',main,')).length,240)
})

test('Задержка таймера привязана к запланированному сроку и не попадает в прогрев', () => {
  const frames = [1000,1010,1100].map(started => ({started,intervalMs:10,ui:[]}))
  assignProbes(frames,[
    {deadline:999,delay:99},{deadline:1000,delay:18},{deadline:1009,delay:1},
    {deadline:1010,delay:4},{deadline:1090,delay:13},{deadline:1105,delay:3},
  ])
  assert.deepEqual(frames.map(f=>f.ui),[[18,1],[4],[3]])
})
