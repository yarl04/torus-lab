import { readFileSync, writeFileSync } from 'node:fs'

const read = (file, encoding = 'utf8') => readFileSync(new URL('../dist/' + file, import.meta.url), encoding)
const input = read('index.html')
const script = input.match(/<script [^>]*src="([^"]+\.js)"[^>]*><\/script>/)
const style = input.match(/<link [^>]*href="([^"]+\.css)"[^>]*>/)
if (!script || !style) throw new Error('В сборке не найден JS или CSS')
const wasm = read('torus.wasm', 'base64')
const simd = read('torus-simd.wasm', 'base64')
const page = input
  .replace(script[0], '')
  .replace(style[0], () => '<style>' + read(style[1]) + '</style>')
  .replace('</body>', () => [
    '<script type="application/octet-stream" id="wasm-data">' + wasm + '</script>',
    '<script type="application/octet-stream" id="simd-data">' + simd + '</script>',
    '<script type="module">'  + read(script[1]) + '</script>',
    '<!-- ' + read('Inter-OFL.txt').replaceAll('--', '—') + ' -->',
    '</body>'
  ].join('\n'))
writeFileSync(new URL('../torus-lab.html', import.meta.url), page)
