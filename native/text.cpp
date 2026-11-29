// ASCII needs one input byte per source unit. Widen browser-encoded bytes here
// instead of calling JS charCodeAt for every unit. Other strings retain UTF-16.
static std::vector<uint8_t> text_bytes;
extern "C" {
U reserve_text_bytes(U capacity) {
  text_bytes.resize(capacity);return U(reinterpret_cast<uintptr_t>(text_bytes.data()));
}
U widen_ascii(U destination,U length) {
  if(length>text_bytes.size())return 0;
  auto *output=reinterpret_cast<char16_t*>(uintptr_t(destination));
  for(U i=0;i<length;++i){const auto value=text_bytes[i];if(value>=0x80)return 0;output[i]=value;}
  return 1;
}
}
