/**
 How React Native's iOS mounting layer mounts a list's changes, made cheaper (`NgNativeMounting`).

 Asked for once by `@ng-native/platform` when it mounts an app, on iOS; it has no methods. Its
 creation, which hands it the JavaScript runtime, installs three things:

 - Moves within a parent mounted as only the moves needed (NgNativeMountingMoves.h): an override
   of each surface's mounting transactions, the hook React Native's LayoutAnimation and Animated
   use. It is added once a surface starts, after LayoutAnimation's, so it plans what that leaves,
   and keeps the children of the views created from then on as it mounts them, to plan from.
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
#import <React/RCTViewComponentView.h>
#import <ReactCommon/RCTTurboModule.h>
#import <ReactCommon/RCTTurboModuleWithJSIBindings.h>
#import <objc/runtime.h>

#include <mutex>

#include <react/renderer/mounting/MountingOverrideDelegate.h>
#include <react/renderer/uimanager/UIManager.h>
#include <react/renderer/uimanager/UIManagerBinding.h>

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

NgNativeMountStep stepOf(const ShadowViewMutation &mutation)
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

// Replaces a transaction's removals and insertions with the plan's, given the children mounted
// before it.
void planMoves(ShadowViewMutationList &mutations, const NgNativeMountedChildren &mounted)
{
  bool removes = false;
  bool inserts = false;
  for (const auto &mutation : mutations) {
    removes = removes || mutation.type == ShadowViewMutation::Remove;
    inserts = inserts || mutation.type == ShadowViewMutation::Insert;
  }
  if (!removes || !inserts || mounted.parentsKnown() == 0) {
    return;
  }
  std::vector<NgNativeMountStep> steps;
  steps.reserve(mutations.size());
  for (const auto &mutation : mutations) {
    steps.push_back(stepOf(mutation));
  }
  auto plan = NgNativePlanMoves(steps, mounted);
  if (plan.empty()) {
    return;
  }
  ShadowViewMutationList planned;
  planned.reserve(plan.size());
  for (const auto &step : plan) {
    const auto &mutation = mutations[step.source];
    switch (step.kind) {
      case NgNativePlannedStep::Step:
        planned.push_back(mutation);
        planned.back().index = step.index;
        break;
      case NgNativePlannedStep::Kept: {
        // The view stays mounted; what its Insert would have applied comes as an update where it
        // is not already there. React Native's differ removes it as it inserts it, with an update
        // before both, so this adds nothing then.
        const auto &removed = mutations[step.removal].oldChildShadowView;
        if (!(removed == mutation.newChildShadowView)) {
          planned.push_back(ShadowViewMutation::UpdateMutation(removed, mutation.newChildShadowView, mutation.parentTag));
        }
        break;
      }
      case NgNativePlannedStep::RemoveUpdated:
        planned.push_back(ShadowViewMutation::RemoveMutation(step.parent, mutation.newChildShadowView, step.index));
        break;
      case NgNativePlannedStep::InsertUpdated:
        // An Insert applies every prop of the view it carries, as of the update.
        planned.push_back(ShadowViewMutation::InsertMutation(step.parent, mutation.newChildShadowView, step.index));
        break;
    }
  }
  mutations = std::move(planned);
}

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
    planMoves(mutations, mounted_);
    // What is mounted now, for the next plan: the steps as planned.
    for (const auto &mutation : mutations) {
      mounted_.mount(stepOf(mutation));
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
  std::weak_ptr<const MountingOverrideDelegate> planner = holder->planner;
  runtime.global().setProperty(runtime, key, jsi::Object::createFromHostObject(runtime, holder));
  auto &uiManager = binding->getUIManager();
  // Surfaces started from now on, then those already running. Only the views created from now
  // on are known to it, so a running surface's moves among older views mount as sent.
  uiManager.addOnSurfaceStartCallback(
      [planner](const ShadowTree &shadowTree) { shadowTree.getMountingCoordinator()->setMountingOverrideDelegate(planner); });
  uiManager.getShadowTreeRegistry().enumerate([planner](const ShadowTree &shadowTree, bool &) {
    shadowTree.getMountingCoordinator()->setMountingOverrideDelegate(planner);
  });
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
  // The hooks change UIKit classes, which only the main thread touches.
  dispatch_async(dispatch_get_main_queue(), ^{
    installUnmountHook();
    installTextMoveHook();
  });
}

@end
