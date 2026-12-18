// Самостоятельный порт native/torus.c. В этом файле нет обращений к Wasm или Canvas.
import type { Model } from './renderer'

const RINGS = 192, SIDES = 96, TAU = Math.fround(Math.PI * 2)
const GRID = 1, NORMALS = 2
const palette = [[27,74,248], [245,77,29], [11,171,146], [72,81,103]]
const clamp = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x
const square = (x: number) => x * x
const fourth = (x: number) => square(square(x))
const eighth = (x: number) => square(fourth(x))
const channel = (x: number) => (255 * clamp(x / 255) + 0.5) | 0
const gridCoord = (i: number) => 1 - Math.abs((i % 4) * 0.5 - 1)

// Каждая вершина занимает восемь чисел в общем Float32Array.
// Два кольца нужны для поверхности, три дополнительных места для торцов.
const X = 0, Y = 1, Z = 2, R = 3, G = 4, B = 5, U = 6, V = 7, STRIDE = 8
const ROW = (SIDES + 1) * STRIDE

export class TypeScriptTorus {
  private size = 0
  private pixels = new Uint32Array(0)
  private depth = new Float32Array(0)
  private readonly vertices = new Float32Array(2 * ROW + 3 * STRIDE)
  private readonly cu = new Float32Array(RINGS+1)
  private readonly su = new Float32Array(RINGS+1)
  private readonly cv = new Float32Array(SIDES+1)
  private readonly sv = new Float32Array(SIDES+1)
  private lastGap = -1
  private scale = 0
  private sx = 0
  private cx = 1
  private sz = 0
  private cz = 1
  private view = 0
  private albedo = palette[0]

  get bufferBytes() {
    return this.pixels.byteLength + this.depth.byteLength + this.vertices.byteLength
      + this.cu.byteLength + this.su.byteLength + this.cv.byteLength + this.sv.byteLength
  }

  resize(size: number) {
    if (!Number.isInteger(size) || size < 1 || size > 1280) throw new RangeError('Размер кадра')
    if (this.size !== size) {
      this.size = size
      this.pixels = new Uint32Array(size * size)
      this.depth = new Float32Array(size * size)
    }
    return new Uint8ClampedArray(this.pixels.buffer)
  }

  private prepareAngles(gap: number) {
    if (gap === this.lastGap) return
    if (this.lastGap < 0) {
      for (let j = 0; j < SIDES; j++) {
        const v = Math.fround(Math.fround(TAU*j) / SIDES)
        this.cv[j] = Math.cos(v)
        this.sv[j] = Math.sin(v)
      }
      this.cv[SIDES] = this.cv[0]
      this.sv[SIDES] = this.sv[0]
    }
    const start = Math.fround(-TAU/4 + gap/2)
    const span = Math.fround(TAU - gap)
    for (let i = 0; i <= RINGS; i++) {
      const u = Math.fround(start + Math.fround(Math.fround(span*i) / RINGS))
      this.cu[i] = Math.cos(u)
      this.su[i] = Math.sin(u)
    }
    if (!gap) {
      this.cu[RINGS] = this.cu[0]
      this.su[RINGS] = this.su[0]
    }
    this.lastGap = gap
  }

  private project(k: number, x: number, y: number, z: number) {
    const row = this.vertices
    const ry = this.cx*y - this.sx*z
    row[k+X] = 0.5*this.size + this.scale*(this.cz*x - this.sz*ry)
    row[k+Y] = 0.5*this.size - this.scale*(this.sz*x + this.cz*ry)
    row[k+Z] = this.sx*y + this.cx*z
  }

  private shade(k: number, x: number, y: number, z: number, radial: number, cap: boolean) {
    const row = this.vertices
    const ry = this.cx*y - this.sx*z
    const nx = this.cz*x - this.sz*ry
    const ny = this.sz*x + this.cz*ry
    const nz = this.sx*y + this.cx*z
    if (this.view === NORMALS) {
      row[k+R] = 127.5*(1+nx)
      row[k+G] = 127.5*(1+ny)
      row[k+B] = 127.5*(1+nz)
      return
    }
    const light = clamp(0.52 - 0.26*nx + 0.47*ny + 0.24*nz)
    if (cap || this.view === GRID) {
      row[k+R] = cap ? 245+10*light : 154+93*light
      row[k+G] = cap ? 108+68*light : 174+74*light
      row[k+B] = cap ? 36+40*light : 205+50*light
      return
    }
    const ao = 1 - 0.49*square(clamp(-radial))
    const exposure = (0.18 + 1.06*light)*ao
    const key = clamp(-0.58*nx + 0.53*ny + 0.618*nz)
    const fill = clamp(0.94*nx + 0.1*ny + 0.324*nz)
    const rim = fourth(1-clamp(nz))
    const specular = ao*(66*eighth(key) + 119*fourth(eighth(key))
                         + 143*square(eighth(fill)) + 96*rim)
    row[k+R] = this.albedo[0]*exposure + 1.04*specular
    row[k+G] = this.albedo[1]*exposure + 0.99*specular
    row[k+B] = this.albedo[2]*exposure + 1.1*specular
  }

