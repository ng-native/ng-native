/**
 * The engine's public surface.
 *
 * Nothing here imports Angular, and nothing here may start to: the engine stays
 * framework-agnostic (see docs/ARCHITECTURE.md), which is what keeps the commit logic testable without Angular in
 * the loop and a second adapter possible later.
 *
 * The CSS runtime lives here rather than in a package of its own because the cascade is driven
 * from the commit walk - the resolver runs per node, per tick - and because it is as
 * framework-agnostic as the rest of the engine. The build-time half of CSS is a different
 * animal and lives in `@ng-native/metro`.
 */
export {
  StyleResolver,
  boundDeclaration,
  matches,
  styleSheetOf,
  type AttributeTest,
  type Combinator,
  type ComplexSelector,
  type Compound,
  type Conditions,
  type DeferredDeclaration,
  type GradientTemplate,
  type HasTest,
  type HslChannel,
  type MediaCondition,
  type NthTest,
  type RelativeSelector,
  type RuleIndex,
  type StyleCache,
  type StyleRule,
  type StyleSheet,
  type StyleTarget,
  type TokenKind,
  type TokenValue,
} from './css.ts';
export { DOM_EVENT_TYPES, MOUSE_EVENTS } from './dom-events.ts';
export {
  BROWSER_STYLES,
  BROWSER_STYLES_CSS,
  ELEMENT_STYLES,
  ELEMENT_STYLES_CSS,
} from './element-styles.ts';
export { EngineIntersectionObserver, installDeferTriggers } from './defer-triggers.ts';
export { installNodeGlobal } from './node-global.ts';
export { nextFrame } from './next-frame.ts';
export { faceName, registeredFaces } from './font-faces.ts';
export { boundMath, boundRefusal } from './css.ts';
export {
  mathNumber,
  mathNumberText,
  MATH_FUNCTION,
  NEVER_NEGATIVE,
  splitOutside,
} from './css-math.ts';
export { cssTrim, firstFamily, platformColourOf, tokenFromValue } from './inline-token.ts';
export { serializeString, tokenText } from './token-text.ts';
export { layOutGrid, type Edges, type GridItem, type GridLayout, type Rect } from './grid.ts';
export { isBlockContainer, planFlow, type FlowKey, type FlowPlan, type FlowTree } from './flow.ts';
export {
  DIRECT_EVENTS,
  Engine,
  type MaskAxis,
  type MaskDrawer,
  type BackgroundStyle,
  type BackgroundDrawer,
  type MaskStyle,
  SyntheticEvent,
  isTokenPaint,
  claimHost,
  extendNodes,
  keepNativeView,
  declareNativeProps,
  fontsLoading,
  fontsRegistered,
  fontsSettled,
  INTERACTION_NAME,
  markComponentHost,
  unmarkPlainView,
  markPage,
  scrollsOverflow,
  nativePlatform,
  isApplePlatform,
  onFontsRegistered,
  onFontsSettled,
  registerHoist,
  registerPlatformComponents,
  registerViewName,
  registeredViewName,
  textContentProp,
  type PlatformViewName,
  type ViewNameOptions,
  type PostScriptNames,
  viewNameOf,
  isTextInput,
  isTextInputView,
  type EngineNode,
  type EngineOptions,
  type SharedChange,
  type EngineStats,
  type FabricNode,
  type FabricNodeSet,
  type FabricUIManager,
  type HoistOptions,
  type NativeSyntheticEvent,
  type NodeKind,
  type ResponderEvent,
  type ResponderHandlers,
  type TouchPayload,
  type ViewNameNode,
  type WindowFrame,
  isTouchPointer,
  isColorProp,
} from './engine.ts';
export { reportUnboundFormsInput, type NamedHostNode } from './forms-inputs.ts';
export { HostEngine, type HostNode, type Settling } from './host.ts';
export { getFabricUIManager } from './fabric.ts';
export { trimEnd } from './trim-end.ts';
export { joinEvents, type EventReceiver } from './event-dispatcher.ts';
export {
  pinnedRange,
  type DrivenProperty,
  type EventFeed,
  type NativeAnimated,
  type ScrollAxis,
  type ScrollDrive,
  type ScrollRange,
  type StaticTransform,
} from './native-drive.ts';
export {
  bezier,
  interpolate,
  isNamedColor,
  parseColor,
  redirect,
  sample,
  settled,
  step,
  tracksOf,
  tween,
  type AnimationSpec,
  type Keyframe,
  type RunningAnimation,
  type Transition,
  type TransitionSpec,
} from './transition.ts';
export {
  BACKGROUND_PLACING,
  backgroundLayers,
  placedBackground,
  placingList,
  splitLayers,
  type BackgroundLayers,
} from './background-layers.ts';
