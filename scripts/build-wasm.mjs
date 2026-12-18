// Для работы с архивом сборка не нужна. Этот скрипт вызывается при изменениях в C.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync, renameSync, rmSync } from 'node:fs'

const root = fileURLToPath(new URL('../', import.meta.url))
const zig = process.env.ZIG || 'zig'
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const available = (command, args) => spawnSync(command, args, { stdio: 'ignore' }).status === 0

const zigArgs = ['cc', '-target', 'wasm32-freestanding']
let cmd
if (process.env.CLANG) cmd = [process.env.CLANG, '--target=wasm32-unknown-unknown']
else if (available(zig, ['version'])) cmd = [zig, ...zigArgs]
else if (available(python, ['-m', 'ziglang', 'version'])) cmd = [python, '-m', 'ziglang', ...zigArgs]
else if (available('clang', ['--version'])) cmd = ['clang', '--target=wasm32-unknown-unknown']
else throw new Error('Для сборки C установите Zig 0.14.1 или Clang с wasm-ld. См. README.md.')

process.chdir(root)
const builds = [
  {file:'public/torus.wasm', flag:'-mno-simd128', lanes:1},
  {file:'public/torus-simd.wasm', flag:'-msimd128', lanes:4},
]
try {
  for (const {file,flag,lanes} of builds) {
    const args = [
      ...cmd.slice(1), '-std=c11', '-O3', '-Wall', '-Wextra', '-ffreestanding', '-nostdlib',
      '-ffp-contract=off', flag, '-Wl,--no-entry', '-Wl,--export-memory', '-Wl,--strip-all',
      ...['render','framebuffer','max_side','buffer_bytes','lanes'].map(name => '-Wl,--export='+name),
      'native/torus.c', '-o', file+'.tmp',
    ]
    console.log(cmd[0], ...args)
    const result = spawnSync(cmd[0], args, {cwd:root,stdio:'inherit'})
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error('Ошибка сборки ' + file)
    const bytes = readFileSync(file+'.tmp')
    const mod = new WebAssembly.Module(bytes)
    const api = new WebAssembly.Instance(mod, {env:Math}).exports
    if (api.lanes() !== lanes || !api.render(65,-0.7,0.5,0.4,0,0,0)) {
      throw new Error('Не пройдена проверка ' + file)
    }
    console.log(file, bytes.length, 'байт')
  }
  for (const {file} of builds) renameSync(file+'.tmp',file)
} finally {
  for (const {file} of builds) rmSync(file+'.tmp',{force:true})
}
