// The core tests: toolkit-free, on the in-memory fake backend, on every OS CI builds the core on.
//
// On Windows the binary is also the program the launcher tests spawn (windows-launcher.test.cpp),
// since Windows has no /bin/cat or /bin/sleep: `--ngn-test-program <what>` runs one of these and
// exits, before doctest sees the arguments.
#define DOCTEST_CONFIG_IMPLEMENT
#include <doctest/doctest.h>

#ifdef _WIN32
#include "ngn/crash-report.h"

#include <windows.h>

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

namespace {

int runTestProgram(int argc, char **argv) {
  std::string what = argv[2];
  if (what == "cat") {
    // stdin to stdout, byte for byte, until stdin ends.
    char buffer[8192];
    DWORD n = 0;
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
    while (ReadFile(in, buffer, sizeof buffer, &n, nullptr) && n > 0) {
      DWORD wrote = 0;
      WriteFile(out, buffer, n, &wrote, nullptr);
    }
    return 0;
  }
  if (what == "sleep") {
    Sleep(static_cast<DWORD>(std::atoi(argc > 3 ? argv[3] : "30")) * 1000);
    return 0;
  }
  if (what == "env") {
    // Each named variable as NAME=value, or NAME unset.
    for (int i = 3; i < argc; i++) {
      const char *value = std::getenv(argv[i]);
      std::printf(value ? "%s=%s\n" : "%s unset\n", argv[i], value ? value : "");
    }
    return 0;
  }
  if (what == "args") {
    // Each argument on a line of its own, as the program received it.
    for (int i = 3; i < argc; i++) {
      std::printf("%s\n", argv[i]);
    }
    return 0;
  }
  if (what == "close-stdin") {
    CloseHandle(GetStdHandle(STD_INPUT_HANDLE));
    std::printf("closed\n");
    std::fflush(stdout);
    Sleep(2000);
    return 0;
  }
  if (what == "crash") {
    // The crash report installed at the path given, then an access violation, with Windows Error
    // Reporting's dialog off so nothing waits on it.
    SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
    ngn::installCrashReport(argv[3], "ngn-crash-test");
    volatile int *nowhere = nullptr;
    *nowhere = 1;
    return 0;
  }
  if (what == "exit") {
    return std::atoi(argc > 3 ? argv[3] : "0");
  }
  std::fprintf(stderr, "unknown test program %s\n", what.c_str());
  return 2;
}

} // namespace
#endif

int main(int argc, char **argv) {
#ifdef _WIN32
  if (argc > 2 && std::strcmp(argv[1], "--ngn-test-program") == 0) {
    return runTestProgram(argc, argv);
  }
#endif
  doctest::Context context(argc, argv);
  return context.run();
}
