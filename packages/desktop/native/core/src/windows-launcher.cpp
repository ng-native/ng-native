// ProcessLauncher over CreateProcessW, as posix-launcher.cpp is over posix_spawn: no shell, the
// environment given and nothing else, a pipe for each standard stream read on threads of their own,
// and the exit reported once both pipes close and the program has ended. Only the three pipe ends
// are inherited (PROC_THREAD_ATTRIBUTE_HANDLE_LIST), none of the host's other handles. Anonymous
// pipes have no non-blocking writes, so a program's stdin has a thread of its own that writes what
// is queued, and the JavaScript thread never waits on a program.
//
// Windows has no signals: kill ends the program with TerminateProcess whatever the signal, and its
// exit reports the signal it was asked for, as a program a signal stopped reports it on macOS and
// Linux.
#include "ngn/posix-compat.h"
#include "ngn/processes.h"

#include <windows.h>

#include <condition_variable>
#include <deque>
#include <mutex>
#include <thread>

namespace ngn {

namespace {

std::wstring widen(const std::string &utf8) {
  if (utf8.empty()) {
    return {};
  }
  int n = MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);
  std::wstring out(static_cast<size_t>(n), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), out.data(), n);
  return out;
}

std::string lastError() {
  DWORD code = GetLastError();
  wchar_t *text = nullptr;
  FormatMessageW(
      FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, nullptr, code, 0,
      reinterpret_cast<wchar_t *>(&text), 0, nullptr);
  std::string out;
  if (text) {
    int n = WideCharToMultiByte(CP_UTF8, 0, text, -1, nullptr, 0, nullptr, nullptr);
    out.resize(static_cast<size_t>(n > 0 ? n - 1 : 0));
    WideCharToMultiByte(CP_UTF8, 0, text, -1, out.data(), n, nullptr, nullptr);
    LocalFree(text);
    while (!out.empty() && (out.back() == '\n' || out.back() == '\r' || out.back() == '.')) {
      out.pop_back();
    }
  }
  return out.empty() ? "error " + std::to_string(code) : out;
}

} // namespace

// One argument quoted as the C runtime's CommandLineToArgvW reads it back: in quotes when it has
// a space, a tab or a quote or is empty, its quotes escaped and the backslashes before them and
// before the closing quote doubled.
std::wstring quoteWindowsArgument(const std::wstring &arg) {
  if (!arg.empty() && arg.find_first_of(L" \t\n\v\"") == std::wstring::npos) {
    return arg;
  }
  std::wstring out = L"\"";
  for (size_t i = 0;; ++i) {
    size_t slashes = 0;
    while (i < arg.size() && arg[i] == L'\\') {
      ++i;
      ++slashes;
    }
    if (i == arg.size()) {
      out.append(slashes * 2, L'\\');
      break;
    }
    if (arg[i] == L'"') {
      out.append(slashes * 2 + 1, L'\\');
    } else {
      out.append(slashes, L'\\');
    }
    out.push_back(arg[i]);
  }
  out.push_back(L'"');
  return out;
}

namespace {

class WindowsLauncher final : public ProcessLauncher, public std::enable_shared_from_this<WindowsLauncher> {
 public:
  ~WindowsLauncher() override = default;

  void setEvents(Events events) override {
    std::lock_guard lock(mutex_);
    events_ = std::make_shared<Events>(std::move(events));
  }

