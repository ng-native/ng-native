// <cxxabi.h> for react-native-worklets on Windows (cmake/libraries/react-native-worklets.cmake):
// its JSISerializer names a host object's type with abi::__cxa_demangle. MSVC's type names are
// already readable ("class foo::Bar"), so the name is answered as it is.
#pragma once

#include <cstdlib>
#include <cstring>

namespace abi {

inline char *__cxa_demangle(const char *name, char *, std::size_t *, int *status) {
  if (status) {
    *status = name ? 0 : -2;
  }
  return name ? _strdup(name) : nullptr;
}

} // namespace abi
