import './style.css'
import { compileWasm, createRenderer, type Model, type Engine, type BufferUsage } from './renderer.js'
import { BLOCK, WINDOW, configurations, plan, Recorder, TIMER_MS, assignProbes, summarize,
  type Thread, type Scene, type Probe, type Sample, type Job } from './metrics.js'
import { advance, createLoop, type Start, type Command, type Output, type Drawn } from './loop.js'
import { connectWorker } from './worker-client.js'
import { present } from './results.js'

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const canvas = get<HTMLCanvasElement>('torus')
const remoteCanvas = get<HTMLCanvasElement>('worker-canvas')
const stage = get('stage')
const help = get<HTMLDialogElement>('help')
const radius = get<HTMLInputElement>('radius')
const cut = get<HTMLInputElement>('cut')
const speed = get<HTMLInputElement>('speed')
const size = get<HTMLSelectElement>('resolution')
const views = document.querySelectorAll<HTMLButtonElement>('.view')
const colors = document.querySelectorAll<HTMLInputElement>('.palette input')
const axes = [...document.querySelectorAll<SVGGElement>('#axes g')].map(group => ({
  line: group.querySelector('line')!,
  label: group.querySelector('text')!,
  color: group.getAttribute('fill')!,
}))
const number = (n: number, digits = 0) => n.toLocaleString('ru-RU', {
  minimumFractionDigits: digits, maximumFractionDigits: digits,
})

// Небольшой индикатор осей повторяет две матрицы поворота из torus.c.
function updateAxes(pitch: number, roll: number) {
  const a = Math.cos(pitch), b = Math.sin(pitch), c = Math.cos(roll), d = Math.sin(roll)
  // Локальные X и Y проходят через меридианы 30° и 120°.
  // Тогда их проекции различимы и в исходном ракурсе.
  const k = Math.sqrt(3) / 2
  const directions = [
    [k*c - 0.5*d*a, k*d + 0.5*c*a],
    [-0.5*c - k*d*a, -0.5*d + k*c*a],
    [d*b, -c*b],
  ]
  axes.forEach(({ line, label, color }, i) => {
    const [x,y] = directions[i]
    line.style.stroke = color
    line.setAttribute('x2', String(34*x))
    line.setAttribute('y2', String(-34*y))
    label.setAttribute('x', String(44*x))
    label.setAttribute('y', String(-44*y))
    label.style.opacity = Math.hypot(x,y) < 0.26 ? '0' : '1'
  })
}

