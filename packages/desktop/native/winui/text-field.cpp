#include "text-field.h"

#include "dwrite-text.h"

#include "ngn/text-input.h"

#include <react/renderer/components/textinput/TextInputEventEmitter.h>
#include <react/renderer/graphics/Color.h>

#include <winrt/Microsoft.UI.Xaml.Input.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Microsoft.UI.Xaml.Media.h>
#include <winrt/Windows.System.h>
#include <winrt/Windows.UI.h>

#include <cmath>

using namespace facebook::react;
namespace xaml = winrt::Microsoft::UI::Xaml;
namespace controls = winrt::Microsoft::UI::Xaml::Controls;
namespace media = winrt::Microsoft::UI::Xaml::Media;

namespace ngn::winui {

namespace {

std::shared_ptr<const TextInputEventEmitter> emitterOf(const ViewData &d) {
  return std::dynamic_pointer_cast<const TextInputEventEmitter>(d.emitter);
}

std::string fieldText(const ViewData &d) {
  return narrow(std::wstring(d.field.Text()));
}

TextInputEventEmitter::Metrics metricsOf(const ViewData &d) {
  TextInputEventEmitter::Metrics m{};
  m.text = fieldText(d);
  // TextBox counts UTF-16 units, as React Native does.
  m.selectionRange = {.location = d.field.SelectionStart(), .length = d.field.SelectionLength()};
  m.eventCount = d.eventCount;
  m.target = d.tag;
  return m;
}

void setText(ViewData &d, const std::string &text) {
  d.settingText = true;
  d.field.Text(winrt::to_hstring(text));
  d.settingText = false;
}

} // namespace

void makeTextField(ViewData &d) {
  d.field = controls::TextBox();
  // The view draws the box (its background and border come from its props): the field shows only
  // its text, as the other backends' fields do.
  d.field.Background(xaml::Media::SolidColorBrush(winrt::Windows::UI::Colors::Transparent()));
  d.field.BorderThickness(xaml::ThicknessHelper::FromUniformLength(0));
  d.field.Padding(xaml::ThicknessHelper::FromUniformLength(0));
  d.field.MinHeight(0);
  d.field.MinWidth(0);
  // Fluent's own background and border in every state (hovered, focused: its grey fill and accent
  // underline) stay clear: the view's props alone decide how the field looks.
  media::SolidColorBrush clear(winrt::Windows::UI::Colors::Transparent());
  for (const wchar_t *key : {L"TextControlBackground", L"TextControlBackgroundPointerOver", L"TextControlBackgroundFocused",
                             L"TextControlBackgroundDisabled", L"TextControlBorderBrush", L"TextControlBorderBrushPointerOver",
                             L"TextControlBorderBrushFocused", L"TextControlBorderBrushDisabled"}) {
    d.field.Resources().Insert(winrt::box_value(key), clear);
  }
  d.element.Children().Append(d.field);
  d.leading = 2;
  ViewData *self = &d;
  d.field.TextChanged([self](auto &&, auto &&) {
    if (self->settingText) {
      return;
    }
    self->eventCount++;
    if (auto emitter = emitterOf(*self)) {
      emitter->onChange(metricsOf(*self));
    }
  });
  d.field.SelectionChanged([self](auto &&, auto &&) {
    if (auto emitter = emitterOf(*self); emitter && !self->settingText) {
      emitter->onSelectionChange(metricsOf(*self));
    }
  });
  d.field.GotFocus([self](auto &&, auto &&) {
    if (auto emitter = emitterOf(*self)) {
      emitter->onFocus(metricsOf(*self));
    }
  });
  d.field.LostFocus([self](auto &&, auto &&) {
    if (auto emitter = emitterOf(*self)) {
      emitter->onEndEditing(metricsOf(*self));
      emitter->onBlur(metricsOf(*self));
    }
  });
  d.field.KeyDown([self](auto &&, const xaml::Input::KeyRoutedEventArgs &args) {
    auto emitter = emitterOf(*self);
    if (!emitter) {
      return;
    }
    if (args.Key() == winrt::Windows::System::VirtualKey::Enter) {
      emitter->onKeyPress({.text = "Enter", .eventCount = self->eventCount});
      if (!self->field.AcceptsReturn()) {
        emitter->onSubmitEditing(metricsOf(*self));
      }
    } else if (args.Key() == winrt::Windows::System::VirtualKey::Back) {
      emitter->onKeyPress({.text = "Backspace", .eventCount = self->eventCount});
    }
  });
}

void applyTextFieldProps(ViewData &d) {
  auto props = std::dynamic_pointer_cast<const DesktopTextInputProps>(d.props);
  if (!props || !d.field) {
    return;
  }
  // A controlled value JavaScript set, when it has seen every change the user made. Once per props:
  // a layout update applies the same props again, which must not undo a setTextAndSelection.
  if (d.appliedProps != d.props) {
    if (controlledTextIsCurrent(props->mostRecentEventCount, d.eventCount, false) &&
        (!props->text.empty() || props->defaultValue.empty() || d.eventCount > 0)) {
      if (props->text != fieldText(d)) {
        setText(d, props->text);
      }
    } else if (!d.appliedProps && !props->defaultValue.empty()) {
      setText(d, props->defaultValue);
    }
    d.appliedProps = d.props;
  }
  d.field.PlaceholderText(winrt::to_hstring(props->placeholder));
  d.field.AcceptsReturn(props->multiline);
  d.field.TextWrapping(props->multiline ? xaml::TextWrapping::Wrap : xaml::TextWrapping::NoWrap);
  d.field.IsReadOnly(!props->traits.editable);
  auto options = textInputOptions(*props);
  d.field.MaxLength(options.maxLength ? static_cast<int32_t>(*options.maxLength) : 0);
  d.field.IsSpellCheckEnabled(options.spellCheck.value_or(true));
  const auto &a = props->getEffectiveTextAttributes(1);
  if (!std::isnan(a.fontSize)) {
    d.field.FontSize(a.fontSize);
  }
  d.field.FontFamily(xaml::Media::FontFamily(familyOf(a.fontFamily)));
  if (a.foregroundColor) {
    auto c = colorComponentsFromColor(a.foregroundColor);
    auto channel = [](float v) { return static_cast<uint8_t>(std::lround(std::clamp(v, 0.0f, 1.0f) * 255)); };
    d.field.Foreground(xaml::Media::SolidColorBrush(
        winrt::Windows::UI::Color{channel(c.alpha), channel(c.red), channel(c.green), channel(c.blue)}));
  }
}

void textFieldCommand(ViewData &d, const std::string &name, const folly::dynamic &args) {
  if (!d.field) {
    return;
  }
  if (name == "focus") {
    d.field.Focus(xaml::FocusState::Programmatic);
  } else if (name == "blur") {
    // XAML has no blur: the focus moves to the window's content.
    if (auto root = d.field.XamlRoot(); root && root.Content()) {
      root.Content().Focus(xaml::FocusState::Programmatic);
    }
  } else if (name == "setTextAndSelection" && args.isArray() && args.size() >= 4) {
    // [mostRecentEventCount, value, start, end]: a value only when JavaScript has seen every change.
    if (args[0].isNumber() && args[0].asDouble() < d.eventCount) {
      return;
    }
    if (args[1].isString()) {
      setText(d, args[1].getString());
    }
    if (args[2].isNumber() && args[3].isNumber()) {
      int start = static_cast<int>(args[2].asDouble());
      int end = static_cast<int>(args[3].asDouble());
      d.field.Select(start, std::max(0, end - start));
    }
  }
}

} // namespace ngn::winui
