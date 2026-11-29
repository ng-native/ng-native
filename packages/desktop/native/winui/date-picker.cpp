#include "date-picker.h"

#include <winrt/Microsoft.UI.Xaml.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.h>

#include <cmath>
#include <ctime>
#include <limits>
#include <optional>

namespace xaml = winrt::Microsoft::UI::Xaml;
namespace controls = winrt::Microsoft::UI::Xaml::Controls;
using winrt::Windows::Foundation::DateTime;
using winrt::Windows::Foundation::TimeSpan;

namespace ngn::winui {

namespace {

struct PickerState {
  DatePickerHooks hooks;
  controls::CalendarDatePicker day{nullptr};
  controls::TimePicker time{nullptr};
  // The app's date last shown, and the user's last choice since, which an edit starts from.
  std::optional<double> shown;
  std::optional<double> chosen;
  int step{1};
  // The parts' own clock and range, which a picker without a countdown or bounds goes back to.
  winrt::hstring clock;
  DateTime minDate{}, maxDate{};
  // Set while the props move the parts, which is no choice of the user's.
  bool applying{false};
};

std::tm localOf(double ms) {
  std::time_t seconds = static_cast<std::time_t>(std::floor(ms / 1000));
  std::tm out{};
  localtime_s(&out, &seconds);
  return out;
}

double msOf(std::tm local) {
  local.tm_isdst = -1;
  return static_cast<double>(std::mktime(&local)) * 1000;
}

DateTime dateTimeOf(double ms) {
  return winrt::clock::from_time_t(static_cast<std::time_t>(std::floor(ms / 1000)));
}

double msOf(DateTime at) {
  return static_cast<double>(winrt::clock::to_time_t(at)) * 1000;
}

// Minutes east of UTC at `ms`, local time.
double utcOffsetAt(double ms) {
  std::time_t seconds = static_cast<std::time_t>(std::floor(ms / 1000));
  std::tm utc{};
  gmtime_s(&utc, &seconds);
  utc.tm_isdst = -1;
  return std::difftime(seconds, std::mktime(&utc)) / 60;
}

// The day the user chose (or the picker holds) at the time of day it holds, kept within the
// bounds and on the step, sent, and shown.
void choose(PickerState &s) {
  const NativeControlProps *props = s.hooks.props ? s.hooks.props() : nullptr;
  if (!props || s.applying) {
    return;
  }
  double held = s.chosen.value_or(props->date.value_or(0));
  std::tm at = localOf(held);
  if (auto day = s.day.Date()) {
    std::tm picked = localOf(msOf(day.Value()));
    at.tm_year = picked.tm_year;
    at.tm_mon = picked.tm_mon;
    at.tm_mday = picked.tm_mday;
  }
  auto time = s.time.Time();
  auto minutes = std::chrono::duration_cast<std::chrono::minutes>(time).count();
  at.tm_hour = static_cast<int>(minutes / 60);
  at.tm_min = static_cast<int>(minutes % 60);
  at.tm_sec = 0;
  double ms = onStepWithinBounds(*props, msOf(at), s.step);
  s.chosen = ms;
  if (s.hooks.changed) {
    s.hooks.changed(ms, utcOffsetAt(ms));
  }
  // The parts show what was sent: a bound's time, not the refused one.
  std::tm sent = localOf(ms);
  s.applying = true;
  s.day.Date(dateTimeOf(ms));
  s.time.Time(std::chrono::hours(sent.tm_hour) + std::chrono::minutes(sent.tm_min));
  s.applying = false;
}

} // namespace

float datePickerWidth(const std::string &mode) {
  if (mode == "date") {
    return kCalendarPickerWidth;
  }
  if (mode == "datetime") {
    return kCalendarPickerWidth + kPickerGap + kTimePickerWidth;
  }
  return kTimePickerWidth;
}

double onStepWithinBounds(const NativeControlProps &props, double ms, int step) {
  constexpr double kMinute = 60000;
  step = std::max(1, step);
  auto floorStep = [&](double at) {
    double whole = std::floor(at / kMinute) * kMinute;
    return whole - (localOf(whole).tm_min % step) * kMinute;
  };
  auto ceilStep = [&](double at) {
    double whole = std::ceil(at / kMinute) * kMinute;
    return whole + ((step - localOf(whole).tm_min % step) % step) * kMinute;
  };
  double low = props.minimumDate.value_or(-std::numeric_limits<double>::infinity());
  double high = props.maximumDate.value_or(std::numeric_limits<double>::infinity());
  double out = floorStep(ms);
  if (out < low) {
    out = ceilStep(low);
    if (out > high) {
      out = low;
    }
  }
  if (out > high) {
    out = floorStep(high);
    if (out < low) {
      out = high;
    }
  }
  return out;
}

controls::Control makeDatePicker(DatePickerHooks hooks, std::shared_ptr<void> &state) {
  auto s = std::make_shared<PickerState>();
  s->hooks = std::move(hooks);
  s->day = controls::CalendarDatePicker();
  s->day.Width(kCalendarPickerWidth);
  s->time = controls::TimePicker();
  s->time.Width(kTimePickerWidth);
  s->time.MinWidth(0);
  s->clock = s->time.ClockIdentifier();
  s->minDate = s->day.MinDate();
  s->maxDate = s->day.MaxDate();
  controls::StackPanel row;
  row.Orientation(controls::Orientation::Horizontal);
  row.Spacing(kPickerGap);
  row.Children().Append(s->day);
  row.Children().Append(s->time);
  controls::UserControl picker;
  picker.Content(row);
  std::weak_ptr<PickerState> weak = s;
  s->day.DateChanged([weak](auto &&, auto &&) {
    if (auto s = weak.lock()) {
      choose(*s);
    }
  });
  s->time.TimeChanged([weak](auto &&, auto &&) {
    if (auto s = weak.lock()) {
      choose(*s);
    }
  });
  state = s;
  return picker;
}

void applyDatePicker(const controls::Control &, const NativeControlProps &props, const std::shared_ptr<void> &state) {
  auto s = std::static_pointer_cast<PickerState>(state);
  if (!s) {
    return;
  }
  s->applying = true;
  bool day = props.mode == "date" || props.mode == "datetime";
  bool time = props.mode == "time" || props.mode == "datetime" || props.mode == "countdown";
  s->day.Visibility(day ? xaml::Visibility::Visible : xaml::Visibility::Collapsed);
  s->time.Visibility(time ? xaml::Visibility::Visible : xaml::Visibility::Collapsed);
  s->day.IsEnabled(props.enabled);
  s->time.IsEnabled(props.enabled);
  // A countdown is hours and minutes, with no AM and PM.
  s->time.ClockIdentifier(props.mode == "countdown" ? winrt::hstring(L"24HourClock") : s->clock);
  s->step = pickerMinuteInterval(props.minuteInterval);
  s->time.MinuteIncrement(s->step);
  s->day.MinDate(props.minimumDate ? dateTimeOf(*props.minimumDate) : s->minDate);
  s->day.MaxDate(props.maximumDate ? dateTimeOf(*props.maximumDate) : s->maxDate);
  // The props are what JavaScript made of the user's choice, or of something else since: only a
  // new date from the app moves what the parts show.
  s->chosen.reset();
  if (props.date && props.date != s->shown) {
    std::tm at = localOf(*props.date);
    s->day.Date(dateTimeOf(*props.date));
    s->time.Time(std::chrono::hours(at.tm_hour) + std::chrono::minutes(minuteOnInterval(at.tm_min, s->step)));
  }
  s->shown = props.date;
  s->applying = false;
}

} // namespace ngn::winui
