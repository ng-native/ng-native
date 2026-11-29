#include "dwrite-text.h"

#include <react/renderer/attributedstring/AttributedString.h>
#include <react/renderer/attributedstring/ParagraphAttributes.h>
#include <react/renderer/graphics/Color.h>
#include <react/renderer/textlayoutmanager/TextLayoutManager.h>

#include <windows.h>

#include <algorithm>
#include <cfloat>
#include <cmath>
#include <mutex>
#include <optional>

using namespace facebook::react;

namespace ngn::winui {

std::wstring widen(const std::string &utf8) {
  if (utf8.empty()) {
    return {};
  }
  int n = MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);
  std::wstring out(static_cast<size_t>(n), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), out.data(), n);
  return out;
}

std::string narrow(const std::wstring &utf16) {
  if (utf16.empty()) {
    return {};
  }
  int n = WideCharToMultiByte(CP_UTF8, 0, utf16.data(), static_cast<int>(utf16.size()), nullptr, 0, nullptr, nullptr);
  std::string out(static_cast<size_t>(n), '\0');
  WideCharToMultiByte(CP_UTF8, 0, utf16.data(), static_cast<int>(utf16.size()), out.data(), n, nullptr, nullptr);
  return out;
}

IDWriteFactory3 *dwriteFactory() {
  static winrt::com_ptr<IDWriteFactory3> factory = [] {
    winrt::com_ptr<IDWriteFactory3> f;
    winrt::check_hresult(DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED, __uuidof(IDWriteFactory3), reinterpret_cast<IUnknown **>(f.put())));
    return f;
  }();
  return factory.get();
}

namespace {

bool hasFamily(const wchar_t *name) {
  winrt::com_ptr<IDWriteFontCollection> fonts;
  if (FAILED(dwriteFactory()->GetSystemFontCollection(fonts.put(), FALSE))) {
    return false;
  }
  UINT32 index = 0;
  BOOL exists = FALSE;
  return SUCCEEDED(fonts->FindFamilyName(name, &index, &exists)) && exists;
}

const std::wstring &systemFamily() {
  static const std::wstring family = hasFamily(L"Segoe UI Variable Text") ? L"Segoe UI Variable Text" : L"Segoe UI";
  return family;
}

const std::wstring &monospaceFamily() {
  static const std::wstring family = hasFamily(L"Cascadia Mono") ? L"Cascadia Mono" : L"Consolas";
  return family;
}

float scaleOf(const TextAttributes &a) {
  float multiplier = 1;
  if (a.allowFontScaling.value_or(true) && !std::isnan(a.fontSizeMultiplier)) {
    multiplier = a.fontSizeMultiplier;
    if (!std::isnan(a.maxFontSizeMultiplier) && a.maxFontSizeMultiplier >= 1) {
      multiplier = std::min<float>(multiplier, a.maxFontSizeMultiplier);
    }
  }
  return multiplier;
}

float sizeOf(const TextAttributes &a) {
  return static_cast<float>((std::isnan(a.fontSize) ? 14 : a.fontSize) * scaleOf(a));
}

uint32_t argbOf(const SharedColor &color) {
  auto c = colorComponentsFromColor(color);
  auto channel = [](float v) { return static_cast<uint32_t>(std::lround(std::clamp(v, 0.0f, 1.0f) * 255)); };
  return channel(c.alpha) << 24 | channel(c.red) << 16 | channel(c.green) << 8 | channel(c.blue);
}

} // namespace

std::wstring familyOf(const std::string &fontFamily) {
  if (fontFamily.empty() || fontFamily == "System" || fontFamily == "system-ui" || fontFamily == "sans-serif") {
    return systemFamily();
  }
  if (fontFamily == "monospace" || fontFamily == "Menlo" || fontFamily == "ui-monospace") {
    return monospaceFamily();
  }
  return widen(fontFamily);
}

