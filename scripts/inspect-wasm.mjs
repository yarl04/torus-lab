import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import wabtFactory from 'wabt'

const wabt = await wabtFactory()

// Декодируем инструкции WABT. Поиск байта 0xfd в файле захватил бы и данные.
export function inspect(file) {
  const bytes = readFileSync(new URL('../public/'+file,import.meta.url))
  const mod = wabt.readWasm(new Uint8Array(bytes), {simd:true,readDebugNames:false})
  try {
    mod.validate()
    const wat = mod.toText({foldExprs:false,inlineExport:false})
    const instructions = wat.match(/\b(?:v128|[fi]\d+x\d+)\.[a-z0-9_]+/g) ?? []
    const counts = {}
    for (const name of instructions) counts[name] = (counts[name] ?? 0)+1
    return {file, bytes:bytes.byteLength, total:instructions.length, counts}
  } finally {
    mod.destroy()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const file of ['torus.wasm','torus-simd.wasm']) {
    const {bytes,total,counts} = inspect(file)
    console.log(file, '·', bytes, 'байт · SIMD-инструкций в модуле', total)
    if (total) console.table(counts)
  }
}
