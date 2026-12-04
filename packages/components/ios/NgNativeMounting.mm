/**
 How React Native's iOS mounting layer mounts a list's changes, made cheaper (`NgNativeMounting`).

 Asked for once by `@ng-native/platform` when it mounts an app, on iOS; it has no methods. Its
 creation, which hands it the JavaScript runtime, installs three things, the last two only on the
 React Native releases they were checked against (NgNativeMountingHooksVersion.h):

 - Moves within a parent mounted as only the moves needed (NgNativeMountingMoves.h): an override
   of each surface's mounting transactions, the hook React Native's LayoutAnimation and Animated
   use. A coordinator passes each transaction through its overrides in the order they were added.
   The planner is added as a surface starts, which `RCTFabricSurface` does before it adds
   LayoutAnimation's, so it plans the differ's steps and LayoutAnimation animates the plan; a
   surface already running gets it after LayoutAnimation's. Either order mounts correctly: the
   planner keeps the children of the views created from then on only from the steps it passes
   on, so it plans from the same stream it is given, whatever comes before or after it.
 - A paragraph that only moved keeps what it drew. React Native's iOS paragraph draws its text
   again on any change of its layout, and when a row of a list moves, the texts in it move too:
   a view that forms no stacking context passes its children up to its parent, so they are
   positioned in the list, not in the row. Removing the sixth row of 1,000 drew some 2,000 texts
   again. The text is drawn in the text view's own bounds, so a change of position alone leaves
   the drawing as it was; any other change of layout draws it again.
 - In a release build, a removal that does not rebuild its parent's list of subviews. React
   Native's prebuilt release framework keeps the assertions of
   `-[RCTViewComponentView unmountChildComponentView:index:]`, and the one that checks the index
   asks the parent for `subviews`, which UIKit builds anew after every removal: removing all 1,000
   rows of a list built that list 1,000 times. The hook does what the method does without its
   assertions, and leaves a view that clips its subviews (`removeClippedSubviews`) to it. A debug
   build keeps the assertions, which check what the plan above mounts.
 */
#import <React/RCTBridgeModule.h>
#import <React/RCTVersion.h>
#import <React/RCTViewComponentView.h>
#import <ReactCommon/RCTTurboModule.h>
#import <ReactCommon/RCTTurboModuleWithJSIBindings.h>
#import <objc/runtime.h>

#include <mutex>
#include <set>

#include <react/renderer/mounting/MountingOverrideDelegate.h>
#include <react/renderer/uimanager/UIManager.h>
#include <react/renderer/uimanager/UIManagerBinding.h>

#import "NgNativeMountingHooksVersion.h"
#import "NgNativeMountingMoves.h"
#import "NgNativeResponderHooks.h"

using namespace facebook;
using namespace facebook::react;

@interface RCTViewComponentView (NgNativeMounting)
- (LayoutMetrics)ngn_layoutMetrics;
@end

@implementation RCTViewComponentView (NgNativeMounting)

- (LayoutMetrics)ngn_layoutMetrics
{
  return _layoutMetrics;
}

@end

namespace {

// React Native's mutations, for NgNativeApplyPlannedMoves.
struct MutationOps {
  using Mutation = ShadowViewMutation;
  static NgNativeMountStep stepOf(const ShadowViewMutation &mutation)
  {
    switch (mutation.type) {
      case ShadowViewMutation::Create:
        return {NgNativeMountStep::Create, 0, mutation.newChildShadowView.tag, -1};
      case ShadowViewMutation::Delete:
        return {NgNativeMountStep::Delete, 0, mutation.oldChildShadowView.tag, -1};
      case ShadowViewMutation::Insert:
        return {NgNativeMountStep::Insert, mutation.parentTag, mutation.newChildShadowView.tag, mutation.index};
      case ShadowViewMutation::Remove:
        return {NgNativeMountStep::Remove, mutation.parentTag, mutation.oldChildShadowView.tag, mutation.index};
      default:
        return {NgNativeMountStep::Update, mutation.parentTag, mutation.newChildShadowView.tag, -1};
    }
  }
  static void setIndex(ShadowViewMutation &mutation, int index)
  {
    mutation.index = index;
  }
  static bool sameView(const ShadowViewMutation &removal, const ShadowViewMutation &insertion)
  {
    return removal.oldChildShadowView == insertion.newChildShadowView;
  }
  static ShadowViewMutation update(const ShadowViewMutation &removal, const ShadowViewMutation &insertion)
  {
    return ShadowViewMutation::UpdateMutation(removal.oldChildShadowView, insertion.newChildShadowView, insertion.parentTag);
  }
  static ShadowViewMutation remove(int parent, const ShadowViewMutation &update, int index)
  {
    return ShadowViewMutation::RemoveMutation(parent, update.newChildShadowView, index);
  }
  static ShadowViewMutation insert(int parent, const ShadowViewMutation &update, int index)
  {
    return ShadowViewMutation::InsertMutation(parent, update.newChildShadowView, index);
  }
};

class MovePlanner final : public MountingOverrideDelegate {
 public:
  bool shouldOverridePullTransaction() const override
  {
    return true;
  }

