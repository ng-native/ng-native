// installCrashReport on Windows: an unhandled exception filter in place of crash-report.cpp's
// fatal signal handler. It writes the exception, then each frame of the crashed thread's stack as
// its module and offset (symbols need the build's .pdb, which a report is read against), to the
// report and to stderr, then lets Windows end the process as it would have, so Windows Error
// Reporting still sees the crash.
#include "ngn/crash-report.h"

#include <windows.h>

#include <cstdio>
#include <cstring>
#include <filesystem>

namespace ngn {

namespace {

// Set before the filter is installed: the filter allocates nothing.
wchar_t gPath[4096];
char gProgram[256];

const char *exceptionName(DWORD code) {
  switch (code) {
    case EXCEPTION_ACCESS_VIOLATION: return "an access violation";
    case EXCEPTION_STACK_OVERFLOW: return "a stack overflow";
    case EXCEPTION_ILLEGAL_INSTRUCTION: return "an illegal instruction";
    case EXCEPTION_INT_DIVIDE_BY_ZERO: return "an integer division by zero";
    case EXCEPTION_IN_PAGE_ERROR: return "a page that could not be read";
    case 0xC0000409: return "a failed fast-fail check (__fastfail or a buffer overrun)";
    case 0xE06D7363: return "an uncaught C++ exception";
    default: return "an unhandled exception";
  }
}

void put(HANDLE out, const char *text) {
  if (out == INVALID_HANDLE_VALUE || out == nullptr) {
    return;
  }
  DWORD wrote = 0;
  WriteFile(out, text, static_cast<DWORD>(std::strlen(text)), &wrote, nullptr);
}

void report(HANDLE out, const EXCEPTION_RECORD &record, void *const *frames, USHORT count) {
  char line[512];
  std::snprintf(
      line, sizeof line, "%s crashed: %s (exception 0x%08lX at %p)\n", gProgram, exceptionName(record.ExceptionCode),
      static_cast<unsigned long>(record.ExceptionCode), record.ExceptionAddress);
  put(out, line);
  for (USHORT i = 0; i < count; i++) {
    HMODULE module = nullptr;
    char name[MAX_PATH] = "?";
    if (GetModuleHandleExA(
            GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            static_cast<LPCSTR>(frames[i]), &module)) {
      char full[MAX_PATH];
      if (GetModuleFileNameA(module, full, sizeof full)) {
        const char *base = std::strrchr(full, '\\');
        std::snprintf(name, sizeof name, "%s", base ? base + 1 : full);
      }
    }
    auto offset = reinterpret_cast<const char *>(frames[i]) - reinterpret_cast<const char *>(module);
    std::snprintf(line, sizeof line, "%2u  %s+0x%llx\n", i, name, static_cast<unsigned long long>(offset));
    put(out, line);
  }
}

LONG WINAPI onUnhandledException(EXCEPTION_POINTERS *info) {
  void *frames[64];
  // The filter's own frames and the dispatcher's are left off the top.
  USHORT count = RtlCaptureStackBackTrace(2, 64, frames, nullptr);
  HANDLE file = CreateFileW(gPath, GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  report(GetStdHandle(STD_ERROR_HANDLE), *info->ExceptionRecord, frames, count);
  if (file != INVALID_HANDLE_VALUE) {
    report(file, *info->ExceptionRecord, frames, count);
    CloseHandle(file);
  }
  return EXCEPTION_CONTINUE_SEARCH;
}

} // namespace

void installCrashReport(const std::string &path, const std::string &program) {
  std::error_code ignored;
  // The host runs with a UTF-8 code page (windows/utf8.manifest), so a narrow path is UTF-8.
  std::filesystem::path file(path);
  std::filesystem::create_directories(file.parent_path(), ignored);
  wcsncpy_s(gPath, file.wstring().c_str(), _TRUNCATE);
  strncpy_s(gProgram, program.c_str(), _TRUNCATE);
  SetUnhandledExceptionFilter(onUnhandledException);
}

} // namespace ngn
