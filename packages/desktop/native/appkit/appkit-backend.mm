#import "appkit-backend.h"
#import "system.h"

#import "expo-ui-view.h"
#import "header-toolbar.h"
#import "host-view.h"
#import "masked-view.h"
#import "modal-host-view.h"
#import "presented-screen.h"
#import "split-view.h"
#import "surface-view.h"
#import "svg-view.h"

#include "ngn/library-components.h"
#include "ngn/scrollers.h"

namespace ngn::appkit {

AppKitBackend::AppKitBackend()
    : views_([NSMutableDictionary dictionary]),
      surfaces_([NSMutableDictionary dictionary]),
      toolbars_([NSMutableDictionary dictionary]),
      touched_([NSMutableSet set]),
      windowSplits_([NSMutableDictionary dictionary]),
      sourceLists_([NSMutableDictionary dictionary]) {}

void AppKitBackend::addSurface(NGNSurfaceView *surfaceView) {
  surfaces_[@(surfaceView.surfaceId)] = surfaceView;
}

void AppKitBackend::removeSurface(SurfaceId surfaceId) {
  [surfaces_ removeObjectForKey:@(surfaceId)];
  [toolbars_ removeObjectForKey:@(surfaceId)];
  [windowSplits_ removeObjectForKey:@(surfaceId)];
}

NGNSurfaceView *AppKitBackend::surface(SurfaceId surfaceId) const {
  return surfaces_[@(surfaceId)];
}

NGNView *AppKitBackend::view(Tag tag) const {
  return views_[@(tag)];
}

void AppKitBackend::runOnUiThread(std::function<void()> task) {
  // The main queue is FIFO, which keeps transactions in commit order.
  auto shared = std::make_shared<std::function<void()>>(std::move(task));
  dispatch_async(dispatch_get_main_queue(), ^{
    (*shared)();
  });
}

bool AppKitBackend::onUiThread() const {
  return NSThread.isMainThread;
}

void AppKitBackend::serviceUiThread() {
  // The main run loop serves the main queue.
  [NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.005]];
}

void AppKitBackend::createView(const ShadowView &view) {
  NGNView *created = NGNMakeView(view);
  views_[@(view.tag)] = created;
  [created updateEventEmitter:view.eventEmitter];
  [created updateProps:view.props];
  [created updateState:view.state];
  if (view.tag == view.surfaceId) {
    // A surface's root fills its container: Fabric gives it no frame of its own.
    NGNSurfaceView *surface = surfaces_[@(view.surfaceId)];
    created.frame = surface.bounds;
    created.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [surface addSubview:created];
  } else {
    [created updateLayout:view.layoutMetrics];
  }
}

void AppKitBackend::deleteView(SurfaceId, Tag tag) {
  [views_ removeObjectForKey:@(tag)];
  // What the host keeps by tag goes now, in mount order, rather than as the view is freed: a
  // reload's instance reuses the tags, and its views may mount before the old ones are freed.
  NGNForgetToolkitSize(tag);
  ngn::ScrollerGutters::shared().remove(tag);
  [sourceLists_[@(tag)] remove];
  [sourceLists_ removeObjectForKey:@(tag)];
}

