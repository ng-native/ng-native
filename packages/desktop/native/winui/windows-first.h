// Included first in every WinUI backend source (winui/CMakeLists.txt, /FI): windows.h, whose
// include guard then keeps a later include from defining its GetCurrentTime macro again, which
// would break the WinUI projection's GetCurrentTime methods.
#pragma once

#include <windows.h>
// Before any C++/WinRT header, so it can take classic COM interfaces (IWindowNative and the rest).
#include <unknwn.h>
#undef GetCurrentTime
