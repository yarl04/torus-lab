import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { inspect } from '../scripts/inspect-wasm.mjs'
import { configurations, plan, Recorder, toCSV } from '../.test-build/metrics.js'

const load = name => new WebAssembly.Instance(
  new WebAssembly.Module(readFileSync(new URL('../public/'+name,import.meta.url))),
  {env:Math}
).exports
const scalar = load('torus.wasm')
const vector = load('torus-simd.wasm')
const pixels = (api,n) => Buffer.from(api.memory.buffer,api.framebuffer(),n*n*4)
const engines = ['wasm','simd','ts']
const model = { pitch:-0.8,roll:0.55,radius:0.42,gap:0,view:0,color:0 }
const scene = {model,phase:0,speed:1,size:720}

test('В скалярной сборке отсутствуют SIMD-инструкции. В векторной есть арифметика, маски и запись', () => {
  assert.equal(scalar.lanes(),1)
  assert.equal(vector.lanes(),4)
  assert.equal(inspect('torus.wasm').total,0)
  const {counts} = inspect('torus-simd.wasm')
  for (const op of ['f32x4.mul','f32x4.add','v128.bitselect','v128.load','v128.store']) {
    assert.ok(counts[op] > 0,op)
  }
  assert.equal(vector.buffer_bytes(),scalar.buffer_bytes())
})

test('50 пар RGBA-кадров совпадают побайтно, включая нечётные размеры и торцы', () => {
  for (const n of [1,3,7,63,255,480,719,720,960,1280]) {
    for (let i=0;i<5;i++) {
      const args=[n,-0.75+i*.22,.55-i*.6,.22+.1*i,i%2?1.09:0,i%3,i%4]
      const count = scalar.render(...args)
      assert.ok(count>0)
      assert.equal(vector.render(...args),count)
      assert.ok(pixels(scalar,n).equals(pixels(vector,n)),String(args))
    }
  }
})

test('Хвост кадра не затрагивает следующие байты массива цвета', () => {
  for (const n of [1,2,3,5,13,257,719]) {
    const guard = new Uint8Array(vector.memory.buffer,vector.framebuffer()+n*n*4,32)
    guard.fill(0x5a)
    vector.render(n,0.3,1.2,0.55,0.9,1,1)
    assert.ok(guard.every(value => value===0x5a))
  }
})

test('Сравнение Wasm и SIMD использует только выбранный поток, даже при активном TS', () => {
  for (const thread of ['main','worker']) {
    const variants = configurations({engine:'ts',thread},engines,true,true)
    assert.deepEqual(variants,[{engine:'wasm',thread},{engine:'simd',thread}])
    const blocks=plan({...scene,variants})
    assert.equal(blocks.length,4)
    assert.deepEqual(blocks[0].map(job=>job.pose),blocks[1].map(job=>job.pose))
  }
})

test('В полном CSV есть шесть режимов по 120 кадров с правильными признаками SIMD и памятью', () => {
  const variants = configurations({engine:'simd',thread:'worker'},engines,true)
  const rec=new Recorder()
  const run={...scene,variants}
  for (const jobs of plan(run)) {
    let time=0
    for (const job of jobs) {
      rec.frame(job,{frameMs:12,renderMs:11},time,0)
      time+=16
    }
    rec.end(time)
  }
  const memory={wasm:10,simd:11,ts:12,linear:20,simdLinear:21,activePixels:5}
  const [header,...lines]=toCSV({frames:rec.frames,scene:run,memory:{main:memory,worker:memory}}).trim().split('\r\n')
  assert.equal(lines.length,720)
  const columns=header.split(',')
  const rows=lines.map(line=>Object.fromEntries(line.split(',').map((v,i)=>[columns[i],v])))
  for (const thread of ['main','worker']) {
    for (const [engine,lanes,linear] of [['WebAssembly','1','20'],['WebAssembly SIMD','4','21'],['TypeScript','','']]) {
      const data=rows.filter(row=>row.engine===engine&&row.thread===thread)
      assert.equal(data.length,120)
      assert.ok(data.every(row=>row.simd_lanes===lanes && row.wasm_linear_bytes===linear))
      assert.equal(new Set(data.map(row=>row.pose)).size,120)
    }
  }
})

test('Без Worker или без SIMD в тест попадают только доступные варианты', () => {
  assert.equal(configurations({engine:'wasm',thread:'main'},engines,false).length,3)
  assert.equal(configurations({engine:'ts',thread:'main'},['wasm','ts'],true).length,4)
  assert.equal(configurations({engine:'ts',thread:'main'},['ts'],false).length,1)
})