async function start() {
  const modules = await compileWasm()
  const renderer = createRenderer(canvas,modules)
  const local = createLoop(renderer, receive)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const defaults: Model = { pitch: -0.78, roll: 0.55, gap: 0, radius: 0.42, view: 0, color: 0 }
  const model = { ...defaults }
  let playing = !reduced.matches
  let drag: { pointer: number, x: number, y: number } | null = null
  let phase = 0
  const engines = document.querySelectorAll<HTMLButtonElement>('[data-engine]')
  const threads = document.querySelectorAll<HTMLButtonElement>('[data-thread]')
  const results = get<HTMLDialogElement>('results')
  const compare = get<HTMLButtonElement>('compare')
  const lastResult = get('last-result')
  const shot = get<HTMLButtonElement>('shot')
  const samples: Sample[] = []
  let previous: Drawn | null = null
  const scope = get<HTMLSelectElement>('scope')
  const hasScalar = renderer.available.includes('wasm')
  const hasSIMD = renderer.available.includes('simd')
  if (!hasScalar) modules.wasm = null
  if (!hasSIMD) modules.simd = null
  let engine: Engine = renderer.available[0]
  let thread: Thread = 'main'
  let active: Thread = 'main'
  let generation = 0, refresh = 0, lastCount = 0, noticeTimer = 0
  let probeTimer = 0, watchdog = 0
  let benchmark: {
    scene: Scene, blocks: Job[][], block: number, record: Recorder,
    probes: Probe[], memory: Partial<Record<Thread,BufferUsage>>
  } | null = null

  const running = () => playing && !drag && !document.hidden && !help.open && !results.open
  let worker = await connectWorker(remoteCanvas,modules,receive,downloadImage,workerFailed)

  function notify(message: string) {
    clearTimeout(noticeTimer)
    get('notice').textContent = message
    get('notice').hidden = false
    noticeTimer = window.setTimeout(() => { get('notice').hidden = true }, 4800)
  }

  function showMode(selected: Engine, execution: Thread) {
    engines.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.engine === selected)))
    threads.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.thread === execution)))
    get('engine-label').textContent = selected === 'wasm' ? 'Wasm' : selected === 'simd' ? 'Wasm SIMD' : 'TypeScript'
    canvas.hidden = execution !== 'main'
    remoteCanvas.hidden = execution !== 'worker'
  }

  function send(target: Thread, command: Command) {
    if (target === 'main') local(command)
    else worker?.postMessage(command)
  }

  function dispatch(target: Thread, command: Start) {
    if (active !== target) send(active,{type:'stop'})
    active = target
    showMode(command.type === 'live' ? command.engine : command.jobs[0].engine, target)
    send(target,command)
    clearTimeout(watchdog)
    if (target === 'worker') armWatchdog()
  }

  function armWatchdog() {
    clearTimeout(watchdog)
    watchdog = window.setTimeout(() => workerFailed('Превышено время ожидания кадра'), 6000)
  }

  function clearStats() {
    samples.length = 0
    previous = null
    refresh = 0
    get('p95').textContent = '— мс'
    get('timing').textContent = '— мс'
    get('fps').textContent = running() ? '— FPS' : drag ? 'Вручную' : 'Пауза'
    get('state').classList.toggle('paused', !running())
  }

  function showStats(values: Sample[]) {
    if (!values.length) return
    const metrics = summarize(values)
    get('fps').textContent = number(metrics.fps, 1) + ' FPS'
    get('timing').textContent = number(metrics.frame, 2) + ' мс'
    get('p95').textContent = number(metrics.p95Frame, 2) + ' мс'
  }

  // Новая команда заменяет незавершённое состояние. Сообщения от старого
  // рендерера после смены режима не меняют ни позу, ни статистику.
  function syncMotion() {
    if (benchmark) return
    generation++
    clearTimeout(watchdog)
    get('play-label').textContent = playing ? 'Пауза' : 'Продолжить'
    get('play-icon').setAttribute('d', playing ? 'M5 4h5v16H5zM14 4h5v16h-5z' : 'M6 3l15 9-15 9z')
    clearStats()
    if (document.hidden) {
      send(active,{type:'stop'})
      return
    }
    shot.disabled = true
    dispatch(thread,{
      type:'live',id:generation,size:Number(size.value),engine,model:{...model},phase,
      speed:speed.valueAsNumber, moving:running(),
    })
  }

  function receive(event: Output) {
    if (event.id !== generation) return
    if (active === 'worker') {
      clearTimeout(watchdog)
      if (event.type === 'drawn' && (benchmark || running())) armWatchdog()
    }
    if (event.type === 'end') {
      if (!benchmark) return
      benchmark.record.end(event.at)
      benchmark.block++
      if (benchmark.block === benchmark.blocks.length) {
        finishComparison(true)
      } else {
        runBlock()
      }
      return
    }
    const {at,pose,timing,memory} = event
    if (memory) {
      const current = benchmark ? benchmark.blocks[benchmark.block][0].engine : engine
      get('memory').textContent = number(memory[current] / 2**20, 2) + ' МиБ'
      if (benchmark) benchmark.memory[active] = memory
    }
    if (timing.triangles !== lastCount) {
      get('tris').textContent = number(timing.triangles)
      lastCount = timing.triangles
    }
    updateAxes(pose.pitch,pose.roll)
    if (benchmark) {
      const {blocks,block,record} = benchmark
      const jobs = blocks[block]
      const job = jobs[event.index]
      record.frame(job,timing,at,event.origin)
      if (job.index % 8 === 0 || job.index === BLOCK-1) {
        const done = block * jobs.length + event.index+1
        get<HTMLProgressElement>('progress-bar').value = 100*done/(blocks.length*jobs.length)
        get('benchmark-phase').textContent = job.index < 0 ? 'Прогрев' : 'Кадр ' + (job.index+1) + '/' + BLOCK
        if (job.index > 0) showStats(record.frames.slice(-job.index))
      }
      return
    }
    Object.assign(model,pose)
    phase = event.phase
    if (!previous) {
      shot.disabled = false
      get('timing').textContent = number(timing.frameMs, 2) + ' мс'
      refresh = at
    } else {
      samples.push({ intervalMs: at-previous.at, ...previous.timing })
      if (samples.length > WINDOW) samples.shift()
      if (at-refresh >= 450) {
        showStats(samples)
        refresh = at
      }
    }
    previous = event
  }

  function lockControls(locked: boolean) {
    for (const selector of ['header','aside','#torus','#worker-canvas','.switch','.actions']) {
      document.querySelector<HTMLElement>(selector)!.inert = locked
    }
    document.body.classList.toggle('testing', locked)
    get('progress').hidden = !locked
    if (locked) get('stop').focus({preventScroll:true})
  }

  // Одинаковая проверка очереди задач окна в обеих конфигурациях.
  // Время ожидания самого setTimeout вычитается из результата.
  function probe() {
    const deadline = performance.timeOrigin + performance.now() + TIMER_MS
    probeTimer = window.setTimeout(() => {
      if (!benchmark) return
      const delay = Math.max(0, performance.timeOrigin+performance.now()-deadline)
      benchmark.probes.push({deadline,delay})
      probe()
    }, TIMER_MS)
  }

  function variants() {
    return configurations({engine,thread},renderer.available,!!worker,scope.value === 'pair')
  }

  function startComparison() {
    if (benchmark || variants().length < 2) return
    if (results.open) results.close()
    get('notice').hidden = true
    drag = null
    const scene = {model:{...model}, phase, speed:speed.valueAsNumber, size:Number(size.value), variants:variants()}
    benchmark = {scene, blocks:plan(scene), block:0, record:new Recorder(), probes:[], memory:{}}
    lockControls(true)
    if (innerWidth <= 800) stage.scrollIntoView({block:'center'})
    probe()
    runBlock()
  }

  function runBlock() {
    const {blocks,block,scene} = benchmark!
    const jobs = blocks[block]
    const first = jobs[0]
    const name = first.engine === 'ts' ? 'TS' : first.engine === 'simd' ? 'SIMD' : 'Wasm'
    const place = first.thread === 'main' ? 'Основной' : 'Worker'
    get('benchmark-name').textContent = name + ' · ' + place + ' · ' + (block+1) + '/' + blocks.length
    get('benchmark-phase').textContent = 'Прогрев'
    get<HTMLProgressElement>('progress-bar').value = 100 * block/blocks.length
    clearStats()
    get('state').classList.remove('paused')
    get('fps').textContent = '— FPS'
    dispatch(first.thread,{type:'block',jobs,id:++generation,size:scene.size})
  }

  function finishComparison(completed: boolean) {
    const run = benchmark
    if (!run) return
    clearTimeout(probeTimer)
    clearTimeout(watchdog)
    send(active,{type:'stop'})
    benchmark = null
    lockControls(false)
    showMode(engine,thread)
    compare.focus({preventScroll:true})
    if (completed) {
      assignProbes(run.record.frames,run.probes)
      present({scene:run.scene,memory:run.memory,frames:run.record.frames})
      lastResult.hidden = false
      results.querySelector('details')!.open = false
      results.showModal()
      results.scrollTop = 0
    }
    syncMotion()
  }

  function availability() {
    const workerButton = get<HTMLButtonElement>('worker-mode')
    workerButton.disabled = !worker
    workerButton.title = worker ? 'Вывод в OffscreenCanvas' : 'Web Worker с OffscreenCanvas недоступен'
    scope.disabled = !hasSIMD || !hasScalar
    if (scope.disabled) scope.value = 'all'
    compare.disabled = variants().length < 2
    compare.title = compare.disabled ? 'Для сравнения нужны два режима' :
      scope.value === 'pair' ? 'Сравнить Wasm и SIMD в выбранном потоке' :
      'Сравнить все доступные режимы'
  }

  function workerFailed(message: string) {
    worker?.terminate()
    worker = null
    thread = 'main'
    drag = null
    if (benchmark) finishComparison(false)
    else syncMotion()
    availability()
    notify('Worker остановлен. Продолжаем в основном потоке.')
    console.warn(message)
  }

  engines.forEach(button => {
    const id = button.dataset.engine as Engine
    button.disabled = !renderer.available.includes(id)
    if (button.disabled) button.title = 'Модуль недоступен в этом браузере или не загрузился'
    button.onclick = () => {
      if (engine === id) return
      engine = id
      syncMotion()
    }
  })
  threads.forEach(button => {
    const id = button.dataset.thread as Thread
    button.onclick = () => {
      if (id === thread || (id === 'worker' && !worker)) return
      thread = id
      drag = null
      syncMotion()
    }
  })
  availability()
  if (!worker) notify('OffscreenCanvas в Worker недоступен. Выбран основной поток.')
  if (!hasSIMD && hasScalar) notify('SIMD недоступен. Можно сравнить Wasm и TypeScript.')
  if (!hasScalar) notify('Обычный Wasm недоступен. Выберите один из доступных режимов.')
  scope.onchange = availability
  compare.onclick = startComparison
  get('again').onclick = () => {
    if (variants().length >= 2) startComparison()
    else { results.close(); notify('Для сравнения нужны два режима.') }
  }
  get('stop').onclick = () => finishComparison(false)
  lastResult.onclick = () => { results.showModal(); syncMotion() }
  get('dismiss').onclick = () => results.close()
  results.onclose = syncMotion
  function toggle() {
    playing = !playing
    syncMotion()
  }
  function updateControls() {
    model.radius = radius.valueAsNumber
    model.gap = cut.valueAsNumber * Math.PI / 180
    get('r-value').textContent = number(model.radius, 2)
    get('c-value').textContent = cut.value + '°'
    get('s-value').textContent = number(speed.valueAsNumber, 1) + '×'
    for (const input of [radius, cut, speed]) {
      const percent = 100*(input.valueAsNumber - Number(input.min))/(Number(input.max)-Number(input.min))
      input.style.setProperty('--percent', percent + '%')
    }
    views.forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.view) === model.view)))
    colors[model.color].checked = true
    syncMotion()
  }
  function resize() {
    get('bytes').textContent = number(4*Number(size.value)**2 / 2**20, 2) + ' МиБ'
  }
  function reset() {
    Object.assign(model, defaults)
    phase = 0
    playing = !reduced.matches
    radius.value = radius.defaultValue
    cut.value = cut.defaultValue
    speed.value = speed.defaultValue
    size.value = '720'
    resize()
    updateControls()
  }

  views.forEach(button => button.onclick = () => {
    model.view = Number(button.dataset.view)
    updateControls()
  })
  colors.forEach(input => input.onclick = () => {
    model.color = Number(input.value)
    model.view = 0
    updateControls()
  })
  for (const input of [radius, cut, speed]) input.oninput = updateControls
  size.onchange = () => { resize(); syncMotion() }
  get('play').onclick = toggle
  get('step').onclick = () => {
    playing = false
    phase = advance(model,phase,1/60,speed.valueAsNumber)
    syncMotion()
  }
  get('reset').onclick = reset
  get('about').onclick = () => { help.showModal(); syncMotion() }
  help.onclose = syncMotion
  get('close').onclick = () => help.close()
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && benchmark) {
      finishComparison(false)
      notify('Сравнение остановлено при смене вкладки. Запустите его ещё раз.')
    }
    syncMotion()
  })
  reduced.addEventListener('change', () => { playing = !reduced.matches; syncMotion() })

  for (const canvas of [get<HTMLCanvasElement>('torus'), remoteCanvas]) {
    canvas.onpointerdown = event => {
      if (drag || event.button !== 0) return
      canvas.setPointerCapture(event.pointerId)
      drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY }
      syncMotion()
    }
    canvas.onpointermove = event => {
      if (!drag || drag.pointer !== event.pointerId) return
      const factor = Math.PI / canvas.clientWidth
      model.roll += factor*(event.clientX - drag.x)
      model.pitch += factor*(event.clientY - drag.y)
      drag.x = event.clientX
      drag.y = event.clientY
      syncMotion()
    }
    canvas.onlostpointercapture = event => {
      if (drag?.pointer !== event.pointerId) return
      drag = null
      syncMotion()
    }
    canvas.onkeydown = event => {
      if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return
      event.preventDefault()
      const angle = Math.PI / 36
      if (event.key === 'ArrowLeft') model.roll -= angle
      if (event.key === 'ArrowRight') model.roll += angle
      if (event.key === 'ArrowUp') model.pitch -= angle
      if (event.key === 'ArrowDown') model.pitch += angle
      syncMotion()
    }
  }

  function expand() {
    const on = stage.classList.toggle('expanded')
    get('expand').setAttribute('aria-pressed', String(on))
    get('expand').title = on ? 'Свернуть модель' : 'Развернуть модель'
    get('expand').setAttribute('aria-label', get('expand').title)
    get('corners').setAttribute('d', on
      ? 'M10 4v6H4m16 0h-6V4M4 14h6v6m4 0v-6h6'
      : 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6')
    get('heading').closest('aside')!.inert = on
    document.querySelector('header')!.inert = on
  }
  get('expand').onclick = expand
  window.onkeydown = event => {
    if (help.open || results.open) return
    if (benchmark) {
      if (event.key === 'Escape') finishComparison(false)
      return
    }
    if (event.key === 'Escape' && stage.classList.contains('expanded')) expand()
    if (event.code === 'Space' && !event.repeat && (event.target === document.body || event.target === canvas || event.target === remoteCanvas)) {
      event.preventDefault()
      toggle()
    }
  }
  function downloadImage(blob: Blob | null, side: number) {
    if (!blob) { notify('Не удалось сохранить кадр'); return }
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = 'torus-' + side + '.png'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 5000)
  }
  shot.onclick = () => {
    if (thread === 'worker') worker?.postMessage({type:'png'})
    else {
      const side = canvas.width
      canvas.toBlob(blob => downloadImage(blob,side))
    }
  }
  reset()
}

start().catch(error => {
  get('error').hidden = false
  get('error').textContent = 'Не удалось запустить рендерер. Откройте автономное демо или запустите проект через npm run dev. ' + error.message
  console.error(error)
})