void AppKitBackend::insertChild(SurfaceId surfaceId, Tag parent, Tag child, int index) {
  NGNView *parentView = views_[@(parent)];
  NGNView *childView = views_[@(child)];
  if (parentView == nil || childView == nil) {
    return;
  }
  // The index counts Fabric children only: a TextInput holds an NSTextField of its own.
  if ([childView isKindOfClass:NGNModalHostView.class] && ![childView isKindOfClass:NGNPresentedScreenView.class]) {
    // A view beside a split view at the root has no window: the split view's controller took the
    // window's content, surface and all. The modal goes over the surface's window all the same.
    NSView *over = parentView;
    if (over.window == nil) {
      // A surface already removed (a mount queued before it went) has no window to give.
      NGNSurfaceView *surface = surfaces_[@(surfaceId)];
      NSView *content = surface != nil ? NGNWindowOfSplit(surface).contentView : nil;
      over = content != nil ? content : parentView;
    }
    [(NGNModalHostView *)childView presentOver:over];
    return;
  }
  if ([parentView conformsToProtocol:@protocol(NGNMountsChildren)]) {
    [(id<NGNMountsChildren>)parentView mountChild:childView index:index];
    return;
  }
  NSView *container = parentView.contentContainer;
  touched(parentView);
  // The index counts Fabric children only, so it is placed below the index-th of those. Found by
  // walking the subviews only as far as that one, and not at all when the index is past every
  // subview, which is how a list is built: one append after another. Collecting every Fabric
  // sibling on each insert made building a list of N rows N^2 steps on the main thread.
  //
  // The `subviews` snapshot is let go before the insert: it shares the superview's array until
  // that array changes, and kept alive in the transaction's autorelease pool, every insert after
  // it copied the whole array again.
  NSView *below = nil;
  @autoreleasepool {
    NSArray<NSView *> *subviews = container.subviews;
    if (index < (int)subviews.count) {
      int seen = 0;
      for (NSView *v in subviews) {
        if ([v isKindOfClass:NGNView.class] && seen++ == index) {
          below = v;
          break;
        }
      }
    }
  }
  if (below != nil) {
    [container addSubview:childView positioned:NSWindowBelow relativeTo:below];
  } else {
    [container addSubview:childView];
  }
}

void AppKitBackend::removeChild(SurfaceId, Tag parent, Tag child, int) {
  NGNView *view = views_[@(child)];
  if ([view isKindOfClass:NGNPresentedScreenView.class]) {
    [(NGNPresentedScreenView *)view dismiss];
    [view removeFromSuperview];
    return;
  }
  if ([view isKindOfClass:NGNModalHostView.class]) {
    [(NGNModalHostView *)view dismiss];
    return;
  }
  if ([view isKindOfClass:NGNSplitView.class]) {
    [(NGNSplitView *)view uninstall];
  }
  NGNView *parentView = views_[@(parent)];
  if ([parentView conformsToProtocol:@protocol(NGNMountsChildren)]) {
    [(id<NGNMountsChildren>)parentView unmountChild:view];
    return;
  }
  touched(view.superview);
  [view removeFromSuperview];
}

// A plain child of a plain parent: one that `insertChild` and `removeChild` would only add to and
// take from the parent's container, with nothing presented, dismissed or installed on the way.
bool AppKitBackend::canMove(Tag parent, Tag child) const {
  NGNView *parentView = views_[@(parent)];
  NGNView *childView = views_[@(child)];
  if (parentView == nil || childView == nil || [parentView conformsToProtocol:@protocol(NGNMountsChildren)]) {
    return false;
  }
  if ([childView isKindOfClass:NGNModalHostView.class] || [childView isKindOfClass:NGNSplitView.class]) {
    return false;
  }
  return childView.superview == parentView.contentContainer;
}

// The moves of a transaction, in one step: AppKit reorders the subviews it already has for almost
// nothing, where taking each out and putting it back costs a walk of its siblings. A swap of two
// rows of a thousand is that for every row between them, the way Fabric's differ sends it. Views
// that are not Fabric's keep their places; Fabric's take theirs in `order`.
void AppKitBackend::reorderChildren(SurfaceId, Tag parent, const std::vector<Tag> &order) {
  NGNView *parentView = views_[@(parent)];
  NSView *container = parentView.contentContainer;
  if (container == nil) {
    return;
  }
  NSMutableArray<NSView *> *fabric = [NSMutableArray arrayWithCapacity:order.size()];
  for (Tag tag : order) {
    NGNView *view = views_[@(tag)];
    if (view != nil && view.superview == container) {
      [fabric addObject:view];
    }
  }
  NSArray<NSView *> *current = container.subviews;
  NSMutableArray<NSView *> *wanted = [NSMutableArray arrayWithCapacity:current.count];
  NSUInteger next = 0;
  for (NSView *view in current) {
    if ([view isKindOfClass:NGNView.class] && next < fabric.count) {
      [wanted addObject:fabric[next++]];
    } else if (![view isKindOfClass:NGNView.class]) {
      [wanted addObject:view];
    }
  }
  touched(parentView);
  touched(container);
  if (next != fabric.count) {
    // Fewer Fabric views where they were than the order names, which the tree says cannot be: in
    // order on top, as appends would leave them, rather than out of order.
    for (NSView *view in fabric) {
      [container addSubview:view];
    }
    return;
  }
  if (![wanted isEqualToArray:current]) {
    container.subviews = wanted;
  }
}

