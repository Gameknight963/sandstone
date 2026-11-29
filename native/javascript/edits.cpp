// Each rewrite owns an immutable source buffer and a mutable edit list. CSS or
// another rewrite may reuse the shared scratch arena without replacing either.
#include <memory>
namespace javascript_edits {
struct Plan {
  Text source,values;
  U pending_start=0,pending_units=0;
  std::vector<PackedEdit> upload;
  std::vector<PackedEdit> edits;
  std::vector<U> selected;
};
static std::unordered_map<U,std::unique_ptr<Plan>> plans;
static U next=0,transfer[2],rendered[3];
static Plan *find(U handle) { auto it=plans.find(handle);return it==plans.end()?nullptr:it->second.get(); }
}
extern "C" {
U *open_javascript(U length) {
  using namespace javascript_edits;
  do { ++next; } while(!next || plans.contains(next));
  auto plan=std::make_unique<Plan>();plan->source.resize(length);
  transfer[0]=next;transfer[1]=ptr(plan->source.data());
  plans.emplace(next,std::move(plan));return transfer;
}
U *reserve_javascript_update(U handle,U count,U units) {
  auto plan=javascript_edits::find(handle);if(!plan)return nullptr;
  // New strings are written straight into retained storage. Numeric offsets
  // survive arena growth, so old replacements never cross the bridge again.
  plan->pending_start=plan->values.size();plan->pending_units=units;
  plan->values.resize(plan->values.size()+units);plan->upload.resize(count);
  javascript_edits::transfer[0]=ptr(plan->values.data()+plan->pending_start);
  javascript_edits::transfer[1]=ptr(plan->upload.data());return javascript_edits::transfer;
}
U update_javascript(U handle,U count,U replace,U start,U end) {
  auto plan=javascript_edits::find(handle);if(!plan || count>plan->upload.size())return 0;
  if(replace && (start>end || end>plan->source.size()))return 0;
  for(U i=0;i<count;++i) {
    const auto &edit=plan->upload[i];
    if(edit.start>edit.end || edit.end>plan->source.size() || edit.offset>plan->pending_units || edit.length>plan->pending_units-edit.offset)return 0;
  }
  if(replace)std::erase_if(plan->edits,[=](const auto &edit) {
    return edit.start>=start && edit.end<=end && edit.start<end && !(edit.start==start && edit.end==start);
  });
  for(U i=0;i<count;++i) {
    const auto &edit=plan->upload[i];
    plan->edits.push_back({edit.start,edit.end,plan->pending_start+edit.offset,edit.length,edit.order});
  }
  return 1;
}
U *render_javascript_plan(U handle,U start,U end) {
  auto plan=javascript_edits::find(handle);if(!plan || start>end || end>plan->source.size())return nullptr;
  auto &selected=plan->selected;selected.clear();
  for(U id=0;id<plan->edits.size();++id)if(plan->edits[id].start>=start && plan->edits[id].end<=end)selected.push_back(id);
  if(selected.empty()) {
    // Borrow the original span. The JS bridge can slice its original string
    // without copying this unchanged fragment out of WASM and decoding it.
    javascript_edits::rendered[0]=1;javascript_edits::rendered[1]=start;javascript_edits::rendered[2]=end;
    return javascript_edits::rendered;
  }
  // Erasing preserves insertion order; stable ties still match JS Array#sort.
  std::stable_sort(selected.begin(),selected.end(),[&](U a,U b) {
    const auto &left=plan->edits[a],&right=plan->edits[b];
    if(left.start!=right.start)return left.start<right.start;
    if(left.end!=right.end)return left.end<right.end;
    return left.order<right.order;
  });
  reset();size_t offset=start;
  for(U id:selected) {
    const auto &edit=plan->edits[id];if(edit.start<offset)continue;
    css.append(plan->source.data()+offset,edit.start-offset);css.append(plan->values.data()+edit.offset,edit.length);offset=edit.end;
  }
  css.append(plan->source.data()+offset,end-offset);
  javascript_edits::rendered[0]=0;javascript_edits::rendered[1]=ptr(css.data());javascript_edits::rendered[2]=css.size();
  return javascript_edits::rendered;
}
void close_javascript(U handle) { javascript_edits::plans.erase(handle); }
}
