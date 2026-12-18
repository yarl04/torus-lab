import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLoop } from '../.test-build/loop.js'

const pose = { pitch:-0.8,roll:0.55,radius:0.4,gap:0,view:0,color:0 }

function fixture(t) {
  const queue = new Map(), events = [], sizes = []
  let counter = 0
  globalThis.requestAnimationFrame = cb => { queue.set(++counter,cb); return counter }
  globalThis.cancelAnimationFrame = key => queue.delete(key)
  t.after(() => {
    delete globalThis.requestAnimationFrame
    delete globalThis.cancelAnimationFrame
  })
  const commands = createLoop({
    draw:()=>({frameMs:2,renderMs:1,triangles:36864}),
    memory:()=>({wasm:11,ts:12}),
    resize:n=>sizes.push(n)
  },e=>events.push(e))
  const tick = () => {
    assert.equal(queue.size,1)
    const [[key,cb]] = queue
    queue.delete(key)
    cb()
  }
  return {commands,events,tick,queue,sizes}
}
test('Пауза, замена команды до кадра, переключение размера и отмена цикла', t=>{
  const {commands,events,tick,queue,sizes} = fixture(t)
  const live = {type:'live',id:1,size:720,engine:'ts',model:{...pose},phase:0,speed:1,moving:true}
  commands(live)
  commands({...live,id:2,moving:false})
  tick()
  assert.equal(queue.size,0)
  assert.equal(events[0].id,2)
  commands({...live,size:480,id:3})
  tick()
  assert.equal(queue.size,1)
  commands({type:'stop'})
  assert.equal(queue.size,0)
  assert.deepEqual(sizes,[720,480])
})

test('Последний interval заканчивается на дополнительном rAF без нового draw', t=>{
  const {commands,events,tick,queue} = fixture(t)
  commands({type:'block',id:7,size:720,jobs:[{pose,engine:'ts'},{pose,engine:'ts'}]})
  tick();tick();tick()
  assert.deepEqual(events.map(e=>e.type),['drawn','drawn','end'])
  assert.equal(events[0].index,0)
  assert.equal(events[1].index,1)
  assert.equal(events[2].id,7)
  assert.equal(queue.size,0)
})
