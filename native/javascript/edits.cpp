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
static void erase_range(Plan &plan,U start,U end) {
  std::erase_if(plan.edits,[=](const auto &edit) {
    return edit.start>=start && edit.end<=end && edit.start<end && !(edit.start==start && edit.end==start);
  });
}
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
  if(replace)javascript_edits::erase_range(*plan,start,end);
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
U rewrite_javascript_eval(U handle,U start,U end,U arg_start,U arg_end,U flags,U runtime_length,U callee_length) {
  auto plan=javascript_edits::find(handle);
  if(!plan || start>end || end>plan->source.size() || (flags & ~3u) || runtime_length>plan->pending_units || callee_length>plan->pending_units-runtime_length)return 0;
  View args;
  if(flags & 1) {
    if(arg_start<start || arg_start>arg_end || arg_end>end)return 0;
    const U *result=render_javascript_plan(handle,arg_start,arg_end);if(!result)return 0;
    args=result[0]?View(plan->source.data()+result[1],result[2]-result[1]):View(reinterpret_cast<const char16_t*>(uintptr_t(result[1])),result[2]);
  }
  const U metadata_length=plan->pending_units-runtime_length-callee_length,base=plan->pending_start;
  const View a=u"(",b=u".__eval_select__(",c=u",()=>eval)?eval(",spread=flags&2?u"...":u"",d=u".__eval_prepare__([",e=u"],",f=u")):",g=u".__eval_custom__()(",h=u"))";
  const uint64_t length=a.size()+b.size()+c.size()+spread.size()+d.size()+e.size()+f.size()+g.size()+h.size()+uint64_t(runtime_length)*3+callee_length+metadata_length+uint64_t(args.size())*2;
  if(length>plan->values.max_size()-plan->values.size())return 0;
  const U offset=plan->values.size();plan->values.resize(plan->values.size()+size_t(length));
  // Resolve input views after resizing the arena, then write directly into its
  // new tail. Rendered arguments stay native and never make a JS round trip.
  const View runtime(plan->values.data()+base,runtime_length),callee(plan->values.data()+base+runtime_length,callee_length),metadata(plan->values.data()+base+runtime_length+callee_length,metadata_length);
  char16_t *output=plan->values.data()+offset;
  const auto put=[&](View value){if(!value.empty())output=std::copy(value.begin(),value.end(),output);};
  put(a);put(runtime);put(b);put(callee);put(c);put(spread);put(runtime);put(d);put(args);put(e);put(metadata);put(f);put(runtime);put(g);put(args);put(h);
  javascript_edits::erase_range(*plan,start,end);
  plan->edits.push_back({start,end,offset,U(length),0});return length;
}
void close_javascript(U handle) { javascript_edits::plans.erase(handle); }
}
