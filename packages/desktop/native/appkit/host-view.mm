#import "host-view.h"

#include "ngn/focus-order.h"
#include "ngn/view-transform.h"

#import <QuartzCore/QuartzCore.h>

#import "cg-canvas.h"
#import "header-toolbar.h"
#import "image-view.h"
#import "modal-host-view.h"
#import "native-controls.h"
#import "presented-screen.h"
#import "scroll-view.h"
#import "split-view.h"
#import "svg-view.h"
#import "view-effects.h"
#import "symbol-view.h"
#import "glass-view.h"
#import "masked-view.h"
#import "visual-effect-view.h"

#include "ngn/dom-web-view.h"
#include "ngn/glass.h"
#include "ngn/masked-view.h"
#include "ngn/visual-effect.h"
#import "web-view-component.h"
#import "expo-image-view.h"
#import "expo-ui-view.h"
#import "camera-view.h"
#import "video-view.h"
#import "apple-button-view.h"
#import "map-view.h"
#import "text-input-field.h"

#include "text-layout.h"
#include "ngn/text-box.h"

#include "ngn/accessibility.h"
#include "ngn/symbol.h"
#include "ngn/view-box.h"

#include "ngn/text-input.h"
#include <react/renderer/components/text/ParagraphState.h>
#include <react/renderer/components/textinput/TextInputEventEmitter.h>
#include <react/renderer/components/view/ViewEventEmitter.h>
#include <react/renderer/components/view/ViewProps.h>
#include <react/renderer/core/ConcreteState.h>

using namespace facebook::react;

namespace {

NSColor *nsColor(const SharedColor &color) {
  if (!color) {
    return nil;
  }
  auto c = colorComponentsFromColor(color);
  return [NSColor colorWithSRGBRed:c.red green:c.green blue:c.blue alpha:c.alpha];
}

CGColorRef cgColor(uint32_t argb) {
  return [NSColor colorWithSRGBRed:((argb >> 16) & 0xff) / 255.0
                             green:((argb >> 8) & 0xff) / 255.0
                              blue:(argb & 0xff) / 255.0
                             alpha:(argb >> 24) / 255.0]
      .CGColor;
}

// A mask layer over `bounds` showing `path`.
CAShapeLayer *shapeLayer(const ngn::SvgPath &path, BOOL evenOdd, NSRect bounds) {
  CAShapeLayer *mask = [CAShapeLayer layer];
  mask.frame = bounds;
  CGPathRef p = NGNCreatePath(path);
  mask.path = p;
  CGPathRelease(p);
  mask.fillRule = evenOdd ? kCAFillRuleEvenOdd : kCAFillRuleNonZero;
  return mask;
}

NSString *nsString(const std::string &s) {
  NSString *result = [NSString stringWithUTF8String:s.c_str()];
  return result != nil ? result : @"";
}

NSAccessibilityRole nsRole(ngn::AxRole role) {
  switch (role) {
    case ngn::AxRole::Group:
      return NSAccessibilityGroupRole;
    case ngn::AxRole::Button:
      return NSAccessibilityButtonRole;
    case ngn::AxRole::Link:
      return NSAccessibilityLinkRole;
    case ngn::AxRole::Image:
      return NSAccessibilityImageRole;
    case ngn::AxRole::StaticText:
      return NSAccessibilityStaticTextRole;
    case ngn::AxRole::CheckBox:
      return NSAccessibilityCheckBoxRole;
    case ngn::AxRole::RadioButton:
      return NSAccessibilityRadioButtonRole;
    case ngn::AxRole::RadioGroup:
      return NSAccessibilityRadioGroupRole;
    case ngn::AxRole::Slider:
      return NSAccessibilitySliderRole;
    case ngn::AxRole::TextField:
      return NSAccessibilityTextFieldRole;
    case ngn::AxRole::List:
      return NSAccessibilityListRole;
    case ngn::AxRole::Menu:
      return NSAccessibilityMenuRole;
    case ngn::AxRole::MenuItem:
      return NSAccessibilityMenuItemRole;
    case ngn::AxRole::MenuBar:
      return NSAccessibilityMenuBarRole;
    case ngn::AxRole::ProgressIndicator:
      return NSAccessibilityProgressIndicatorRole;
    case ngn::AxRole::ComboBox:
      return NSAccessibilityComboBoxRole;
    case ngn::AxRole::TabGroup:
      return NSAccessibilityTabGroupRole;
    case ngn::AxRole::Toolbar:
      return NSAccessibilityToolbarRole;
    case ngn::AxRole::ScrollBar:
      return NSAccessibilityScrollBarRole;
    case ngn::AxRole::Table:
      return NSAccessibilityTableRole;
    case ngn::AxRole::Row:
      return NSAccessibilityRowRole;
    case ngn::AxRole::Cell:
      return NSAccessibilityCellRole;
    case ngn::AxRole::Incrementor:
      return NSAccessibilityIncrementorRole;
    case ngn::AxRole::Heading:
      if (@available(macOS 26, *)) {
        return NSAccessibilityHeadingRole;
      }
      return NSAccessibilityGroupRole;
    case ngn::AxRole::LevelIndicator:
      return NSAccessibilityLevelIndicatorRole;
    case ngn::AxRole::Outline:
      return NSAccessibilityOutlineRole;
    case ngn::AxRole::ScrollArea:
      return NSAccessibilityScrollAreaRole;
  }
  return NSAccessibilityGroupRole;
}

// Whether AppKit has a role of its own for this one, so its own name for it is spoken.
bool nativeRole(ngn::AxRole role) {
  if (role == ngn::AxRole::Heading) {
    if (@available(macOS 26, *)) {
      return true;
    }
    return false;
  }
  return true;
}

NSAccessibilitySubrole nsSubrole(ngn::AxSubrole subrole) {
  switch (subrole) {
    case ngn::AxSubrole::Switch:
      return NSAccessibilitySwitchSubrole;
    case ngn::AxSubrole::Toggle:
      return NSAccessibilityToggleSubrole;
    case ngn::AxSubrole::Tab:
      return NSAccessibilityTabButtonSubrole;
    case ngn::AxSubrole::SearchField:
      return NSAccessibilitySearchFieldSubrole;
    case ngn::AxSubrole::OutlineRow:
      return NSAccessibilityOutlineRowSubrole;
    case ngn::AxSubrole::None:
      return nil;
  }
  return nil;
}

} // namespace

#pragma mark - NGNView

static ngn::InputDispatcher *gViewInput;

// A view's backing layer, holding the transform from its props. AppKit puts a layer-backed view's
// own geometry back on its layer as it lays out and displays the window, which sets the transform
// back to the identity (the view has no rotation of its own); this layer keeps the view's.
@interface NGNViewLayer : CALayer
@property (nonatomic) CATransform3D viewTransform;
@end

@implementation NGNViewLayer

- (instancetype)init {
  if ((self = [super init])) {
    _viewTransform = CATransform3DIdentity;
  }
  return self;
}

