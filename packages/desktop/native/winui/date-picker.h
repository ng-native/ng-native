// A `<date-time-picker>` on Windows: a CalendarDatePicker for the day and a TimePicker for the
// hour and minute, side by side in one control, each shown as the mode picks (`date`, `time`,
// `datetime`, or `countdown`, a time on a 24-hour clock). A choice is the day and the time put
// together, on the minute step and within the bounds, sent as `change` with its timestamp and the
// UTC offset at it, as the GTK backend's picker sends it.
#pragma once

#include "ngn/native-controls.h"

#undef GetCurrentTime
#include <winrt/Microsoft.UI.Xaml.Controls.h>

#include <functional>
#include <memory>

namespace ngn::winui {

// The widths the picker lays its parts out at, which the control measurer answers too.
inline constexpr float kCalendarPickerWidth = 150;
inline constexpr float kTimePickerWidth = 242;
inline constexpr float kPickerGap = 8;

// The width a picker in `mode` takes.
float datePickerWidth(const std::string &mode);

struct DatePickerHooks {
  // The view's props now; null once it has none.
  std::function<const NativeControlProps *()> props;
  // Sends `change` with `ms` and the UTC offset at it, in minutes.
  std::function<void(double ms, double utcOffset)> changed;
};

// The picker, and what applyDatePicker keeps for it.
winrt::Microsoft::UI::Xaml::Controls::Control makeDatePicker(DatePickerHooks hooks, std::shared_ptr<void> &state);

// The props on the picker: its parts as the mode shows them, the bounds, the step, and a new date
// from the app, which alone moves what it shows.
void applyDatePicker(const winrt::Microsoft::UI::Xaml::Controls::Control &picker, const NativeControlProps &props, const std::shared_ptr<void> &state);

// `ms` on `step` minutes and within the props' bounds: a bound off the step moves to the next step
// inside it, and the bound itself stays where no step fits between them.
double onStepWithinBounds(const NativeControlProps &props, double ms, int step);

} // namespace ngn::winui