TextLayout layoutText(const AttributedString &text, const ParagraphAttributes &paragraph, Float maxWidth) {
  TextLayout result;
  struct Run {
    uint32_t start, length;
    const TextAttributes *attributes;
  };
  std::vector<Run> runs;
  std::optional<TextAlignment> alignment;
  std::optional<LayoutDirection> direction;
  float lineHeight = 0;
  for (const auto &fragment : text.getFragments()) {
    if (fragment.isAttachment()) {
      continue;
    }
    auto piece = widen(fragment.string);
    runs.push_back({static_cast<uint32_t>(result.text.size()), static_cast<uint32_t>(piece.size()), &fragment.textAttributes});
    result.text += piece;
    const auto &a = fragment.textAttributes;
    if (!alignment && a.alignment) {
      alignment = a.alignment;
    }
    if (!direction && a.layoutDirection) {
      direction = a.layoutDirection;
    }
    if (!std::isnan(a.lineHeight) && a.lineHeight > 0) {
      lineHeight = std::max(lineHeight, static_cast<float>(a.lineHeight * scaleOf(a)));
    }
  }
  const TextAttributes base = runs.empty() ? TextAttributes::defaultTextAttributes() : *runs.front().attributes;

  auto *factory = dwriteFactory();
  winrt::com_ptr<IDWriteTextFormat> format;
  winrt::check_hresult(factory->CreateTextFormat(
      familyOf(base.fontFamily).c_str(), nullptr, DWRITE_FONT_WEIGHT_NORMAL, DWRITE_FONT_STYLE_NORMAL,
      DWRITE_FONT_STRETCH_NORMAL, sizeOf(base), L"", format.put()));
  bool bounded = std::isfinite(maxWidth);
  format->SetWordWrapping(bounded ? DWRITE_WORD_WRAPPING_EMERGENCY_BREAK : DWRITE_WORD_WRAPPING_NO_WRAP);
  if (direction == LayoutDirection::RightToLeft) {
    format->SetReadingDirection(DWRITE_READING_DIRECTION_RIGHT_TO_LEFT);
  }
  // Aligned by the layout's direction, as the other backends align: natural and left are its start
  // (DirectWrite's leading, which follows the reading direction set above), right and end its end.
  switch (alignment.value_or(TextAlignment::Natural)) {
    case TextAlignment::Center: format->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER); break;
    case TextAlignment::Right:
    case TextAlignment::End: format->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_TRAILING); break;
    case TextAlignment::Justified: format->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_JUSTIFIED); break;
    default: format->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_LEADING); break;
  }

  winrt::com_ptr<IDWriteTextLayout> plain;
  winrt::check_hresult(factory->CreateTextLayout(
      result.text.c_str(), static_cast<UINT32>(result.text.size()), format.get(), bounded ? maxWidth : FLT_MAX, FLT_MAX,
      plain.put()));
  result.layout = plain.as<IDWriteTextLayout3>();
  auto *layout = result.layout.get();
  for (const auto &run : runs) {
    const auto &a = *run.attributes;
    DWRITE_TEXT_RANGE range{run.start, run.length};
    layout->SetFontFamilyName(familyOf(a.fontFamily).c_str(), range);
    layout->SetFontSize(sizeOf(a), range);
    int weight = static_cast<int>(a.fontWeight.value_or(FontWeight::Regular));
    layout->SetFontWeight(static_cast<DWRITE_FONT_WEIGHT>(weight <= 0 ? 400 : weight), range);
    if (a.fontStyle.has_value() && *a.fontStyle != FontStyle::Normal) {
      layout->SetFontStyle(DWRITE_FONT_STYLE_ITALIC, range);
    }
    if (!std::isnan(a.letterSpacing) && a.letterSpacing != 0) {
      // CSS's letter-spacing: after each character.
      layout->SetCharacterSpacing(0, static_cast<float>(a.letterSpacing), 0, range);
    }
    if (a.textDecorationLineType) {
      auto line = *a.textDecorationLineType;
      if (line == TextDecorationLineType::Underline || line == TextDecorationLineType::UnderlineStrikethrough) {
        layout->SetUnderline(TRUE, range);
      }
      if (line == TextDecorationLineType::Strikethrough || line == TextDecorationLineType::UnderlineStrikethrough) {
        layout->SetStrikethrough(TRUE, range);
      }
    }
    if (a.foregroundColor) {
      result.colors.push_back({run.start, run.length, argbOf(a.foregroundColor)});
    }
  }

  if (lineHeight > 0) {
    // Every line as tall as the paragraph's line height, its baseline where the line's own would
    // sit with half the difference above it.
    UINT32 count = 0;
    static_cast<IDWriteTextLayout *>(layout)->GetLineMetrics(nullptr, 0, &count);
    std::vector<DWRITE_LINE_METRICS> lines(std::max<UINT32>(count, 1));
    static_cast<IDWriteTextLayout *>(layout)->GetLineMetrics(lines.data(), static_cast<UINT32>(lines.size()), &count);
    float natural = count > 0 ? lines[0].height : lineHeight;
    float baseline = count > 0 ? lines[0].baseline : lineHeight * 0.8f;
    layout->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM, lineHeight, baseline + (lineHeight - natural) / 2);
  }

  if (paragraph.maximumNumberOfLines > 0) {
    UINT32 count = 0;
    static_cast<IDWriteTextLayout *>(layout)->GetLineMetrics(nullptr, 0, &count);
    if (count > static_cast<UINT32>(paragraph.maximumNumberOfLines)) {
      std::vector<DWRITE_LINE_METRICS> lines(count);
      static_cast<IDWriteTextLayout *>(layout)->GetLineMetrics(lines.data(), count, &count);
      float height = 0;
      for (int i = 0; i < paragraph.maximumNumberOfLines; i++) {
        height += lines[static_cast<size_t>(i)].height;
      }
      // The lines past the last allowed are cut, and the last one shown ends in an ellipsis.
      layout->SetMaxHeight(height);
      winrt::com_ptr<IDWriteInlineObject> ellipsis;
      factory->CreateEllipsisTrimmingSign(format.get(), ellipsis.put());
      DWRITE_TRIMMING trimming{DWRITE_TRIMMING_GRANULARITY_CHARACTER, 0, 0};
      layout->SetTrimming(&trimming, ellipsis.get());
    }
  }

  DWRITE_TEXT_METRICS metrics{};
  layout->GetMetrics(&metrics);
  float height = metrics.height;
  if (paragraph.maximumNumberOfLines > 0) {
    height = std::min(height, layout->GetMaxHeight());
  }
  result.size = {static_cast<Float>(metrics.widthIncludingTrailingWhitespace), static_cast<Float>(height)};
  if (!bounded) {
    // A layout drawn at its own width, so its alignment has room to apply.
    layout->SetMaxWidth(metrics.widthIncludingTrailingWhitespace);
  }
  return result;
}