- (void)setTransform:(CATransform3D)transform {
  [super setTransform:_viewTransform];
}

- (void)setViewTransform:(CATransform3D)transform {
  _viewTransform = transform;
  [super setTransform:transform];
}

@end

@implementation NGNView {
  NSPointerArray *_labelledBy;
  NSPointerArray *_describedBy;
  // The views that name this one, which hear when its text changes.
  NSHashTable<NGNView *> *_namedBy;
  // Whether the relations' text is on the accessibilityControl, to be cleared once they go.
  BOOL _controlRelated;
  Props::Shared _props;
  LayoutMetrics _layout;
  State::Shared _state;
  EventEmitter::Shared _emitter;
  ngn::DesktopProps _desktop;
  BOOL _focusVisible;
  // drawRect draws the box (ngn/view-box.h), which the layer does not.
  BOOL _boxDrawn;
  NSMutableArray<CALayer *> *_shadowLayers;
  // The `filter` and `mix-blend-mode` on the layer now, so a layout does not set them again.
  std::vector<ngn::FilterStep> _filterSteps;
  BlendMode _blendMode;
  // The transform from the props, as NGNViewLayer holds it.
  CATransform3D _transform;
}

- (instancetype)initWithShadowView:(const ShadowView &)view {
  if ((self = [super initWithFrame:NSZeroRect])) {
    _transform = CATransform3DIdentity;
    _swipeOpacity = 1;
    _reactTag = view.tag;
    _surfaceId = view.surfaceId;
    _componentName = [NSString stringWithUTF8String:view.componentName];
    self.wantsLayer = YES;
    self.layerContentsRedrawPolicy = NSViewLayerContentsRedrawOnSetNeedsDisplay;
  }
  return self;
}

+ (ngn::InputDispatcher *)activator {
  return gViewInput;
}
+ (void)setActivator:(ngn::InputDispatcher *)input {
  gViewInput = input;
}

- (BOOL)isFlipped {
  return YES;
}

- (CALayer *)makeBackingLayer {
  NGNViewLayer *layer = [NGNViewLayer layer];
  layer.contentsScale = self.window ? self.window.backingScaleFactor : NSScreen.mainScreen.backingScaleFactor;
  return layer;
}

// A layer of the view's own making draws its contents at the scale it is given, not the screen's.
- (void)viewDidChangeBackingProperties {
  [super viewDidChangeBackingProperties];
  if (self.window) {
    self.layer.contentsScale = self.window.backingScaleFactor;
  }
}

// AppKit's hit test goes by the frame and ignores the layer's transform. A transformed view is
// hit where its layer draws it, as the core's hit test finds it (ViewTree::pointIn): `point` (in
// the superview's coordinates) goes back through the transform, about the frame's corner, before
// AppKit tests the frame and the subviews.
- (NSView *)hitTest:(NSPoint)point {
  CATransform3D t = _transform;
  if (CATransform3DIsIdentity(t)) {
    return [super hitTest:point];
  }
  const CGFloat columns[16] = {
      t.m11, t.m12, t.m13, t.m14, t.m21, t.m22, t.m23, t.m24, t.m31, t.m32, t.m33, t.m34, t.m41, t.m42, t.m43, t.m44};
  Transform matrix;
  for (size_t i = 0; i < 16; ++i) {
    matrix.matrix[i] = static_cast<Float>(columns[i]);
  }
  NSPoint origin = self.frame.origin;
  auto local = ngn::layerPointAt(matrix, {static_cast<Float>(point.x - origin.x), static_cast<Float>(point.y - origin.y)});
  if (!local) {
    return nil;
  }
  return [super hitTest:NSMakePoint(origin.x + local->x, origin.y + local->y)];
}

// Any tabIndex takes the focus, -1 too, as on the web: out of Tab order, but where a click or the
// arrow keys in a composite widget move it (focus-order.h).
- (BOOL)acceptsFirstResponder {
  return ngn::viewTakesFocus(_desktop);
}


// Whether the event AppKit is handling is a key's: a focus a key moved draws a ring and matches
// `:focus-visible`, which the engine learns from `focusVisible` on the focus event.
static BOOL focusFromKeyboard() {
  NSEventType type = NSApp.currentEvent.type;
  return type == NSEventTypeKeyDown || type == NSEventTypeKeyUp;
}

- (BOOL)becomeFirstResponder {
  if (![super becomeFirstResponder]) {
    return NO;
  }
  _focusVisible = focusFromKeyboard();
  self.focusRingType = _focusVisible ? NSFocusRingTypeDefault : NSFocusRingTypeNone;
  [self noteFocusRingMaskChanged];
  if (_emitter) {
    _emitter->dispatchEvent("focus", folly::dynamic::object("target", (int)_reactTag)("focusVisible", (bool)_focusVisible));
  }
  return YES;
}

- (BOOL)resignFirstResponder {
  if (![super resignFirstResponder]) {
    return NO;
  }
  _focusVisible = NO;
  [self noteFocusRingMaskChanged];
  if (_emitter) {
    _emitter->dispatchEvent("blur", folly::dynamic::object("target", (int)_reactTag));
  }
  return YES;
}

// AppKit's focus ring, in the view's shape, while the focus came from the keyboard. An app that
// styles `outline` draws its own.
- (void)drawFocusRingMask {
  auto viewProps = std::dynamic_pointer_cast<const ViewProps>(_props);
  CGFloat radius = viewProps ? viewProps->resolveBorderMetrics(_layout).borderRadii.topLeft.horizontal : 0;
  [[NSBezierPath bezierPathWithRoundedRect:self.bounds xRadius:radius yRadius:radius] fill];
}

- (NSRect)focusRingMaskBounds {
  auto viewProps = std::dynamic_pointer_cast<const ViewProps>(_props);
  BOOL ownOutline = viewProps && (viewProps->outlineWidth > 0 || viewProps->outlineColor);
  return _focusVisible && !ownOutline ? self.bounds : NSZeroRect;
}

- (EventEmitter::Shared)eventEmitter {
  return _emitter;
}

- (Props::Shared)props {
  return _props;
}

- (State::Shared)state {
  return _state;
}

- (const LayoutMetrics &)layoutMetrics {
  return _layout;
}

- (const ngn::DesktopProps &)desktopProps {
  return _desktop;
}

- (NSView *)contentContainer {
  return self;
}

- (NSResponder *)keyboardResponder {
  return self;
}

#pragma mark Accessibility

// React Native's accessibility props, mapped in the core (accessibility.h).
- (ngn::AxInfo)axInfo {
  auto viewProps = std::dynamic_pointer_cast<const ViewProps>(_props);
  if (!viewProps) {
    return ngn::AxInfo{};
  }
  if ([_componentName isEqualToString:@"Paragraph"]) {
    return ngn::paragraphAccessibilityInfo(*viewProps, ngn::paragraphText(_state));
  }
  return ngn::accessibilityInfo(*viewProps);
}

