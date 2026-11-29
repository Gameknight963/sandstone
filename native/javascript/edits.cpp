// JS source edits share the UTF-16 input/output arena with CSS. No code is
// executed here: ranges and replacement text come from the rewrite visitor.
extern "C" U *render_javascript(U length,U count,U start,U end) {
  if(start>end || end>length || length>input.size() || count>supplied_edits.size()) return nullptr;
  std::vector<U> selected;
  selected.reserve(count);
  for(U id=0;id<count;++id) {
    const auto &edit=supplied_edits[id];
    if(edit.start>edit.end || edit.end>length || edit.offset>input.size() || edit.length>input.size()-edit.offset) return nullptr;
    if(edit.start>=start && edit.end<=end) selected.push_back(id);
  }
  // Stable ties matter: independent insertions at the same offset retain their
  // authored push order. A zero-width insertion precedes a replacement there.
  std::stable_sort(selected.begin(),selected.end(),[](U a,U b) {
    const auto &left=supplied_edits[a],&right=supplied_edits[b];
    if(left.start!=right.start) return left.start<right.start;
    if(left.end!=right.end) return left.end<right.end;
    return left.order<right.order;
  });
  reset();
  size_t offset=start;
  for(U id:selected) {
    const auto &edit=supplied_edits[id];
    if(edit.start<offset) continue;
    css.append(input.data()+offset,edit.start-offset);
    css.append(input.data()+edit.offset,edit.length);
    offset=edit.end;
  }
  css.append(input.data()+offset,end-offset);
  return finish();
}
