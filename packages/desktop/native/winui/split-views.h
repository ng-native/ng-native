// `<split-view>` and its source lists on Windows, over the core's split views (ngn/split-view.h), as
// GTK's SplitViews draws them with libadwaita's.
//
// A placed split view lays its two panes out in its own view: the sidebar at its width, a divider
// that drags it between the sidebar's widths (and shuts it when dragged past its narrowest), and the
// content beside it, as a rounded card on the sidebar's backdrop when it is inset. Each pane moves
// into a slot of its own, an input container rooted at it, and the size it is laid out at goes back
// to its shadow node as state, coalesced to once a pass of the UI thread (FrameSizes). The core
// owns collapse (SidebarCollapse) and folding into one pane at a compact width (FoldingSplit); a
// collapsed sidebar is kept under its autosaveName in the app's preferences, as on Linux.
//
// Neighbouring sidebar sections are one source list, drawn over the sections' frames in their parent
// as rows the sections hide under: a titled section starts with its title row, which folds a
// collapsible one away, and an item with children is a custom row holding the item's view in a
// slot. Choosing a row sends `sidebarSelect` to its item. A tabs host is not drawn as a split view
// yet.
#pragma once

#include "ngn/split-view.h"

#undef GetCurrentTime
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Microsoft.UI.Xaml.h>

#include <folly/dynamic.h>

#include <functional>
#include <map>
#include <optional>
#include <string>
#include <vector>

namespace ngn::winui {

class WinuiBackend;

class SplitViews {
 public:
  explicit SplitViews(WinuiBackend &backend) : backend_(backend) {}
  SplitViews(const SplitViews &) = delete;
  SplitViews &operator=(const SplitViews &) = delete;

  // The app's preferences, where a sidebar with an autosaveName keeps whether it is collapsed.
  std::function<std::optional<folly::dynamic>(const std::string &key)> readPreference;
  std::function<void(const std::string &key, const folly::dynamic &value)> writePreference;

  // The core placed a split view (MountingBackend::setSplitView): `window` for the window's own.
  void place(SurfaceId surfaceId, Tag split, bool window);
  // A view was inserted into `parent`: a pane of a placed split view goes into its slot.
  void inserted(Tag parent, Tag child);
  // A pane's props changed: the sidebar's widths and collapsed prop, the content's style.
  void propsChanged(Tag tag);
  // A view went.
  void deleted(Tag tag);
  // The source lists among `parent`'s children (MountingBackend::setSourceLists).
  void setSourceLists(Tag parent, const std::vector<SourceList> &lists);
  // After a transaction: each split view laid out at its view's size, each source list over its
  // sections' frames.
  void layOut();
  // Show Sidebar for the window's split view of `surfaceId`. Whether there was one.
  bool toggle(SurfaceId surfaceId);

 private:
  struct Split {
    SurfaceId surfaceId{0};
    bool window{false};
    winrt::Microsoft::UI::Xaml::Controls::Canvas root{nullptr};
    winrt::Microsoft::UI::Xaml::Controls::Canvas sidebarSlot{nullptr};
    winrt::Microsoft::UI::Xaml::Controls::Border card{nullptr};
    winrt::Microsoft::UI::Xaml::Controls::Canvas contentSlot{nullptr};
    winrt::Microsoft::UI::Xaml::Controls::Border divider{nullptr};
    Tag sidebar{-1};
    Tag content{-1};
    SidebarCollapse collapse;
    std::optional<bool> collapsedProp;
    FoldingSplit folding;
    SidebarWidths widths;
    double width{0};
    bool inset{false};
    // A divider drag under way: where it started, and the sidebar's width then.
    std::optional<double> dragFrom;
    double dragWidth{0};
  };
  struct Lists {
    std::vector<SourceList> lists;
    std::vector<winrt::Microsoft::UI::Xaml::Controls::StackPanel> panels;
    SourceListFolds folds;
    std::vector<Tag> hosted;
  };

  void host(Split &s, Tag pane);
  void applySidebar(Split &s);
  void arrange(Split &s);
  void collapsedByUser(Split &s, bool collapsed);
  void report(Tag pane, double width, double height);
  void flush();
  void paint(Split &s);
  void build(Tag parent, Lists &l);
  winrt::Microsoft::UI::Xaml::FrameworkElement row(Tag parent, Lists &l, const SidebarRow &r);
  winrt::Microsoft::UI::Xaml::FrameworkElement titleRow(Tag parent, const SidebarGroup &group, bool folded);
  void placeLists(Tag parent, Lists &l);
  void unhostRows(Lists &l);
  void chose(Tag row);
  void fold(Tag parent, Tag section, bool folded);
  std::optional<Tag> splitOf(Tag pane) const;

  WinuiBackend &backend_;
  std::map<Tag, Split> splits_;
  std::map<Tag, Lists> lists_;
  FrameSizes sizes_;
  bool flushPosted_{false};
};

} // namespace ngn::winui
