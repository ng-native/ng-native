#include "services.h"

#include <powrprof.h>
#include <powersetting.h>

#include <algorithm>
#include <map>
#include <mutex>
#include <vector>

namespace ngn::winui {

namespace {

// winnt.h's GUID_ACDC_POWER_SOURCE, GUID_BATTERY_PERCENTAGE_REMAINING and GUID_POWER_SAVING_STATUS
// (battery saver), whose definitions need initguid.h.
constexpr GUID kPowerSource{0x5D3E9A59, 0xE9D5, 0x4B00, {0xA6, 0xBD, 0xFF, 0x34, 0xFF, 0x51, 0x65, 0x48}};
constexpr GUID kBatteryPercentage{0xA7AD8041, 0xB45A, 0x4CAE, {0x87, 0xA3, 0xEE, 0xCB, 0xB4, 0x68, 0xA9, 0xE1}};
constexpr GUID kPowerSaving{0xe00958c0, 0xc213, 0x4ace, {0xac, 0x77, 0xfe, 0xcc, 0xed, 0x2e, 0xee, 0xa5}};

// The watches by id, which each registration carries as its context: a notification that arrives
// as a watch ends finds nothing, rather than a watch already freed.
std::mutex gWatchesMutex;
std::map<uintptr_t, std::function<void()>> gWatches;
uintptr_t gNextWatch = 1;

ULONG CALLBACK powerChanged(PVOID context, ULONG, PVOID) {
  std::function<void()> changed;
  {
    std::lock_guard lock(gWatchesMutex);
    auto watch = gWatches.find(reinterpret_cast<uintptr_t>(context));
    if (watch == gWatches.end()) {
      return ERROR_SUCCESS;
    }
    changed = watch->second;
  }
  changed();
  return ERROR_SUCCESS;
}

class SystemPowerSource final : public PowerSource {
 public:
  PowerFacts facts() override {
    PowerFacts facts;
    SYSTEM_POWER_STATUS status{};
    if (!GetSystemPowerStatus(&status)) {
      return facts;
    }
    // 128 is no system battery; 255 is a status Windows cannot read.
    facts.hasBattery = status.BatteryFlag != 128 && status.BatteryFlag != 255;
    facts.externalPower = status.ACLineStatus == 1;
    if (facts.hasBattery) {
      facts.level = status.BatteryLifePercent <= 100 ? status.BatteryLifePercent / 100.0 : 0;
      facts.charging = (status.BatteryFlag & 8) != 0;
      facts.charged = facts.externalPower && !facts.charging && status.BatteryLifePercent == 100;
    }
    // Battery saver (energy saver on Windows 11).
    facts.lowPowerMode = status.SystemStatusFlag == 1;
    return facts;
  }

  std::function<void()> watch(std::function<void()> changed) override {
    uintptr_t id = 0;
    {
      std::lock_guard lock(gWatchesMutex);
      id = gNextWatch++;
      gWatches[id] = std::move(changed);
    }
    DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS parameters{powerChanged, reinterpret_cast<PVOID>(id)};
    std::vector<HPOWERNOTIFY> registrations;
    for (const GUID &setting : {kPowerSource, kBatteryPercentage, kPowerSaving}) {
      HPOWERNOTIFY registration = nullptr;
      if (PowerSettingRegisterNotification(&setting, DEVICE_NOTIFY_CALLBACK, &parameters, &registration) == ERROR_SUCCESS) {
        registrations.push_back(registration);
      }
    }
    return [id, registrations] {
      for (auto registration : registrations) {
        PowerSettingUnregisterNotification(registration);
      }
      std::lock_guard lock(gWatchesMutex);
      gWatches.erase(id);
    };
  }
};

} // namespace

std::shared_ptr<PowerSource> makePowerSource() {
  return std::make_shared<SystemPowerSource>();
}

} // namespace ngn::winui