- (BOOL)isAccessibilityElement {
  return [self axInfo].element;
}

- (NSAccessibilityRole)accessibilityRole {
  return nsRole([self axInfo].role);
}

- (NSAccessibilitySubrole)accessibilitySubrole {
  return nsSubrole([self axInfo].subrole);
}

- (NSString *)accessibilityRoleDescription {
  auto info = [self axInfo];
  // A role AppKit has (a heading from macOS 26) is spoken by AppKit's own name for it.
  if (!info.roleDescription.empty() && !(info.role == ngn::AxRole::Heading && nativeRole(info.role))) {
    return nsString(info.roleDescription);
  }
  return NSAccessibilityRoleDescription(nsRole(info.role), nsSubrole(info.subrole));
}

- (void)setLabelledBy:(NSArray<NGNView *> *)labelledBy describedBy:(NSArray<NGNView *> *)describedBy {
  auto weakly = [](NSArray<NGNView *> *views) {
    NSPointerArray *array = [NSPointerArray weakObjectsPointerArray];
    for (NGNView *view in views) {
      [array addPointer:(__bridge void *)view];
    }
    return views.count > 0 ? array : nil;
  };
  for (NGNView *old in [_labelledBy.allObjects arrayByAddingObjectsFromArray:_describedBy.allObjects]) {
    [old->_namedBy removeObject:self];
  }
  _labelledBy = weakly(labelledBy);
  _describedBy = weakly(describedBy);
  for (NGNView *named in [labelledBy arrayByAddingObjectsFromArray:describedBy]) {
    if (!named->_namedBy) {
      named->_namedBy = [NSHashTable weakObjectsHashTable];
    }
    [named->_namedBy addObject:self];
  }
  [self refreshControlRelations];
}

- (NSView *)accessibilityControl {
  return nil;
}

- (void)refreshControlRelations {
  NSView *control = [self accessibilityControl];
  if (!control) {
    return;
  }
  BOOL related = _labelledBy != nil || _describedBy != nil;
  if (!related && !_controlRelated) {
    return;
  }
  // The element AppKit reads is the control: the view named is its title element, and the text
  // of the views named its label and help. With the relations gone, the control reads its own.
  control.accessibilityTitleUIElement = _labelledBy.allObjects.firstObject;
  control.accessibilityLabel = [self textOfRelation:_labelledBy];
  control.accessibilityHelp = [self textOfRelation:_describedBy];
  _controlRelated = related;
}

// This view's text changed, or the text of a view inside it: the views that name it, or one above
// it, read it again.
- (void)relatedTextChanged {
  for (NSView *view = self; view; view = view.superview) {
    if ([view isKindOfClass:NGNView.class]) {
      for (NGNView *namer in ((NGNView *)view)->_namedBy.allObjects) {
        [namer refreshControlRelations];
      }
    }
  }
}

// The text of the views a relation names, in order: each one's label, or the text inside it, as
// aria-labelledby reads them.
- (NSString *)textOfRelation:(NSPointerArray *)views {
  NSMutableArray<NSString *> *texts = [NSMutableArray array];
  for (NGNView *view in views.allObjects) {
    NSString *label = view.accessibilityLabel;
    if (label.length > 0) {
      [texts addObject:label];
    } else {
      [view collectTextInto:texts];
    }
  }
  return texts.count > 0 ? [texts componentsJoinedByString:@" "] : nil;
}

- (id)accessibilityTitleUIElement {
  return _labelledBy.allObjects.firstObject;
}

- (NSString *)accessibilityLabel {
  if (NSString *named = [self textOfRelation:_labelledBy]) {
    return named;
  }
  auto info = [self axInfo];
  if (info.label.empty() && info.hidesChildren && ![_componentName isEqualToString:@"Paragraph"]) {
    // Read as one element with no label of its own: named by the text inside it, as iOS does.
    NSMutableArray<NSString *> *texts = [NSMutableArray array];
    [self collectTextInto:texts];
    return texts.count > 0 ? [texts componentsJoinedByString:@" "] : nil;
  }
  return info.label.empty() ? nil : nsString(info.label);
}

- (NSArray<NSView *> *)fabricChildren {
  return [self contentContainer].subviews;
}

- (CATransform3D)viewTransform {
  return _transform;
}

- (void)collectTextInto:(NSMutableArray<NSString *> *)texts {
  for (NSView *child in [self fabricChildren]) {
    if (![child isKindOfClass:NGNView.class] || child.hidden) {
      continue;
    }
    NGNView *view = (NGNView *)child;
    auto info = [view axInfo];
    if (!info.label.empty()) {
      [texts addObject:nsString(info.label)];
    } else if ([view.componentName isEqualToString:@"Paragraph"]) {
      auto text = ngn::paragraphText(view.state);
      if (!text.empty()) {
        [texts addObject:nsString(text)];
      }
    } else {
      [view collectTextInto:texts];
    }
  }
}

// An element read as one has no elements inside it.
- (NSArray *)accessibilityChildren {
  if ([self axInfo].hidesChildren) {
    return @[];
  }
  return [super accessibilityChildren];
}

- (NSString *)accessibilityHelp {
  if (NSString *described = [self textOfRelation:_describedBy]) {
    return described;
  }
  auto info = [self axInfo];
  return info.hint.empty() ? nil : nsString(info.hint);
}

- (id)accessibilityValue {
  auto info = [self axInfo];
  if (info.checked) {
    return @(*info.checked);
  }
  return info.value.empty() ? nil : nsString(info.value);
}

// The attributes AppKit has no property for, under the names WebKit gives them for the same ARIA:
// the heading level (AppKit's from macOS 26), whether the value is refused, an item's place in its
// set, and a table's row and column counts. Each only while the props say it.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
- (NSDictionary<NSString *, id> *)extraAttributes {
  auto info = [self axInfo];
  NSMutableDictionary<NSString *, id> *extra = [NSMutableDictionary dictionary];
  if (info.level && nativeRole(info.role) && info.role == ngn::AxRole::Heading) {
    extra[@"AXHeadingLevel"] = @(*info.level);
  }
  if (info.invalid) {
    extra[@"AXInvalid"] = @"true";
  }
  if (info.positionInSet) {
    extra[@"AXARIAPosInSet"] = @(*info.positionInSet);
  }
  if (info.setSize) {
    extra[@"AXARIASetSize"] = @(*info.setSize);
  }
  if (info.rowCount) {
    extra[NSAccessibilityRowCountAttribute] = @(*info.rowCount);
  }
  if (info.columnCount) {
    extra[NSAccessibilityColumnCountAttribute] = @(*info.columnCount);
  }
  return extra;
}

- (NSArray<NSAccessibilityAttributeName> *)accessibilityAttributeNames {
  NSArray *names = [super accessibilityAttributeNames];
  NSMutableArray *added = [NSMutableArray array];
  for (NSString *name in [self extraAttributes]) {
    if (![names containsObject:name]) {
      [added addObject:name];
    }
  }
  return added.count > 0 ? [names arrayByAddingObjectsFromArray:added] : names;
}