  std::optional<MountingTransaction> pullTransaction(
      SurfaceId surfaceId,
      MountingTransaction::Number number,
      const TransactionTelemetry &telemetry,
      ShadowViewMutationList mutations) const override
  {
    // Asked with no transaction to mount (no commit, and no delegate before this one made one),
    // the coordinator passes no mutations and telemetry of no revision: there is still none.
    if (mutations.empty() && telemetry.getRevisionNumber() == 0) {
      return std::nullopt;
    }
    std::lock_guard<std::mutex> lock(mutex_);
    NgNativeApplyPlannedMoves<MutationOps>(mutations, mounted_);
    // What is mounted now, for the next plan: the steps as planned.
    for (const auto &mutation : mutations) {
      mounted_.mount(MutationOps::stepOf(mutation));
    }
    return MountingTransaction{surfaceId, number, std::move(mutations), telemetry};
  }

 private:
  mutable std::mutex mutex_;
  // Every surface of one runtime: tags are unique across them.
  mutable NgNativeMountedChildren mounted_;
};

// Owns a runtime's planner, so it lives as long as the runtime does: the coordinators hold it
// weakly.
class PlannerHolder final : public jsi::HostObject {
 public:
  std::shared_ptr<MovePlanner> planner = std::make_shared<MovePlanner>();
};

// Gives each surface's coordinator the planner once. A coordinator keeps every delegate it is
// given, in a list, and passes each transaction through each in turn, so a second set would plan
// the planned steps and mount them twice in what the planner knows.
class PlannerAttacher final {
 public:
  explicit PlannerAttacher(std::weak_ptr<const MountingOverrideDelegate> planner) : planner_(std::move(planner)) {}

  void attach(const ShadowTree &shadowTree)
  {
    auto coordinator = shadowTree.getMountingCoordinator();
    {
      std::lock_guard<std::mutex> lock(mutex_);
      // The coordinators of stopped surfaces: their weak pointers keep the control block, so a
      // new coordinator never compares equal to one, but they need not stay.
      std::erase_if(attached_, [](const auto &weak) { return weak.expired(); });
      if (!attached_.insert(coordinator).second) {
        return;
      }
    }
    coordinator->setMountingOverrideDelegate(planner_);
  }

