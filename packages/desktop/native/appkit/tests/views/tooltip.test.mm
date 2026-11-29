// A view's `tooltip` is its AppKit toolTip, which AppKit shows itself once the pointer has rested
// on the view: set as written, changed with the prop, and gone when the prop is.
#include "mounted-views.h"

#include <doctest/doctest.h>

#include <string>

using ngn::testing::MountedViews;
using ngn::testing::viewProps;

TEST_CASE("a view's tooltip prop is its toolTip, and goes when the prop does") {
  MountedViews m;
  auto named = MountedViews::shadow(2, "View", viewProps(folly::dynamic::object("tooltip", "Hide the sidebar")), 30);
  m.add(named);
  m.add(MountedViews::shadow(3, "View", viewProps(folly::dynamic::object()), 60));

  // The view's toolTip as text, or "(none)" where it has none.
  auto tip = [&](facebook::react::Tag tag) {
    NSString *words = m.view(tag).toolTip;
    return words != nil ? std::string(words.UTF8String) : std::string("(none)");
  };

  CHECK(tip(2) == "Hide the sidebar");
  CHECK(tip(3) == "(none)");

  m.update(named, viewProps(folly::dynamic::object("tooltip", "Show the sidebar")));
  CHECK(tip(2) == "Show the sidebar");

  m.update(named, viewProps(folly::dynamic::object()));
  CHECK(tip(2) == "(none)");
}
