// The <modal>s and presented screens on each surface, as GTK's Modals presents them: a sheet is a
// card over a dimmed window, a cover fills the window below its header row, and a popover is a
// Flyout at its anchor. Each holds the view in a slot of its own, an input container rooted at it.
#pragma once

#include "ngn/desktop-modal.h"
#include "ngn/screen-presentation.h"

#undef GetCurrentTime
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Microsoft.UI.Xaml.h>

#include <cstdint>
#include <functional>
#include <map>
#include <optional>
#include <set>
#include <string>

namespace ngn::winui {

class WinuiBackend;

class Modals {
 public:
  // The shadow tree's view of a modal's content, which sizes a sheet (Runtime::sheetNode).
  using SheetNodes = std::function<std::optional<SheetNode>(SurfaceId, Tag)>;
  // The grid a surface's window is laid out in: its menu bar, header row and content rows.
  using WindowGrid = std::function<winrt::Microsoft::UI::Xaml::Controls::Grid(SurfaceId)>;

  explicit Modals(WinuiBackend &backend) : backend_(backend) {}
  ~Modals();
  Modals(const Modals &) = delete;
  Modals &operator=(const Modals &) = delete;

  SheetNodes sheetNodes;
  WindowGrid windowGrid;

  // A modal was mounted into the tree: it presents once the transaction has mounted.
  void mounted(SurfaceId surfaceId, Tag tag);
  // A modal left the tree, or went: it is dismissed.
  void unmounted(Tag tag);
  // The core presents a screen over its stack, or takes it back.
  void setPresented(SurfaceId surfaceId, Tag screen, bool presented);
  // After a transaction, and as a window changes size: presents what was mounted in it, and fits
  // each presentation to its content and window.
  void settle();
  // A surface's window went: what it presented goes with it.
  void surfaceRemoved(SurfaceId surfaceId);

 private:
  struct Presented {
    SurfaceId surfaceId{0};
    ModalPresentation presentation{ModalPresentation::Sheet};
    // A presented RNSScreen, not a <modal>.
    bool screen{false};
    // The latest is in front.
    uint64_t order{0};
    winrt::Microsoft::UI::Xaml::Controls::Canvas slot{nullptr};
    // What it adds to the window's grid: the dimmed backdrop and its card, or the cover.
    winrt::Microsoft::UI::Xaml::FrameworkElement layer{nullptr};
    winrt::Microsoft::UI::Xaml::Controls::Grid card{nullptr};
    winrt::Microsoft::UI::Xaml::Controls::Grid header{nullptr};
    winrt::Microsoft::UI::Xaml::Controls::Flyout flyout{nullptr};
    // Set as the host hides the flyout itself, which the app does not decide.
    std::shared_ptr<bool> hiding;
    SheetChrome chrome;
    bool dressed{false};
    std::pair<int, int> size{0, 0};
  };

  void present(SurfaceId surfaceId, Tag tag);
  void dismiss(Tag tag);
  void dress(Tag tag, Presented &p);
  void fit(Tag tag, Presented &p);
  Tag frontOf(SurfaceId surfaceId) const;
  // Escape: a sheet's Cancel, or the app is asked to close it.
  void requestClose(Tag tag);
  // Return: a sheet's default button. Whether there was one.
  bool pressDefault(Tag tag);
  void press(Tag tag, const std::string &buttonId);

  WinuiBackend &backend_;
  std::set<std::pair<SurfaceId, Tag>> pending_;
  std::map<Tag, Presented> presented_;
  uint64_t presentations_{0};
};

} // namespace ngn::winui
