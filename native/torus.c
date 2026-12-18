// Ортографический программный рендерер. X направлен вправо, Y вверх, Z к зрителю.
#include <stdint.h>

#ifdef __wasm_simd128__
#include "simd.h"
int lanes(void) { return 4; }
#else
int lanes(void) { return 1; }
#endif

#ifdef __wasm__
extern float sine(float) __attribute__((import_module("env"), import_name("sin")));
extern float cosine(float) __attribute__((import_module("env"), import_name("cos")));
#else
#include <math.h>
#define sine sinf
#define cosine cosf
#endif

#define TAU 6.28318530718f
enum { MAX_SIDE = 1280, RINGS = 192, SIDES = 96 };
enum { MATERIAL, GRID, NORMALS };
typedef struct { float x, y, z; } Vec;
typedef struct { float r, g, b; } Color;
typedef struct { float x, y, z; Color color; float u, v; } Vertex;

// Буферы выделяются один раз. После изменения размера используется нужный префикс.
static uint32_t pixels[MAX_SIDE * MAX_SIDE];
static float depth[MAX_SIDE * MAX_SIDE];
static Vertex rows[2][SIDES + 1];
static int side, mode, finish;
static float scale, sx, cx, sz, cz;

uint32_t *framebuffer(void) { return pixels; }
int max_side(void) { return MAX_SIDE; }

static float clamp(float x) { return x < 0 ? 0 : (x > 1 ? 1 : x); }
static float square(float x) { return x*x; }
static float fourth(float x) { return square(square(x)); }
static float eighth(float x) { return square(fourth(x)); }
static float absf(float x) { return __builtin_fabsf(x); }

static Vec rotate(Vec p) {
    // Сначала наклон вокруг X, затем вращение в плоскости экрана вокруг Z.
    float y = cx*p.y - sx*p.z;
    return (Vec){cz*p.x - sz*y, sz*p.x + cz*y, sx*p.y + cx*p.z};
}

// Цвет рассчитывается в вершинах. Внутреннюю сторону трубки слегка затеняем.
static Color shade(Vec n, float radial, int cap) {
    if (mode == NORMALS)
        return (Color){127.5f*(1+n.x), 127.5f*(1+n.y), 127.5f*(1+n.z)};

    float light = clamp(0.52f - 0.26f*n.x + 0.47f*n.y + 0.24f*n.z);
    if (cap) return (Color){245+10*light, 108+68*light, 36+40*light};
    if (mode == GRID)
        return (Color){154+93*light, 174+74*light, 205+50*light};

    // Два источника света, блик и отражение по краю.
    const Color colors[] = {{27, 74, 248}, {245, 77, 29}, {11, 171, 146}, {72, 81, 103}};
    Color albedo = colors[finish];
    float ao = 1 - 0.49f*square(clamp(-radial));
    float exposure = (0.18f + 1.06f*light)*ao;
    float key = clamp(-0.58f*n.x + 0.53f*n.y + 0.618f*n.z);
    float fill = clamp(0.94f*n.x + 0.10f*n.y + 0.324f*n.z);
    float rim = fourth(1-clamp(n.z));
    float specular = ao*(66*eighth(key) + 119*fourth(eighth(key))
                         + 143*square(eighth(fill)) + 96*rim);
    return (Color){albedo.r*exposure + 1.04f*specular,
                   albedo.g*exposure + 0.99f*specular,
                   albedo.b*exposure + 1.1f*specular};
}

static Vertex project(Vec p, Color color, float u, float v) {
    return (Vertex){0.5f*side + scale*p.x, 0.5f*side - scale*p.y, p.z, color, u, v};
}

static uint32_t channel(float c) { return (uint32_t)(255*clamp(c/255) + 0.5f); }
static uint32_t pack(Color c) {
    // WebAssembly хранит младший байт первым. В памяти идут R, G, B, A.
    return channel(c.r) | (channel(c.g)<<8) | (channel(c.b)<<16) | 0xff000000u;
}

static float min3(float x, float y, float z) {
    float a = x < y ? x : y;
    return a < z ? a : z;
}
static float max3(float x, float y, float z) { return -min3(-x,-y,-z); }