- (id)accessibilityAttributeValue:(NSAccessibilityAttributeName)attribute {
  if (id value = [self extraAttributes][attribute]) {
    return value;
  }
  return [super accessibilityAttributeValue:attribute];
}
#pragma clang diagnostic pop

- (BOOL)isAccessibilityRequired {
  return [self axInfo].required;
}

- (BOOL)isAccessibilityEnabled {
  return ![self axInfo].disabled;
}

- (BOOL)isAccessibilitySelected {
  return [self axInfo].selected;
}

- (BOOL)isAccessibilityExpanded {
  return [self axInfo].expanded.value_or(false);
}

- (NSArray<NSAccessibilityCustomAction *> *)accessibilityCustomActions {
  auto info = [self axInfo];
  if (info.customActions.empty()) {
    return nil;
  }
  NSMutableArray<NSAccessibilityCustomAction *> *actions = [NSMutableArray array];
  __weak NGNView *weakSelf = self;
  for (const auto &action : info.customActions) {
    std::string name = action.name;
    [actions addObject:[[NSAccessibilityCustomAction alloc] initWithName:nsString(action.label)
                                                                 handler:^BOOL {
                                                                   return [weakSelf sendAccessibilityAction:name];
                                                                 }]];
  }
  return actions;
}

// Sends a declared action, as iOS does only to a view that listens for them.
- (BOOL)sendAccessibilityAction:(const std::string &)name {
  auto viewProps = std::dynamic_pointer_cast<const ViewProps>(_props);
  auto emitter = std::dynamic_pointer_cast<const ViewEventEmitter>(_emitter);
  return viewProps && ngn::sendAxAction(*viewProps, emitter.get(), name);
}

// One of AppKit's standard actions, as the core decides it reaches the app (accessibility.h).
- (BOOL)performAxVerb:(ngn::AxVerb)verb {
  auto viewProps = std::dynamic_pointer_cast<const ViewProps>(_props);
  auto emitter = std::dynamic_pointer_cast<const ViewEventEmitter>(_emitter);
  if (!viewProps || !emitter) {
    return NO;
  }
  SurfaceId surface = static_cast<SurfaceId>(_surfaceId);
  Tag tag = static_cast<Tag>(_reactTag);
  return ngn::performAxVerb(*viewProps, emitter.get(), verb, [surface, tag] {
    return gViewInput != nullptr && gViewInput->activate(surface, tag);
  });
}

- (BOOL)accessibilityPerformPress {
  return [self performAxVerb:ngn::AxVerb::Press];
}

- (BOOL)accessibilityPerformIncrement {
  return [self performAxVerb:ngn::AxVerb::Increment];
}

- (BOOL)accessibilityPerformDecrement {
  return [self performAxVerb:ngn::AxVerb::Decrement];
}

- (BOOL)accessibilityPerformCancel {
  return [self performAxVerb:ngn::AxVerb::Cancel];
}

// AppKit lists an action for every one of these the class implements; a view offers only those
// that mean something for it. A focusable view is pressed as a control is.
- (BOOL)isAccessibilitySelectorAllowed:(SEL)selector {
  if (selector == @selector(accessibilityPerformPress)) {
    return [self axInfo].offersPress || [self acceptsFirstResponder];
  }
  if (selector == @selector(accessibilityPerformIncrement) || selector == @selector(accessibilityPerformDecrement)) {
    return [self axInfo].offersIncrement;
  }
  if (selector == @selector(accessibilityPerformCancel)) {
    return [self axInfo].offersCancel;
  }
  // Only a view that expands says whether it is expanded.
  if (selector == @selector(isAccessibilityExpanded)) {
    return [self axInfo].expanded.has_value();
  }
  return [super isAccessibilitySelectorAllowed:selector];
}

// Space, Return and keypad Enter press a focused view, as they press a focused AppKit control.
// A default button takes its key equivalent first.
- (void)keyDown:(NSEvent *)event {
  NSEventModifierFlags modifiers = event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl |
                                                          NSEventModifierFlagOption);
  NSString *key = event.charactersIgnoringModifiers;
  BOOL activates = [key isEqualToString:@" "] || [key isEqualToString:@"\r"] || [key isEqualToString:@"\x03"];
  if (modifiers == 0 && activates && !event.isARepeat && self.window.firstResponder == self &&
      [self performAxVerb:ngn::AxVerb::Press]) {
    return;
  }
  [super keyDown:event];
}

- (void)updateProps:(const Props::Shared &)props {
  _props = props;
  [self applyVisuals];
  if ([_componentName isEqualToString:@"Paragraph"]) {
    [self setNeedsDisplay:YES];
  }
  [self relatedTextChanged];
}

- (void)updateLayout:(const LayoutMetrics &)metrics {
  _layout = metrics;
  const auto &f = metrics.frame;
  self.frame = NSMakeRect(f.origin.x + _swipeOffset, f.origin.y, f.size.width, f.size.height);
  [self updateHidden];
  [self applyVisuals];
  [self setNeedsDisplay:YES];
}

- (void)updateHidden {
  self.hidden = _layout.displayType == DisplayType::None || (_covered && !_swipeShown);
}

- (void)setCovered:(BOOL)covered {
  _covered = covered;
  [self updateHidden];
}

- (void)setSwipeShown:(BOOL)swipeShown {
  _swipeShown = swipeShown;
  [self updateHidden];
}

- (void)setSwipeOffset:(CGFloat)swipeOffset {
  _swipeOffset = swipeOffset;
  [self setFrameOrigin:NSMakePoint(_layout.frame.origin.x + swipeOffset, _layout.frame.origin.y)];
}

- (void)setSwipeOpacity:(CGFloat)swipeOpacity {
  _swipeOpacity = swipeOpacity;
  [self applyVisuals];
}

- (void)updateState:(const State::Shared &)state {
  _state = state;
  [self setNeedsDisplay:YES];
  [self relatedTextChanged];
}

- (void)updateEventEmitter:(const EventEmitter::Shared &)emitter {
  _emitter = emitter;
}

- (void)updateDesktopProps:(const ngn::DesktopProps &)props {
  // Kept for the Tab-order walk; focusable already decides acceptsFirstResponder.
  _desktop = props;
  // AppKit shows it itself once the pointer has rested on the view.
  self.toolTip = props.tooltip.empty() ? nil : [NSString stringWithUTF8String:props.tooltip.c_str()];
}

- (void)handleCommand:(const std::string &)name args:(const folly::dynamic &)args {
}