 private:
  std::weak_ptr<const MountingOverrideDelegate> planner_;
  std::mutex mutex_;
  std::set<std::weak_ptr<const MountingCoordinator>, std::owner_less<std::weak_ptr<const MountingCoordinator>>> attached_;
};

void installMovePlanner(jsi::Runtime &runtime)
{
  // Once per runtime: a reload makes a new runtime, with a new UIManager, surfaces and tags.
  auto key = jsi::PropNameID::forAscii(runtime, "__ngNativeMovePlanner");
  if (!runtime.global().getProperty(runtime, key).isUndefined()) {
    return;
  }
  auto binding = UIManagerBinding::getBinding(runtime);
  if (!binding) {
    return;
  }
  auto holder = std::make_shared<PlannerHolder>();
  auto attacher = std::make_shared<PlannerAttacher>(holder->planner);
  runtime.global().setProperty(runtime, key, jsi::Object::createFromHostObject(runtime, holder));
  auto &uiManager = binding->getUIManager();
  // Surfaces started from now on, then those already running. A surface can start on another
  // thread between the two, and be met by both: React Native adds it to the registry before it
  // runs the start callbacks. The attacher gives it the planner once all the same; the other
  // order would miss a surface added to the registry after the enumeration and before the
  // callback. Only the views created from now on are known to the planner, so a running
  // surface's moves among older views mount as sent.
  uiManager.addOnSurfaceStartCallback([attacher](const ShadowTree &shadowTree) { attacher->attach(shadowTree); });
  uiManager.getShadowTreeRegistry().enumerate(
      [attacher](const ShadowTree &shadowTree, bool &) { attacher->attach(shadowTree); });
}

void installUnmountHook()
{
#if !DEBUG
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    Class view = [RCTViewComponentView class];
    Ivar clips = class_getInstanceVariable(view, "_removeClippedSubviews");
    // Not the React Native this was written against: leave its method alone.
    if (clips == NULL || strcmp(ivar_getTypeEncoding(clips), @encode(BOOL)) != 0) {
      return;
    }
    ptrdiff_t offset = ivar_getOffset(clips);
    SEL selector = @selector(unmountChildComponentView:index:);
    NgNativeHook(view, selector, "v@:@q", ^id(IMP previous) {
      return ^(RCTViewComponentView *parent, UIView *child, NSInteger index) {
        BOOL clipsSubviews = *reinterpret_cast<BOOL *>(reinterpret_cast<char *>((__bridge void *)parent) + offset);
        if (clipsSubviews && previous != NULL) {
          reinterpret_cast<void (*)(id, SEL, UIView *, NSInteger)>(previous)(parent, selector, child, index);
          return;
        }
        [child removeFromSuperview];
      };
    });
  });
#endif
}

// Whether a paragraph's text view is being asked to draw again because the paragraph moved and
// nothing else changed. Main thread only, as mounting is.
static BOOL textOnlyMoved;

void installTextMoveHook()
{
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    Class paragraph = NSClassFromString(@"RCTParagraphComponentView");
    Class textView = NSClassFromString(@"RCTParagraphTextView");
    SEL update = @selector(updateLayoutMetrics:oldLayoutMetrics:);
    // Not the React Native this was written against: leave its methods alone.
    if (paragraph == nil || textView == nil || ![paragraph isSubclassOfClass:[RCTViewComponentView class]] ||
        class_getInstanceMethod(paragraph, update) == NULL) {
      return;
    }
    NgNativeHook(paragraph, update, NULL, ^id(IMP previous) {
      return ^(RCTViewComponentView *view, const LayoutMetrics &layoutMetrics, const LayoutMetrics &oldLayoutMetrics) {
        LayoutMetrics moved = [view ngn_layoutMetrics];
        BOOL mounted = moved != EmptyLayoutMetrics;
        moved.frame.origin = layoutMetrics.frame.origin;
        textOnlyMoved = mounted && moved == layoutMetrics;
        reinterpret_cast<void (*)(id, SEL, const LayoutMetrics &, const LayoutMetrics &)>(previous)(
            view, update, layoutMetrics, oldLayoutMetrics);
        textOnlyMoved = NO;
      };
    });
    SEL display = @selector(setNeedsDisplay);
    NgNativeHook(textView, display, "v@:", ^id(IMP previous) {
      return ^(UIView *view) {
        if (!textOnlyMoved && previous != NULL) {
          reinterpret_cast<void (*)(id, SEL)>(previous)(view, display);
        }
      };
    });
  });
}

} // namespace

@interface NgNativeMounting : NSObject <RCTBridgeModule, RCTTurboModule, RCTTurboModuleWithJSIBindings>
@end

@implementation NgNativeMounting

RCT_EXPORT_MODULE()

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (std::shared_ptr<TurboModule>)getTurboModule:(const ObjCTurboModule::InitParams &)params
{
  return std::make_shared<ObjCTurboModule>(params);
}

- (void)installJSIBindingsWithRuntime:(jsi::Runtime &)runtime
                          callInvoker:(const std::shared_ptr<CallInvoker> &)callInvoker
{
  installMovePlanner(runtime);
  // The hooks replace React Native's methods and read its instance variables: only on a release
  // they were checked against. The planner uses only React Native's C++ mounting API.
  if (!NgNativeMountingHooksFit(RCTGetReactNativeVersion())) {
    return;
  }
  // The hooks change UIKit classes, which only the main thread touches.
  dispatch_async(dispatch_get_main_queue(), ^{
    installUnmountHook();
    installTextMoveHook();
  });
}

@end