// Растеризация одного треугольника. Вершины идут против часовой стрелки в 3D.
// Из-за переворота оси Y на экране у видимых граней определитель отрицателен.
static void triangle(Vertex a, Vertex b, Vertex c, int grid) {
    float bx = b.x-a.x, by = b.y-a.y, cx1 = c.x-a.x, cy = c.y-a.y;
    float determinant = bx*cy - by*cx1;
    if (determinant >= -0.00001f) return;
    float inv = 1/determinant;
    int x0 = (int)min3(a.x,b.x,c.x), x1 = (int)max3(a.x,b.x,c.x);
    int y0 = (int)min3(a.y,b.y,c.y), y1 = (int)max3(a.y,b.y,c.y);
    if (x0 < 0) x0 = 0;
    if (y0 < 0) y0 = 0;
    if (x1 >= side) x1 = side-1;
    if (y1 >= side) y1 = side-1;

    for (int y=y0; y<=y1; ++y) {
        float dy = y+0.5f-a.y;
        int x = x0;
#ifdef __wasm_simd128__
        // Загружаем и сохраняем только полные группы в пределах строки.
        // Остаток (0–3 пикселя) обрабатывается общим скалярным циклом ниже.
        const v128_t offsets = wasm_f32x4_make(0.5f,1.5f,2.5f,3.5f);
        const v128_t eps = splat(-0.0001f);
        for (; x+3<=x1; x+=4) {
            v128_t dx = sub4(add4(splat((float)x),offsets),splat(a.x));
            v128_t w1 = mul4(sub4(mul4(dx,splat(cy)),splat(dy*cx1)),splat(inv));
            v128_t w2 = mul4(sub4(splat(dy*bx),mul4(dx,splat(by))),splat(inv));
            v128_t w0 = sub4(sub4(splat(1),w1),w2);

            // Первая маска проверяет попадание в треугольник.
            v128_t inside = wasm_v128_and(wasm_f32x4_ge(w0,eps),
                wasm_v128_and(wasm_f32x4_ge(w1,eps),wasm_f32x4_ge(w2,eps)));
            if (!wasm_v128_any_true(inside)) continue;

            int k = y*side+x;
            v128_t z = interpolate4(w0,w1,w2,a.z,b.z,c.z);
            v128_t oldZ = wasm_v128_load(depth+k);
            v128_t visible = wasm_v128_and(inside,wasm_f32x4_gt(z,oldZ));
            if (!wasm_v128_any_true(visible)) continue;
            wasm_v128_store(depth+k,wasm_v128_bitselect(z,oldZ,visible));

            v128_t red   = interpolate4(w0,w1,w2,a.color.r,b.color.r,c.color.r);
            v128_t green = interpolate4(w0,w1,w2,a.color.g,b.color.g,c.color.g);
            v128_t blue  = interpolate4(w0,w1,w2,a.color.b,b.color.b,c.color.b);
            if (grid) {
                v128_t u = interpolate4(w0,w1,w2,a.u,b.u,c.u);
                v128_t v = interpolate4(w0,w1,w2,a.v,b.v,c.v);
                v128_t ink = clamp4(sub4(splat(1.38f),
                    mul4(splat(0.026f*side),wasm_f32x4_pmin(u,v))));
                red   = add4(red,  mul4(ink,sub4(splat(24),red)));
                green = add4(green,mul4(ink,sub4(splat(53),green)));
                blue  = add4(blue, mul4(ink,sub4(splat(108),blue)));
            }
            // Невидимые пиксели сохраняют прежний цвет и глубину.
            v128_t rgba = pack4(red,green,blue);
            wasm_v128_store(pixels+k,wasm_v128_bitselect(rgba,wasm_v128_load(pixels+k),visible));
        }
#endif
        for (; x<=x1; ++x) {
            float dx = x+0.5f-a.x;
            float w1 = (dx*cy-dy*cx1)*inv, w2 = (dy*bx-dx*by)*inv;
            float w0 = 1-w1-w2;
            if (w0 < -0.0001f || w1 < -0.0001f || w2 < -0.0001f) continue;
            int k = y*side+x;
            float z = w0*a.z + w1*b.z + w2*c.z;
            if (z <= depth[k]) continue;
            depth[k] = z;
            Color color = {w0*a.color.r+w1*b.color.r+w2*c.color.r,
                           w0*a.color.g+w1*b.color.g+w2*c.color.g,
                           w0*a.color.b+w1*b.color.b+w2*c.color.b};
            if (grid) {
                // Координаты сетки линейно меняются от 0 до 1 и обратно.
                float u = w0*a.u+w1*b.u+w2*c.u, v = w0*a.v+w1*b.v+w2*c.v;
                float ink = clamp(1.38f - 0.026f*side*(u < v ? u : v));
                color.r += ink*(24-color.r);
                color.g += ink*(53-color.g);
                color.b += ink*(108-color.b);
            }
            pixels[k] = pack(color);
        }
    }
}