  std::variant<int, std::string> spawn(
      const std::string &path,
      const std::vector<std::string> &args,
      const std::optional<std::string> &cwd,
      const std::map<std::string, std::string> &env) override {
    SECURITY_ATTRIBUTES inheritable{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
    HANDLE inRead = nullptr, inWrite = nullptr, outRead = nullptr, outWrite = nullptr, errRead = nullptr,
           errWrite = nullptr;
    auto closeAll = [&] {
      for (HANDLE h : {inRead, inWrite, outRead, outWrite, errRead, errWrite}) {
        if (h) {
          CloseHandle(h);
        }
      }
    };
    if (!CreatePipe(&inRead, &inWrite, &inheritable, 0) || !CreatePipe(&outRead, &outWrite, &inheritable, 0) ||
        !CreatePipe(&errRead, &errWrite, &inheritable, 0)) {
      std::string why = lastError();
      closeAll();
      return "could not make pipes: " + why;
    }
    // The host's ends stay out of the program.
    for (HANDLE h : {inWrite, outRead, errRead}) {
      SetHandleInformation(h, HANDLE_FLAG_INHERIT, 0);
    }

    HANDLE inherited[3] = {inRead, outWrite, errWrite};
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
    std::vector<char> listMemory(size);
    auto list = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(listMemory.data());
    InitializeProcThreadAttributeList(list, 1, 0, &size);
    UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherited, sizeof inherited, nullptr, nullptr);

    STARTUPINFOEXW startup{};
    startup.StartupInfo.cb = sizeof startup;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = inRead;
    startup.StartupInfo.hStdOutput = outWrite;
    startup.StartupInfo.hStdError = errWrite;
    startup.lpAttributeList = list;

    std::wstring program = widen(path);
    std::wstring commandLine = quoteWindowsArgument(program);
    for (const auto &arg : args) {
      commandLine += L' ';
      commandLine += quoteWindowsArgument(widen(arg));
    }
    // The environment block: each NAME=value, ending in an empty one. std::map keeps the names
    // sorted, as Windows expects them.
    std::wstring block;
    for (const auto &[name, value] : env) {
      block += widen(name) + L"=" + widen(value);
      block.push_back(L'\0');
    }
    block.push_back(L'\0');
    std::wstring directory = cwd ? widen(*cwd) : std::wstring();

    PROCESS_INFORMATION info{};
    BOOL started = CreateProcessW(
        program.c_str(), commandLine.data(), nullptr, nullptr, TRUE,
        EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW, block.data(),
        cwd ? directory.c_str() : nullptr, &startup.StartupInfo, &info);
    std::string why = started ? std::string() : lastError();
    DeleteProcThreadAttributeList(list);
    CloseHandle(inRead);
    CloseHandle(outWrite);
    CloseHandle(errWrite);
    if (!started) {
      CloseHandle(inWrite);
      CloseHandle(outRead);
      CloseHandle(errRead);
      return path + " did not start: " + why;
    }
    CloseHandle(info.hThread);

    int handle;
    std::shared_ptr<Events> events;
    auto running = std::make_shared<Running>();
    running->process = info.hProcess;
    running->in = std::make_shared<Stdin>(inWrite);
    {
      std::lock_guard lock(mutex_);
      handle = ++next_;
      running_[handle] = running;
      events = events_;
    }
    auto self = shared_from_this();
    std::thread([self, handle, running, outRead, errRead, events] {
      std::thread errReader([&] { read(errRead, handle, true, events); });
      read(outRead, handle, false, events);
      errReader.join();
      WaitForSingleObject(running->process, INFINITE);
      DWORD code = 0;
      GetExitCodeProcess(running->process, &code);
      self->finished(handle);
      std::optional<int> killedWith;
      {
        std::lock_guard lock(self->mutex_);
        killedWith = running->killedWith;
      }
      // The process handle, held until now, keeps its id from going to another process.
      CloseHandle(running->process);
      if (events && events->exit) {
        if (killedWith) {
          events->exit(handle, std::nullopt, signalName(*killedWith));
        } else {
          events->exit(handle, static_cast<int>(code), std::nullopt);
        }
      }
    }).detach();
    return handle;
  }

  void write(int handle, const std::string &data) override {
    if (auto in = stdinOf(handle)) {
      in->write(data);
    }
  }

  void closeStdin(int handle) override {
    if (auto in = stdinOf(handle)) {
      in->close();
    }
  }

  int lastHandle() const override {
    std::lock_guard lock(mutex_);
    return next_;
  }

  void killAll(int signal) override {
    std::lock_guard lock(mutex_);
    for (auto &[handle, running] : running_) {
      end(*running, signal);
    }
  }

  void kill(int handle, int signal) override {
    std::lock_guard lock(mutex_);
    if (auto it = running_.find(handle); it != running_.end()) {
      end(*it->second, signal);
    }
  }

