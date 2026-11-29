// What the core tests take from <unistd.h> and <stdlib.h>, on Windows too: getpid for unique temp
// folders, access, setenv and unsetenv, mkdtemp and sleep. On macOS and Linux, the system's own.
#pragma once

#ifdef _WIN32
#include <direct.h>
#include <io.h>
#include <process.h>
#include <windows.h>

#include <cstdlib>
#include <cstring>
#include <random>
#include <string>

#ifndef F_OK
#define F_OK 0
#define W_OK 2
#define R_OK 4
// Windows has no execute permission bit to ask about: X_OK asks only that the path exists.
#define X_OK 0
#endif

inline int getpid() {
  return _getpid();
}

inline int access(const char *path, int mode) {
  return _access(path, mode);
}

inline int setenv(const char *name, const char *value, int overwrite) {
  if (!overwrite && std::getenv(name)) {
    return 0;
  }
  return _putenv_s(name, value);
}

inline int unsetenv(const char *name) {
  return _putenv_s(name, "");
}

// Replaces the template's trailing XXXXXX and makes the folder, as POSIX's mkdtemp does.
inline char *mkdtemp(char *pattern) {
  size_t length = std::strlen(pattern);
  if (length < 6 || std::strcmp(pattern + length - 6, "XXXXXX") != 0) {
    return nullptr;
  }
  static const char letters[] = "abcdefghijklmnopqrstuvwxyz0123456789";
  std::random_device random;
  for (int attempt = 0; attempt < 100; attempt++) {
    for (size_t i = length - 6; i < length; i++) {
      pattern[i] = letters[random() % (sizeof letters - 1)];
    }
    if (_mkdir(pattern) == 0) {
      return pattern;
    }
  }
  return nullptr;
}

inline unsigned sleep(unsigned seconds) {
  Sleep(seconds * 1000);
  return 0;
}
#else
#include <stdlib.h>
#include <unistd.h>
#endif
