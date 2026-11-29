// ASCII needs one input byte per source unit. Widen browser-encoded bytes here
// instead of calling JS charCodeAt for every unit. Other strings retain UTF-16.
#include <wasm_simd128.h>
static std::vector<uint8_t> text_bytes;
extern "C" {
U reserve_text_bytes(U capacity) {
  text_bytes.resize(capacity);return U(reinterpret_cast<uintptr_t>(text_bytes.data()));
}
__attribute__((target("simd128"))) U widen_ascii(U destination,U length) {
  if(length>text_bytes.size())return 0;
  auto *output=reinterpret_cast<char16_t*>(uintptr_t(destination));
  U i=0;
  for(;length-i>=16;i+=16){
    const auto bytes=wasm_v128_load(text_bytes.data()+i);
    if(wasm_i8x16_bitmask(bytes))return 0;
    wasm_v128_store(output+i,wasm_u16x8_extend_low_u8x16(bytes));
    wasm_v128_store(output+i+8,wasm_u16x8_extend_high_u8x16(bytes));
  }
  for(;i<length;++i){const auto value=text_bytes[i];if(value>=0x80)return 0;output[i]=value;}
  return 1;
}
}