Size DWriteTextMeasurer::measure(const AttributedString &text, const ParagraphAttributes &paragraph, Float maxWidth) const {
  return layoutText(text, paragraph, maxWidth).size;
}

LinesMeasurements DWriteTextMeasurer::lines(const AttributedString &text, const ParagraphAttributes &paragraph, Float width) const {
  auto laid = layoutText(text, paragraph, width);
  UINT32 count = 0;
  static_cast<IDWriteTextLayout *>(laid.layout.get())->GetLineMetrics(nullptr, 0, &count);
  std::vector<DWRITE_LINE_METRICS> lines(count);
  static_cast<IDWriteTextLayout *>(laid.layout.get())->GetLineMetrics(lines.data(), count, &count);
  LinesMeasurements out;
  float top = 0;
  uint32_t start = 0;
  for (const auto &line : lines) {
    DWRITE_HIT_TEST_METRICS first{};
    float x = 0, y = 0;
    laid.layout->HitTestTextPosition(start, FALSE, &x, &y, &first);
    float right = x;
    if (line.length > 0) {
      DWRITE_HIT_TEST_METRICS last{};
      laid.layout->HitTestTextPosition(start + line.length - line.trailingWhitespaceLength - (line.length > line.trailingWhitespaceLength ? 1 : 0), TRUE, &right, &y, &last);
    }
    std::wstring piece = laid.text.substr(start, line.length - line.newlineLength);
    float ascent = line.baseline;
    float descent = line.height - line.baseline;
    out.push_back(LineMeasurement(
        narrow(piece), Rect{{first.left, top}, {std::max(0.0f, right - first.left), line.height}}, descent, 0, ascent,
        ascent * 0.7f));
    top += line.height;
    start += line.length;
  }
  return out;
}

} // namespace ngn::winui
