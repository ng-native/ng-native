// The layout a paragraph draws: the one its box was sized by.
//
// A box gets its width from Yoga, rounded to the pixel, so drawing cannot lay the text out at the
// width measure was given. A hair of slack keeps a line that fitted from wrapping in a box rounded
// down, but it also lets a line fit that measure broke: text a fraction wider than its box, which
// then draws one line in a box two lines high. The box's height, which came from measure, says
// which layout that was.
#pragma once

#include <cmath>
#include <utility>

namespace ngn {

// How far drawing's width may be from measure's: half a point either way.
inline constexpr double kTextBoxSlack = 0.5;

// `layOut(width)` gives a layout with a `size`. The layout at `width` plus the slack, unless its
// height is not the box's and a narrower one (at `width`, then less the slack) comes closer.
template <typename LayOut>
auto layoutTextForBox(double width, double height, LayOut &&layOut) -> decltype(layOut(width)) {
  auto off = [height](const auto &layout) { return std::abs(static_cast<double>(layout.size.height) - height); };
  auto slack = layOut(width + kTextBoxSlack);
  // No line reaches into the slack: any narrower width breaks the same lines.
  if (off(slack) < kTextBoxSlack || static_cast<double>(slack.size.width) <= width - kTextBoxSlack) {
    return slack;
  }
  auto exact = layOut(width);
  auto under = layOut(width - kTextBoxSlack);
  bool takeUnder = off(under) < off(exact);
  auto &narrower = takeUnder ? under : exact;
  if (off(narrower) < off(slack)) {
    return std::move(narrower);
  }
  return slack;
}

} // namespace ngn