- (void)applyVisuals {
  auto viewProps = std::dynamic_pointer_cast<const ViewProps>(_props);
  if (!viewProps) {
    return;
  }
  CALayer *layer = self.layer;
  self.alphaValue = viewProps->opacity * _swipeOpacity;
  auto box = ngn::viewBox(*viewProps, _layout);
  layer.backgroundColor = box.background ? cgColor(*box.background) : nil;
  layer.cornerRadius = box.cornerRadius;
  layer.cornerCurve = box.continuousCorners ? kCACornerCurveContinuous : kCACornerCurveCircular;
  layer.borderWidth = box.borderWidth;
  layer.borderColor = box.borderColor ? cgColor(*box.borderColor) : nil;
  layer.masksToBounds = viewProps->yogaStyle.overflow() != facebook::yoga::Overflow::Visible;
  layer.mask = box.clip ? shapeLayer(*box.clip, NO, self.bounds) : nil;
  [self applyShadows:box.shadows];
  [self applyEffects:*viewProps];
  // Its transform, about its centre on a layer anchored at its corner (view-transform.h).
  CATransform3D transform = CATransform3DIdentity;
  if (auto matrix = ngn::layerTransform(*viewProps, _layout)) {
    const auto &m = matrix->matrix;
    transform = CATransform3D{m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], m[12], m[13], m[14], m[15]};
  }
  if (!CATransform3DEqualToTransform(_transform, transform)) {
    _transform = transform;
    if ([layer isKindOfClass:NGNViewLayer.class]) {
      ((NGNViewLayer *)layer).viewTransform = transform;
    } else {
      layer.transform = transform;
    }
  }
  if (box.drawn || _boxDrawn) {
    [self setNeedsDisplay:YES];
  }
  _boxDrawn = box.drawn;
}

// `filter` and `mix-blend-mode` as Core Animation filters on the layer, which apply to the view's
// children too, and to nothing at all when the props have none: a filter or blend removed is
// taken off.
- (void)applyEffects:(const ViewProps &)props {
  auto steps = ngn::filterSteps(props.filter);
  CALayer *layer = self.layer;
  if (steps != _filterSteps) {
    _filterSteps = steps;
    NSArray<CIFilter *> *filters = ngn::appkit::layerFilters(steps);
    if (filters != nil) {
      self.layerUsesCoreImageFilters = YES;
    }
    layer.filters = filters;
  }
  if (props.mixBlendMode != _blendMode) {
    _blendMode = props.mixBlendMode;
    NSString *blend = ngn::appkit::blendFilterName(_blendMode);
    if (blend != nil) {
      self.layerUsesCoreImageFilters = YES;
    }
    layer.compositingFilter = blend;
  }
  if (layer.filters.count == 0 && layer.compositingFilter == nil) {
    self.layerUsesCoreImageFilters = NO;
  }
}

// Each box shadow as a layer under the children, as RCTViewComponentView adds them.
- (void)applyShadows:(const std::vector<ngn::BoxShadowLayer> &)shadows {
  for (CALayer *old in _shadowLayers) {
    [old removeFromSuperlayer];
  }
  [_shadowLayers removeAllObjects];
  if (shadows.empty()) {
    return;
  }
  if (_shadowLayers == nil) {
    _shadowLayers = [NSMutableArray array];
  }
  for (const auto &shadow : shadows) {
    CALayer *layer = [CALayer layer];
    layer.frame = self.bounds;
    layer.zPosition = -1000;
    layer.shadowColor = cgColor(shadow.argb);
    layer.shadowOpacity = 1;
    layer.shadowOffset = CGSizeZero;
    layer.shadowRadius = shadow.radius;
    CGPathRef path = NGNCreatePath(shadow.shadowPath);
    layer.shadowPath = path;
    CGPathRelease(path);
    layer.mask = shapeLayer(shadow.mask, shadow.maskEvenOdd, self.bounds);
    [self.layer addSublayer:layer];
    [_shadowLayers addObject:layer];
  }
}

- (void)drawRect:(NSRect)dirtyRect {
  auto viewProps = std::dynamic_pointer_cast<const ViewProps>(_props);
  if (_boxDrawn && viewProps) {
    CGContextRef context = NSGraphicsContext.currentContext.CGContext;
    CGFloat scale = self.window ? self.window.backingScaleFactor : NSScreen.mainScreen.backingScaleFactor;
    auto canvas = NGNMakeCGCanvas(context, self.bounds.size, scale, nil);
    CGContextSaveGState(context);
    ngn::drawViewBox(*viewProps, _layout, *canvas);
    CGContextRestoreGState(context);
  }
  if (![_componentName isEqualToString:@"Paragraph"] || !_state) {
    return;
  }
  auto state = std::static_pointer_cast<const ConcreteState<ParagraphState>>(_state);
  const auto &data = state->getData();
  const auto &insets = _layout.contentInsets;
  CGFloat width = _layout.frame.size.width - insets.left - insets.right;
  CGFloat height = _layout.frame.size.height - insets.top - insets.bottom;
  // The lines measure sized the box by, whatever Yoga rounded its width to (text-box.h).
  auto layout = ngn::layoutTextForBox(width, height, [&](double at) {
    return ngn::layoutText(data.attributedString, data.paragraphAttributes, at);
  });
  // `-webkit-font-smoothing`, a desktop prop of the paragraph's (HostPlatformParagraphProps.h).
  const auto *desktop = dynamic_cast<const ngn::HasDesktopProps *>(_props.get());
  ngn::drawText(
      layout,
      NSGraphicsContext.currentContext.CGContext,
      CGPointMake(insets.left, insets.top),
      width,
      desktop ? desktop->desktop.fontSmoothing : ngn::FontSmoothing::Auto);
}

@end

#pragma mark - NGNTextInputView

using ngn::DesktopTextInputProps;

// The single-line and the multiline input: each sends (keyPress) for a key.
@protocol NGNKeyPressSender
- (void)sendKeyPress:(NSString *)key;
@end

@interface NGNTextInputView () <NGNKeyPressSender>
@end

namespace {

// The font a TextInput's text attributes resolve to, as its Paragraph would draw them.
NSFont *inputFont(const DesktopTextInputProps &p) {
  auto attrs = p.getEffectiveTextAttributes(1);
  AttributedString probe;
  probe.appendFragment(AttributedString::Fragment{.string = "x", .textAttributes = attrs, .parentShadowView = {}});
  CFAttributedStringRef s = ngn::makeAttributedString(probe);
  NSFont *font = (__bridge NSFont *)CFAttributedStringGetAttribute(s, 0, kCTFontAttributeName, nullptr);
  CFRelease(s);
  return font;
}

// How a TextInput aligns its text and placeholder (inputAlignment), in a layout running `direction`,
// and the base writing direction its `writingDirection` sets, natural when unset.
void alignInput(id field, const DesktopTextInputProps &p, LayoutDirection direction) {
  NSTextAlignment alignment = NSTextAlignmentLeft;
  switch (ngn::inputAlignment(p.textAttributes.alignment, direction)) {
    case TextAlignment::Right: alignment = NSTextAlignmentRight; break;
    case TextAlignment::Center: alignment = NSTextAlignmentCenter; break;
    case TextAlignment::Justified: alignment = NSTextAlignmentJustified; break;
    default: break;
  }
  NSWritingDirection writing = NSWritingDirectionNatural;
  if (p.textAttributes.baseWritingDirection == WritingDirection::LeftToRight) {
    writing = NSWritingDirectionLeftToRight;
  } else if (p.textAttributes.baseWritingDirection == WritingDirection::RightToLeft) {
    writing = NSWritingDirectionRightToLeft;
  }
  [field setTextAlignment:alignment writingDirection:writing];
}

// The `selection` prop, when it is new in this update (ngn::newSelection).
std::optional<NSRange> newSelection(const Props::Shared &old, const DesktopTextInputProps &p) {
  auto before = std::dynamic_pointer_cast<const DesktopTextInputProps>(old);
  auto range = ngn::newSelection(before.get(), p);
  if (!range) {
    return std::nullopt;
  }
  return NSMakeRange(range->first, range->second - range->first);
}

} // namespace

