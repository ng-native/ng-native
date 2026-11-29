// The few POSIX names the core uses that Windows' C runtime spells otherwise or lacks.
//
// Signals: Windows' C runtime defines only SIGINT, SIGTERM, SIGABRT, SIGSEGV, SIGFPE and SIGILL,
// and has none to send. The Windows launcher ends a program for any of them and reports the one it
// was asked for (windows-launcher.cpp).
//
// localtime_r and gmtime_r: Windows' thread-safe forms take their arguments the other way round;
// timegm is _mkgmtime.
#pragma once

#include <csignal>
#include <ctime>

#ifdef _WIN32
#ifndef SIGHUP
#define SIGHUP 1
#endif
#ifndef SIGKILL
#define SIGKILL 9
#endif
#ifndef SIGPIPE
#define SIGPIPE 13
#endif

inline struct tm *localtime_r(const time_t *time, struct tm *out) {
  return localtime_s(out, time) == 0 ? out : nullptr;
}

inline struct tm *gmtime_r(const time_t *time, struct tm *out) {
  return gmtime_s(out, time) == 0 ? out : nullptr;
}

inline time_t timegm(struct tm *time) {
  return _mkgmtime(time);
}
#endif