  // a, b и c — смещения вершин в массиве. В цикле пикселей нет новых объектов.
  private triangle(a: number, b: number, c: number, grid: boolean) {
    const t = this.vertices, size = this.size
    const ax = t[a+X], ay = t[a+Y]
    const bx = t[b+X] - ax, by = t[b+Y] - ay
    const cx = t[c+X] - ax, cy = t[c+Y] - ay
    const det = bx*cy - by*cx
    if (det >= -0.00001) return
    const inv = 1/det
    const x0 = Math.max(0, Math.min(ax,t[b+X],t[c+X]) | 0)
    const y0 = Math.max(0, Math.min(ay,t[b+Y],t[c+Y]) | 0)
    const x1 = Math.min(size-1, Math.max(ax,t[b+X],t[c+X]) | 0)
    const y1 = Math.min(size-1, Math.max(ay,t[b+Y],t[c+Y]) | 0)
    for (let y = y0; y <= y1; y++) {
      const dy = y+0.5-ay
      for (let x = x0; x <= x1; x++) {
        const dx = x+0.5-ax
        const w1 = (dx*cy-dy*cx)*inv, w2 = (dy*bx-dx*by)*inv
        const w0 = 1-w1-w2
        if (w0 < -0.0001 || w1 < -0.0001 || w2 < -0.0001) continue
        const k = y*size+x
        const z = w0*t[a+Z]+w1*t[b+Z]+w2*t[c+Z]
        if (z <= this.depth[k]) continue
        this.depth[k] = z
        let r = w0*t[a+R]+w1*t[b+R]+w2*t[c+R]
        let g = w0*t[a+G]+w1*t[b+G]+w2*t[c+G]
        let blue = w0*t[a+B]+w1*t[b+B]+w2*t[c+B]
        if (grid) {
          const u = w0*t[a+U]+w1*t[b+U]+w2*t[c+U]
          const v = w0*t[a+V]+w1*t[b+V]+w2*t[c+V]
          const ink = clamp(1.38 - 0.026*size*Math.min(u,v))
          r += ink*(24-r)
          g += ink*(53-g)
          blue += ink*(108-blue)
        }
        this.pixels[k] = channel(r) | (channel(g)<<8) | (channel(blue)<<16) | 0xff000000
      }
    }
  }

  private disk(row: number, cu: number, su: number, sign: number) {
    const t = this.vertices, center = ROW*2, a = center+STRIDE, b = a+STRIDE
    this.project(center,cu,su,0)
    this.shade(center,-sign*su,sign*cu,0,0,true)
    t[a+R] = t[b+R] = t[center+R]-14
    t[a+G] = t[b+G] = t[center+G]-40
    t[a+B] = t[b+B] = t[center+B]-22
    for (let j = 0; j < SIDES; j++) {
      const p = row + j*STRIDE
      for (let axis = 0; axis < 3; axis++) {
        t[a+axis] = t[p+axis]
        t[b+axis] = t[p+STRIDE+axis]
      }
      if (sign < 0) this.triangle(center,a,b,false)
      else this.triangle(center,b,a,false)
    }
  }

  render(model: Model) {
    const { pitch, roll, gap, radius } = model
    if (!this.size || !(radius >= 0.1 && radius <= 0.85) || !(gap >= 0 && gap <= 0.875*TAU)
        || !Number.isFinite(pitch) || !Number.isFinite(roll) || !palette[model.color]
        || !Number.isInteger(model.view) || model.view < 0 || model.view > 2) return 0
    this.view = model.view
    this.albedo = palette[model.color]
    this.scale = 0.465*this.size/(1+radius)
    this.sx = Math.sin(pitch)
    this.cx = Math.cos(pitch)
    this.sz = Math.sin(roll)
    this.cz = Math.cos(roll)
    this.pixels.fill(0)
    this.depth.fill(-3)
    this.prepareAngles(Math.fround(gap))
    const grid = this.view === GRID
    for (let i = 0; i <= RINGS; i++) {
      const cu = this.cu[i], su = this.su[i]
      const row = (i%2)*ROW, prev = ROW-row
      for (let j = 0; j <= SIDES; j++) {
        const rho = 1 + radius*this.cv[j]
        const k = row + j*STRIDE
        this.project(k,rho*cu,rho*su,radius*this.sv[j])
        this.shade(k,this.cv[j]*cu,this.cv[j]*su,this.sv[j],this.cv[j],false)
        this.vertices[k+U] = gridCoord(i)
        this.vertices[k+V] = gridCoord(j)
        if (i && j) {
          const p = prev + j*STRIDE
          this.triangle(p-STRIDE,k-STRIDE,k,grid)
          this.triangle(p-STRIDE,k,p,grid)
        }
      }
      if (gap > 0 && (i === 0 || i === RINGS)) this.disk(row,cu,su,i === 0 ? -1 : 1)
    }
    return 2*RINGS*SIDES + (gap > 0 ? 2*SIDES : 0)
  }
}