@implementation NGNTextInputView {
  NGNTextField *_box;
  int _eventCount;
  BOOL _settingText;
}

- (instancetype)initWithShadowView:(const ShadowView &)view {
  if ((self = [super initWithShadowView:view])) {
    _box = [[NGNTextField alloc] initWithFrame:NSZeroRect];
    NSTextField *field = _box.control;
    field.bezeled = NO;
    field.bordered = NO;
    field.drawsBackground = NO;
    field.focusRingType = NSFocusRingTypeNone;
    field.usesSingleLineMode = YES;
    field.cell.scrollable = YES;
    field.cell.wraps = NO;
    field.delegate = self;
    __weak NGNTextInputView *weakSelf = self;
    _box.focused = ^{
      NGNTextInputView *strong = weakSelf;
      if (auto e = [strong inputEmitter]) {
        e->onFocus([strong metrics]);
      }
    };
    _box.typed = ^(NSString *key) {
      [weakSelf sendKeyPress:key];
    };
    // Secure entry is a field of its own class in AppKit; the box swaps it as the prop changes.
    auto first = std::dynamic_pointer_cast<const DesktopTextInputProps>(view.props);
    _box.secure = first && first->traits.secureTextEntry;
    _box.autoFocus = first && first->autoFocus;
    [self addSubview:_box];
  }
  return self;
}

- (void)dealloc {
  [NSNotificationCenter.defaultCenter removeObserver:self];
}

- (void)updateProps:(const Props::Shared &)props {
  Props::Shared old = self.props;
  [super updateProps:props];
  auto p = std::dynamic_pointer_cast<const DesktopTextInputProps>(props);
  if (!p) {
    return;
  }
  _box.secure = p->traits.secureTextEntry;
  NSTextField *field = _box.control;
  auto attrs = p->getEffectiveTextAttributes(1);
  field.font = inputFont(*p);
  _box.fontSmoothing = p->fontSmoothing;
  field.textColor = attrs.foregroundColor ? nsColor(attrs.foregroundColor) : NSColor.textColor;
  [_box setPlaceholder:nsString(p->placeholder) color:p->placeholderTextColor ? nsColor(p->placeholderTextColor) : nil];
  alignInput(_box, *p, self.layoutMetrics.layoutDirection);
  field.editable = p->editable && !p->readOnly;
  [_box applyOptions:ngn::textInputOptions(*p)];
  // Required and refused on the control VoiceOver reads as the field, the one in the box now.
  auto info = [self axInfo];
  field.accessibilityRequired = info.required;
  _box.invalid = info.invalid;
  // The text prop wins only when it is not older than what the field has sent (React Native iOS's
  // rule), and never while an input method is composing.
  if (ngn::controlledTextIsCurrent(p->mostRecentEventCount, _eventCount, [self composing]) && !p->text.empty()) {
    NSString *text = nsString(p->text);
    if (![field.stringValue isEqualToString:text]) {
      field.stringValue = text;
    }
  }
  if (auto range = newSelection(old, *p)) {
    [_box selectRange:*range];
  }
}

- (void)updateLayout:(const LayoutMetrics &)metrics {
  [super updateLayout:metrics];
  if (auto p = std::dynamic_pointer_cast<const DesktopTextInputProps>(self.props)) {
    alignInput(_box, *p, metrics.layoutDirection);
  }
  const auto &i = metrics.contentInsets;
  NSRect content = NSMakeRect(
      i.left, i.top, metrics.frame.size.width - i.left - i.right, metrics.frame.size.height - i.top - i.bottom);
  // The single line, centred vertically in the content box.
  CGFloat h = std::min<CGFloat>(content.size.height, _box.control.intrinsicContentSize.height);
  _box.frame = NSMakeRect(content.origin.x, content.origin.y + (content.size.height - h) / 2, content.size.width, h);
}

- (NSResponder *)keyboardResponder {
  return _box.control;
}

- (BOOL)composing {
  NSText *editor = _box.currentEditor;
  return [editor isKindOfClass:NSTextView.class] && [(NSTextView *)editor hasMarkedText];
}

- (TextInputEventEmitter::Metrics)metrics {
  NSString *value = _box.stringValue;
  NSRange sel = _box.currentEditor ? _box.currentEditor.selectedRange : NSMakeRange(value.length, 0);
  return TextInputEventEmitter::Metrics{
      .text = std::string(value.UTF8String),
      .selectionRange = {.location = (int)sel.location, .length = (int)sel.length},
      .eventCount = _eventCount,
      .target = (Tag)self.reactTag,
  };
}

- (std::shared_ptr<const TextInputEventEmitter>)inputEmitter {
  return std::static_pointer_cast<const TextInputEventEmitter>(self.eventEmitter);
}

- (void)controlTextDidChange:(NSNotification *)note {
  if (_settingText) {
    return;
  }
  _eventCount++;
  if (auto e = [self inputEmitter]) {
    e->onChange([self metrics]);
  }
}

- (void)controlTextDidBeginEditing:(NSNotification *)note {
  NSTextView *editor = note.userInfo[@"NSFieldEditor"];
  if (editor != nil) {
    [NSNotificationCenter.defaultCenter addObserver:self
                                           selector:@selector(selectionDidChange:)
                                               name:NSTextViewDidChangeSelectionNotification
                                             object:editor];
  }
}

- (void)controlTextDidEndEditing:(NSNotification *)note {
  [NSNotificationCenter.defaultCenter removeObserver:self name:NSTextViewDidChangeSelectionNotification object:nil];
  if (_box.swapping) {
    return; // secure entry changing hands the keyboard from one control to the other
  }
  if (auto e = [self inputEmitter]) {
    e->onEndEditing([self metrics]);
    e->onBlur([self metrics]);
  }
}

- (void)selectionDidChange:(NSNotification *)note {
  if (auto e = [self inputEmitter]) {
    e->onSelectionChange([self metrics]);
  }
}

// `(keyPress)` for a key typed (NGNTypedKey) or one its command names (NGNKeyForCommand), as
// React Native sends it: before the key changes the text.
- (void)sendKeyPress:(NSString *)key {
  if (auto e = [self inputEmitter]) {
    e->onKeyPress({.text = key.UTF8String, .eventCount = _eventCount});
  }
}

