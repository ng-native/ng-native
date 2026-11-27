// Force-included into react-native-worklets' shared C++ on Windows
// (cmake/libraries/react-native-worklets.cmake), as linux-worklets.h is on Linux:
// - <algorithm>, <iterator> and <stdexcept>, which some of its sources use without including.
// - The one-argument pthread_setname_np, which worklets 0.13 calls on every OS but Android to name
//   the thread an AsyncQueue starts: here the thread's description, which a debugger shows.
#pragma once

#include <windows.h>
#undef GetCurrentTime

#include <algorithm>
#include <iterator>
#include <stdexcept>
#include <string>

inline int pthread_setname_np(const char *name) {
  int n = MultiByteToWideChar(CP_UTF8, 0, name, -1, nullptr, 0);
  std::wstring wide(static_cast<size_t>(n > 0 ? n : 1), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, name, -1, wide.data(), n);
  return SUCCEEDED(SetThreadDescription(GetCurrentThread(), wide.c_str())) ? 0 : -1;
}