void AppKitBackend::updateProps(const ShadowView &view) {
  [views_[@(view.tag)] updateProps:view.props];
  touched(views_[@(view.tag)]);
}

void AppKitBackend::updateState(const ShadowView &view) {
  [views_[@(view.tag)] updateState:view.state];
}

void AppKitBackend::updateLayout(const ShadowView &view) {
  if (view.tag != view.surfaceId) {
    [views_[@(view.tag)] updateLayout:view.layoutMetrics];
  }
}

void AppKitBackend::updateEventEmitter(const ShadowView &view) {
  [views_[@(view.tag)] updateEventEmitter:view.eventEmitter];
}

void AppKitBackend::dispatchCommand(Tag tag, const std::string &name, const folly::dynamic &args) {
  [views_[@(tag)] handleCommand:name args:args];
}

void AppKitBackend::setCovered(SurfaceId, Tag tag, bool covered) {
  NGNView *screen = views_[@(tag)];
  if (screen == nil) {
    return;
  }
  screen.covered = covered;
  // A window's split view on the covered screen gives the window back to the screen in front.
  // ponytail: walks the screen's views on each push and pop; keep a registry if that shows up.
  NSMutableArray<NSView *> *queue = [NSMutableArray arrayWithObject:screen];
  while (queue.count > 0) {
    NSView *view = queue.firstObject;
    [queue removeObjectAtIndex:0];
    if ([view isKindOfClass:NGNSplitView.class]) {
      [(NGNSplitView *)view setScreenCovered:covered];
      continue;
    }
    [queue addObjectsFromArray:view.subviews];
  }
}

NGNHeaderToolbar *AppKitBackend::toolbarFor(SurfaceId surfaceId) {
  NGNHeaderToolbar *toolbar = toolbars_[@(surfaceId)];
  NSWindow *window = NGNWindowOfSplit(surfaces_[@(surfaceId)]);
  if (toolbar == nil && window != nil) {
    toolbar = [[NGNHeaderToolbar alloc] initWithWindow:window];
    toolbars_[@(surfaceId)] = toolbar;
    if (historyOf) {
      [toolbar showHistory:historyOf(surfaceId)];
    }
  }
  return toolbar;
}

void AppKitBackend::setHistory(SurfaceId surfaceId, const std::optional<WindowHistory> &history) {
  [toolbarFor(surfaceId) showHistory:history];
}

void AppKitBackend::setFrontHeader(SurfaceId surfaceId, const std::optional<ScreenStacks::FrontHeader> &header) {
  NGNView *config = header ? views_[@(header->config)] : nil;
  [toolbarFor(surfaceId) showConfig:[config isKindOfClass:NGNHeaderConfigView.class] ? (NGNHeaderConfigView *)config : nil
                             screen:header ? views_[@(header->screen)] : nil
                          canGoBack:header && header->canGoBack];
  [touched_ removeAllObjects];
}

void AppKitBackend::touched(NSView *view) {
  if (view != nil && toolbars_.count > 0) {
    [touched_ addObject:view];
  }
}

void AppKitBackend::setPresented(SurfaceId, Tag screen, bool presented) {
  if (auto *view = (NGNPresentedScreenView *)views_[@(screen)]; [view isKindOfClass:NGNPresentedScreenView.class]) {
    [view setPresented:presented];
  }
}

void AppKitBackend::setSplitView(SurfaceId surfaceId, Tag split, bool window) {
  NGNSplitView *view = (NGNSplitView *)views_[@(split)];
  if (![view isKindOfClass:NGNSplitView.class]) {
    return;
  }
  [view placeAsWindows:window];
  if (window) {
    windowSplits_[@(surfaceId)] = @(split);
    toolbarFor(surfaceId).sidebar = view.ownWindow != nil;
  }
}