- (BOOL)control:(NSControl *)control textView:(NSTextView *)textView doCommandBySelector:(SEL)selector {
  if (NSString *key = NGNKeyForCommand(selector)) {
    [self sendKeyPress:key];
  }
  if (selector == @selector(insertNewline:)) {
    if (auto e = [self inputEmitter]) {
      e->onSubmitEditing([self metrics]);
    }
    return YES;
  }
  return NO;
}

- (void)handleCommand:(const std::string &)name args:(const folly::dynamic &)args {
  if (name == "focus") {
    // The box reports the focus as the field takes the keyboard.
    [self.window makeFirstResponder:_box.control];
  } else if (name == "blur") {
    [self.window makeFirstResponder:nil];
  } else if (name == "setTextAndSelection" && args.isArray() && args.size() >= 4) {
    int count = (int)args[0].asInt();
    if (count < _eventCount) {
      return; // stale: the field has moved on since JavaScript sent this
    }
    NSTextField *field = _box.control;
    if (args[1].isString() && ![self composing]) {
      NSString *text = nsString(args[1].asString());
      if (![field.stringValue isEqualToString:text]) {
        _settingText = YES;
        field.stringValue = text;
        _settingText = NO;
      }
    }
    if (args[2].isNumber() && args[3].isNumber() && field.currentEditor) {
      NSInteger start = args[2].asInt(), end = args[3].asInt();
      if (start >= 0 && end >= start && (NSUInteger)end <= field.stringValue.length) {
        field.currentEditor.selectedRange = NSMakeRange(start, end - start);
      }
    }
  }
}

@end

#pragma mark - NGNMultilineTextInputView

// A multiline TextInput: an NSTextView, which wraps, scrolls and takes Return as a new line.
@interface NGNMultilineTextInputView : NGNView <NSTextViewDelegate, NGNKeyPressSender>
@end

@implementation NGNMultilineTextInputView {
  NSScrollView *_scroll;
  NGNTextView *_text;
  int _eventCount;
  BOOL _settingText;
}

- (instancetype)initWithShadowView:(const ShadowView &)view {
  if ((self = [super initWithShadowView:view])) {
    _scroll = [[NSScrollView alloc] initWithFrame:NSZeroRect];
    _scroll.drawsBackground = NO;
    _scroll.hasVerticalScroller = YES;
    _scroll.autohidesScrollers = YES;
    _text = [[NGNTextView alloc] initWithFrame:NSZeroRect];
    _text.drawsBackground = NO;
    _text.richText = NO;
    _text.allowsUndo = YES;
    _text.verticallyResizable = YES;
    _text.horizontallyResizable = NO;
    _text.autoresizingMask = NSViewWidthSizable;
    _text.textContainer.widthTracksTextView = YES;
    _text.textContainerInset = NSZeroSize;
    _text.textContainer.lineFragmentPadding = 0;
    _text.delegate = self;
    __weak NGNMultilineTextInputView *weakSelf = self;
    _text.focused = ^{
      NGNMultilineTextInputView *strong = weakSelf;
      if (auto e = [strong inputEmitter]) {
        e->onFocus([strong metrics]);
      }
    };
    _text.typed = ^(NSString *key) {
      [weakSelf sendKeyPress:key];
    };
    auto first = std::dynamic_pointer_cast<const DesktopTextInputProps>(view.props);
    _text.autoFocus = first && first->autoFocus;
    _scroll.documentView = _text;
    [self addSubview:_scroll];
  }
  return self;
}

- (void)updateProps:(const Props::Shared &)props {
  Props::Shared old = self.props;
  [super updateProps:props];
  auto p = std::dynamic_pointer_cast<const DesktopTextInputProps>(props);
  if (!p) {
    return;
  }
  auto attrs = p->getEffectiveTextAttributes(1);
  _text.font = inputFont(*p);
  _text.fontSmoothing = p->fontSmoothing;
  _text.textColor = attrs.foregroundColor ? nsColor(attrs.foregroundColor) : NSColor.textColor;
  [_text setPlaceholder:nsString(p->placeholder) color:p->placeholderTextColor ? nsColor(p->placeholderTextColor) : nil];
  alignInput(_text, *p, self.layoutMetrics.layoutDirection);
  _text.editable = p->editable && !p->readOnly;
  [_text applyOptions:ngn::textInputOptions(*p)];
  auto info = [self axInfo];
  _text.accessibilityRequired = info.required;
  _text.invalid = info.invalid;
  if (ngn::controlledTextIsCurrent(p->mostRecentEventCount, _eventCount, _text.hasMarkedText) && !p->text.empty()) {
    NSString *text = nsString(p->text);
    if (![_text.string isEqualToString:text]) {
      _settingText = YES;
      _text.string = text;
      _settingText = NO;
    }
  }
  if (auto range = newSelection(old, *p)) {
    [_text selectRange:*range];
  }
}

- (void)updateLayout:(const LayoutMetrics &)metrics {
  [super updateLayout:metrics];
  if (auto p = std::dynamic_pointer_cast<const DesktopTextInputProps>(self.props)) {
    alignInput(_text, *p, metrics.layoutDirection);
  }
  const auto &i = metrics.contentInsets;
  _scroll.frame = NSMakeRect(
      i.left, i.top, metrics.frame.size.width - i.left - i.right, metrics.frame.size.height - i.top - i.bottom);
  _text.frame = NSMakeRect(0, 0, _scroll.contentSize.width, std::max(_text.frame.size.height, _scroll.contentSize.height));
}

- (NSResponder *)keyboardResponder {
  return _text;
}

- (TextInputEventEmitter::Metrics)metrics {
  NSRange sel = _text.selectedRange;
  return TextInputEventEmitter::Metrics{
      .text = std::string(_text.string.UTF8String),
      .selectionRange = {.location = (int)sel.location, .length = (int)sel.length},
      .eventCount = _eventCount,
      .target = (Tag)self.reactTag,
  };
}

- (std::shared_ptr<const TextInputEventEmitter>)inputEmitter {
  return std::static_pointer_cast<const TextInputEventEmitter>(self.eventEmitter);
}

// As a single-line field sends it (NGNTextInputView).
- (void)sendKeyPress:(NSString *)key {
  if (auto e = [self inputEmitter]) {
    e->onKeyPress({.text = key.UTF8String, .eventCount = _eventCount});
  }
}

- (BOOL)textView:(NSTextView *)textView doCommandBySelector:(SEL)selector {
  if (NSString *key = NGNKeyForCommand(selector)) {
    [self sendKeyPress:key];
  }
  return NO;
}

- (void)textDidChange:(NSNotification *)note {
  if (_settingText) {
    return;
  }
  _eventCount++;
  if (auto e = [self inputEmitter]) {
    e->onChange([self metrics]);
  }
}

- (void)textDidEndEditing:(NSNotification *)note {
  if (auto e = [self inputEmitter]) {
    e->onEndEditing([self metrics]);
    e->onBlur([self metrics]);
  }
}

