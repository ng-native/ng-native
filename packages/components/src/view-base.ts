/**
 * The props every native view accepts, as typed inputs forwarded to the host node.
 *
 * Each input is mirrored by a host binding of the same name, which is what carries the value to
 * the renderer: once a directive declares an input, Angular routes the binding to the directive
 * rather than the element. An unset input stays `undefined` and never reaches native, so a view
 * that mentions none of these sends none of them.
 *
 * Web-style `aria-*` names are accepted as aliases and land on the `accessibility*` props React
 * Native's own `View.js` maps them to. `id` maps to `nativeID` and `tabIndex` to `focusable` the
 * same way.
 *
 * Events are element events, typed in `events.ts`: `(layout)`, `(touchStart)`,
 * `(accessibilityAction)` and so on. They are deliberately not outputs; see that file.
 */
import { Directive, ElementRef, Input, type SimpleChanges, inject } from '@angular/core';
import { KEYBOARD_FOCUS, hostInputNames, ownHost } from '@ng-native/device';
import { HostEngine, declareNativeProps, nativePlatform, type HostNode } from '@ng-native/fabric';
import type { Insets } from './events.ts';
import { inputReaders, setInput, type InputReader } from './lean-input.ts';
import { optionalBoolean, optionalNumber } from './transforms.ts';
import { WRITTEN_PROPS } from './written-props.ts';

/**
 * The ARIA roles, which `role` takes as React Native's own `role` prop does. Native maps each to
 * what the platform has.
 */
export type Role =
  | 'alert'
  | 'alertdialog'
  | 'application'
  | 'article'
  | 'banner'
  | 'button'
  | 'cell'
  | 'checkbox'
  | 'columnheader'
  | 'combobox'
  | 'complementary'
  | 'contentinfo'
  | 'definition'
  | 'dialog'
  | 'directory'
  | 'document'
  | 'feed'
  | 'figure'
  | 'form'
  | 'grid'
  | 'group'
  | 'heading'
  | 'img'
  | 'link'
  | 'list'
  | 'listitem'
  | 'log'
  | 'main'
  | 'marquee'
  | 'math'
  | 'menu'
  | 'menubar'
  | 'menuitem'
  | 'meter'
  | 'navigation'
  | 'none'
  | 'note'
  | 'option'
  | 'presentation'
  | 'progressbar'
  | 'radio'
  | 'radiogroup'
  | 'region'
  | 'row'
  | 'rowgroup'
  | 'rowheader'
  | 'scrollbar'
  | 'searchbox'
  | 'separator'
  | 'slider'
  | 'spinbutton'
  | 'status'
  | 'summary'
  | 'switch'
  | 'tab'
  | 'table'
  | 'tablist'
  | 'tabpanel'
  | 'term'
  | 'timer'
  | 'toolbar'
  | 'tooltip'
  | 'tree'
  | 'treegrid'
  | 'treeitem';

/**
 * The ARIA roles `accessibilityRole` has no word for. One of these is committed as `role`, which
 * native reads over `accessibilityRole`; any other is `accessibilityRole` under its web spelling.
 */
const ARIA_ONLY_ROLES: ReadonlySet<string> = new Set([
  'alertdialog',
  'application',
  'article',
  'banner',
  'cell',
  'columnheader',
  'complementary',
  'contentinfo',
  'definition',
  'dialog',
  'directory',
  'document',
  'feed',
  'figure',
  'form',
  'group',
  'heading',
  'img',
  'listitem',
  'log',
  'main',
  'marquee',
  'math',
  'meter',
  'navigation',
  'note',
  'option',
  'presentation',
  'region',
  'row',
  'rowgroup',
  'rowheader',
  'searchbox',
  'separator',
  'slider',
  'status',
  'table',
  'tabpanel',
  'term',
  'tooltip',
  'tree',
  'treegrid',
  'treeitem',
]);

/** The roles assistive technologies understand, as `accessibilityRole` names them. */
export type AccessibilityRole =
  | 'none'
  | 'button'
  | 'togglebutton'
  | 'link'
  | 'search'
  | 'image'
  | 'keyboardkey'
  | 'text'
  | 'adjustable'
  | 'imagebutton'
  | 'header'
  | 'summary'
  | 'alert'
  | 'checkbox'
  | 'combobox'
  | 'menu'
  | 'menubar'
  | 'menuitem'
  | 'progressbar'
  | 'radio'
  | 'radiogroup'
  | 'scrollbar'
  | 'spinbutton'
  | 'switch'
  | 'tab'
  | 'tabbar'
  | 'tablist'
  | 'timer'
  | 'list'
  | 'toolbar'
  | 'grid'
  | 'pager'
  | 'scrollview'
  | 'horizontalscrollview'
  | 'viewgroup'
  | 'webview'
  | 'drawerlayout'
  | 'slidingdrawer'
  | 'iconmenu';

export interface AccessibilityState {
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly checked?: boolean | 'mixed';
  readonly busy?: boolean;
  readonly expanded?: boolean;
}

export interface AccessibilityValue {
  readonly min?: number;
  readonly max?: number;
  readonly now?: number;
  readonly text?: string;
}

export interface AccessibilityAction {
  readonly name: string;
  readonly label?: string;
}

/** Android's `nativeBackgroundAndroid` and `nativeForegroundAndroid`. */
export type AndroidDrawable =
  | {
      readonly type: 'RippleAndroid';
      readonly color?: string | number;
      readonly borderless?: boolean;
      readonly rippleRadius?: number;
    }
  | { readonly type: 'ThemeAttrAndroid'; readonly attribute: string };

export type PointerEvents = 'box-none' | 'none' | 'box-only' | 'auto';
export type ImportantForAccessibility = 'auto' | 'yes' | 'no' | 'no-hide-descendants';
export type AccessibilityLiveRegion = 'none' | 'polite' | 'assertive';

