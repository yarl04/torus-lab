import { summarize, toCSV, names, WARMUP, p95 } from './metrics.js'
import type { Result, RecordFrame, Thread } from './metrics.js'
import type { Engine } from './renderer.js'

const byId = (id: string) => document.getElementById(id)!
const format = (v: number, places = 2) => v.toLocaleString('ru-RU', {
  minimumFractionDigits: places, maximumFractionDigits: places
})
const label = {wasm:'Wasm', simd:'Wasm SIMD', ts:'TypeScript'}
const threads = {main:'Основной поток', worker:'Web Worker'}
const order: Engine[] = ['wasm','simd','ts']

function plot(a: RecordFrame[], b: RecordFrame[], labels: string[]) {
  const max = Math.max(1, ...a.map(s => s.frameMs), ...b.map(s => s.frameMs))
  const top = Math.ceil(max/5)*5
  const line = (values: RecordFrame[]) => values.map((value,i) =>
    (i * 560 / (values.length-1)).toFixed(2) + ',' + (88-84*value.frameMs/top).toFixed(2)
  ).join(' ')
  byId('trace-a').setAttribute('points', line(a))
  byId('trace-b').setAttribute('points', line(b))
  byId('series-a').textContent = labels[0]
  byId('series-b').textContent = labels[1]
  byId('plot-max').textContent = top + ' мс'
  document.querySelector('.chart svg')!.setAttribute('aria-label',
    'Время кадра. Синяя линия — ' + labels[0] + ', бирюзовая — ' + labels[1])
}

