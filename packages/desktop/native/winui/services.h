// The desktop modules' OS sources on Windows (DesktopModuleSources in ngn/desktop-modules.h), one
// file each beside this header. Those that show UI take `runOnUiThread`, which runs a task on the
// XAML thread, and `frontWindow`, the window a dialog belongs to (null for none).
#pragma once

#include "ngn/app-info.h"
#include "ngn/battery.h"
#include "ngn/crypto.h"
#include "ngn/desktop-expo.h"
#include "ngn/file-system.h"
#include "ngn/fonts.h"
#include "ngn/image-manipulator.h"
#include "ngn/processes.h"

#include <windows.h>
#include <dwrite_3.h>
#include <winrt/base.h>

// windows.h defines GetCurrentTime, a WinUI method name.
#undef GetCurrentTime

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <utility>

namespace ngn::winui {

using RunOnUiThread = std::function<void(std::function<void()>)>;
using FrontWindow = std::function<HWND()>;

// A path as the core keeps it (UTF-8, `/` between its parts) as Windows' wide calls take it.
std::wstring windowsPath(const std::string &path);

// Shell's opener (shell-opener.cpp): ShellExecuteEx for urls and files, and the folder a file is in
// opened with the file selected (SHOpenFolderAndSelectItems). Each runs on a thread of its own, so
// a slow handler never holds JavaScript or the UI. A path runs code when its extension is one
// Windows runs (PATHEXT's, installers, script hosts, shortcuts to those).
std::shared_ptr<ShellOpener> makeShellOpener();

// Whether opening a file with this name runs code, from its extension alone; `executable` says
// whether it is one PATHEXT runs as a program.
struct CodeExtension {
  bool executable{false};
  bool runsCode{false};
};
CodeExtension codeExtensionOf(const std::string &path);

// KeepAwake's hold (sleep-preventer.cpp): a power request for the display and the system, which
// stays the process's whatever thread made it.
std::shared_ptr<SleepPreventer> makeSleepPreventer();

// SecureStore's secrets (secret-store.cpp): generic credentials in the Windows Credential Manager,
// kept for this user on this machine, each named by secretTarget. Credential Manager keeps 2560
// bytes a secret at most: a longer value fails to save.
std::shared_ptr<SecretStore> makeSecretStore(const std::string &appId);

// The credential a secret is kept under: `<appId>/<key>`, or `<appId>/<service>/<key>` for a
// service other than the app's own, with `%` and `/` in a part escaped as %25 and %2F.
std::wstring secretTarget(const std::string &appId, const std::string &service, const std::string &key);

// Device's facts (machine-facts.cpp): the firmware's maker and product, Windows' version and build
// (with its update revision), the computer's name, memory and the machine's own architecture.
MachineFacts machineFacts();

// Battery's source (power-source.cpp): GetSystemPowerStatus, with battery saver as low power, and
// power setting notifications for changes.
std::shared_ptr<PowerSource> makePowerSource();

// Localization's source (locale-source.cpp): the user's language list, the regional format's
// numbers, currency, measurement, calendar, clock and first weekday, and the zone's IANA name.
std::shared_ptr<LocaleSource> makeLocaleSource();

// The region of the regional format ("GB"), else the country set in Settings; empty for none.
std::string systemRegionCode();

// Crypto's source (crypto-source.cpp): BCrypt's hashes (SHA-1 and SHA-2, MD2, MD4, MD5) and the
// system's preferred random number generator.
std::shared_ptr<CryptoSource> makeCryptoSource();

// DocumentPicker's dialogs (file-dialogs.cpp): IFileOpenDialog and IFileSaveDialog on the UI
// thread, owned by the front window, with MIME types filtered by their extensions.
std::shared_ptr<FileDialogs> makeFileDialogs(RunOnUiThread runOnUiThread, FrontWindow frontWindow);

// FileSystem's watcher (file-watcher.cpp): ReadDirectoryChangesW on a thread a watch, over a
// folder, or a file's folder filtered to the file.
std::shared_ptr<FileWatcher> makeFileWatcher();

// ImageManipulator's codec (image-codec.cpp): WIC decodes the image the right way up by its
// orientation and encodes JPEG and PNG (Windows has no WebP encoder); the steps are drawn in memory.
std::shared_ptr<ImageCodec> makeImageCodec();

// An image file's size in pixels as stored (before its orientation), from WIC; nothing for a file
// it cannot read. ImagePicker describes a pick with it (makeFilePhotoPicker).
std::optional<std::pair<double, double>> imagePixelSize(const std::string &path);

// Font's registrar (font-registrar.cpp): the file's first face added to a DirectWrite collection of
// the app's own fonts, and to GDI's for this process (AddFontResourceEx's FR_PRIVATE).
std::shared_ptr<FontRegistrar> makeFontRegistrar();

// The app's registered fonts as one DirectWrite collection, null before any is registered; a new
// collection after each registration, which appFontsAdded counts, so a cached text format made
// with an older one can tell. Text finds a loaded font by resolving its name through the core's
// FontLibrary (FontLibrary::fontOf) to the family registerFile answered, and laying it out with
// this collection in place of the system's. Any thread.
winrt::com_ptr<IDWriteFontCollection1> appFontCollection();
uint64_t appFontsAdded();

} // namespace ngn::winui