/** Shallow equality, so a re-merged state that says the same thing keeps its identity. */
function sameState(a: AccessibilityState, b: AccessibilityState): boolean {
  const keys = Object.keys(a) as (keyof AccessibilityState)[];
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** The host primitives whose props have been declared to the engine. */
const declared = new WeakSet<object>();

/** `KEYBOARD_FOCUS` for each app, by its engine: see `keyboardFocusOf`. */
const keyboardFocusByEngine = new WeakMap<object, (tag: number, focusable: boolean) => void>();

/**
 * `KEYBOARD_FOCUS`, asked of the injector once per app rather than once per element. It is
 * provided at the root, so every element of one app gets the same answer, and asking walked the
 * injector of every ancestor element on the way there: about 3% of creating a list on iOS. An app
 * is one engine, so a test that provides its own for one render gets its own.
 */
function keyboardFocusOf(engine: object): (tag: number, focusable: boolean) => void {
  let report = keyboardFocusByEngine.get(engine);
  if (!report) keyboardFocusByEngine.set(engine, (report = inject(KEYBOARD_FOCUS)));
  return report;
}

/**
 * Tell the engine the props this primitive's native view takes, once per component class: its
 * inputs by their public names, and `WRITTEN_PROPS`. What its check for a misspelt prop reads.
 */
function declareProps(ctor: unknown, node: HostNode): void {
  if (declared.has(ctor as object)) return;
  declared.add(ctor as object);
  const tag = (node as { tag?: string }).tag;
  const inputs = hostInputNames(ctor);
  if (!tag || !inputs.size) return;
  declareNativeProps(tag, [...inputs, ...WRITTEN_PROPS]);
}

/**
 * What a directive on the same node says this view *is*, for a screen reader.
 *
 * A host primitive knows it is a view; only the thing composed onto it knows it is a button, a
 * checkbox or an accordion trigger. Without this seam that knowledge has nowhere to go: the role
 * and the state are written here, from this class's own inputs, and a later `ngOnChanges` would
 * overwrite anything a directive had set behind its back.
 *
 * Registered on the element with `contributeAccessibility`, and several primitives may contribute
 * to one element - a trigger that is also a button.
 */
export interface AccessibilityContribution {
  /** The role, if this directive implies one. An explicit `role` on the element still wins. */
  readonly role?: AccessibilityRole;
  /**
   * State to merge in, read on every write so it may be a signal read.
   *
   * Spelled in full because `state` is what a primitive calls the thing it publishes for a
   * stylesheet - `data-state="checked"` - and the two are not the same thing.
   */
  readonly accessibilityState?: () => AccessibilityState | undefined;
}

/** Where an element's contributions are kept: on the node, and only on a node that has some. */
const CONTRIBUTIONS = Symbol('angular-native.accessibilityContributions');
type Contributed = HostNode & { [CONTRIBUTIONS]?: AccessibilityContribution[] };
const NO_CONTRIBUTIONS: readonly AccessibilityContribution[] = [];

/**
 * Tell the primitive on this element what it is, for a screen reader: a role, and state to merge
 * into what it announces. Call it from a directive's field initialiser or constructor, on the
 * element the primitive is on:
 *
 *     private readonly contribution = contributeAccessibility({ role: 'button' });
 *     private readonly contribution = contributeAccessibility(this);
 *
 * Kept on the node rather than provided through DI, because asking the injector costs every
 * element on screen a lookup to learn that nothing contributes - about a tenth of creating a list.
 * Reading a property that is not there costs nothing.
 */
export function contributeAccessibility<T extends AccessibilityContribution>(contribution: T): T {
  const node = inject(ElementRef).nativeElement as Contributed;
  (node[CONTRIBUTIONS] ??= []).push(contribution);
  return contribution;
}

/** `aria-checked`: written as an attribute it is text, and native takes a boolean or `mixed`. */
function ariaCheckedValue(value: unknown): boolean | 'mixed' | undefined {
  return value === 'mixed' ? 'mixed' : optionalBoolean(value);
}

/** `ViewBase`'s inputs: see `lean-input.ts`. */
const VIEW = inputReaders({
  accessible: undefined as boolean | undefined,
  accessibilityLabel: undefined as string | undefined,
  ariaLabel: undefined as string | undefined,
  accessibilityLabelledBy: undefined as string | readonly string[] | undefined,
  ariaLabelledBy: undefined as string | readonly string[] | undefined,
  accessibilityHint: undefined as string | undefined,
  accessibilityRole: undefined as AccessibilityRole | undefined,
  role: undefined as Role | AccessibilityRole | undefined,
  accessibilityState: undefined as AccessibilityState | undefined,
  ariaBusy: undefined as boolean | undefined,
  ariaChecked: undefined as boolean | 'mixed' | undefined,
  ariaDisabled: undefined as boolean | undefined,
  ariaExpanded: undefined as boolean | undefined,
  ariaSelected: undefined as boolean | undefined,
  accessibilityValue: undefined as AccessibilityValue | undefined,
  ariaValueMin: undefined as number | undefined,
  ariaValueMax: undefined as number | undefined,
  ariaValueNow: undefined as number | undefined,
  ariaValueText: undefined as string | undefined,
  accessibilityLevel: undefined as number | undefined,
  ariaLevel: undefined as number | undefined,
  accessibilityDescribedBy: undefined as string | readonly string[] | undefined,
  ariaDescribedBy: undefined as string | readonly string[] | undefined,
  accessibilityRequired: undefined as boolean | undefined,
  ariaRequired: undefined as boolean | undefined,
  accessibilityInvalid: undefined as boolean | undefined,
  ariaInvalid: undefined as boolean | undefined,
  accessibilityPosInSet: undefined as number | undefined,
  ariaPosInSet: undefined as number | undefined,
  accessibilitySetSize: undefined as number | undefined,
  ariaSetSize: undefined as number | undefined,
  accessibilityRowCount: undefined as number | undefined,
  ariaRowCount: undefined as number | undefined,
  accessibilityColumnCount: undefined as number | undefined,
  ariaColumnCount: undefined as number | undefined,
  accessibilityActions: undefined as readonly AccessibilityAction[] | undefined,
  accessibilityLiveRegion: undefined as AccessibilityLiveRegion | undefined,
  ariaLive: undefined as AccessibilityLiveRegion | undefined,
  accessibilityElementsHidden: undefined as boolean | undefined,
  ariaHidden: undefined as boolean | undefined,
  importantForAccessibility: undefined as ImportantForAccessibility | undefined,
  accessibilityViewIsModal: undefined as boolean | undefined,
  ariaModal: undefined as boolean | undefined,
  accessibilityIgnoresInvertColors: undefined as boolean | undefined,
  accessibilityLanguage: undefined as string | undefined,
  accessibilityLargeContentTitle: undefined as string | undefined,
  accessibilityShowsLargeContentViewer: undefined as boolean | undefined,
  accessibilityRespondsToUserInteraction: undefined as boolean | undefined,
  nativeID: undefined as string | undefined,
  id: undefined as string | undefined,
  testID: undefined as string | undefined,
  hitSlop: undefined as Insets | number | undefined,
  pointerEvents: undefined as PointerEvents | undefined,
  collapsable: undefined as boolean | undefined,
  collapsableChildren: undefined as boolean | undefined,
  removeClippedSubviews: undefined as boolean | undefined,
  needsOffscreenAlphaCompositing: undefined as boolean | undefined,
  focusable: undefined as boolean | undefined,
  tooltip: undefined as string | undefined,
  shouldRasterizeIOS: undefined as boolean | undefined,
  renderToHardwareTextureAndroid: undefined as boolean | undefined,
  nativeBackgroundAndroid: undefined as AndroidDrawable | undefined,
  nativeForegroundAndroid: undefined as AndroidDrawable | undefined,
});

@Directive()
export abstract class ViewBase {
  /** The retained node this directive sits on. */
  protected readonly node = inject(ElementRef).nativeElement as HostNode;

  /**
   * The engine, because the props these inputs carry are written straight onto the node. Read
   * off the node where the host put it there, which is one property read against an injector
   * lookup that walks every ancestor element, for every element on screen.
   */
  protected readonly engine: HostEngine = this.node.engine ?? inject(HostEngine);

  /**
   * See `contributeAccessibility`. Empty for every element nothing is composed onto. Read, never
   * cached, from `ngOnInit` onwards: by then every directive on the node has been constructed and
   * registered what it has to say.
   */
  private get contributions(): readonly AccessibilityContribution[] {
    return (this.node as Contributed)[CONTRIBUTIONS] ?? NO_CONTRIBUTIONS;
  }

  /** iOS: what the components pod was last told of this view's keyboard focus. */
  private keyboardFocusable = false;
  /** iOS only: where a focusable view is reported, by react tag. */
  private readonly keyboardFocus = nativePlatform() === 'ios' ? keyboardFocusOf(this.engine) : null;

  constructor() {
    ownHost(this.node, this.constructor);
    declareProps(this.constructor, this.node);
    this.engine.settle(this);
  }

  /**
   * iOS: tell the components pod whether this view takes an iPad hardware keyboard's focus, which
   * React Native's iOS props cannot carry (`reportKeyboardFocusable`). By react tag: the one it has,
   * and each one the engine gives it later (`tagged`), on its first commit and when it is made
   * again. The pod forgets a view as React Native recycles it.
   */
  private reportKeyboardFocus(focusable: boolean): void {
    const tell = this.keyboardFocus;
    if (!tell || this.keyboardFocusable === focusable) return;
    this.keyboardFocusable = focusable;
    (this.node as { tagged?: (tag: number) => void }).tagged = focusable
      ? (tag) => tell(tag, true)
      : undefined;
    const tag = (this.engine as { tagOf?(node: HostNode): number | null }).tagOf?.(this.node);
    if (tag !== null && tag !== undefined) tell(tag, focusable);
  }

  /** Whether `ngOnInit` has run, which is what writes the props every element starts with. */
  private initialised = false;

  /**
   * Write what the inputs say, for an element whose view has not been checked by the time the
   * host commits it. Nothing for one that has.
   *
   * The props are written from `ngOnChanges` and `ngOnInit`, which Angular runs in the parent
   * view's update pass. A component that detaches itself before its first check never gets one,
   * and on the web that pattern still works, because a listener and an attribute are there from
   * creation. So the host calls this before the commit that first mounts the element, by when its
   * static inputs are set: the press handling, the role and the `testID` are there, and the view
   * behaves as written once something calls `detectChanges()`.
   */
  settleProps(): void {
    if (this.initialised) return;
    this.ngOnChanges({});
    this.ngOnInit();
  }

  // --- accessibility ---------------------------------------------------------------------

  /** Whether the view is an accessibility element. Defaults to false for a plain view. */
  @Input({ transform: optionalBoolean })
  set accessible(value: unknown) {
    setInput(this, 'accessible', value);
  }
  get accessible(): InputReader<boolean | undefined> {
    return VIEW.accessible;
  }
  /** What a screen reader announces for the view. */
  @Input()
  set accessibilityLabel(value: string | undefined) {
    setInput(this, 'accessibilityLabel', value);
  }
  get accessibilityLabel(): InputReader<string | undefined> {
    return VIEW.accessibilityLabel;
  }
  /** `aria-label`: web spelling of `accessibilityLabel`. */
  @Input({ alias: 'aria-label' })
  set ariaLabel(value: string | undefined) {
    setInput(this, 'ariaLabel', value);
  }
  get ariaLabel(): InputReader<string | undefined> {
    return VIEW.ariaLabel;
  }
  /** Android: `nativeID`s of the views that label this one. */
  @Input()
  set accessibilityLabelledBy(value: string | readonly string[] | undefined) {
    setInput(this, 'accessibilityLabelledBy', value);
  }
  get accessibilityLabelledBy(): InputReader<string | readonly string[] | undefined> {
    return VIEW.accessibilityLabelledBy;
  }
  /** `aria-labelledby`: web spelling of `accessibilityLabelledBy`. */
  @Input({ alias: 'aria-labelledby' })
  set ariaLabelledBy(value: string | readonly string[] | undefined) {
    setInput(this, 'ariaLabelledBy', value);
  }
  get ariaLabelledBy(): InputReader<string | readonly string[] | undefined> {
    return VIEW.ariaLabelledBy;
  }
  /** What happens when the user acts on the view, when the label alone does not say. */
  @Input()
  set accessibilityHint(value: string | undefined) {
    setInput(this, 'accessibilityHint', value);
  }
  get accessibilityHint(): InputReader<string | undefined> {
    return VIEW.accessibilityHint;
  }
  /** The kind of control this is, for assistive technologies. */
  @Input()
  set accessibilityRole(value: AccessibilityRole | undefined) {
    setInput(this, 'accessibilityRole', value);
  }
  get accessibilityRole(): InputReader<AccessibilityRole | undefined> {
    return VIEW.accessibilityRole;
  }
  /** `role`: the web spelling, which takes the ARIA roles as well as `accessibilityRole`'s. */
  @Input()
  set role(value: Role | AccessibilityRole | undefined) {
    setInput(this, 'role', value);
  }
  get role(): InputReader<Role | AccessibilityRole | undefined> {
    return VIEW.role;
  }
  /** Disabled, selected, checked, busy and expanded, as one object. */
  @Input()
  set accessibilityState(value: AccessibilityState | undefined) {
    setInput(this, 'accessibilityState', value);
  }
  get accessibilityState(): InputReader<AccessibilityState | undefined> {
    return VIEW.accessibilityState;
  }
  /** `aria-busy`. */
  @Input({ alias: 'aria-busy', transform: optionalBoolean })
  set ariaBusy(value: unknown) {
    setInput(this, 'ariaBusy', value);
  }
  get ariaBusy(): InputReader<boolean | undefined> {
    return VIEW.ariaBusy;
  }
  /** `aria-checked`. */
  @Input({ alias: 'aria-checked', transform: ariaCheckedValue })
  set ariaChecked(value: unknown) {
    setInput(this, 'ariaChecked', value);
  }
  get ariaChecked(): InputReader<boolean | 'mixed' | undefined> {
    return VIEW.ariaChecked;
  }
  /** `aria-disabled`. */
  @Input({ alias: 'aria-disabled', transform: optionalBoolean })
  set ariaDisabled(value: unknown) {
    setInput(this, 'ariaDisabled', value);
  }
  get ariaDisabled(): InputReader<boolean | undefined> {
    return VIEW.ariaDisabled;
  }
  /** `aria-expanded`. */
  @Input({ alias: 'aria-expanded', transform: optionalBoolean })
  set ariaExpanded(value: unknown) {
    setInput(this, 'ariaExpanded', value);
  }
  get ariaExpanded(): InputReader<boolean | undefined> {
    return VIEW.ariaExpanded;
  }
  /** `aria-selected`. */
  @Input({ alias: 'aria-selected', transform: optionalBoolean })
  set ariaSelected(value: unknown) {
    setInput(this, 'ariaSelected', value);
  }
  get ariaSelected(): InputReader<boolean | undefined> {
    return VIEW.ariaSelected;
  }
  /** The current value of an adjustable control, for a screen reader. */
  @Input()
  set accessibilityValue(value: AccessibilityValue | undefined) {
    setInput(this, 'accessibilityValue', value);
  }
  get accessibilityValue(): InputReader<AccessibilityValue | undefined> {
    return VIEW.accessibilityValue;
  }
  /** `aria-valuemin`. */
  @Input({ alias: 'aria-valuemin', transform: optionalNumber })
  set ariaValueMin(value: unknown) {
    setInput(this, 'ariaValueMin', value);
  }
  get ariaValueMin(): InputReader<number | undefined> {
    return VIEW.ariaValueMin;
  }
  /** `aria-valuemax`. */
  @Input({ alias: 'aria-valuemax', transform: optionalNumber })
  set ariaValueMax(value: unknown) {
    setInput(this, 'ariaValueMax', value);
  }
  get ariaValueMax(): InputReader<number | undefined> {
    return VIEW.ariaValueMax;
  }
  /** `aria-valuenow`. */
  @Input({ alias: 'aria-valuenow', transform: optionalNumber })
  set ariaValueNow(value: unknown) {
    setInput(this, 'ariaValueNow', value);
  }
  get ariaValueNow(): InputReader<number | undefined> {
    return VIEW.ariaValueNow;
  }
  /** `aria-valuetext`. */
  @Input({ alias: 'aria-valuetext' })
  set ariaValueText(value: string | undefined) {
    setInput(this, 'ariaValueText', value);
  }
  get ariaValueText(): InputReader<string | undefined> {
    return VIEW.ariaValueText;
  }
  /**
   * A heading's level, 1 to 6. The desktop host reads it, and VoiceOver on macOS 26 and later
   * speaks it; iOS and Android do not read it.
   */
  @Input({ transform: optionalNumber })
  set accessibilityLevel(value: unknown) {
    setInput(this, 'accessibilityLevel', value);
  }
  get accessibilityLevel(): InputReader<number | undefined> {
    return VIEW.accessibilityLevel;
  }
  /** `aria-level`. */
  @Input({ alias: 'aria-level', transform: optionalNumber })
  set ariaLevel(value: unknown) {
    setInput(this, 'ariaLevel', value);
  }
  get ariaLevel(): InputReader<number | undefined> {
    return VIEW.ariaLevel;
  }
  /** The `nativeID`s of the views that describe this one, read after its label. */
  @Input()
  set accessibilityDescribedBy(value: string | readonly string[] | undefined) {
    setInput(this, 'accessibilityDescribedBy', value);
  }
  get accessibilityDescribedBy(): InputReader<string | readonly string[] | undefined> {
    return VIEW.accessibilityDescribedBy;
  }
  /** `aria-describedby`: a list separated by commas, or an array. */
  @Input({ alias: 'aria-describedby' })
  set ariaDescribedBy(value: string | readonly string[] | undefined) {
    setInput(this, 'ariaDescribedBy', value);
  }
  get ariaDescribedBy(): InputReader<string | readonly string[] | undefined> {
    return VIEW.ariaDescribedBy;
  }
  /** Whether a field must be filled in before what it belongs to can be sent. */
  @Input({ transform: optionalBoolean })
  set accessibilityRequired(value: unknown) {
    setInput(this, 'accessibilityRequired', value);
  }
  get accessibilityRequired(): InputReader<boolean | undefined> {
    return VIEW.accessibilityRequired;
  }
  /** `aria-required`. */
  @Input({ alias: 'aria-required', transform: optionalBoolean })
  set ariaRequired(value: unknown) {
    setInput(this, 'ariaRequired', value);
  }
  get ariaRequired(): InputReader<boolean | undefined> {
    return VIEW.ariaRequired;
  }
  /** Whether a field's value is not one it accepts. */
  @Input({ transform: optionalBoolean })
  set accessibilityInvalid(value: unknown) {
    setInput(this, 'accessibilityInvalid', value);
  }
  get accessibilityInvalid(): InputReader<boolean | undefined> {
    return VIEW.accessibilityInvalid;
  }
  /** `aria-invalid`. */
  @Input({ alias: 'aria-invalid', transform: optionalBoolean })
  set ariaInvalid(value: unknown) {
    setInput(this, 'ariaInvalid', value);
  }
  get ariaInvalid(): InputReader<boolean | undefined> {
    return VIEW.ariaInvalid;
  }
  /** An item's place in its set, from 1, where not every item of the set is in the tree. */
  @Input({ transform: optionalNumber })
  set accessibilityPosInSet(value: unknown) {
    setInput(this, 'accessibilityPosInSet', value);
  }
  get accessibilityPosInSet(): InputReader<number | undefined> {
    return VIEW.accessibilityPosInSet;
  }
  /** `aria-posinset`. */
  @Input({ alias: 'aria-posinset', transform: optionalNumber })
  set ariaPosInSet(value: unknown) {
    setInput(this, 'ariaPosInSet', value);
  }
  get ariaPosInSet(): InputReader<number | undefined> {
    return VIEW.ariaPosInSet;
  }
  /** How many items the set has, with `accessibilityPosInSet`. */
  @Input({ transform: optionalNumber })
  set accessibilitySetSize(value: unknown) {
    setInput(this, 'accessibilitySetSize', value);
  }
  get accessibilitySetSize(): InputReader<number | undefined> {
    return VIEW.accessibilitySetSize;
  }
  /** `aria-setsize`. */
  @Input({ alias: 'aria-setsize', transform: optionalNumber })
  set ariaSetSize(value: unknown) {
    setInput(this, 'ariaSetSize', value);
  }
  get ariaSetSize(): InputReader<number | undefined> {
    return VIEW.ariaSetSize;
  }
  /** How many rows a grid or table has, where not every row is in the tree. */
  @Input({ transform: optionalNumber })
  set accessibilityRowCount(value: unknown) {
    setInput(this, 'accessibilityRowCount', value);
  }
  get accessibilityRowCount(): InputReader<number | undefined> {
    return VIEW.accessibilityRowCount;
  }
  /** `aria-rowcount`. */
  @Input({ alias: 'aria-rowcount', transform: optionalNumber })
  set ariaRowCount(value: unknown) {
    setInput(this, 'ariaRowCount', value);
  }
  get ariaRowCount(): InputReader<number | undefined> {
    return VIEW.ariaRowCount;
  }
  /** How many columns a grid or table has, where not every column is in the tree. */
  @Input({ transform: optionalNumber })
  set accessibilityColumnCount(value: unknown) {
    setInput(this, 'accessibilityColumnCount', value);
  }
  get accessibilityColumnCount(): InputReader<number | undefined> {
    return VIEW.accessibilityColumnCount;
  }
  /** `aria-colcount`. */
  @Input({ alias: 'aria-colcount', transform: optionalNumber })
  set ariaColumnCount(value: unknown) {
    setInput(this, 'ariaColumnCount', value);
  }
  get ariaColumnCount(): InputReader<number | undefined> {
    return VIEW.ariaColumnCount;
  }
  /** Custom actions a screen reader can invoke; each arrives as `(accessibilityAction)`. */
  @Input()
  set accessibilityActions(value: readonly AccessibilityAction[] | undefined) {
    setInput(this, 'accessibilityActions', value);
  }
  get accessibilityActions(): InputReader<readonly AccessibilityAction[] | undefined> {
    return VIEW.accessibilityActions;
  }
  /**
   * Android: announce changes to this view's content without focus moving to it. iOS has no live
   * regions, as in React Native: call `announce()` on `Accessibility` from `@ng-native/device`.
   */
  @Input()
  set accessibilityLiveRegion(value: AccessibilityLiveRegion | undefined) {
    setInput(this, 'accessibilityLiveRegion', value);
  }
  get accessibilityLiveRegion(): InputReader<AccessibilityLiveRegion | undefined> {
    return VIEW.accessibilityLiveRegion;
  }
  /** `aria-live`. Android only: see `accessibilityLiveRegion`. */
  @Input({ alias: 'aria-live' })
  set ariaLive(value: AccessibilityLiveRegion | undefined) {
    setInput(this, 'ariaLive', value);
  }
  get ariaLive(): InputReader<AccessibilityLiveRegion | undefined> {
    return VIEW.ariaLive;
  }
  /** iOS: hide this view and its children from assistive technologies. */
  @Input({ transform: optionalBoolean })
  set accessibilityElementsHidden(value: unknown) {
    setInput(this, 'accessibilityElementsHidden', value);
  }
  get accessibilityElementsHidden(): InputReader<boolean | undefined> {
    return VIEW.accessibilityElementsHidden;
  }
  /** `aria-hidden`: `accessibilityElementsHidden` on iOS, `no-hide-descendants` on Android. */
  @Input({ alias: 'aria-hidden', transform: optionalBoolean })
  set ariaHidden(value: unknown) {
    setInput(this, 'ariaHidden', value);
  }
  get ariaHidden(): InputReader<boolean | undefined> {
    return VIEW.ariaHidden;
  }
  /** Android: whether this view is exposed to accessibility, and whether its children are. */
  @Input()
  set importantForAccessibility(value: ImportantForAccessibility | undefined) {
    setInput(this, 'importantForAccessibility', value);
  }
  get importantForAccessibility(): InputReader<ImportantForAccessibility | undefined> {
    return VIEW.importantForAccessibility;
  }
  /** iOS: VoiceOver ignores every sibling while this view is shown, as a modal expects. */
  @Input({ transform: optionalBoolean })
  set accessibilityViewIsModal(value: unknown) {
    setInput(this, 'accessibilityViewIsModal', value);
  }
  get accessibilityViewIsModal(): InputReader<boolean | undefined> {
    return VIEW.accessibilityViewIsModal;
  }
  /** `aria-modal`. */
  @Input({ alias: 'aria-modal', transform: optionalBoolean })
  set ariaModal(value: unknown) {
    setInput(this, 'ariaModal', value);
  }
  get ariaModal(): InputReader<boolean | undefined> {
    return VIEW.ariaModal;
  }
  /** iOS: keep the view's colours when the Invert Colors setting is on; images want this. */
  @Input({ transform: optionalBoolean })
  set accessibilityIgnoresInvertColors(value: unknown) {
    setInput(this, 'accessibilityIgnoresInvertColors', value);
  }
  get accessibilityIgnoresInvertColors(): InputReader<boolean | undefined> {
    return VIEW.accessibilityIgnoresInvertColors;
  }
  /** iOS: the language VoiceOver reads the label in, as a BCP 47 tag. */
  @Input()
  set accessibilityLanguage(value: string | undefined) {
    setInput(this, 'accessibilityLanguage', value);
  }
  get accessibilityLanguage(): InputReader<string | undefined> {
    return VIEW.accessibilityLanguage;
  }
  /** iOS: the title shown by the Large Content Viewer on a long press with large text on. */
  @Input()
  set accessibilityLargeContentTitle(value: string | undefined) {
    setInput(this, 'accessibilityLargeContentTitle', value);
  }
  get accessibilityLargeContentTitle(): InputReader<string | undefined> {
    return VIEW.accessibilityLargeContentTitle;
  }
  /** iOS: opt this view into the Large Content Viewer. */
  @Input({ transform: optionalBoolean })
  set accessibilityShowsLargeContentViewer(value: unknown) {
    setInput(this, 'accessibilityShowsLargeContentViewer', value);
  }
  get accessibilityShowsLargeContentViewer(): InputReader<boolean | undefined> {
    return VIEW.accessibilityShowsLargeContentViewer;
  }
  /** iOS: tell VoiceOver the view responds to a tap even without a role that implies it. */
  @Input({ transform: optionalBoolean })
  set accessibilityRespondsToUserInteraction(value: unknown) {
    setInput(this, 'accessibilityRespondsToUserInteraction', value);
  }
  get accessibilityRespondsToUserInteraction(): InputReader<boolean | undefined> {
    return VIEW.accessibilityRespondsToUserInteraction;
  }

  // --- identity and hit testing ----------------------------------------------------------

  /** A handle native code can find the view by; also what `:id` selectors match. */
  @Input()
  set nativeID(value: string | undefined) {
    setInput(this, 'nativeID', value);
  }
  get nativeID(): InputReader<string | undefined> {
    return VIEW.nativeID;
  }
  /** `id`: the web spelling of `nativeID`. */
  @Input()
  set id(value: string | undefined) {
    setInput(this, 'id', value);
  }
  get id(): InputReader<string | undefined> {
    return VIEW.id;
  }
  /** A handle for end-to-end test tooling. */
  @Input()
  set testID(value: string | undefined) {
    setInput(this, 'testID', value);
  }
  get testID(): InputReader<string | undefined> {
    return VIEW.testID;
  }
  /** Extend the touchable area beyond the view's bounds, without moving anything visible. */
  @Input()
  set hitSlop(value: Insets | number | undefined) {
    setInput(this, 'hitSlop', value);
  }
  get hitSlop(): InputReader<Insets | number | undefined> {
    return VIEW.hitSlop;
  }
  /** Whether this view, its children, or neither can be the target of a touch. */
  @Input()
  set pointerEvents(value: PointerEvents | undefined) {
    setInput(this, 'pointerEvents', value);
  }
  get pointerEvents(): InputReader<PointerEvents | undefined> {
    return VIEW.pointerEvents;
  }
  /** Set to false to keep a layout-only view alive; Fabric otherwise removes it from the tree. */
  @Input({ transform: optionalBoolean })
  set collapsable(value: unknown) {
    setInput(this, 'collapsable', value);
  }
  get collapsable(): InputReader<boolean | undefined> {
    return VIEW.collapsable;
  }
  /** Set to false to keep this view's layout-only children from being flattened. */
  @Input({ transform: optionalBoolean })
  set collapsableChildren(value: unknown) {
    setInput(this, 'collapsableChildren', value);
  }
  get collapsableChildren(): InputReader<boolean | undefined> {
    return VIEW.collapsableChildren;
  }
  /** Detach children that are outside the visible bounds. A scroll view optimisation. */
  @Input({ transform: optionalBoolean })
  set removeClippedSubviews(value: unknown) {
    setInput(this, 'removeClippedSubviews', value);
  }
  get removeClippedSubviews(): InputReader<boolean | undefined> {
    return VIEW.removeClippedSubviews;
  }
  /** Composite the view offscreen so a translucent view with children blends correctly. */
  @Input({ transform: optionalBoolean })
  set needsOffscreenAlphaCompositing(value: unknown) {
    setInput(this, 'needsOffscreenAlphaCompositing', value);
  }
  get needsOffscreenAlphaCompositing(): InputReader<boolean | undefined> {
    return VIEW.needsOffscreenAlphaCompositing;
  }
  /** Android: whether the view takes keyboard or TV focus. RN's `tabIndex` is this. */
  @Input({ transform: optionalBoolean })
  set focusable(value: unknown) {
    setInput(this, 'focusable', value);
  }
  get focusable(): InputReader<boolean | undefined> {
    return VIEW.focusable;
  }
  /**
   * macOS and Linux: the words shown beside the pointer when it rests on the view, as an icon
   * button's name is. The web host sets `title`; iOS and Android have no tooltip and ignore it.
   */
  @Input()
  set tooltip(value: string | undefined) {
    setInput(this, 'tooltip', value);
  }
  get tooltip(): InputReader<string | undefined> {
    return VIEW.tooltip;
  }
  /** iOS: render the view to a bitmap once and reuse it; for a static view that animates. */
  @Input({ transform: optionalBoolean })
  set shouldRasterizeIOS(value: unknown) {
    setInput(this, 'shouldRasterizeIOS', value);
  }
  get shouldRasterizeIOS(): InputReader<boolean | undefined> {
    return VIEW.shouldRasterizeIOS;
  }
  /** Android: cache the view in a hardware texture; the same trade as `shouldRasterizeIOS`. */
  @Input({ transform: optionalBoolean })
  set renderToHardwareTextureAndroid(value: unknown) {
    setInput(this, 'renderToHardwareTextureAndroid', value);
  }
  get renderToHardwareTextureAndroid(): InputReader<boolean | undefined> {
    return VIEW.renderToHardwareTextureAndroid;
  }
  /** Android: a ripple or theme drawable painted behind the view's content. */
  @Input()
  set nativeBackgroundAndroid(value: AndroidDrawable | undefined) {
    setInput(this, 'nativeBackgroundAndroid', value);
  }
  get nativeBackgroundAndroid(): InputReader<AndroidDrawable | undefined> {
    return VIEW.nativeBackgroundAndroid;
  }
  /** Android: a ripple or theme drawable painted over the view's content. */
  @Input()
  set nativeForegroundAndroid(value: AndroidDrawable | undefined) {
    setInput(this, 'nativeForegroundAndroid', value);
  }
  get nativeForegroundAndroid(): InputReader<AndroidDrawable | undefined> {
    return VIEW.nativeForegroundAndroid;
  }

  // --- merged views of the aliases ------------------------------------------------------

  /**
   * What React Native's own JavaScript wrapper would have defaulted, per component.
   *
   * Driving the native views directly skips those wrappers, and what is lost is invisible: the
   * app looks identical and is unusable with a screen reader, because nothing on it is an
   * accessibility element. Each hook is overridden by the component whose wrapper sets it, and
   * cites the file it came from.
   */

  /** True for anything that behaves like a control. `Pressable.js`: `accessible !== false`. */
  protected accessibleByDefault(): boolean {
    return false;
  }

  /** Whether the platform's focus order should include this. `Pressable.js` again. */
  protected focusableByDefault(): boolean {
    return false;
  }

  /**
   * A role the component itself implies. `Switch.js`: `accessibilityRole ?? 'switch'`. Below an
   * explicit role and a contributed one, which is what a wrapper passing `accessibilityRole` is.
   */
  protected roleByDefault(): AccessibilityRole | undefined {
    return undefined;
  }

  /**
   * The component's own `disabled`, for the state a screen reader announces: undefined when not
   * passed.
   *
   * It wins over `aria-disabled` and `accessibilityState.disabled`, as it does in `Pressable.js`,
   * `TouchableOpacity.js`, `Switch.js` and `Text.js`. True is always merged; false only overrides
   * something else that says disabled, so a control that is not disabled says nothing rather than
   * saying so on every node.
   */
  protected disabledForAccessibility(): boolean | undefined {
    return undefined;
  }

  /**
   * The component's own `checked`, for a control whose checked state is not an accessibility
   * input at all - `Switch`'s `checked` is a `model()`, not one of this class's inputs, so it
   * cannot reach `ngOnChanges` here any more than `disabled` can.
   *
   * It wins over `aria-checked` and `accessibilityState.checked`, as `disabledForAccessibility`
   * does over theirs: what a screen reader announces is the position the control shows.
   */
  protected checkedForAccessibility(): boolean | 'mixed' | undefined {
    return undefined;
  }

  /**
   * Write what the inputs say onto the node.
   *
   * This is what thirty host bindings used to do, and it is here rather than there for a reason
   * that was measured: a host binding costs every element that carries it, on every pass, whether
   * or not the app ever set the prop, and mounting four hundred rows spent a third of its time on
   * the accessibility surface alone. Angular calls this once with everything that changed instead.
   *
   * The inputs are lean inputs (`lean-input.ts`) rather than signal inputs, which is the same
   * measurement taken further: a signal input builds its node, getter and context for every
   * element whether or not anything binds it, and with sixty-three here a list row of a view and
   * two texts allocated 236 of them, most of its memory and a third of its creation time. A lean
   * input costs an element nothing until it binds one, and Angular still calls this once with what
   * changed. `lean-inputs.test.ts` keeps both halves of that honest.
   */
  ngOnChanges(_changes?: SimpleChanges): void {
    this.writeAccessibility();
    this.writeIdentity();
  }

  private writeAccessibility(): void {
    const write = this.writer();
    write(
      'accessible',
      this.accessibleByDefault() ? (this.accessible() ?? true) : this.accessible(),
    );
    write(
      'accessibilityLabel',
      this.accessibilityLabel() ?? this.ariaLabel() ?? this.labelByDefault(),
    );
    write('accessibilityLabelledBy', this.accessibilityLabelledBy() ?? this.ariaLabelledBy());
    write('accessibilityHint', this.accessibilityHint());
    const role = this.role();
    const aria = role !== undefined && ARIA_ONLY_ROLES.has(role);
    write('role', aria ? role : undefined);
    // An ARIA role is the element's role whatever the component implies, as any explicit one is.
    write(
      'accessibilityRole',
      this.accessibilityRole() ?? (aria ? undefined : (role ?? this.impliedRole())),
    );
    write('accessibilityState', this.mergedAccessibilityState());
    write('accessibilityValue', this.mergedAccessibilityValue());
    write('accessibilityActions', this.accessibilityActions());
    this.writeDesktopAccessibility(write);
    this.writeVisibility();
    this.publishAriaState(write);
  }

  /**
   * The inputs the desktop host reads, each from its native spelling, or else the web one: a
   * heading's level, what describes the view, a field's required and invalid states, an item's
   * place in its set, and a grid's counts.
   */
  private writeDesktopAccessibility(write: (key: string, value: unknown) => void): void {
    const describedBy = this.accessibilityDescribedBy() ?? this.ariaDescribedBy();
    write('accessibilityLevel', this.accessibilityLevel() ?? this.ariaLevel());
    write(
      'accessibilityDescribedBy',
      typeof describedBy === 'string' ? describedBy.split(/\s*,\s*/) : describedBy,
    );
    write('accessibilityRequired', this.accessibilityRequired() ?? this.ariaRequired());
    write('accessibilityInvalid', this.accessibilityInvalid() ?? this.ariaInvalid());
    write('accessibilityPosInSet', this.accessibilityPosInSet() ?? this.ariaPosInSet());
    write('accessibilitySetSize', this.accessibilitySetSize() ?? this.ariaSetSize());
    write('accessibilityRowCount', this.accessibilityRowCount() ?? this.ariaRowCount());
    write('accessibilityColumnCount', this.accessibilityColumnCount() ?? this.ariaColumnCount());
  }

  /**
   * The aria states Tailwind has variants for, put back on the node as the attributes they came
   * in as. The inputs consume them, so `[aria-disabled="true"]` and every `aria-*:` utility had
   * nothing to match. Hyphenated, so the engine keeps them for selectors and never sends them.
   */
  private publishAriaState(write: (key: string, value: unknown) => void): void {
    const attribute = (value: unknown) => (value === undefined ? undefined : String(value));
    write('aria-busy', attribute(this.ariaBusy()));
    write('aria-checked', attribute(this.ariaChecked()));
    write('aria-disabled', attribute(this.ariaDisabled()));
    write('aria-expanded', attribute(this.ariaExpanded()));
    write('aria-hidden', attribute(this.ariaHidden()));
    write('aria-selected', attribute(this.ariaSelected()));
  }

  /** The half of accessibility that is about what assistive technology may see, and in which language. */
  private writeVisibility(): void {
    const write = (key: string, value: unknown) => this.engine.setProp(this.node, key, value);
    write('accessibilityLiveRegion', this.accessibilityLiveRegion() ?? this.ariaLive());
    write('accessibilityElementsHidden', this.accessibilityElementsHidden() ?? this.ariaHidden());
    write(
      'importantForAccessibility',
      this.importantForAccessibility() ?? (this.ariaHidden() ? 'no-hide-descendants' : undefined),
    );
    write('accessibilityViewIsModal', this.accessibilityViewIsModal() ?? this.ariaModal());
    write('accessibilityIgnoresInvertColors', this.accessibilityIgnoresInvertColors());
    write('accessibilityLanguage', this.accessibilityLanguage());
    write('accessibilityLargeContentTitle', this.accessibilityLargeContentTitle());
    write('accessibilityShowsLargeContentViewer', this.accessibilityShowsLargeContentViewer());
    write('accessibilityRespondsToUserInteraction', this.accessibilityRespondsToUserInteraction());
  }

  /**
   * Writes a prop, and says nothing when it has nothing to say.
   *
   * The `undefined` guard is the whole of it. These two methods rewrite roughly forty props from
   * this class's own inputs on every `ngOnChanges`, so without the guard, anything that reached
   * the node by another route would be overwritten the first time any input changed. Two routes
   * reach the node without going through an input of this class:
   *
   * - A host binding on a component that composes this class in, such as `[accessible]` or
   *   `[accessibilityLabel]` set from the composing component's own `host` object.
   * - An element property binding beside a `hostDirectives` entry. A component whose
   *   `hostDirectives` entry lists one input (say `disabled`) but not another (say `nativeID`)
   *   leaves `[nativeID]` to be applied as a plain property; a bound `[disabled]` beside it would
   *   then clobber the id on the next change unless the identity inputs are also listed through
   *   explicitly.
   *
   * An input that goes back to `undefined` clears the prop only when this is what set it, so a
   * binding such as `[pointerEvents]="busy() ? 'none' : undefined"` still switches off, and a
   * prop that arrived by one of those other routes is still never touched. Clearing a *class*
   * clears the style it brought, because that goes through the cascade rather than through here.
   */
  private writer(): (key: string, value: unknown) => void {
    return (key, value) => {
      if (value === undefined) {
        // Cleared only if this wrote it: `[pointerEvents]="busy() ? 'none' : undefined"` has to
        // give the view its touches back, and a prop another route set is still left alone.
        if (this.written?.delete(key)) this.engine.setProp(this.node, key, null);
        return;
      }
      (this.written ??= new Set()).add(key);
      this.engine.setProp(this.node, key, value);
    };
  }

  /** The props `writer` has set from an input, so it can clear one when its input is unset. */
  private written: Set<string> | null = null;

  private writeIdentity(): void {
    const write = this.writer();
    write('nativeID', this.nativeID() ?? this.id());
    write('testID', this.testID());
    write('hitSlop', this.hitSlop());
    write('pointerEvents', this.pointerEvents());
    write('collapsable', this.collapsable());
    write('collapsableChildren', this.collapsableChildren());
    write('removeClippedSubviews', this.removeClippedSubviews());
    write('needsOffscreenAlphaCompositing', this.needsOffscreenAlphaCompositing());
    const focusable = this.focusableByDefault() ? (this.focusable() ?? true) : this.focusable();
    write('focusable', focusable);
    write('tooltip', this.tooltip());
    this.reportKeyboardFocus(focusable === true);
    write('shouldRasterizeIOS', this.shouldRasterizeIOS());
    write('renderToHardwareTextureAndroid', this.renderToHardwareTextureAndroid());
    write('nativeBackgroundAndroid', this.nativeBackgroundAndroid());
    write('nativeForegroundAndroid', this.nativeForegroundAndroid());
  }

  /**
   * The defaults a React Native wrapper would have applied, written once when the element is
   * created. `ngOnChanges` writes them again whenever an input changes, so an app that later
   * clears a prop falls back to the default rather than to nothing.
   */
  /**
   * The defaults a React Native wrapper would have applied, for an element nothing was bound on.
   *
   * In `ngOnInit` rather than the constructor because a hook like `accessibleByDefault` is
   * answered from the subclass's own inputs - `Text` asks whether it is pressable - and those
   * fields do not exist yet while the base constructor runs. Each is guarded on its input being
   * unset, because `ngOnChanges` has already run by now and its answer, which merges the default
   * in, is the better one.
   */
  ngOnInit(): void {
    this.initialised = true;
    // A directive with nothing bound to it never sees `ngOnChanges`, so an element that carries a
    // primitive and no bindings would never have its role or state written at all. Cheap to ask,
    // and the answer is no for every element in an app that uses none.
    if (this.contributions.length > 0) this.writeAccessibility();
    if (this.accessible() === undefined && this.accessibleByDefault()) {
      this.engine.setProp(this.node, 'accessible', true);
    }
    if (this.focusable() === undefined && this.focusableByDefault()) {
      this.engine.setProp(this.node, 'focusable', true);
      this.reportKeyboardFocus(true);
    }
    if (this.accessibilityRole() === undefined && this.role() === undefined) {
      const role = this.impliedRole();
      if (role) this.engine.setProp(this.node, 'accessibilityRole', role);
    }
    if (this.accessibilityLabel() === undefined && this.ariaLabel() === undefined) {
      const label = this.labelByDefault();
      if (label !== undefined) this.engine.setProp(this.node, 'accessibilityLabel', label);
    }
  }

  /** The role when none is set: one a directive contributes, or else the component's own. */
  private impliedRole(): AccessibilityRole | undefined {
    return this.contributedRole() ?? this.roleByDefault();
  }

  /** The first role any directive on this node claims. Two claiming different ones is a bug. */
  private contributedRole(): AccessibilityRole | undefined {
    for (const contribution of this.contributions) {
      if (contribution.role) return contribution.role;
    }
    return undefined;
  }

  /** A label the component itself can supply, as `Image` does from `alt`. */
  protected labelByDefault(): string | undefined {
    return undefined;
  }

  /**
   * The merged state, for a component whose own inputs feed it - `disabled` on a pressable or a
   * switch, which is a signal of theirs and so cannot reach `ngOnChanges` here.
   *
   * Those components bind this from their host. It returns the *same object* when nothing has
   * changed, which is what keeps a host binding from marking the node dirty on every pass.
   */
  protected accessibilityStateProp(): AccessibilityState | undefined {
    return this.mergedAccessibilityState();
  }

  private lastAccessibilityState: AccessibilityState | undefined;

  /** Whether anything could put state on this node. For nearly every node on screen, no. */
  private hasState(): boolean {
    return (
      this.accessibilityState() !== undefined ||
      this.ariaBusy() !== undefined ||
      this.ariaChecked() !== undefined ||
      this.ariaDisabled() !== undefined ||
      this.ariaExpanded() !== undefined ||
      this.ariaSelected() !== undefined ||
      !!this.disabledForAccessibility() ||
      this.checkedForAccessibility() !== undefined ||
      this.contributions.length > 0
    );
  }

  private mergedAccessibilityState(): AccessibilityState | undefined {
    // Answered without allocating in the common case: this runs from a host binding on every
    // control, on every pass, and most of them have no state to announce.
    if (!this.hasState()) return (this.lastAccessibilityState = undefined);
    const explicit = this.accessibilityState();
    const merged: Record<string, unknown> = { ...explicit };
    const set = (key: keyof AccessibilityState, value: unknown) => {
      if (value !== undefined) merged[key] = value;
    };
    set('busy', this.ariaBusy());
    set('checked', this.ariaChecked());
    set('checked', this.checkedForAccessibility());
    set('disabled', this.ariaDisabled());
    set('disabled', this.disabledOver(merged['disabled']));
    set('expanded', this.ariaExpanded());
    set('selected', this.ariaSelected());
    for (const contribution of this.contributions) {
      const state = contribution.accessibilityState?.();
      for (const key of Object.keys(state ?? {})) {
        set(key as keyof AccessibilityState, (state as Record<string, unknown>)[key]);
      }
    }
    const state = Object.keys(merged).length ? (merged as AccessibilityState) : explicit;
    const last = this.lastAccessibilityState;
    if (last && state && sameState(last, state)) return last;
    return (this.lastAccessibilityState = state);
  }

  /** `disabled` over what else said: true always, false only when something said otherwise. */
  private disabledOver(other: unknown): boolean | undefined {
    const own = this.disabledForAccessibility();
    return own || (own === false && other !== undefined) ? own : undefined;
  }

  private mergedAccessibilityValue(): AccessibilityValue | undefined {
    const explicit = this.accessibilityValue();
    const merged: Record<string, unknown> = { ...explicit };
    const set = (key: keyof AccessibilityValue, value: unknown) => {
      if (value !== undefined) merged[key] = value;
    };
    set('min', this.ariaValueMin());
    set('max', this.ariaValueMax());
    set('now', this.ariaValueNow());
    set('text', this.ariaValueText());
    return Object.keys(merged).length ? (merged as AccessibilityValue) : explicit;
  }
}

/**
 * `ViewBase` on its own, for a component whose host is a plain view.
 *
 * No selector: this is only ever a `hostDirectives` entry, and it is the counterpart to
 * `PressBehavior` for the parts of a control that do not take a touch. A radio group is the case
 * that asked for it - it announces itself as a group and holds a value, but pressing it means
 * nothing, and without a `ViewBase` on the node there is nothing to write that role.
 */
@Directive({})
export class ViewBehavior extends ViewBase {}