// The window's sidebar, created, updated, replaced or removed, decides it after each transaction.
void AppKitBackend::refreshSidebarToggle(SurfaceId surfaceId) {
  NGNHeaderToolbar *toolbar = toolbars_[@(surfaceId)];
  NSNumber *split = windowSplits_[@(surfaceId)];
  if (toolbar == nil || split == nil) {
    return;
  }
  NGNSplitView *view = (NGNSplitView *)views_[split];
  toolbar.sidebarToggle = ![view isKindOfClass:NGNSplitView.class] || view.sidebarToggle;
}

void AppKitBackend::setSvgDrawing(SurfaceId, Tag svg, std::shared_ptr<const SvgDocument> document) {
  if (auto *view = (NGNSvgView *)views_[@(svg)]; [view isKindOfClass:NGNSvgView.class]) {
    [view setDocument:std::move(document)];
  }
}

void AppKitBackend::setExpoUITree(SurfaceId, Tag host, std::shared_ptr<const ExpoUINode> root) {
  if (auto *view = (NGNExpoUIHostView *)views_[@(host)]; [view isKindOfClass:NGNExpoUIHostView.class]) {
    [view setTree:std::move(root)];
  }
}

void AppKitBackend::setSourceLists(SurfaceId, Tag parent, const std::vector<SourceList> &lists) {
  if (auto *tabs = (NGNTabsHostView *)views_[@(parent)]; [tabs isKindOfClass:NGNTabsHostView.class]) {
    [tabs setTabs:lists.empty() ? SourceList{} : lists[0]];
    return;
  }
  NGNSourceLists *known = sourceLists_[@(parent)];
  if (lists.empty()) {
    [known remove];
    [sourceLists_ removeObjectForKey:@(parent)];
    return;
  }
  NGNView *parentView = views_[@(parent)];
  if (parentView == nil) {
    return;
  }
  if (known == nil) {
    known = [[NGNSourceLists alloc] initWithParent:parentView];
    sourceLists_[@(parent)] = known;
  }
  NSMutableDictionary<NSNumber *, NGNView *> *views = views_;
  [known setLists:lists
            views:^NGNView *(NSInteger tag) {
              return views[@(tag)];
            }];
}

void AppKitBackend::announce(SurfaceId, const Announcement &announcement) {
  postAnnouncement(announcement);
}

void AppKitBackend::setAccessibilityRelations(SurfaceId, Tag tag, const AxRelations &relations) {
  auto views = [this](const std::vector<Tag> &tags) {
    NSMutableArray<NGNView *> *found = [NSMutableArray array];
    for (Tag target : tags) {
      if (NGNView *v = views_[@(target)]) {
        [found addObject:v];
      }
    }
    return found;
  };
  [views_[@(tag)] setLabelledBy:views(relations.labelledBy) describedBy:views(relations.describedBy)];
}

void AppKitBackend::didMount(SurfaceId surfaceId) {
  [NGNPresentedScreenView refreshChrome];
  [NGNModalHostView fitPopovers];
  [NGNMaskedView refreshMasks];
  for (NGNSourceLists *lists in sourceLists_.allValues) {
    [lists layOut];
  }
  for (NSView *view in touched_) {
    for (NGNHeaderToolbar *toolbar in toolbars_.allValues) {
      [toolbar refreshIfShowing:(NGNView *)view];
    }
  }
  [touched_ removeAllObjects];
  refreshSidebarToggle(surfaceId);
  if (onMount) {
    onMount(surfaceId);
  }
}

void AppKitBackend::updateDesktopProps(SurfaceId, Tag tag, const DesktopProps &props) {
  [views_[@(tag)] updateDesktopProps:props];
}

std::vector<facebook::react::ComponentDescriptorProvider> AppKitBackend::componentProviders() const {
  return libraryComponents();
}

} // namespace ngn::appkit
