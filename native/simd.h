// В каждой дорожке v128 хранится одно значение для одного из четырёх
// соседних пикселей. Строгий порядок операций совпадает со скалярным путём.
#pragma once
#include <wasm_simd128.h>

static inline v128_t splat(float x) { return wasm_f32x4_splat(x); }
static inline v128_t add4(v128_t a, v128_t b) { return wasm_f32x4_add(a,b); }
static inline v128_t sub4(v128_t a, v128_t b) { return wasm_f32x4_sub(a,b); }
static inline v128_t mul4(v128_t a, v128_t b) { return wasm_f32x4_mul(a,b); }

static inline v128_t clamp4(v128_t x) {
    return wasm_f32x4_pmin(wasm_f32x4_pmax(x,splat(0)),splat(1));
}

static inline v128_t channel4(v128_t value) {
    v128_t bounded = clamp4(wasm_f32x4_div(value,splat(255)));
    return wasm_i32x4_trunc_sat_f32x4(add4(mul4(bounded,splat(255)),splat(0.5f)));
}

static inline v128_t pack4(v128_t r, v128_t g, v128_t b) {
    v128_t rg = wasm_v128_or(channel4(r),wasm_i32x4_shl(channel4(g),8));
    v128_t ba = wasm_v128_or(wasm_i32x4_shl(channel4(b),16),wasm_i32x4_splat(-16777216));
    return wasm_v128_or(rg,ba);
}

static inline v128_t interpolate4(v128_t w0, v128_t w1, v128_t w2,
                                   float a, float b, float c) {
    return add4(add4(mul4(w0,splat(a)),mul4(w1,splat(b))),mul4(w2,splat(c)));
}