 private:
  // A program's stdin: what it has not taken yet, written by a thread of its own while there is
  // some. Closing waits for that to drain; a broken pipe drops the rest.
  class Stdin : public std::enable_shared_from_this<Stdin> {
   public:
    explicit Stdin(HANDLE pipe) : pipe_(pipe) {}
    ~Stdin() {
      if (pipe_) {
        CloseHandle(pipe_);
      }
    }

    void write(const std::string &data) {
      std::lock_guard lock(mutex_);
      if (!pipe_ || closing_ || data.empty()) {
        return;
      }
      pending_.push_back(data);
      if (!draining_) {
        draining_ = true;
        std::thread([self = shared_from_this()] { self->drain(); }).detach();
      }
    }

    void close() {
      std::lock_guard lock(mutex_);
      closing_ = true;
      if (!draining_ && pipe_) {
        CloseHandle(pipe_);
        pipe_ = nullptr;
      }
    }

   private:
    void drain() {
      while (true) {
        std::string next;
        HANDLE pipe;
        {
          std::lock_guard lock(mutex_);
          if (pending_.empty() || !pipe_) {
            draining_ = false;
            if (closing_ && pipe_) {
              CloseHandle(pipe_);
              pipe_ = nullptr;
            }
            return;
          }
          next = std::move(pending_.front());
          pending_.pop_front();
          pipe = pipe_;
        }
        size_t offset = 0;
        while (offset < next.size()) {
          DWORD wrote = 0;
          DWORD chunk = static_cast<DWORD>(std::min<size_t>(next.size() - offset, 1 << 16));
          if (!WriteFile(pipe, next.data() + offset, chunk, &wrote, nullptr)) {
            // The program stopped reading: what is left can never be read.
            std::lock_guard lock(mutex_);
            pending_.clear();
            break;
          }
          offset += wrote;
        }
      }
    }

    std::mutex mutex_;
    HANDLE pipe_;
    std::deque<std::string> pending_;
    bool closing_{false};
    bool draining_{false};
  };

  struct Running {
    HANDLE process{nullptr};
    std::shared_ptr<Stdin> in;
    std::optional<int> killedWith;
  };

  // Under mutex_.
  static void end(Running &running, int signal) {
    if (!running.killedWith) {
      running.killedWith = signal;
    }
    TerminateProcess(running.process, 128 + static_cast<UINT>(signal));
  }

  std::shared_ptr<Stdin> stdinOf(int handle) {
    std::lock_guard lock(mutex_);
    auto it = running_.find(handle);
    return it == running_.end() ? nullptr : it->second->in;
  }

  static void read(HANDLE pipe, int handle, bool isStderr, const std::shared_ptr<Events> &events) {
    char buffer[8192];
    while (true) {
      DWORD n = 0;
      if (!ReadFile(pipe, buffer, sizeof buffer, &n, nullptr) || n == 0) {
        break;
      }
      if (events && events->output) {
        events->output(handle, isStderr, std::string(buffer, n));
      }
    }
    CloseHandle(pipe);
  }

  static std::string signalName(int signal) {
    switch (signal) {
      case SIGTERM: return "SIGTERM";
      case SIGINT: return "SIGINT";
      case SIGKILL: return "SIGKILL";
      case SIGHUP: return "SIGHUP";
      default: return "SIG" + std::to_string(signal);
    }
  }

  void finished(int handle) {
    std::shared_ptr<Running> running;
    {
      std::lock_guard lock(mutex_);
      if (auto it = running_.find(handle); it != running_.end()) {
        running = it->second;
        running_.erase(it);
      }
    }
    if (running) {
      running->in->close();
    }
  }

  mutable std::mutex mutex_;
  std::shared_ptr<Events> events_;
  std::map<int, std::shared_ptr<Running>> running_;
  int next_{0};
};

} // namespace

std::shared_ptr<ProcessLauncher> makeSystemLauncher() {
  return std::make_shared<WindowsLauncher>();
}

} // namespace ngn
