// Force-included into Reanimated's shared C++ on Windows (cmake/libraries/react-native-reanimated.cmake):
// the props holder Linux takes too (linux-reanimated-props.h), after windows.h, whose wingdi.h macros
// TRANSPARENT and OPAQUE are names Reanimated's sources use. windows.h's include guard keeps a later
// include from defining them again.
#pragma once

#include <windows.h>
#undef GetCurrentTime
#undef TRANSPARENT
#undef OPAQUE

#include "linux-reanimated-props.h"
