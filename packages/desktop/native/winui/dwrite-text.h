// Text through DirectWrite, shared by measurement (DWriteTextMeasurer, on the JS thread) and drawing
// (a Paragraph's view, on the UI thread, with Direct2D), so both break the lines the same way, as
// pango-text.h is for the GTK backend.
//
// A run's font: the system's (Segoe UI Variable Text, or Segoe UI before Windows 11) for an empty
// family, System, system-ui and sans-serif, and the monospaced one (Cascadia Mono, or Consolas) for
// monospace, Menlo and ui-monospace; any other family by its name. The size is the run's, 14 when it
// names none, times the font scale the run allows. `lineHeight` spaces every line uniformly at the
// paragraph's tallest, its extra split above and below as CSS places it.
#pragma once

#include "ngn/text-measurer.h"

#include <dwrite_3.h>
#include <winrt/base.h>

#include <cstdint>
#include <string>
#include <vector>

// windows.h, which the DirectX headers include, defines GetCurrentTime, a WinUI method name.
#undef GetCurrentTime

namespace ngn::winui {

// The process's DirectWrite factory: shared, so thread-safe.
IDWriteFactory3 *dwriteFactory();

// A colour over a range of the layout's UTF-16 text, which the drawing applies as a brush.
struct ColorRun {
  uint32_t start{0};
  uint32_t length{0};
  // 0xAARRGGBB.
  uint32_t argb{0xFF000000};
};

struct TextLayout {
  winrt::com_ptr<IDWriteTextLayout3> layout;
  std::vector<ColorRun> colors;
  facebook::react::Size size{};
  // The layout's text, as DirectWrite holds it.
  std::wstring text;
};

// The string laid out at most `maxWidth` wide (infinite for no limit). Device-independent: a size
// in the surface's logical pixels, whatever scale it is drawn at.
TextLayout layoutText(
    const facebook::react::AttributedString &text,
    const facebook::react::ParagraphAttributes &paragraph,
    facebook::react::Float maxWidth);

// The family a run's `fontFamily` resolves to.
std::wstring familyOf(const std::string &fontFamily);

class DWriteTextMeasurer final : public TextMeasurer {
 public:
  facebook::react::Size measure(
      const facebook::react::AttributedString &text,
      const facebook::react::ParagraphAttributes &paragraph,
      facebook::react::Float maxWidth) const override;
  facebook::react::LinesMeasurements lines(
      const facebook::react::AttributedString &text,
      const facebook::react::ParagraphAttributes &paragraph,
      facebook::react::Float width) const override;
};

std::wstring widen(const std::string &utf8);
std::string narrow(const std::wstring &utf16);

} // namespace ngn::winui