static float grid_coord(int i, int step) {
    return 1-absf(2.0f*(i%step)/step-1);
}

static void disk(const Vertex *ring, float cu, float su, float sign) {
    Vec normal = rotate((Vec){-sign*su, sign*cu, 0});
    Color color = shade(normal, 0, 1);
    Vertex center = project(rotate((Vec){cu,su,0}), color, 0, 0);
    for (int j=0; j<SIDES; ++j) {
        Vertex a = ring[j], b = ring[j+1];
        // Небольшой градиент на торцах подчёркивает границу сечения.
        a.color = b.color = (Color){color.r-14, color.g-40, color.b-22};
        if (sign < 0) triangle(center,a,b,0);
        else triangle(center,b,a,0);
    }
}

// Кэшируем синусы и косинусы углов сетки. При обычном вращении остаются
// только четыре вызова sin/cos на кадр для двух матриц поворота.
static float cos_u[RINGS+1], sin_u[RINGS+1];
static float cv[SIDES+1], sv[SIDES+1];

// Измеряем выделенные массивы в байтах без стека и выравнивания Wasm.
// При меньшем размере кадра статические массивы по-прежнему зарезервированы.
uint32_t buffer_bytes(void) {
    return sizeof pixels + sizeof depth + sizeof rows
         + sizeof cos_u + sizeof sin_u + sizeof cv + sizeof sv;
}

static void prepare_angles(float gap) {
    static float last_gap = -1;
    if (gap == last_gap) return;
    if (last_gap < 0) {
        for (int j=0; j<SIDES; ++j) {
            float v = TAU*j/SIDES;
            cv[j] = cosine(v); sv[j] = sine(v);
        }
        cv[SIDES] = cv[0]; sv[SIDES] = sv[0];
    }
    float start = -TAU/4 + gap/2;
    for (int i=0; i<=RINGS; ++i) {
        float u = start+(TAU-gap)*i/RINGS;
        cos_u[i] = cosine(u); sin_u[i] = sine(u);
    }
    if (!gap) {
        cos_u[RINGS] = cos_u[0];
        sin_u[RINGS] = sin_u[0];
    }
    last_gap = gap;
}

// R = 1. Радиус трубки r меньше R. Углы задаются в радианах.
// Возвращает число треугольников модели до отсечения невидимых граней.
int render(int size, float pitch, float roll, float r, float gap, int view, int palette) {
    if (size < 1 || size > MAX_SIDE || !(r >= 0.1f && r <= 0.85f)
        || !(gap >= 0 && gap <= 0.875f*TAU) || view < 0 || view > 2
        || palette < 0 || palette > 3 || !__builtin_isfinite(pitch)
        || !__builtin_isfinite(roll)) return 0;
    side = size;
    mode = view;
    finish = palette;
    scale = 0.465f*size/(1+r);
    sx = sine(pitch); cx = cosine(pitch);
    sz = sine(roll);  cz = cosine(roll);
    int k = 0;
#ifdef __wasm_simd128__
    for (; k+3<size*size; k+=4) {
        wasm_v128_store(pixels+k,wasm_i32x4_splat(0));
        wasm_v128_store(depth+k,splat(-3));
    }
#endif
    for (; k<size*size; ++k) {
        pixels[k] = 0;
        depth[k] = -3;
    }

    // Достаточно хранить две соседние окружности сечения.
    prepare_angles(gap);
    for (int i=0; i<=RINGS; ++i) {
        float cu = cos_u[i], su = sin_u[i];
        Vertex *row = rows[i%2], *prev = rows[1-i%2];
        for (int j=0; j<=SIDES; ++j) {
            float rho = 1 + r*cv[j];
            Vec p = rotate((Vec){rho*cu, rho*su, r*sv[j]});
            Vec n = rotate((Vec){cv[j]*cu, cv[j]*su, sv[j]});
            row[j] = project(p, shade(n,cv[j],0), grid_coord(i,4), grid_coord(j,4));
            if (i && j) {
                triangle(prev[j-1],row[j-1],row[j],mode==GRID);
                triangle(prev[j-1],row[j],prev[j],mode==GRID);
            }
        }
        // Границу вырезанного сектора замыкают два заполненных диска.
        if (gap > 0 && (i == 0 || i == RINGS)) disk(row,cu,su,i == 0 ? -1 : 1);
    }
    return 2*RINGS*SIDES + (gap > 0 ? 2*SIDES : 0);
}
