// The native controls' sizes as WinUI 3's Fluent styles draw them: a Button 32 high with 11 and 5
// pixels of padding round its label, a ToggleSwitch's 40 by 20 track, a ProgressRing 32 square, a
// SegmentedControl as a row of buttons, a DatePicker and an AutoSuggestBox 32 high.
#pragma once

#include "ngn/native-controls.h"

#include <memory>

namespace ngn::winui {

std::shared_ptr<ControlMeasurer> makeControlMeasurer();

} // namespace ngn::winui