- (void)textViewDidChangeSelection:(NSNotification *)note {
  if (auto e = [self inputEmitter]) {
    e->onSelectionChange([self metrics]);
  }
}

- (NSDictionary<NSTextCheckingOptionKey, id> *)textView:(NSTextView *)view
                                   willCheckTextInRange:(NSRange)range
                                                options:(NSDictionary<NSTextCheckingOptionKey, id> *)options
                                                  types:(NSTextCheckingTypes *)checkingTypes {
  auto p = std::dynamic_pointer_cast<const DesktopTextInputProps>(self.props);
  return p ? NGNTextCheckingOptions(options, ngn::textInputOptions(*p)) : options;
}

- (void)handleCommand:(const std::string &)name args:(const folly::dynamic &)args {
  if (name == "focus") {
    [self.window makeFirstResponder:_text];
  } else if (name == "blur") {
    [self.window makeFirstResponder:nil];
  } else if (name == "setTextAndSelection" && args.isArray() && args.size() >= 4) {
    if ((int)args[0].asInt() < _eventCount) {
      return;
    }
    if (args[1].isString() && !_text.hasMarkedText) {
      NSString *text = nsString(args[1].asString());
      if (![_text.string isEqualToString:text]) {
        _settingText = YES;
        _text.string = text;
        _settingText = NO;
      }
    }
    if (args[2].isNumber() && args[3].isNumber()) {
      NSInteger start = args[2].asInt(), end = args[3].asInt();
      if (start >= 0 && end >= start && (NSUInteger)end <= _text.string.length) {
        _text.selectedRange = NSMakeRange(start, end - start);
      }
    }
  }
}

@end

// The libraries' views (component-view.h), by component name. Filled as the binary loads, before
// anything mounts, and read on the UI thread after.
static NSMutableDictionary<NSString *, Class> *libraryViews() {
  static NSMutableDictionary<NSString *, Class> *views = [NSMutableDictionary dictionary];
  return views;
}

void NGNRegisterComponentView(NSString *componentName, Class viewClass) {
  if (![viewClass isSubclassOfClass:NGNView.class]) {
    NSLog(@"[ngn] %@ is not an NGNView, so %@ mounts as a plain view", viewClass, componentName);
    return;
  }
  libraryViews()[componentName] = viewClass;
}

NGNView *NGNMakeView(const ShadowView &view) {
  if (NGNView *control = NGNMakeControlView(view)) {
    return control;
  }
  std::string_view name = view.componentName;
  if (name == "TextInput") {
    auto props = std::dynamic_pointer_cast<const DesktopTextInputProps>(view.props);
    if (props && props->multiline) {
      return [[NGNMultilineTextInputView alloc] initWithShadowView:view];
    }
    return [[NGNTextInputView alloc] initWithShadowView:view];
  }
  if (name == "Image") {
    return [[NGNImageView alloc] initWithShadowView:view];
  }
  if (name == "ModalHostView") {
    return [[NGNModalHostView alloc] initWithShadowView:view];
  }
  if (name == "RNSScreen") {
    return [[NGNPresentedScreenView alloc] initWithShadowView:view];
  }
  if (name == "RNSScreenStackHeaderConfig") {
    return [[NGNHeaderConfigView alloc] initWithShadowView:view];
  }
  if (name == "RNSScreenStackHeaderSubview") {
    return [[NGNHeaderSubviewView alloc] initWithShadowView:view];
  }
  if (name == "RNSSearchBar") {
    return [[NGNSearchBarView alloc] initWithShadowView:view];
  }
  if (name == "ScrollView") {
    return [[NGNScrollView alloc] initWithShadowView:view];
  }
  if (name == ngn::SplitViewComponentName) {
    return [[NGNSplitView alloc] initWithShadowView:view];
  }
  if (name == ngn::SidebarComponentName || name == ngn::SplitContentComponentName) {
    return [[NGNSplitPaneView alloc] initWithShadowView:view];
  }
  if (name == "RNSTabsHostIOS") {
    return [[NGNTabsHostView alloc] initWithShadowView:view];
  }
  if (name == "RNSTabsScreenIOS") {
    return [[NGNTabScreenView alloc] initWithShadowView:view];
  }
  if (name == ngn::SidebarSectionComponentName) {
    return [[NGNSidebarSectionView alloc] initWithShadowView:view];
  }
  if (name == ngn::SidebarItemComponentName) {
    return [[NGNSidebarItemView alloc] initWithShadowView:view];
  }
  if (name == ngn::SymbolComponentName) {
    return [[NGNSymbolView alloc] initWithShadowView:view];
  }
  if (name == ngn::GlassViewComponentName) {
    return [[NGNGlassView alloc] initWithShadowView:view];
  }
  if (name == ngn::VisualEffectComponentName) {
    return [[NGNVisualEffectView alloc] initWithShadowView:view];
  }
  if (name == ngn::MaskedViewComponentName) {
    return [[NGNMaskedView alloc] initWithShadowView:view];
  }
  // react-native-svg's: the svg draws its elements, whose own views are hidden.
  if (name == "RNSVGSvgView") {
    return [[NGNSvgView alloc] initWithShadowView:view];
  }
  if (name.starts_with("RNSVG")) {
    return [[NGNSvgElementView alloc] initWithShadowView:view];
  }
  if (name == ngn::MapComponentName) {
    return [[NGNMapView alloc] initWithShadowView:view];
  }
  if (name == ngn::CameraComponentName) {
    return [[NGNCameraView alloc] initWithShadowView:view];
  }
  if (name == ngn::VideoViewComponentName) {
    return [[NGNVideoView alloc] initWithShadowView:view];
  }
  if (name == ngn::AppleButtonComponentName) {
    return [[NGNAppleButtonView alloc] initWithShadowView:view];
  }
  if (NGNView *expoUI = NGNMakeExpoUIView(view)) {
    return expoUI;
  }
  if (name == ngn::ExpoImageComponentName) {
    return [[NGNExpoImageView alloc] initWithShadowView:view];
  }
  if (name == "RNCWebView" || name == ngn::DomWebViewComponentName) {
    return [[NGNWebView alloc] initWithShadowView:view];
  }
  if (Class library = libraryViews()[@(view.componentName)]) {
    return [[library alloc] initWithShadowView:view];
  }
  return [[NGNView alloc] initWithShadowView:view];
}

BOOL NGNSendTextInputKeyPress(NSWindow *window, NSString *key) {
  // A single-line input's field editor is inside its field while it edits, so this finds both.
  NSResponder *responder = window.firstResponder;
  for (NSView *view = [responder isKindOfClass:NSView.class] ? (NSView *)responder : nil; view != nil;
       view = view.superview) {
    if ([view conformsToProtocol:@protocol(NGNKeyPressSender)]) {
      [(id<NGNKeyPressSender>)view sendKeyPress:key];
      return YES;
    }
  }
  return NO;
}
