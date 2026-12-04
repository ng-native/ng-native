// Children Fabric's differ moves by taking them out and putting them back, as it swaps two rows of
// a list: the backend leaves them where they are and puts them in the transaction's order in one
// step, so each keeps its view and its focus, and the container ends in the order the tree says.
#include "mounted-views.h"

#include <doctest/doctest.h>

using facebook::react::ShadowViewMutation;
using facebook::react::ShadowViewMutationList;
using facebook::react::Tag;
using ngn::testing::MountedViews;
using ngn::testing::textInputProps;
using ngn::testing::viewProps;

namespace {

std::vector<Tag> tagsIn(NSView *container) {
  std::vector<Tag> tags;
  for (NSView *view in container.subviews) {
    if ([view isKindOfClass:NGNView.class]) {
      tags.push_back(static_cast<Tag>(((NGNView *)view).reactTag));
    }
  }
  return tags;
}

// The NSTextField a mounted input edits in.
NSTextField *fieldIn(NSView *view) {
  for (NSView *child in view.subviews) {
    if ([child isKindOfClass:NSTextField.class]) {
      return (NSTextField *)child;
    }
    if (NSTextField *found = fieldIn(child)) {
      return found;
    }
  }
  return nil;
}

} // namespace

TEST_CASE("a swap the differ sends as removes and inserts reorders the views it keeps, in place") {
  MountedViews mounted;
  auto list = MountedViews::shadow(2, "View", viewProps(folly::dynamic::object()));
  std::vector<facebook::react::ShadowView> rows;
  ShadowViewMutationList build{ShadowViewMutation::CreateMutation(list), ShadowViewMutation::InsertMutation(1, list, 0)};
  for (Tag tag = 10; tag < 15; tag++) {
    // The first row is an input with the keyboard, which a view taken out of its window loses.
    auto props = tag == 10 ? textInputProps(folly::dynamic::object("editable", true)) : viewProps(folly::dynamic::object());
    rows.push_back(MountedViews::shadow(tag, tag == 10 ? "TextInput" : "View", props, (tag - 10) * 24));
    build.push_back(ShadowViewMutation::CreateMutation(rows.back()));
    build.push_back(ShadowViewMutation::InsertMutation(2, rows.back(), static_cast<int>(tag - 10)));
  }
  mounted.mount(build);
  NSView *container = mounted.backend->view(2).contentContainer;
  REQUIRE(tagsIn(container) == std::vector<Tag>{10, 11, 12, 13, 14});
  NGNView *first = mounted.backend->view(10);
  NGNView *last = mounted.backend->view(14);
  NSTextField *field = fieldIn(first);
  REQUIRE((field != nil));
  REQUIRE([mounted.window makeFirstResponder:field]);
  NSView *editor = (NSView *)mounted.window.firstResponder;
  REQUIRE([editor isDescendantOf:first]);

  // 10 and 14 swap: the differ takes out everything from 10 to 14 and puts it back, and 12 leaves.
  mounted.mount({
      ShadowViewMutation::RemoveMutation(2, rows[0], 0),
      ShadowViewMutation::RemoveMutation(2, rows[1], 0),
      ShadowViewMutation::RemoveMutation(2, rows[2], 0),
      ShadowViewMutation::DeleteMutation(rows[2]),
      ShadowViewMutation::RemoveMutation(2, rows[3], 0),
      ShadowViewMutation::RemoveMutation(2, rows[4], 0),
      ShadowViewMutation::InsertMutation(2, rows[4], 0),
      ShadowViewMutation::InsertMutation(2, rows[1], 1),
      ShadowViewMutation::InsertMutation(2, rows[3], 2),
      ShadowViewMutation::InsertMutation(2, rows[0], 3),
  });
  CHECK(tagsIn(container) == std::vector<Tag>{14, 11, 13, 10});
  CHECK((mounted.backend->view(10) == first));
  CHECK((mounted.backend->view(14) == last));
  CHECK((mounted.backend->view(12) == nil));
  // Never out of the window: the input it moved still has the keyboard.
  CHECK((mounted.window.firstResponder == editor));
}