export function present(result: Result) {
  const {frames, memory, scene} = result
  const variants = [...scene.variants].sort((a,b) =>
    a.thread.localeCompare(b.thread) || order.indexOf(a.engine)-order.indexOf(b.engine))
  const data = variants.map(v => {
    const rows = frames.filter(f => f.job.engine === v.engine && f.job.thread === v.thread)
    const delays = rows.flatMap(row => row.ui)
    return {
      ...v, rows, ...summarize(rows), ui: delays.length ? p95(delays) : null,
      bytes: memory[v.thread]![v.engine]/2**20,
    }
  })
  const engines = [...new Set(data.map(v => v.engine))]
  const contexts = [...new Set(data.map(v => v.thread))]
  const view = ['Объём', 'Сетка', 'Нормали'][scene.model.view]
  byId('configuration').textContent = [
    scene.size + ' × ' + scene.size, view, 'r = ' + format(scene.model.radius),
    Math.round(scene.model.gap*180/Math.PI) + '°', format(scene.speed, 1) + '×',
  ].join('   ·   ')
  const count = data[0].rows.length
  byId('sample-size').textContent = 'По ' + count + ' кадров на режим'
  byId('method').textContent = 'Две серии по ' + count/2 + ' кадров на режим. Перед каждой серией '
    + WARMUP + ' кадров прогрева исключены из замера. Во второй половине порядок режимов обратный.'
  const m = memory[contexts[0]]!
  byId('memory-note').textContent = 'При таком разрешении цвет и глубина занимают по '
    + format(m.activePixels/2**20) + ' МиБ у каждого движка.'
    + (m.linear ? ' Линейная память Wasm — ' + format(m.linear/2**20) + ' МиБ.' : '')
    + (m.simdLinear ? ' У Wasm SIMD свой экземпляр с ' + format(m.simdLinear/2**20) + ' МиБ.' : '')

  const head = document.createElement('tr')
  const sub = document.createElement('tr')
  const body = byId('rows')
  const dialog = byId('results')
  body.replaceChildren()
  byId('columns').replaceChildren(head,sub)
  const first = document.createElement('th')
  first.textContent = 'Метрика'
  first.rowSpan = 2
  first.scope = 'col'
  head.append(first)
  const split = contexts.length === 2 && engines.length > 1
  dialog.classList.toggle('split',split)
  const mobile = byId('result-threads')
  mobile.replaceChildren()
  const speedup = byId('speedup')
  speedup.replaceChildren()
  for (const thread of contexts) {
    const group = document.createElement('th')
    group.scope = 'colgroup'
    group.colSpan = engines.length
    group.textContent = threads[thread]
    group.dataset.context = thread
    head.append(group)
    const button = document.createElement('button')
    button.textContent = threads[thread]
    button.onclick = () => selectThread(thread)
    button.dataset.tab = thread
    mobile.append(button)

    const standard = data.find(v => v.thread === thread && v.engine === 'wasm')
    const simd = data.find(v => v.thread === thread && v.engine === 'simd')
    if (standard && simd && standard.render > 0 && simd.render > 0) {
      const note = document.createElement('div')
      note.dataset.context = thread
      const ratio = standard.render/simd.render
      const diff = (simd.render/standard.render-1)*100
      const title = document.createElement('strong')
      title.textContent = threads[thread] + ' · ' + format(ratio) + '×'
      note.append(title,document.createTextNode('Время рендеринга с SIMD ' +
        (diff > 0 ? '+' : '') + format(diff,1) + '%'))
      speedup.append(note)
    }
  }
  speedup.hidden = !speedup.childElementCount
  data.forEach((v,i) => {
    const th = document.createElement('th')
    th.scope = 'col'
    th.dataset.context = v.thread
    th.setAttribute('aria-label', names[v.engine] + ' · ' + threads[v.thread])
    th.textContent = label[v.engine]
    if (i === engines.length) th.className = 'middle'
    sub.append(th)
  })
  document.querySelector<HTMLElement>('#results .reserve')!.hidden = !engines.includes('ts') || engines.length === 1

  function row(title: string, key: 'fps'|'frame'|'p95Frame'|'render'|'interval'|'p95Interval'|'ui'|'bytes') {
    const tr = document.createElement('tr')
    const th = document.createElement('th')
    th.scope = 'row'
    th.textContent = title
    tr.append(th)
    const digits = key === 'fps' ? 1 : 2
    data.forEach((v,i) => {
      const cell = document.createElement('td')
      const current = v[key]
      cell.dataset.context = v.thread
      cell.textContent = current === null ? '—' : format(current, digits)
      if (i === engines.length) cell.classList.add('middle')
      const peers = data.filter(x => engines.length === 1 || x.thread === v.thread)
        .map(x => x[key]).filter((n): n is number => n !== null)
      if (current !== null && peers.length > 1) {
        const best = key === 'fps' ? Math.max(...peers) : Math.min(...peers)
        const unique = peers.filter(n=>format(n,digits) === format(best,digits)).length === 1
        if (unique && current === best) cell.classList.add('best')
      }
      tr.append(cell)
    })
    body.append(tr)
  }
  row('FPS', 'fps')
  row('Кадр, мс', 'frame')
  row('p95 кадра, мс', 'p95Frame')
  row('Рендеринг, мс', 'render')
  row('Интервал, мс', 'interval')
  row('p95 интервала, мс', 'p95Interval')
  row('p95 таймера UI, мс', 'ui')
  row('Буферы, МиБ', 'bytes')

  // Основной график сопоставляет скалярный и векторный пути в одном потоке.
  // Также можно сравнить потоки у любой из доступных реализаций.
  const select = byId('chart-pair') as HTMLSelectElement
  select.replaceChildren()
  const charts: Array<() => void> = []
  function chooseTab(thread: Thread) {
    dialog.dataset.selected = thread
    for (const button of mobile.querySelectorAll('button')) {
      button.setAttribute('aria-pressed',String(button.dataset.tab === thread))
    }
  }
  const firstChart = new Map<Thread,number>()
  for (const thread of contexts) {
    const group = data.filter(v=>v.thread === thread)
    for (let i=0; i<group.length; i++) {
      for (let j=i+1; j<group.length; j++) {
        const a = group[i], b = group[j]
        const labels = [label[a.engine],label[b.engine]]
        if (!firstChart.has(thread)) firstChart.set(thread,charts.length)
        select.add(new Option(threads[thread] + ' · ' + labels.join(' / ')))
        charts.push(() => { chooseTab(thread); plot(a.rows,b.rows,labels) })
      }
    }
  }
  if (contexts.length === 2) {
    for (const engine of engines) {
      const [a,b] = data.filter(v=>v.engine === engine)
      select.add(new Option(label[engine] + ' · сравнение потоков'))
      charts.push(() => plot(a.rows,b.rows,['Основной','Worker']))
    }
  }
  function selectThread(thread: Thread) {
    chooseTab(thread)
    select.selectedIndex = firstChart.get(thread) ?? 0
    charts[select.selectedIndex]()
  }
  select.onchange = () => charts[select.selectedIndex]()
  selectThread(scene.variants[0].thread)
  select.hidden = charts.length < 2

  byId('csv').onclick = () => {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([toCSV(result)], { type: 'text/csv;charset=utf-8' }))
    link.download = 'torus-' + scene.size + '-benchmark.csv'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 5000)
  }
}
