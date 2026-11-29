#include "control-measurer.h"

#include "date-picker.h"

#include "dwrite-text.h"

#include <algorithm>

using facebook::react::Size;

namespace ngn::winui {

namespace {

// The width of `text` in WinUI's body font (the system font at 14), as a control's label draws.
float labelWidth(const std::string &text, float size = 14) {
  if (text.empty()) {
    return 0;
  }
  winrt::com_ptr<IDWriteTextFormat> format;
  dwriteFactory()->CreateTextFormat(familyOf("").c_str(), nullptr, DWRITE_FONT_WEIGHT_NORMAL, DWRITE_FONT_STYLE_NORMAL,
                                    DWRITE_FONT_STRETCH_NORMAL, size, L"", format.put());
  auto wide = widen(text);
  winrt::com_ptr<IDWriteTextLayout> layout;
  dwriteFactory()->CreateTextLayout(wide.c_str(), static_cast<UINT32>(wide.size()), format.get(), 10000, 10000, layout.put());
  DWRITE_TEXT_METRICS metrics{};
  layout->GetMetrics(&metrics);
  return metrics.widthIncludingTrailingWhitespace;
}

class FluentControlMeasurer final : public ControlMeasurer {
 public:
  Size measure(ControlKind kind, const NativeControlProps &props) const override {
    switch (kind) {
      case ControlKind::Button:
        // Fluent's ButtonPadding (11, 5, 11, 6) and its 1 pixel border round the label.
        return {std::max(labelWidth(props.title) + 24, 32.0f), 32};
      case ControlKind::Switch: return {40, 20};
      case ControlKind::ActivityIndicator: return props.size == "large" ? Size{48, 48} : Size{32, 32};
      case ControlKind::SegmentedControl: {
        float width = 0;
        for (const auto &value : props.values) {
          width += labelWidth(value) + 24;
        }
        return {std::max(width, 32.0f), 32};
      }
      case ControlKind::DatePicker: return {datePickerWidth(props.mode), 32};
      case ControlKind::SearchField: return {200, 32};
    }
    return {0, 0};
  }
};

} // namespace

std::shared_ptr<ControlMeasurer> makeControlMeasurer() {
  return std::make_shared<FluentControlMeasurer>();
}

} // namespace ngn::winui
