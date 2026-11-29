#include "services.h"

#include "dwrite-text.h"

namespace ngn::winui {

namespace {

std::optional<std::string> registryText(HKEY root, const wchar_t *key, const wchar_t *name) {
  DWORD size = 0;
  if (RegGetValueW(root, key, name, RRF_RT_REG_SZ, nullptr, nullptr, &size) != ERROR_SUCCESS || size < sizeof(wchar_t)) {
    return std::nullopt;
  }
  std::wstring value(size / sizeof(wchar_t), L'\0');
  if (RegGetValueW(root, key, name, RRF_RT_REG_SZ, nullptr, value.data(), &size) != ERROR_SUCCESS) {
    return std::nullopt;
  }
  value.resize(wcsnlen(value.c_str(), value.size()));
  // Firmware fills a field it has nothing for with spaces, or with words that say so.
  while (!value.empty() && value.back() == L' ') {
    value.pop_back();
  }
  if (value.empty() || value == L"System manufacturer" || value == L"System Product Name" || value == L"To Be Filled By O.E.M.") {
    return std::nullopt;
  }
  return narrow(value);
}

std::optional<DWORD> registryNumber(HKEY root, const wchar_t *key, const wchar_t *name) {
  DWORD value = 0, size = sizeof value;
  if (RegGetValueW(root, key, name, RRF_RT_REG_DWORD, nullptr, &value, &size) != ERROR_SUCCESS) {
    return std::nullopt;
  }
  return value;
}

// The machine's own architecture, not this process's: an x64 build runs emulated on an Arm PC.
std::string nativeArchitecture() {
  USHORT process = 0, machine = 0;
  if (!IsWow64Process2(GetCurrentProcess(), &process, &machine)) {
    SYSTEM_INFO info{};
    GetNativeSystemInfo(&info);
    machine = info.wProcessorArchitecture == PROCESSOR_ARCHITECTURE_ARM64 ? IMAGE_FILE_MACHINE_ARM64 : IMAGE_FILE_MACHINE_AMD64;
  }
  switch (machine) {
    case IMAGE_FILE_MACHINE_ARM64:
      return "arm64";
    case IMAGE_FILE_MACHINE_AMD64:
      return "x86_64";
    case IMAGE_FILE_MACHINE_I386:
      return "x86";
    default:
      return "unknown";
  }
}

} // namespace

MachineFacts machineFacts() {
  constexpr const wchar_t *bios = L"HARDWARE\\DESCRIPTION\\System\\BIOS";
  constexpr const wchar_t *current = L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
  MachineFacts facts;
  facts.manufacturer = registryText(HKEY_LOCAL_MACHINE, bios, L"SystemManufacturer");
  facts.modelId = registryText(HKEY_LOCAL_MACHINE, bios, L"SystemProductName").value_or("");

  // The real version, which GetVersionEx hides from an app whose manifest does not name it.
  using RtlGetVersion = LONG(WINAPI *)(OSVERSIONINFOW *);
  OSVERSIONINFOW version{sizeof version};
  if (auto get = reinterpret_cast<RtlGetVersion>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion"))) {
    get(&version);
  }
  facts.osVersion = std::to_string(version.dwMajorVersion) + "." + std::to_string(version.dwMinorVersion) + "." +
      std::to_string(version.dwBuildNumber);
  // The build with its update revision ("22000.2538"), as winver shows it.
  facts.osBuildId = std::to_string(version.dwBuildNumber);
  if (auto revision = registryNumber(HKEY_LOCAL_MACHINE, current, L"UBR")) {
    facts.osBuildId += "." + std::to_string(*revision);
  }

  // The name Settings shows as the device's, in the case it was given (not NetBIOS's capitals).
  wchar_t name[256] = L"";
  DWORD length = static_cast<DWORD>(std::size(name));
  if (GetComputerNameExW(ComputerNamePhysicalDnsHostname, name, &length) && length > 0) {
    facts.deviceName = narrow(std::wstring(name, length));
  }
  MEMORYSTATUSEX memory{sizeof memory};
  if (GlobalMemoryStatusEx(&memory)) {
    facts.totalMemory = memory.ullTotalPhys;
  }
  facts.architectures = {nativeArchitecture()};
  return facts;
}

} // namespace ngn::winui
