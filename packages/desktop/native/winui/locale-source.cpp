#include "services.h"

#include "dwrite-text.h"

#include "ngn/posix-locale.h"

#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Globalization.h>
#include <winrt/Windows.System.UserProfile.h>

#include <algorithm>
#include <cctype>

namespace ngn::winui {

namespace {

// A field of the user's regional format, or empty.
std::wstring localeInfo(LCTYPE type) {
  wchar_t value[128] = L"";
  int length = GetLocaleInfoEx(LOCALE_NAME_USER_DEFAULT, type, value, static_cast<int>(std::size(value)));
  return length > 1 ? std::wstring(value, static_cast<size_t>(length - 1)) : L"";
}

std::optional<DWORD> localeNumber(LCTYPE type) {
  DWORD value = 0;
  if (GetLocaleInfoEx(LOCALE_NAME_USER_DEFAULT, type | LOCALE_RETURN_NUMBER, reinterpret_cast<LPWSTR>(&value),
                      sizeof value / sizeof(wchar_t)) == 0) {
    return std::nullopt;
  }
  return value;
}

// The user's languages, most preferred first: Settings' list, else the display languages.
std::vector<std::string> preferredLanguages() {
  std::vector<std::string> out;
  try {
    for (const auto &language : winrt::Windows::System::UserProfile::GlobalizationPreferences::Languages()) {
      out.push_back(winrt::to_string(language));
    }
  } catch (const winrt::hresult_error &) {
    out.clear();
  }
  if (out.empty()) {
    ULONG count = 0, size = 0;
    if (GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &count, nullptr, &size) && size > 0) {
      std::wstring list(size, L'\0');
      if (GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &count, list.data(), &size)) {
        for (const wchar_t *at = list.c_str(); *at; at += wcslen(at) + 1) {
          out.push_back(narrow(at));
        }
      }
    }
  }
  std::vector<std::string> unique;
  for (auto &tag : out) {
    if (std::find(unique.begin(), unique.end(), tag) == unique.end()) {
      unique.push_back(std::move(tag));
    }
  }
  return unique;
}

// expo-localization's name for the regional format's calendar, from winnls.h's calendar ids
// (CAL_JAPAN and the rest), which a header included before this one leaves undefined.
std::string calendarName() {
  constexpr DWORD kJapan = 3, kTaiwan = 4, kHijri = 6, kThai = 7, kHebrew = 8, kPersian = 22, kUmAlQura = 23;
  switch (localeNumber(LOCALE_ICALENDARTYPE).value_or(1)) {
    case kJapan:
      return "japanese";
    case kTaiwan:
      return "roc";
    case kHijri:
      return "islamic";
    case kUmAlQura:
      return "islamic-umalqura";
    case kThai:
      return "buddhist";
    case kHebrew:
      return "hebrew";
    case kPersian:
      return "persian";
    default:
      // The Gregorian calendar in its localized forms, and Korea's, which counts Gregorian years.
      return "gregorian";
  }
}

// The local zone's IANA name ("Europe/London"), which Windows' own zone names are not.
std::string localTimeZone() {
  try {
    return winrt::to_string(winrt::Windows::Globalization::Calendar().GetTimeZone());
  } catch (const winrt::hresult_error &) {
    return "";
  }
}

class WindowsLocales final : public LocaleSource {
 public:
  std::vector<LocaleFacts> locales() override {
    std::string region = systemRegionCode();
    LocaleFacts formats{
        .decimalSeparator = narrow(localeInfo(LOCALE_SDECIMAL)),
        .groupingSeparator = narrow(localeInfo(LOCALE_STHOUSAND)),
        // LOCALE_IMEASURE is 0 for metric and 1 for U.S., where POSIX's is 1 and 2.
        .measurementSystem = measurementSystemOf(localeNumber(LOCALE_IMEASURE).value_or(0) == 1 ? 2 : 1, region),
        .currencyCode = narrow(localeInfo(LOCALE_SINTLSYMBOL)),
        .currencySymbol = narrow(localeInfo(LOCALE_SCURRENCY)),
        .temperatureUnit = temperatureUnitOf(region),
    };
    std::vector<LocaleFacts> out;
    for (const auto &tag : preferredLanguages()) {
      auto facts = formats;
      facts.languageTag = tag;
      facts.rightToLeft = rightToLeftLanguage(tag);
      out.push_back(std::move(facts));
    }
    return out;
  }

  CalendarFacts calendars() override {
    CalendarFacts facts{.calendar = calendarName(), .timeZone = localTimeZone()};
    // The long time format: "HH:mm:ss" on a 24-hour clock, "h:mm:ss tt" on a 12-hour one.
    facts.uses24hourClock = localeInfo(LOCALE_STIMEFORMAT).find(L'H') != std::wstring::npos;
    // 0 is Monday and 6 Sunday; expo-localization's 1 is Sunday.
    facts.firstWeekday = static_cast<int>((localeNumber(LOCALE_IFIRSTDAYOFWEEK).value_or(6) + 1) % 7) + 1;
    return facts;
  }
};

} // namespace

std::string systemRegionCode() {
  auto region = narrow(localeInfo(LOCALE_SISO3166CTRYNAME));
  // A two-letter region; a format with none ("en-150"'s Europe, an invariant one) takes the
  // country set in Settings.
  if (region.size() == 2 && std::isalpha(static_cast<unsigned char>(region[0]))) {
    return region;
  }
  wchar_t geo[16] = L"";
  int length = GetUserDefaultGeoName(geo, static_cast<int>(std::size(geo)));
  std::string country = length > 1 ? narrow(std::wstring(geo, static_cast<size_t>(length - 1))) : "";
  return country.size() == 2 ? country : "";
}

std::shared_ptr<LocaleSource> makeLocaleSource() {
  return std::make_shared<WindowsLocales>();
}

} // namespace ngn::winui
