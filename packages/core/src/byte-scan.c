/* The first pass of byte-scan.ts: out[r] = m[r] . q for n rows of dim signed bytes; dim is a multiple of 16.
 *
 * Build, and put the base64 into KERNEL in byte-scan.ts:
 *   clang --target=wasm32 -msimd128 -O3 -nostdlib -Wl,--no-entry -Wl,--import-memory -Wl,--strip-all \
 *     -o byte-scan.wasm byte-scan.c && base64 -w0 byte-scan.wasm
 */
#include <wasm_simd128.h>

extern unsigned char __heap_base;

/* The first byte the caller may use: everything below is the stack of this module. */
__attribute__((export_name("base"))) int base(void) {
  return ((int)&__heap_base + 65535) & ~65535;
}

__attribute__((export_name("s8"))) void s8(const signed char *m, int n, const signed char *q, int *out, int dim) {
  for (int r = 0; r < n; r++, m += dim) {
    v128_t sum = wasm_i32x4_splat(0);
    for (int i = 0; i < dim; i += 16) {
      v128_t x = wasm_v128_load(m + i), y = wasm_v128_load(q + i);
      v128_t low = wasm_i32x4_dot_i16x8(wasm_i16x8_extend_low_i8x16(x), wasm_i16x8_extend_low_i8x16(y));
      v128_t high = wasm_i32x4_dot_i16x8(wasm_i16x8_extend_high_i8x16(x), wasm_i16x8_extend_high_i8x16(y));
      sum = wasm_i32x4_add(sum, wasm_i32x4_add(low, high));
    }
    out[r] = wasm_i32x4_extract_lane(sum, 0) + wasm_i32x4_extract_lane(sum, 1) + wasm_i32x4_extract_lane(sum, 2) +
             wasm_i32x4_extract_lane(sum, 3);
  }
}
