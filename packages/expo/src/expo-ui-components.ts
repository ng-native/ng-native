/**
 * Typed components for the `@expo/ui` views an app reaches for most, named and shaped as SwiftUI's.
 *
 * `EXPO_UI_VIEWS` makes every view reachable by name, and a name is all the renderer needs. What a
 * name cannot give is a type: under strict templates an unknown element is an error, and so is
 * each prop on it. These are the same elements, claimed by a component whose inputs carry the
 * props' types and whose host bindings pass each one straight to the node, so nothing changes at
 * runtime. An unset input stays `undefined` and never reaches native.
 *
 * Events are declared as outputs so that `$event` is typed. SwiftUI's events are never emitted:
 * Angular binds a template's `(dateChange)` to the output *and* to the element, and it is the
 * element's own event that arrives, once. Emitting from a host listener as well would deliver it
 * twice; a host listener of the same name as the output listens to the output itself and recurses.
 * So subscribe in a template, not to the output in code.
 *
 * Where Compose names a prop or an event differently, a component sends Android its own names and
 * emits the output from a host listener for Compose's event, which SwiftUI never sends. Only a few
 * do: the toggle, slider, button, progress, stacks and slot, and the date picker.
 *
 * Only the views and props an app has needed are here; the rest stay names, as before. Add a view
 * when a template wants it typed, from `@expo/ui`'s own props for it.
 *
 * Still register the names with `registerExpoUiViews`: the component types the element, the
 * registration is what makes it commit as the SwiftUI or Compose view.
 */
import {
  type AfterViewInit,
  Component,
  DestroyRef,
  forwardRef,
  ElementRef,
  InjectionToken,
  Injector,
  type ModelSignal,
  type OutputEmitterRef,
  type Signal,
  type TemplateRef,
  ViewContainerRef,
  afterNextRender,
  booleanAttribute,
  computed,
  contentChildren,
  effect,
  inject,
  input,
  linkedSignal,
  model,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import type { NativeState } from './native-state.ts';
import {
  Engine,
  type EngineNode,
  HostEngine,
  type HostNode,
  type NativeSyntheticEvent,
  keepNativeView,
  isApplePlatform,
  nativePlatform,
} from '@ng-native/fabric';
import { optional } from './native.ts';
import { clickReporter, reportClicksOn } from './ui-click-reports.ts';
import { booleanOr, optionalBoolean, optionalNumber } from './transforms.ts';
import { UiBottomSheetContent } from './ui-bottom-sheet-content.ts';
import { type UiBottomSheetPresentedEvent, UiBottomSheetView } from './ui-bottom-sheet-view.ts';

/** One SwiftUI modifier, as `@expo/ui`'s modifier functions build them: `{ $type: 'frame', ... }`. */
export interface UiModifier {
  readonly $type: string;
  readonly [key: string]: unknown;
}

/**
 * Says the component's host is the `@expo/ui` view its selector is registered as. A component of
 * an app's own with a `ui-` selector does not, and its host is a plain view.
 */
function nativeView(): true {
  keepNativeView(inject(ElementRef).nativeElement);
  return true;
}

/**
 * The bridge from Yoga's layout to SwiftUI's; every other `ui-*` view goes inside one.
 * `matchContents` sizes the host to the SwiftUI content rather than the other way round, on both
 * axes or on the ones named. Native reads a flag per axis, which is what this splits it into, as
 * `@expo/ui`'s own `Host` does: without them the host has no size of its own, and the control
 * drawn in it spills outside it, where it can be seen but not touched or read by VoiceOver.
 */
@Component({
  selector: 'ui-host',
  template: '<ng-content />',
  host: {
    '[matchContentsVertical]': 'matchVertical()',
    '[matchContentsHorizontal]': 'matchHorizontal()',
    '[ignoreSafeArea]': 'android ? undefined : ignoreSafeArea()',
    '[useViewportSizeMeasurement]': 'useViewportSizeMeasurement()',
  },
})
export class UiHost {
  protected readonly nativeView = nativeView();
  protected readonly android = nativePlatform() === 'android';
  readonly matchContents = input<
    boolean | { readonly vertical?: boolean; readonly horizontal?: boolean }
  >();
  protected readonly matchVertical = computed(() => {
    const match = this.matchContents();
    return typeof match === 'object' ? match.vertical : match;
  });
  protected readonly matchHorizontal = computed(() => {
    const match = this.matchContents();
    return typeof match === 'object' ? match.horizontal : match;
  });
  /** The safe area SwiftUI's host ignores, iOS only: Compose's host has no such prop. */
  readonly ignoreSafeArea = input<'all' | 'keyboard' | 'container'>();
  readonly useViewportSizeMeasurement = input<boolean>(undefined, { transform: optionalBoolean });
}

/**
 * Present in the view of a `ui-picker` or a `ui-menu`, whose segmented buttons and menu items on
 * Android are drawn for it: it reports the press, as it does on iOS, and they report nothing of
 * their own.
 */
const REPORTED_FOR_ITEMS = new InjectionToken<true>('REPORTED_FOR_ITEMS');

/** What a `ui-menu` draws as its items: a `ui-button`, `ui-divider` or `ui-section` written in it. */
type UiMenuEntry = UiButton | UiDivider | UiSection;
const MENU_ENTRY = new InjectionToken<UiMenuEntry>('MENU_ENTRY');

/** One row of the dropdown menu a `ui-menu` is on Android. */
type UiMenuRow =
  | { readonly kind: 'item'; readonly button: UiButton; readonly enabled: boolean }
  | { readonly kind: 'heading'; readonly title: string }
  | { readonly kind: 'divider' };

/** Whether a button's SwiftUI modifiers disable it, as `@expo/ui`'s `disabled()` writes. */
const disabledBy = (modifiers: readonly UiModifier[] | undefined): boolean =>
  modifiers?.some((m) => m.$type === 'disabled' && m['disabled'] !== false) ?? false;

/**
 * A menu's entries as the rows of a Material dropdown menu, which has no sections: a divider
 * between a section and what is beside it, as SwiftUI draws one, and the section's `title` as a
 * row that cannot be pressed.
 */
function menuRows(entries: readonly UiMenuEntry[]): UiMenuRow[] {
  const rows: UiMenuRow[] = [];
  const divide = () => {
    if (rows.length > 0 && rows[rows.length - 1]!.kind !== 'divider')
      rows.push({ kind: 'divider' });
  };
  let afterSection = false;
  for (const entry of entries) {
    if (entry instanceof UiSection) {
      divide();
      const title = entry.title();
      if (title) rows.push({ kind: 'heading', title });
      rows.push(...menuRows(entry.entries()));
      afterSection = true;
      continue;
    }
    if (afterSection) divide();
    afterSection = false;
    if (entry instanceof UiDivider) divide();
    else rows.push({ kind: 'item', button: entry, enabled: !disabledBy(entry.modifiers()) });
  }
  // A divider separates; with nothing after it, it would only underline the menu.
  if (rows[rows.length - 1]?.kind === 'divider') rows.pop();
  return rows;
}

/**
 * A SwiftUI `Menu`, or on Android a Material dropdown menu under a button. Its trigger is the
 * `label` or a `<ui-slot name="label">`; its items are the `ui-button`s, `ui-divider`s and
 * `ui-section`s written in it.
 *
 * Compose has no `Menu`, so on Android the trigger is a Compose button that opens a dropdown menu,
 * with an item for each button, a divider for each divider, and each section between dividers
 * under its `title`. A label slot is drawn inside that button, so give it content Compose has.
 * `systemImage` and a button's `systemImage` and `role` are SwiftUI's alone, and a nested menu or
 * any other view among the items is not drawn there.
 */
@Component({
  selector: 'ui-menu',
  imports: [
    forwardRef(() => UiButton),
    forwardRef(() => UiDivider),
    forwardRef(() => UiDropdownMenuItem),
    forwardRef(() => UiSlot),
    forwardRef(() => UiText),
  ],
  // Content written to more than one `<ng-content>` is only ever in the last, so the label slot is
  // written to one template and stamped into the trigger on Android, beside the items on iOS.
  template: `<ng-template #labelSlot><ng-content select="ui-slot[name=label]" /></ng-template>
    @if (android) {
      <ui-button [label]="label()" [modifiers]="triggerModifiers()" (buttonPress)="open.set(true)">
        <ng-container #labelOutlet />
      </ui-button>
      <ui-slot name="items">
        @for (row of rows(); track $index) {
          @if (row.kind === 'item') {
            <ui-dropdown-menu-item
              [enabled]="row.enabled"
              (itemPressed)="choose(row.button, $event)"
            >
              <ui-slot name="text"><ui-text [text]="row.button.label()" /></ui-slot>
            </ui-dropdown-menu-item>
          } @else if (row.kind === 'heading') {
            <ui-dropdown-menu-item [enabled]="false">
              <ui-slot name="text"><ui-text [text]="row.title" /></ui-slot>
            </ui-dropdown-menu-item>
          } @else {
            <ui-divider />
          }
        }
      </ui-slot>
    } @else {
      <ng-container #labelOutlet />
      <ng-content />
    }`,
  host: {
    '[label]': 'android ? undefined : label()',
    '[systemImage]': 'android ? undefined : systemImage()',
    '[modifiers]': 'android ? modifiers() : resolvedModifiers()',
    '[expanded]': 'android ? open() : undefined',
    '(dismissRequest)': 'open.set(false)',
  },
  viewProviders: [{ provide: REPORTED_FOR_ITEMS, useValue: true }],
})
export class UiMenu implements AfterViewInit {
  protected readonly nativeView = nativeView();
  protected readonly android = nativePlatform() === 'android';
  readonly label = input<string>();
  /** An SF Symbol name. */
  readonly systemImage = input<string>();
  /**
   * What VoiceOver reads for the menu's trigger: SwiftUI's `accessibilityLabel` modifier. On
   * Android it is the trigger button's content description, which TalkBack reads before the label.
   */
  readonly accessibilityLabel = input<string>();
  readonly modifiers = input<readonly UiModifier[]>();

  private readonly entries = contentChildren(MENU_ENTRY);
  private readonly labelSlot = viewChild.required<TemplateRef<unknown>>('labelSlot');
  private readonly labelOutlet = viewChild.required('labelOutlet', { read: ViewContainerRef });
  /** Whether the dropdown menu is open, on Android. */
  protected readonly open = signal(false);
  protected readonly rows = computed(() => (this.android ? menuRows(this.entries()) : []));

  protected readonly resolvedModifiers = computed(() =>
    withModifiers(this.modifiers(), spokenLabel(this.accessibilityLabel())),
  );
  protected readonly triggerModifiers = computed(() => {
    const label = this.accessibilityLabel();
    return label ? [{ $type: 'semantics', contentDescription: label }] : undefined;
  });

  ngAfterViewInit(): void {
    this.labelOutlet().createEmbeddedView(this.labelSlot());
  }

  /**
   * An item was pressed: the button it is drawn for presses, and the menu closes. The event is
   * Compose's own, which a template types as a DOM `Event`, and is what the button's output carries.
   */
  protected choose(button: UiButton, event: Event): void {
    this.open.set(false);
    button.buttonPress.emit(event as unknown as NativeSyntheticEvent<Record<string, never>>);
    const target = (event as unknown as NativeSyntheticEvent).target;
    MENU_PRESSES.get(button)?.((target ?? undefined) as HostNode | undefined);
  }
}

/**
 * Views of the app's own inside SwiftUI or Compose content: the way back from a `ui-host`. What
 * it holds is laid out by the engine, as anywhere else, and takes presses as anywhere else, so a
 * row drawn with the app's own components can be a context menu's trigger or a sheet's body.
 *
 * It holds one element. `matchContents` sizes it to that element, both ways: the element needs a
 * width of its own, since nothing here stretches it. Without `matchContents` it fills what the
 * SwiftUI or Compose view around it offers, which inside a view sized to its content is a width
 * and no height.
 */
@Component({
  selector: 'ui-view-host',
  template: '<ng-content />',
  host: {
    // `@expo/ui` to 57.0.22 reads `matchContents`, and from 57.0.23 one prop for each axis.
    '[matchContents]': 'matchContents()',
    '[matchContentsHorizontal]': 'matchContents()',
    '[matchContentsVertical]': 'matchContents()',
    '[expoInternalSizeFromChildren]': 'matchContents()',
    '[layoutRoot]': 'layoutRoot()',
    // SwiftUI's view host takes no modifiers; Compose's does.
    '[modifiers]': 'android ? modifiers() : undefined',
  },
})
export class UiViewHost {
  protected readonly android = nativePlatform() === 'android';
  protected readonly nativeView = nativeView();
  readonly matchContents = input<boolean>(undefined, { transform: optionalBoolean });
  /**
   * For content presented in a window of its own, a sheet or a popover, where nothing above it
   * delivers its touches: it then takes them itself, and is measured from itself.
   */
  readonly layoutRoot = input<boolean>(undefined, { transform: optionalBoolean });
  /** Compose's modifiers for the view host, Android only: SwiftUI's view host takes none. */
  readonly modifiers = input<readonly UiModifier[]>();
}

/**
 * A SwiftUI `contextMenu`: the menu a long press on its trigger opens, with the trigger lifted
 * over the dimmed screen. iOS only.
 *
 * Its content is three slots: `<ui-slot name="trigger">` is what is always shown,
 * `<ui-slot name="items">` holds the `ui-button`s, `ui-divider`s and `ui-section`s of the menu, and
 * `<ui-slot name="preview">`, when there is one, is shown above the open menu in place of the
 * trigger. All three are SwiftUI content, as everything inside a `ui-host` is.
 */
@Component({
  selector: 'ui-context-menu',
  template: '<ng-content />',
  host: { '[modifiers]': 'modifiers()' },
})
export class UiContextMenu {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();
}

/**
 * A SwiftUI `Button`, as a menu item or on its own, or Compose's on Android, which draws `label` as
 * text inside it. `systemImage` and `role` are SwiftUI's alone. A `close` button with no label and
 * no content is the system's own close button, from iOS 26.
 */
@Component({
  selector: 'ui-button',
  imports: [forwardRef(() => UiText)],
  providers: [{ provide: MENU_ENTRY, useExisting: forwardRef(() => UiButton) }],
  template: `@if (android && label()) {
      <ui-text [text]="label()" />
    }
    <ng-content />`,
  host: {
    '(buttonPressed)': 'android && buttonPress.emit($event)',
    '[label]': 'android ? undefined : label()',
    '[systemImage]': 'android ? undefined : systemImage()',
    '[role]': 'android ? undefined : role()',
    '[modifiers]': 'modifiers()',
  },
})
export class UiButton {
  protected readonly nativeView = nativeView();
  protected readonly android = nativePlatform() === 'android';
  readonly label = input<string>();
  /** An SF Symbol name. */
  readonly systemImage = input<string>();
  readonly role = input<'default' | 'cancel' | 'destructive' | 'close'>();
  /**
   * In a home-screen widget's or a Live Activity's layout, what a tap on it hands the app: see
   * `@ng-native/expo/widget` and `@ng-native/expo/live-activity`. The layout's build reads it, so
   * an app's own button is not sent it: `@expo/ui`'s button there has no target.
   */
  readonly target = input<string>();
  readonly modifiers = input<readonly UiModifier[]>();
  readonly buttonPress = output<NativeSyntheticEvent<Record<string, never>>>();

  constructor() {
    const describe = () => ({ role: 'button', ...(this.label() && { text: this.label() }) });
    // A menu's trigger on Android: opening a menu is no click, as it is none on iOS.
    if (!inject(REPORTED_FOR_ITEMS, { optional: true })) {
      reportClicksOn(this.android ? 'topButtonPressed' : 'topButtonPress', undefined, describe);
    }
    if (this.android) MENU_PRESSES.set(this, clickReporter(describe));
  }
}

/**
 * Reports a click on a `ui-button`, for the item a `ui-menu` draws for it on Android: the button
 * itself is never drawn there, so no press of its own arrives. Given the item's node, the report
 * carries its tag and the component around it, as a press on the button would on iOS.
 */
const MENU_PRESSES = new WeakMap<UiButton, (drawn?: HostNode) => void>();

/** A SwiftUI `Divider`, or Compose's `HorizontalDivider`: a separator between groups of items. */
@Component({
  selector: 'ui-divider',
  template: '',
  host: { '[modifiers]': 'modifiers()' },
  providers: [{ provide: MENU_ENTRY, useExisting: forwardRef(() => UiDivider) }],
})
export class UiDivider {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();
}

/**
 * Content for a named slot of its parent view, such as a menu's `label`. `extraProps` is what
 * the slot tells its parent about itself: a `ui-swipe-actions` group's `edge` and
 * `allowsFullSwipe`.
 */
@Component({
  selector: 'ui-slot',
  template: '<ng-content />',
  host: {
    '[name]': 'android ? undefined : name()',
    '[slotName]': 'android ? name() : undefined',
    '[extraProps]': 'android ? undefined : extraProps()',
  },
})
export class UiSlot {
  protected readonly nativeView = nativeView();
  protected readonly android = nativePlatform() === 'android';
  readonly name = input.required<string>();
  /** What the slot tells its SwiftUI parent about itself, iOS only. */
  readonly extraProps = input<Readonly<Record<string, unknown>>>();
}

/**
 * A SwiftUI `List`: rows as SwiftUI lays them out, which is what lets a row take the system's own
 * swipe actions through `ui-swipe-actions`.
 */
@Component({
  selector: 'ui-list',
  template: '<ng-content />',
  host: { '[modifiers]': 'modifiers()' },
})
export class UiList {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();
}

/**
 * How far a finger goes sideways, and further than it goes down, before a row's swipe actions take
 * the touch. SwiftUI's own row button still taps at about 20 points and its actions come out by
 * about 30.
 */
const SWIPE_SLOP = 20;

/**
 * Take a sideways drag from what holds the touch inside the row, as SwiftUI does: its list moves
 * the row and never taps it. Native sends the app's views inside the row no cancel, since React
 * Native's touch handler runs beside the list's gestures rather than giving way to them, so the
 * row's own responder asks for the drag, and a `pressable` that gives it up does not press.
 */
function takeSidewaysDrag(): void {
  const node = inject(ElementRef).nativeElement as HostNode;
  const engine = node.engine ?? inject(HostEngine);
  let from: { x: number; y: number } | null = null;
  const stop = engine.setResponder(node, {
    onStartShouldSetResponderCapture: (event) => {
      from = { x: event.nativeEvent.pageX ?? 0, y: event.nativeEvent.pageY ?? 0 };
      return false;
    },
    onMoveShouldSetResponderCapture: (event) => {
      if (!from) return false;
      const across = Math.abs((event.nativeEvent.pageX ?? from.x) - from.x);
      const down = Math.abs((event.nativeEvent.pageY ?? from.y) - from.y);
      return across >= SWIPE_SLOP && across > down;
    },
  });
  inject(DestroyRef).onDestroy(stop);
}

/**
 * The system's swipe actions on a list row, iOS only. The first child is the row; the actions go
 * in `<ui-slot name="actions" [extraProps]="{ edge: 'trailing', allowsFullSwipe: true }">`, one
 * slot per edge, as `ui-button`s. A sideways drag on the row is the swipe's, so a `pressable` in a
 * `ui-view-host` in the row does not press for it.
 */
@Component({
  selector: 'ui-swipe-actions',
  template: '<ng-content />',
  host: { '[modifiers]': 'modifiers()' },
})
export class UiSwipeActions {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();

  constructor() {
    if (nativePlatform() !== 'android') takeSidewaysDrag();
  }
}

/** What `ui-slider` sends as the thumb moves: its new value. */
export type UiSliderChangeEvent = NativeSyntheticEvent<{ readonly value: number }>;

/**
 * A SwiftUI `Slider`, or Compose's on Android. `valueChanged` reports each new value as the thumb
 * moves; note the d, which SwiftUI's event has and `@expo/ui`'s React prop does not.
 */
@Component({
  selector: 'ui-slider',
  template: '',
  host: {
    '[value]': 'value()',
    '[min]': 'min()',
    '[max]': 'max()',
    '[step]': 'android ? undefined : stepSize()',
    '[steps]': 'android ? stepsBetween() : undefined',
    '[modifiers]': 'modifiers()',
    '(valueChange)': 'android && valueChanged.emit($event)',
  },
})
export class UiSlider {
  protected readonly nativeView = nativeView();
  readonly value = input<number>(undefined, { transform: optionalNumber });
  readonly min = input<number>(undefined, { transform: optionalNumber });
  readonly max = input<number>(undefined, { transform: optionalNumber });
  /** How many steps the range is divided into; none moves the thumb continuously. */
  readonly steps = input<number>(undefined, { transform: optionalNumber });
  readonly modifiers = input<readonly UiModifier[]>();
  readonly valueChanged = output<UiSliderChangeEvent>();

  protected readonly android = nativePlatform() === 'android';

  constructor() {
    // Once a drag, as the finger lifts: SwiftUI says editing ended, Compose that the value is final.
    if (this.android) reportClicksOn('topValueChangeFinished');
    else reportClicksOn('topEditingChanged', ({ isEditing }) => isEditing === false);
  }
  /** A whole number of steps, which is all Compose can draw. */
  private readonly wholeSteps = computed(() => {
    const steps = Math.round(this.steps() ?? 0);
    return steps > 0 ? steps : undefined;
  });
  /** SwiftUI takes a step size, and draws 0 to 1 unless it has both ends. */
  protected readonly stepSize = computed(() => {
    const steps = this.wholeSteps();
    const min = this.min();
    const max = this.max();
    return steps && (min !== undefined && max !== undefined ? max - min : 1) / steps;
  });
  /** Compose takes the number of points between the ends. */
  protected readonly stepsBetween = computed(() => {
    const steps = this.wholeSteps();
    return steps && steps - 1;
  });
}

/**
 * A SwiftUI `VStack`, or Compose's `Column` on Android, centred, as SwiftUI's is, unless `alignment`
 * says otherwise. Without `spacing`, SwiftUI puts its own default spacing between children and Compose
 * puts none.
 */
@Component({
  selector: 'ui-vstack',
  template: '<ng-content />',
  host: {
    '[alignment]': 'android ? undefined : alignment()',
    '[spacing]': 'android ? undefined : spacing()',
    '[verticalArrangement]': 'android ? spacedBy(spacing()) : undefined',
    '[horizontalAlignment]': 'android ? composeAlignment(alignment()) : undefined',
    '[modifiers]': 'modifiers()',
  },
})
export class UiVStack {
  protected readonly nativeView = nativeView();
  readonly alignment = input<'leading' | 'center' | 'trailing'>();
  readonly spacing = input<number>(undefined, { transform: optionalNumber });
  readonly modifiers = input<readonly UiModifier[]>();

  protected readonly android = nativePlatform() === 'android';
  protected readonly spacedBy = spacedBy;
  protected composeAlignment(alignment: 'leading' | 'center' | 'trailing' | undefined) {
    return alignment === 'leading' ? 'start' : alignment === 'trailing' ? 'end' : 'center';
  }
}

/**
 * A SwiftUI `Image`: an SF Symbol by `systemName`, a symbol or picture in the asset catalog by
 * `assetName`, or a picture by `uiImage`, the URL of a file on the device.
 */
@Component({
  selector: 'ui-image',
  template: '',
  host: {
    '[systemName]': 'android ? undefined : systemName()',
    '[assetName]': 'android ? undefined : assetName()',
    '[uiImage]': 'android ? undefined : uiImage()',
    '[modifiers]': 'android ? modifiers() : resolvedModifiers()',
  },
})
export class UiImage {
  protected readonly nativeView = nativeView();
  /** Compose's image is another control, which takes a `source`: none of these are its. */
  protected readonly android = nativePlatform() === 'android';
  readonly systemName = input<string>();
  readonly assetName = input<string>();
  readonly uiImage = input<string>();
  /**
   * A symbol's size in points, as a `font` modifier of that size, which does not scale with
   * Dynamic Type. A `font` modifier in `modifiers` wins over it. Without either, the symbol is
   * SwiftUI's default size, where `@expo/ui`'s own `Image` and a widget layout draw it at 24.
   */
  readonly size = input<number>(undefined, { transform: optionalNumber });
  /** A symbol's colour, as a `foregroundStyle` modifier. */
  readonly color = input<string>();
  readonly modifiers = input<readonly UiModifier[]>();

  /** SwiftUI's image reads neither `size` nor `color`: `@expo/ui`'s `Image` makes them modifiers. */
  protected readonly resolvedModifiers = computed(() => {
    const modifiers = this.modifiers();
    const size = this.size();
    const hasFont = modifiers?.some((modifier) => modifier.$type === 'font');
    return withModifiers(
      modifiers,
      size !== undefined && !hasFont && { $type: 'font', size },
      foregroundColor(this.color()),
    );
  });
}

/** A moment: a `Date`, milliseconds since the epoch, or a string `Date` reads. */
export type UiDate = Date | number | string;

/** The start and end of a timer. */
export interface UiTimerInterval {
  readonly lower: UiDate;
  readonly upper: UiDate;
}

/** A moment as SwiftUI takes it, in milliseconds since the epoch, or none for what is not one. */
function milliseconds(value: UiDate | null | undefined): number | undefined {
  const time = value == null ? NaN : new Date(value).getTime();
  return Number.isNaN(time) ? undefined : time;
}

/** No timer unless both ends are moments, as the extension has none. */
function timerMilliseconds(value: UiTimerInterval | null | undefined) {
  const lower = milliseconds(value?.lower);
  const upper = milliseconds(value?.upper);
  return lower === undefined || upper === undefined ? undefined : { lower, upper };
}

/** The dates a Compose picker can pick, as it takes them: each end in milliseconds, or null. */
export interface UiSelectableDates {
  readonly start?: UiDate;
  readonly end?: UiDate;
}

function selectableMilliseconds(range: UiSelectableDates | undefined) {
  return (
    range && { start: milliseconds(range.start) ?? null, end: milliseconds(range.end) ?? null }
  );
}

/**
 * A SwiftUI `Text`, or Compose's on Android. Its text is what is written inside it,
 * `<ui-text>Us {{ score }}</ui-text>`, as `<text>` takes its own, or `text`, which wins over it.
 *
 * On iOS it can keep time by itself instead, with no update from the app: `date` is drawn by
 * `dateStyle`, as the time since or until it for `'relative'`, `'offset'` and `'timer'`, and
 * `timerInterval` is a timer running from its `lower` to its `upper`, down unless `countsDown` is
 * false.
 */
@Component({
  selector: 'ui-text',
  template: '<ng-content />',
  host: {
    '[text]': 'text()',
    '[date]': 'android ? undefined : date()',
    '[dateStyle]': 'android ? undefined : dateStyle()',
    '[timerInterval]': 'android ? undefined : timerInterval()',
    '[countsDown]': 'android ? undefined : countsDown()',
    '[modifiers]': 'modifiers()',
  },
})
export class UiText {
  protected readonly nativeView = nativeView();
  protected readonly android = nativePlatform() === 'android';
  readonly text = input<string>();
  readonly date = input(undefined, { transform: milliseconds });
  readonly dateStyle = input<'timer' | 'relative' | 'offset' | 'date' | 'time'>();
  readonly timerInterval = input(undefined, { transform: timerMilliseconds });
  readonly countsDown = input<boolean>(undefined, { transform: optionalBoolean });
  readonly modifiers = input<readonly UiModifier[]>();
}

/**
 * What `ui-date-picker` sends when the user picks: the chosen moment, which SwiftUI reports in
 * milliseconds since the epoch.
 */
export type UiDateChangeEvent = NativeSyntheticEvent<{ readonly date: number | string }>;

/**
 * Listen for one of a `ui-*` view's own events from inside its component. Not a host listener:
 * one named as an output listens to the output itself, and see the note at the top of this file
 * for why the outputs are never emitted.
 */
function listen(event: string, handle: (payload: Record<string, unknown>) => void): void {
  const node = inject(ElementRef).nativeElement as HostNode;
  const engine = node.engine ?? inject(HostEngine);
  const stop = engine.setEventListener(node, event, (raw) =>
    handle((raw as NativeSyntheticEvent<Record<string, unknown>>)?.nativeEvent ?? {}),
  );
  inject(DestroyRef).onDestroy(stop);
}

/**
 * A Compose event as the SwiftUI one it stands in for: its payload renamed, and stopping it stops the
 * event it came from.
 */
function withNativeEvent<T>(event: NativeSyntheticEvent, nativeEvent: T): NativeSyntheticEvent<T> {
  return {
    nativeEvent,
    target: event.target,
    stopPropagation: () => event.stopPropagation(),
    isPropagationStopped: () => event.isPropagationStopped(),
  };
}

/**
 * The caller's modifiers, with each modifier given added after them: what `@expo/ui`'s own
 * components do with an input their native view reads as a modifier rather than as a prop.
 */
function withModifiers(
  modifiers: readonly UiModifier[] | undefined,
  ...added: readonly (UiModifier | false | undefined)[]
): readonly UiModifier[] | undefined {
  const given = added.filter((modifier): modifier is UiModifier => !!modifier);
  return given.length ? [...(modifiers ?? []), ...given] : modifiers;
}

/**
 * SwiftUI's `foregroundStyle` modifier in one colour, as `@expo/ui`'s `foregroundStyle(color)`.
 * `@expo/ui` to 57.0.14 reads `styleType` and `color`, and from 57.0.15 a `style`: this sends both.
 */
function foregroundColor(color: string | undefined): UiModifier | undefined {
  return color === undefined
    ? undefined
    : { $type: 'foregroundStyle', style: { type: 'color', color }, styleType: 'color', color };
}

/** SwiftUI's `accessibilityLabel` modifier, what VoiceOver reads for the view. */
function spokenLabel(label: string | undefined): UiModifier | undefined {
  return label === undefined ? undefined : { $type: 'accessibilityLabel', label };
}

/** Compose's `semantics` modifier with a `contentDescription`, what TalkBack reads for the view. */
function contentDescription(label: string | undefined): UiModifier | undefined {
  return label === undefined ? undefined : { $type: 'semantics', contentDescription: label };
}

/** The caller's modifiers, with SwiftUI's `disabled` added while the field is. */
function withDisabled(
  modifiers: readonly UiModifier[] | undefined,
  disabled: boolean,
): readonly UiModifier[] | undefined {
  return disabled ? [...(modifiers ?? []), { $type: 'disabled', disabled: true }] : modifiers;
}

/**
 * A date picker: SwiftUI's `DatePicker` on iOS, Compose's on Android.
 *
 * A Signal Forms field as it stands - `<ui-date-picker [formField]="f.arrival" />` - through its
 * `value` model, a `Date` (or null). The two platforms take and report a date differently, and
 * this is where that difference ends: SwiftUI is handed `selection` as ISO text and reports
 * `dateChange`; Compose is handed `initialDate` in milliseconds and reports `dateSelected`. Either
 * way the model gets a `Date`. A `disabled` field adds SwiftUI's `disabled` modifier. SwiftUI's
 * picker always shows a date, today when the field is empty, and the date it reports as it appears
 * is not taken as the user's; an optional date is best asked for behind a button that shows the
 * picker once the user wants to give one.
 *
 * `selection` is still accepted as ISO text, for a picker bound without a form.
 */
@Component({
  selector: 'ui-date-picker',
  template: '',
  host: {
    '[title]': 'android ? undefined : title()',
    '[selection]': 'android ? undefined : resolvedSelection()',
    '[initialDate]': 'android ? initialDate() : undefined',
    '[displayedComponents]': 'resolvedComponents()',
    '[range]': 'android ? undefined : range()',
    '[selectableDates]': 'android ? selectableDates() : undefined',
    '[modifiers]': 'resolvedModifiers()',
  },
})
export class UiDatePicker {
  protected readonly nativeView = nativeView();
  readonly title = input<string>();
  readonly selection = input<string>();
  /**
   * What the picker shows. An empty list shows nothing in SwiftUI; Compose has no such choice,
   * so on Android it shows the date and the time.
   */
  readonly displayedComponents = input<readonly ('date' | 'hourAndMinute')[]>();
  readonly range = input<{ readonly start?: string; readonly end?: string }>();
  readonly accessibilityLabel = input<string>();
  readonly modifiers = input<readonly UiModifier[]>();
  /** The picked date: what `[formField]` binds. */
  readonly value = model<Date | null>(null);
  readonly disabled = input(false, { transform: booleanAttribute });
  /** The user picked, which is when a form shows a field's errors: a picker has no blur. */
  readonly touch = output<void>();
  readonly dateChange = output<UiDateChangeEvent>();

  private readonly android = nativePlatform() === 'android';

  protected readonly resolvedSelection = computed(
    () => this.selection() ?? this.value()?.toISOString(),
  );
  /** SwiftUI takes a list of what to show, and Compose one word for it. */
  protected readonly resolvedComponents = computed(() => {
    const shown = this.displayedComponents();
    if (!this.android || !shown) return shown;
    return shown.length === 1 ? shown[0] : 'dateAndTime';
  });
  protected readonly initialDate = computed(() => this.value()?.getTime() ?? null);
  /** Compose takes `range` as `selectableDates`, each end in milliseconds. */
  protected readonly selectableDates = computed(() => selectableMilliseconds(this.range()));
  /**
   * SwiftUI's picker reads `disabled` and `accessibilityLabel` as modifiers, and Compose's reads
   * `accessibilityLabel` as the `semantics` modifier's `contentDescription`.
   */
  protected readonly resolvedModifiers = computed(() =>
    this.android
      ? withModifiers(this.modifiers(), contentDescription(this.accessibilityLabel()))
      : withModifiers(
          withDisabled(this.modifiers(), this.disabled()),
          spokenLabel(this.accessibilityLabel()),
        ),
  );

  /**
   * SwiftUI's picker cannot be empty: it shows today, and reports that as a change the moment it
   * appears. Taken as the user's choice, an empty date field would fill itself in, pass
   * `required` and mark the form dirty before anyone touched it. So the first report, while the
   * field is empty and the picker has only just appeared, is the picker describing itself.
   */
  private readonly appeared = Date.now();
  private settled = false;

  constructor() {
    listen(this.android ? 'topDateSelected' : 'topDateChange', ({ date }) => {
      if (typeof date !== 'string' && typeof date !== 'number') return;
      const describingItself =
        !this.settled && this.value() === null && Date.now() - this.appeared < APPEARING_MS;
      this.settled = true;
      // Compose sends the date it holds as it is first drawn, which is no pick either: writing it
      // back would mark the field touched before the user did anything.
      this.picked = !describingItself && new Date(date).getTime() !== this.value()?.getTime();
      if (!this.picked) return;
      this.value.set(new Date(date));
      this.touch.emit();
    });
    reportClicksOn(this.android ? 'topDateSelected' : 'topDateChange', () => this.picked);
  }

  /** Whether the last report was the user's pick, not the picker describing itself. */
  private picked = false;
}

/** How long after a date picker appears its first report is taken to be about itself. */
const APPEARING_MS = 1000;

/** Material's date picker parts a picker dialog can colour, each falling back to the theme's. */
export type UiDatePickerColorName =
  | 'containerColor'
  | 'titleContentColor'
  | 'headlineContentColor'
  | 'weekdayContentColor'
  | 'subheadContentColor'
  | 'navigationContentColor'
  | 'yearContentColor'
  | 'disabledYearContentColor'
  | 'currentYearContentColor'
  | 'selectedYearContentColor'
  | 'disabledSelectedYearContentColor'
  | 'selectedYearContainerColor'
  | 'disabledSelectedYearContainerColor'
  | 'dayContentColor'
  | 'disabledDayContentColor'
  | 'selectedDayContentColor'
  | 'disabledSelectedDayContentColor'
  | 'selectedDayContainerColor'
  | 'disabledSelectedDayContainerColor'
  | 'todayContentColor'
  | 'todayDateBorderColor'
  | 'dayInSelectionRangeContentColor'
  | 'dayInSelectionRangeContainerColor'
  | 'dividerColor';

/** Material's time picker parts a picker dialog can colour, each falling back to the theme's. */
export type UiTimePickerColorName =
  | 'containerColor'
  | 'clockDialColor'
  | 'clockDialSelectedContentColor'
  | 'clockDialContentColor'
  | 'selectorColor'
  | 'periodSelectorBorderColor'
  | 'periodSelectorSelectedContainerColor'
  | 'periodSelectorContainerColor'
  | 'periodSelectorSelectedContentColor'
  | 'periodSelectorContentColor'
  | 'timeSelectorSelectedContainerColor'
  | 'timeSelectorContainerColor'
  | 'timeSelectorSelectedContentColor'
  | 'timeSelectorContentColor';

/** What a picker dialog sends when the user confirms: the moment, in milliseconds since the epoch. */
export type UiDateSelectedEvent = NativeSyntheticEvent<{ readonly date: number }>;

/**
 * A Compose picker dialog's pick, as the `value` model a Signal Forms field binds. The dialog
 * reports only a confirm, never the date it opens on, so every report is the user's.
 */
function reportDialogPicks(value: ModelSignal<Date | null>, touch: OutputEmitterRef<void>) {
  listen('topDateSelected', ({ date }) => {
    if (typeof date !== 'number') return;
    value.set(new Date(date));
    touch.emit();
  });
  reportClicksOn('topDateSelected');
}

/**
 * Compose's `DatePickerDialog`, Android only: the system date dialog, shown while it is rendered.
 * Render it behind an `@if` and remove it on `(dateSelected)` and `(dismissRequest)`, as the dialog
 * does not close itself. Put it in a `ui-host`.
 *
 * A Signal Forms field as it stands - `<ui-date-picker-dialog [formField]="f.start" />` - through
 * its `value` model, a `Date` (or null): the dialog opens on it and confirming writes the pick
 * back. With no date it opens on this month and its confirm button waits for a pick. Compose
 * reports the picked day at midnight UTC.
 */
@Component({
  selector: 'ui-date-picker-dialog',
  template: '',
  host: {
    '[initialDate]': 'resolvedInitialDate()',
    '[variant]': 'variant()',
    '[showVariantToggle]': 'showVariantToggle()',
    '[showTitle]': 'showTitle()',
    '[showHeadline]': 'showHeadline()',
    '[selectableDates]': 'resolvedSelectableDates()',
    '[confirmButtonLabel]': 'confirmButtonLabel()',
    '[dismissButtonLabel]': 'dismissButtonLabel()',
    '[color]': 'color()',
    '[elementColors]': 'elementColors()',
  },
})
export class UiDatePickerDialog {
  protected readonly nativeView = nativeView();
  /** What the dialog opens on in place of `value`, for a dialog bound without a form. */
  readonly initialDate = input(undefined, { transform: milliseconds });
  readonly variant = input<'picker' | 'input'>();
  /** Whether the dialog has the button that switches between the calendar and typing a date. */
  readonly showVariantToggle = input<boolean>(undefined, { transform: optionalBoolean });
  /** Whether the dialog shows its title, such as "Select date". `@expo/ui` 58 and later. */
  readonly showTitle = input<boolean>(undefined, { transform: optionalBoolean });
  /** Whether the dialog shows its headline, the date picked. `@expo/ui` 58 and later. */
  readonly showHeadline = input<boolean>(undefined, { transform: optionalBoolean });
  readonly selectableDates = input<UiSelectableDates>();
  readonly confirmButtonLabel = input<string>();
  readonly dismissButtonLabel = input<string>();
  readonly color = input<string>();
  /** A colour per part of the calendar, which wins over `color` for that part. */
  readonly elementColors = input<Readonly<Partial<Record<UiDatePickerColorName, string>>>>();
  /** The picked date: what `[formField]` binds. */
  readonly value = model<Date | null>(null);
  /** The user confirmed, which is when a form shows a field's errors. */
  readonly touch = output<void>();
  readonly dateSelected = output<UiDateSelectedEvent>();
  /** Cancel, Back or a tap outside: the dialog should be removed. */
  readonly dismissRequest = output<NativeSyntheticEvent<Record<string, never>>>();

  protected readonly resolvedInitialDate = computed(
    () => this.initialDate() ?? this.value()?.getTime() ?? null,
  );
  protected readonly resolvedSelectableDates = computed(() =>
    selectableMilliseconds(this.selectableDates()),
  );

  constructor() {
    reportDialogPicks(this.value, this.touch);
  }
}

/**
 * Compose's `TimePickerDialog`, Android only: the system time dialog, shown while it is rendered,
 * and removed as `ui-date-picker-dialog` is. It opens on `value`'s time, or now, and confirming
 * writes back `value`'s day, or today, at the picked hour and minute. `is24Hour` defaults to true, as Compose's.
 */
@Component({
  selector: 'ui-time-picker-dialog',
  template: '',
  host: {
    '[initialDate]': 'resolvedInitialDate()',
    '[is24Hour]': 'is24Hour()',
    '[confirmButtonLabel]': 'confirmButtonLabel()',
    '[dismissButtonLabel]': 'dismissButtonLabel()',
    '[color]': 'color()',
    '[elementColors]': 'elementColors()',
  },
})
export class UiTimePickerDialog {
  protected readonly nativeView = nativeView();
  /** What the dialog opens on in place of `value`, for a dialog bound without a form. */
  readonly initialDate = input(undefined, { transform: milliseconds });
  readonly is24Hour = input<boolean>(undefined, { transform: optionalBoolean });
  readonly confirmButtonLabel = input<string>();
  readonly dismissButtonLabel = input<string>();
  readonly color = input<string>();
  /** A colour per part of the clock, which wins over `color` for that part. */
  readonly elementColors = input<Readonly<Partial<Record<UiTimePickerColorName, string>>>>();
  /** The picked time: what `[formField]` binds. */
  readonly value = model<Date | null>(null);
  /** The user confirmed, which is when a form shows a field's errors. */
  readonly touch = output<void>();
  readonly dateSelected = output<UiDateSelectedEvent>();
  /** Cancel, Back or a tap outside: the dialog should be removed. */
  readonly dismissRequest = output<NativeSyntheticEvent<Record<string, never>>>();

  protected readonly resolvedInitialDate = computed(
    () => this.initialDate() ?? this.value()?.getTime() ?? null,
  );

  constructor() {
    reportDialogPicks(this.value, this.touch);
  }
}

/** A range of days a `ui-date-range-picker-dialog` picks, each at midnight UTC. */
export interface UiDateRange {
  readonly start: Date;
  readonly end: Date;
}

/** What a range dialog sends when the user confirms: each end in milliseconds since the epoch. */
export type UiDateRangeSelectedEvent = NativeSyntheticEvent<{
  readonly start: number | null;
  readonly end: number | null;
}>;

/**
 * Compose's `DateRangePickerDialog`, Android only and `@expo/ui` 58 or later: the system dialog for
 * a range of days, shown while it is rendered and removed as `ui-date-picker-dialog` is, on
 * `(dateRangeSelected)` and `(dismissRequest)`. A Signal Forms field through its `value` model, a
 * `UiDateRange` (or null): it opens on `initialStartDate` and `initialEndDate`, or else on `value`,
 * and its confirm button waits for both ends, then writes them back.
 */
@Component({
  selector: 'ui-date-range-picker-dialog',
  template: '',
  host: {
    '[initialStartDate]': 'resolvedStartDate()',
    '[initialEndDate]': 'resolvedEndDate()',
    '[variant]': 'variant()',
    '[showVariantToggle]': 'showVariantToggle()',
    '[showTitle]': 'showTitle()',
    '[showHeadline]': 'showHeadline()',
    '[selectableDates]': 'resolvedSelectableDates()',
    '[confirmButtonLabel]': 'confirmButtonLabel()',
    '[dismissButtonLabel]': 'dismissButtonLabel()',
    '[color]': 'color()',
    '[elementColors]': 'elementColors()',
  },
})
export class UiDateRangePickerDialog {
  protected readonly nativeView = nativeView();
  /** What the dialog opens on in place of `value`, for a dialog bound without a form. */
  readonly initialStartDate = input(undefined, { transform: milliseconds });
  readonly initialEndDate = input(undefined, { transform: milliseconds });
  readonly variant = input<'picker' | 'input'>();
  readonly showVariantToggle = input<boolean>(undefined, { transform: optionalBoolean });
  readonly showTitle = input<boolean>(undefined, { transform: optionalBoolean });
  readonly showHeadline = input<boolean>(undefined, { transform: optionalBoolean });
  readonly selectableDates = input<UiSelectableDates>();
  readonly confirmButtonLabel = input<string>();
  readonly dismissButtonLabel = input<string>();
  readonly color = input<string>();
  /** A colour per part of the calendar, which wins over `color` for that part. */
  readonly elementColors = input<Readonly<Partial<Record<UiDatePickerColorName, string>>>>();
  /** The picked range: what `[formField]` binds. */
  readonly value = model<UiDateRange | null>(null);
  /** The user confirmed, which is when a form shows a field's errors. */
  readonly touch = output<void>();
  readonly dateRangeSelected = output<UiDateRangeSelectedEvent>();
  /** Cancel, Back or a tap outside: the dialog should be removed. */
  readonly dismissRequest = output<NativeSyntheticEvent<Record<string, never>>>();

  protected readonly resolvedStartDate = computed(
    () => this.initialStartDate() ?? this.value()?.start.getTime() ?? null,
  );
  protected readonly resolvedEndDate = computed(
    () => this.initialEndDate() ?? this.value()?.end.getTime() ?? null,
  );
  protected readonly resolvedSelectableDates = computed(() =>
    selectableMilliseconds(this.selectableDates()),
  );

  constructor() {
    // Compose enables its confirm button only once both ends are picked.
    listen('topDateRangeSelected', ({ start, end }) => {
      if (typeof start !== 'number' || typeof end !== 'number') return;
      this.value.set({ start: new Date(start), end: new Date(end) });
      this.touch.emit();
    });
    reportClicksOn('topDateRangeSelected');
  }
}

/** Compose's `SingleChoiceSegmentedButtonRow`, Android only: a row of `ui-segmented-button`s. */
@Component({
  selector: 'ui-single-choice-segmented-button-row',
  template: '<ng-content />',
  host: { '[modifiers]': 'modifiers()' },
})
export class UiSingleChoiceSegmentedButtonRow {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();
}

/** Compose's `SegmentedButton`, Android only, its label in a `<ui-slot name="label">`. */
@Component({
  selector: 'ui-segmented-button',
  template: '<ng-content />',
  host: {
    '[selected]': 'selected()',
    '[enabled]': 'enabled()',
    '[modifiers]': 'modifiers()',
    '(buttonPressed)': 'press.emit()',
  },
})
export class UiSegmentedButton {
  protected readonly nativeView = nativeView();
  readonly selected = input(false, { transform: booleanAttribute });
  readonly enabled = input(true, { transform: booleanOr(true) });
  readonly modifiers = input<readonly UiModifier[]>();
  readonly press = output<void>();

  constructor() {
    if (!inject(REPORTED_FOR_ITEMS, { optional: true })) reportClicksOn('topButtonPressed');
  }
}

/**
 * Compose's `ExposedDropdownMenuBox`, Android only: an anchor, a view with the `menuAnchor`
 * modifier, and the `ui-exposed-dropdown-menu` it opens. A tap on the anchor asks to open or close
 * it, through `toggled`; `expanded` says which it is.
 */
@Component({
  selector: 'ui-exposed-dropdown-menu-box',
  template: '<ng-content />',
  host: {
    '[expanded]': 'expanded()',
    '[modifiers]': 'modifiers()',
    // Not a model: its output would be named for this event, and take it.
    '(expandedChange)': 'toggled.emit($event.nativeEvent.value)',
  },
})
export class UiExposedDropdownMenuBox {
  protected readonly nativeView = nativeView();
  readonly expanded = input(false, { transform: booleanAttribute });
  readonly toggled = output<boolean>();
  readonly modifiers = input<readonly UiModifier[]>();
}

/** Compose's `ExposedDropdownMenu`, Android only: the `ui-dropdown-menu-item`s a box opens. */
@Component({
  selector: 'ui-exposed-dropdown-menu',
  template: '<ng-content />',
  host: {
    '[expanded]': 'expanded()',
    '[modifiers]': 'modifiers()',
    '(dismissRequest)': 'dismiss.emit()',
  },
})
export class UiExposedDropdownMenu {
  protected readonly nativeView = nativeView();
  readonly expanded = input(false, { transform: booleanAttribute });
  readonly modifiers = input<readonly UiModifier[]>();
  /** A tap outside the menu, or Back: the box should close it. */
  readonly dismiss = output<void>();
}

/** Compose's `DropdownMenuItem`, Android only, its text in a `<ui-slot name="text">`. */
@Component({
  selector: 'ui-dropdown-menu-item',
  template: '<ng-content />',
  host: {
    '[enabled]': 'enabled()',
    '[modifiers]': 'modifiers()',
    '(itemPressed)': 'press.emit()',
  },
})
export class UiDropdownMenuItem {
  protected readonly nativeView = nativeView();
  readonly enabled = input(true, { transform: booleanOr(true) });
  readonly modifiers = input<readonly UiModifier[]>();
  readonly press = output<void>();

  constructor() {
    if (!inject(REPORTED_FOR_ITEMS, { optional: true })) reportClicksOn('topItemPressed');
  }
}

/**
 * A segmented picker's `font` modifiers again, as `@ng-native/expo`'s own modifier: SwiftUI draws
 * the segments as a `UISegmentedControl`, which `font` does not reach. In a build without that
 * modifier, Expo Go's, the segments stay in the system font.
 */
function segmentFonts(modifiers: readonly UiModifier[]): UiModifier[] {
  const segmented = modifiers.some((m) => m.$type === 'pickerStyle' && m['style'] === 'segmented');
  if (!segmented) return [];
  return modifiers
    .filter((m) => m.$type === 'font')
    .map((m) => ({ ...m, $type: 'ngNativeSegmentedFont' }));
}

/** One choice in a `ui-picker`: what the field is set to, and what the user reads. */
export interface UiPickerOption {
  readonly value: string | number;
  readonly label: string;
}

/**
 * A SwiftUI `Picker` as a Signal Forms field: `<ui-picker [options]="rooms" [formField]="f.room"
 * />`. `options` draws the choices, each tagged with its value, which is the content slot and `tag`
 * modifiers `@expo/ui` otherwise wants written out by hand; children still work for anything
 * richer on iOS. `pickerStyle` is SwiftUI's (`menu`, `segmented`, `wheel`, `inline`).
 *
 * Compose has no `Picker`, so on Android the options are drawn with its own controls: `segmented`
 * as a row of segmented buttons, and any other style as an exposed dropdown menu under the chosen
 * option. `label`, `systemImage`, children and `modifiers` are SwiftUI's alone. A `font` modifier
 * reaches a segmented picker's segments in a development build, not in Expo Go.
 */
@Component({
  selector: 'ui-picker',
  imports: [
    UiDropdownMenuItem,
    UiExposedDropdownMenu,
    UiExposedDropdownMenuBox,
    UiSegmentedButton,
    UiSingleChoiceSegmentedButtonRow,
    UiSlot,
    UiText,
  ],
  template: `
    @if (android) {
      @if (pickerStyle() === 'segmented') {
        <ui-single-choice-segmented-button-row>
          @for (option of options() ?? []; track option.value) {
            <ui-segmented-button
              [selected]="option.value === value()"
              [enabled]="!disabled()"
              (press)="choose(option.value)"
            >
              <ui-slot name="label"><ui-text [text]="option.label" /></ui-slot>
            </ui-segmented-button>
          }
        </ui-single-choice-segmented-button-row>
      } @else {
        <ui-exposed-dropdown-menu-box
          [expanded]="open()"
          (toggled)="open.set(!disabled() && $event)"
        >
          <ui-text [text]="chosenLabel()" [modifiers]="anchor()" />
          <ui-exposed-dropdown-menu [expanded]="open()" (dismiss)="open.set(false)">
            @for (option of options() ?? []; track option.value) {
              <ui-dropdown-menu-item [enabled]="!disabled()" (press)="choose(option.value)">
                <ui-slot name="text"><ui-text [text]="option.label" /></ui-slot>
              </ui-dropdown-menu-item>
            }
          </ui-exposed-dropdown-menu>
        </ui-exposed-dropdown-menu-box>
      }
    } @else {
      @if (options(); as options) {
        <ui-slot name="content">
          @for (option of options; track option.value) {
            <ui-text [text]="option.label" [modifiers]="tags().get(option.value)" />
          }
        </ui-slot>
      }
      <ng-content />
    }
  `,
  host: {
    '[label]': 'android ? undefined : shownLabel()',
    '[systemImage]': 'android ? undefined : systemImage()',
    '[selection]': 'android ? undefined : value()',
    '[modifiers]': 'android ? undefined : resolvedModifiers()',
  },
  viewProviders: [{ provide: REPORTED_FOR_ITEMS, useValue: true }],
})
export class UiPicker {
  protected readonly nativeView = nativeView();
  readonly label = input<string>();
  /** An SF Symbol name. */
  readonly systemImage = input<string>();
  readonly options = input<readonly UiPickerOption[]>();
  readonly pickerStyle = input<
    'automatic' | 'menu' | 'segmented' | 'wheel' | 'inline' | 'palette'
  >();
  readonly modifiers = input<readonly UiModifier[]>();
  /** The chosen option's value: what `[formField]` binds. */
  readonly value = model<string | number | null>(null);
  readonly disabled = input(false, { transform: booleanAttribute });
  /** The user picked, which is when a form shows a field's errors: a picker has no blur. */
  readonly touch = output<void>();
  readonly selectionChange =
    output<NativeSyntheticEvent<{ readonly selection: string | number }>>();

  /** Each option's `tag`, one array per value, so a pass hands native the same objects. */
  protected readonly tags = computed(
    () =>
      new Map(
        (this.options() ?? []).map((option) => [
          option.value,
          [{ $type: 'tag', tag: option.value }] as readonly UiModifier[],
        ]),
      ),
  );

  protected readonly android = nativePlatform() === 'android';
  /** SwiftUI's picker view draws nothing without a label, and a segmented one never shows it. */
  protected readonly shownLabel = computed(() => this.label() ?? '');
  /** Whether Android's dropdown is open. */
  protected readonly open = signal(false);
  /**
   * What Android's dropdown shows closed: the chosen option, or the label before there is one,
   * with the arrow that says a tap opens it, which plain text otherwise does not.
   */
  protected readonly chosenLabel = computed(() => {
    const chosen = this.options()?.find((option) => option.value === this.value());
    return `${chosen?.label ?? this.label() ?? ''} \u25BE`;
  });
  /** What anchors Android's dropdown to the option it shows. */
  protected readonly anchor = computed(() => [
    { $type: 'menuAnchor', type: 'primaryNotEditable', enabled: !this.disabled() },
  ]);

  protected readonly resolvedModifiers = computed(() => {
    const style = this.pickerStyle();
    const own = style
      ? [{ $type: 'pickerStyle', style }, ...(this.modifiers() ?? [])]
      : this.modifiers();
    return withDisabled(own && [...own, ...segmentFonts(own)], this.disabled());
  });

  constructor() {
    listen('topSelectionChange', ({ selection }) => {
      if (typeof selection !== 'string' && typeof selection !== 'number') return;
      this.choose(selection);
    });
    // SwiftUI's event goes to the app's `(selectionChange)` too, which this runs after.
    if (!this.android) {
      reportClicksOn(
        'topSelectionChange',
        ({ selection }) =>
          (typeof selection === 'string' || typeof selection === 'number') && !this.disabled(),
      );
    }
  }

  private readonly reportPick = clickReporter();

  protected choose(selection: string | number): void {
    this.open.set(false);
    if (this.disabled()) return;
    this.value.set(selection);
    this.touch.emit();
    if (this.android) this.reportPick();
  }
}

/** What `ui-toggle` sends when it is switched: whether it is now on. */
export type UiToggleChangeEvent = NativeSyntheticEvent<{ readonly isOn: boolean }>;

/**
 * A SwiftUI `Toggle`, or Compose's `Switch` on Android. `isOnChange` reports each flip. Bound to
 * `isOn`, it shows what `isOn` says; without it, it switches itself. `label` is SwiftUI's alone.
 */
@Component({
  selector: 'ui-toggle',
  template: '<ng-content />',
  host: {
    '[isOn]': 'android ? undefined : isOn()',
    '[value]': 'android ? (isOn() ?? switchedOn()) : undefined',
    '[label]': 'android ? undefined : label()',
    '[modifiers]': 'modifiers()',
    '(checkedChange)': 'android && checked($event)',
  },
})
export class UiToggle {
  protected readonly nativeView = nativeView();
  readonly isOn = input<boolean>(undefined, { transform: optionalBoolean });
  readonly label = input<string>();
  readonly modifiers = input<readonly UiModifier[]>();
  readonly isOnChange = output<UiToggleChangeEvent>();

  protected readonly android = nativePlatform() === 'android';
  /** What Compose's switch shows without `isOn`: SwiftUI's keeps this itself, Compose's does not. */
  protected readonly switchedOn = signal(false);
  constructor() {
    reportClicksOn(this.android ? 'topCheckedChange' : 'topIsOnChange');
  }

  protected checked(event: NativeSyntheticEvent<{ readonly value: boolean }>): void {
    this.switchedOn.set(event.nativeEvent.value);
    this.isOnChange.emit(withNativeEvent(event, { isOn: event.nativeEvent.value }));
  }
}

/** What `ui-stepper` sends as it is stepped: its new value. */
export type UiStepperChangeEvent = NativeSyntheticEvent<{ readonly value: number }>;

/** A SwiftUI `Stepper`, between `min` and `max` by `step`. */
@Component({
  selector: 'ui-stepper',
  template: '<ng-content />',
  host: {
    '[value]': 'value()',
    '[min]': 'min()',
    '[max]': 'max()',
    '[step]': 'step()',
    '[label]': 'label()',
    '[modifiers]': 'modifiers()',
  },
})
export class UiStepper {
  protected readonly nativeView = nativeView();
  readonly value = input<number>(undefined, { transform: optionalNumber });
  readonly min = input<number>(undefined, { transform: optionalNumber });
  readonly max = input<number>(undefined, { transform: optionalNumber });
  readonly step = input<number>(undefined, { transform: optionalNumber });
  readonly label = input<string>();
  readonly modifiers = input<readonly UiModifier[]>();
  readonly valueChange = output<UiStepperChangeEvent>();

  constructor() {
    reportClicksOn('topValueChange');
  }
}

/** What `ui-text-field` sends as it is typed into: the text so far. */
export type UiTextFieldChangeEvent = NativeSyntheticEvent<{ readonly value: string }>;

/**
 * A SwiftUI `TextField`. `text` is where it keeps what is typed, a `nativeState('')`: the field
 * writes to it on the UI thread, and `textChange` reports each change.
 */
@Component({
  selector: 'ui-text-field',
  template: '',
  host: {
    '[text]': 'text()?.id',
    '[placeholder]': 'placeholder()',
    '[modifiers]': 'modifiers()',
  },
})
export class UiTextField {
  protected readonly nativeView = nativeView();
  readonly text = input<NativeState<string> | null>();
  readonly placeholder = input<string>();
  readonly modifiers = input<readonly UiModifier[]>();
  readonly textChange = output<UiTextFieldChangeEvent>();
}

/** What `ui-color-picker` sends when a colour is picked: the colour, as hex. */
export type UiColorChangeEvent = NativeSyntheticEvent<{ readonly value: string }>;

/** A SwiftUI `ColorPicker`. `selection` is a colour as hex. */
@Component({
  selector: 'ui-color-picker',
  template: '',
  host: {
    '[selection]': 'selection()',
    '[label]': 'label()',
    '[supportsOpacity]': 'supportsOpacity()',
    '[modifiers]': 'modifiers()',
  },
})
export class UiColorPicker {
  protected readonly nativeView = nativeView();
  readonly selection = input<string>();
  readonly label = input<string>();
  readonly supportsOpacity = input<boolean>(undefined, { transform: optionalBoolean });
  readonly modifiers = input<readonly UiModifier[]>();
  readonly selectionChange = output<UiColorChangeEvent>();

  constructor() {
    reportClicksOn('topSelectionChange');
  }
}

/**
 * A SwiftUI `Gauge`: `value` between `min` and `max`, drawn as `type` says, with its labels drawn as
 * text in the slots SwiftUI reads them from, as `@expo/ui`'s `Gauge` draws them.
 */
@Component({
  selector: 'ui-gauge',
  imports: [UiSlot, UiText],
  template: `@if (currentValueLabel() !== undefined) {
      <ui-slot name="currentValue"><ui-text [text]="currentValueLabel()" /></ui-slot>
    }
    @if (minimumValueLabel() !== undefined) {
      <ui-slot name="minimumValue"><ui-text [text]="minimumValueLabel()" /></ui-slot>
    }
    @if (maximumValueLabel() !== undefined) {
      <ui-slot name="maximumValue"><ui-text [text]="maximumValueLabel()" /></ui-slot>
    }
    <ng-content />`,
  host: {
    '[value]': 'value()',
    '[min]': 'min()',
    '[max]': 'max()',
    '[modifiers]': 'resolvedModifiers()',
  },
})
export class UiGauge {
  protected readonly nativeView = nativeView();
  readonly value = input<number>(undefined, { transform: optionalNumber });
  readonly min = input<number>(undefined, { transform: optionalNumber });
  readonly max = input<number>(undefined, { transform: optionalNumber });
  /**
   * How it is drawn, as the `gaugeStyle` modifier: `'automatic'`, `'circular'`,
   * `'circularCapacity'`, `'linear'` or `'linearCapacity'`.
   */
  readonly type = input<string>();
  readonly currentValueLabel = input<string>();
  readonly minimumValueLabel = input<string>();
  readonly maximumValueLabel = input<string>();
  readonly modifiers = input<readonly UiModifier[]>();

  protected readonly resolvedModifiers = computed(() => {
    const style = this.type();
    return withModifiers(this.modifiers(), style !== undefined && { $type: 'gaugeStyle', style });
  });
}

/** One point of a `ui-chart`: `x`, a label or a number, against `y`, with a colour of its own. */
export interface UiChartDataPoint {
  readonly x: string | number;
  readonly y: number;
  readonly color?: string;
}

/** How a `ui-chart` draws its points: `pie` needs iOS 17. */
export type UiChartType = 'line' | 'point' | 'bar' | 'area' | 'pie' | 'rectangle';

/** The symbol a `ui-chart` marks a point with. */
export type UiChartPointSymbol = 'circle' | 'square' | 'diamond';

/** A line chart's line: its dashes, width, colour, and the symbol at each point. */
export interface UiChartLineStyle {
  readonly dashArray?: readonly number[];
  readonly width?: number;
  readonly pointStyle?: UiChartPointSymbol;
  readonly pointSize?: number;
  readonly color?: string;
}

/** A point chart's symbol and its size. */
export interface UiChartPointStyle {
  readonly pointStyle?: UiChartPointSymbol;
  readonly pointSize?: number;
}

/** An area chart's fill. */
export interface UiChartAreaStyle {
  readonly color?: string;
}

/** A bar chart's bars: their corner radius and width. */
export interface UiChartBarStyle {
  readonly cornerRadius?: number;
  readonly width?: number;
}

/** A pie chart's slices: `innerRadius` from 0, a full pie, to 0.5 for a donut, and the gap between. */
export interface UiChartPieStyle {
  readonly innerRadius?: number;
  readonly angularInset?: number;
}

/** A rectangle chart's colour and corner radius. */
export interface UiChartRectangleStyle {
  readonly color?: string;
  readonly cornerRadius?: number;
}

/** The lines `referenceLines` draws across a `ui-chart`. */
export interface UiChartRuleStyle {
  readonly color?: string;
  readonly lineWidth?: number;
  readonly dashArray?: readonly number[];
}

/**
 * A Swift Charts chart of `data`, drawn as `type` says, iOS only, as Compose has no chart. Each
 * style applies to its own type alone; `referenceLines` are drawn across it in `ruleStyle`.
 * `showLegend` shows only when no point has a colour of its own.
 */
@Component({
  selector: 'ui-chart',
  template: '',
  host: {
    '[data]': 'data()',
    '[type]': 'type()',
    '[showGrid]': 'showGrid()',
    '[animate]': 'animate()',
    '[showLegend]': 'showLegend()',
    '[referenceLines]': 'referenceLines()',
    '[lineStyle]': 'lineStyle()',
    '[pointStyle]': 'pointStyle()',
    '[areaStyle]': 'areaStyle()',
    '[barStyle]': 'barStyle()',
    '[pieStyle]': 'pieStyle()',
    '[rectangleStyle]': 'rectangleStyle()',
    '[ruleStyle]': 'ruleStyle()',
    '[modifiers]': 'modifiers()',
  },
})
export class UiChart {
  protected readonly nativeView = nativeView();
  readonly data = input.required<readonly UiChartDataPoint[]>();
  readonly type = input<UiChartType>();
  readonly showGrid = input<boolean>(undefined, { transform: optionalBoolean });
  readonly animate = input<boolean>(undefined, { transform: optionalBoolean });
  readonly showLegend = input<boolean>(undefined, { transform: optionalBoolean });
  readonly referenceLines = input<readonly UiChartDataPoint[]>();
  readonly lineStyle = input<UiChartLineStyle>();
  readonly pointStyle = input<UiChartPointStyle>();
  readonly areaStyle = input<UiChartAreaStyle>();
  readonly barStyle = input<UiChartBarStyle>();
  readonly pieStyle = input<UiChartPieStyle>();
  readonly rectangleStyle = input<UiChartRectangleStyle>();
  readonly ruleStyle = input<UiChartRuleStyle>();
  readonly modifiers = input<readonly UiModifier[]>();
}

/**
 * A SwiftUI `ProgressView`: a bar filled to `value`, from 0 to 1, or a spinner without one. On
 * Android, Compose's `LinearProgressIndicator`, a moving bar rather than a spinner without a value.
 * On iOS, `timerInterval` has the bar keep time by itself from its `lower` to its `upper`, emptying
 * unless `countsDown` is false.
 */
@Component({
  selector: 'ui-progress',
  template: '',
  host: {
    '[value]': 'android ? undefined : value()',
    '[progress]': 'android ? value() : undefined',
    '[timerInterval]': 'android ? undefined : timerInterval()',
    '[countsDown]': 'android ? undefined : countsDown()',
    '[modifiers]': 'modifiers()',
  },
})
export class UiProgress {
  protected readonly nativeView = nativeView();
  protected readonly android = nativePlatform() === 'android';
  readonly value = input<number>(undefined, { transform: optionalNumber });
  readonly timerInterval = input(undefined, { transform: timerMilliseconds });
  readonly countsDown = input<boolean>(undefined, { transform: optionalBoolean });
  readonly modifiers = input<readonly UiModifier[]>();
}

/**
 * A SwiftUI `HStack`, or Compose's `Row` on Android, centred, as SwiftUI's is, unless `alignment`
 * says otherwise. Compose has no `firstTextBaseline`, and centres instead. Without `spacing`, SwiftUI
 * puts its own default spacing between children and Compose puts none.
 */
@Component({
  selector: 'ui-hstack',
  template: '<ng-content />',
  host: {
    '[alignment]': 'android ? undefined : alignment()',
    '[spacing]': 'android ? undefined : spacing()',
    '[horizontalArrangement]': 'android ? spacedBy(spacing()) : undefined',
    '[verticalAlignment]': 'android ? composeAlignment(alignment()) : undefined',
    '[modifiers]': 'modifiers()',
  },
})
export class UiHStack {
  protected readonly nativeView = nativeView();
  readonly alignment = input<'top' | 'center' | 'bottom' | 'firstTextBaseline'>();
  readonly spacing = input<number>(undefined, { transform: optionalNumber });
  readonly modifiers = input<readonly UiModifier[]>();

  protected readonly android = nativePlatform() === 'android';
  protected readonly spacedBy = spacedBy;
  protected composeAlignment(
    alignment: 'top' | 'center' | 'bottom' | 'firstTextBaseline' | undefined,
  ) {
    return alignment === 'top' || alignment === 'bottom' ? alignment : 'center';
  }
}

function spacedBy(spacing: number | undefined) {
  return spacing === undefined ? undefined : { spacedBy: Math.round(spacing) };
}

/** A SwiftUI `Spacer`: the room left over in its stack. */
@Component({
  selector: 'ui-spacer',
  template: '',
  host: { '[modifiers]': 'modifiers()' },
})
export class UiSpacer {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();
}

/** Where `ui-zstack` puts its layers, as SwiftUI names it. */
export type UiZStackAlignment =
  | 'center'
  | 'leading'
  | 'trailing'
  | 'top'
  | 'bottom'
  | 'topLeading'
  | 'topTrailing'
  | 'bottomLeading'
  | 'bottomTrailing';

/** The same place, as Compose's `Box` names it. */
const CONTENT_ALIGNMENT: Record<UiZStackAlignment, string> = {
  center: 'center',
  leading: 'centerStart',
  trailing: 'centerEnd',
  top: 'topCenter',
  bottom: 'bottomCenter',
  topLeading: 'topStart',
  topTrailing: 'topEnd',
  bottomLeading: 'bottomStart',
  bottomTrailing: 'bottomEnd',
};

/**
 * A SwiftUI `ZStack`: its children drawn over one another, the first at the back. On Android,
 * Compose's `Box`, centred, as SwiftUI's is, unless `alignment` says otherwise.
 */
@Component({
  selector: 'ui-zstack',
  template: '<ng-content />',
  host: {
    '[alignment]': 'android ? undefined : alignment()',
    '[contentAlignment]': 'android ? contentAlignment[alignment() ?? "center"] : undefined',
    '[modifiers]': 'modifiers()',
  },
})
export class UiZStack {
  protected readonly nativeView = nativeView();
  readonly alignment = input<UiZStackAlignment>();
  readonly modifiers = input<readonly UiModifier[]>();

  protected readonly android = nativePlatform() === 'android';
  protected readonly contentAlignment = CONTENT_ALIGNMENT;
}

/** A SwiftUI `Rectangle`, filling the space it is given. Colour it with `foregroundStyle`. */
@Component({
  selector: 'ui-rectangle',
  template: '',
  host: { '[modifiers]': 'modifiers()' },
})
export class UiRectangle {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();
}

/** A SwiftUI `RoundedRectangle`, its corners rounded by `cornerRadius`. */
@Component({
  selector: 'ui-rounded-rectangle',
  template: '',
  host: { '[cornerRadius]': 'cornerRadius()', '[modifiers]': 'modifiers()' },
})
export class UiRoundedRectangle {
  protected readonly nativeView = nativeView();
  readonly cornerRadius = input<number>(undefined, { transform: optionalNumber });
  readonly modifiers = input<readonly UiModifier[]>();
}

/** A SwiftUI `UnevenRoundedRectangle`: a rectangle with a radius of its own for each corner. */
@Component({
  selector: 'ui-uneven-rounded-rectangle',
  template: '',
  host: {
    '[topLeadingRadius]': 'topLeadingRadius()',
    '[topTrailingRadius]': 'topTrailingRadius()',
    '[bottomLeadingRadius]': 'bottomLeadingRadius()',
    '[bottomTrailingRadius]': 'bottomTrailingRadius()',
    '[modifiers]': 'modifiers()',
  },
})
export class UiUnevenRoundedRectangle {
  protected readonly nativeView = nativeView();
  readonly topLeadingRadius = input<number>(undefined, { transform: optionalNumber });
  readonly topTrailingRadius = input<number>(undefined, { transform: optionalNumber });
  readonly bottomLeadingRadius = input<number>(undefined, { transform: optionalNumber });
  readonly bottomTrailingRadius = input<number>(undefined, { transform: optionalNumber });
  readonly modifiers = input<readonly UiModifier[]>();
}

/** A SwiftUI `Capsule`: a rectangle with fully rounded ends. */
@Component({
  selector: 'ui-capsule',
  template: '',
  host: { '[cornerStyle]': 'cornerStyle()', '[modifiers]': 'modifiers()' },
})
export class UiCapsule {
  protected readonly nativeView = nativeView();
  readonly cornerStyle = input<'continuous' | 'circular'>();
  readonly modifiers = input<readonly UiModifier[]>();
}

/** A SwiftUI `Circle`, as large as fits the space it is given. */
@Component({
  selector: 'ui-circle',
  template: '',
  host: { '[modifiers]': 'modifiers()' },
})
export class UiCircle {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();
}

/** A SwiftUI `Ellipse`, filling the space it is given. */
@Component({
  selector: 'ui-ellipse',
  template: '',
  host: { '[modifiers]': 'modifiers()' },
})
export class UiEllipse {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();
}

/**
 * WidgetKit's `AccessoryWidgetBackground`: the system's backdrop for a lock screen widget, the
 * translucent disc or panel behind its content.
 */
@Component({
  selector: 'ui-accessory-widget-background',
  template: '',
  host: { '[modifiers]': 'modifiers()' },
})
export class UiAccessoryWidgetBackground {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();
}

/** A SwiftUI `Label`: a title beside an SF Symbol. */
@Component({
  selector: 'ui-label',
  imports: [UiImage, UiSlot],
  template: `@if (iconColor(); as color) {
    <ui-slot name="icon"><ui-image [systemName]="systemImage()" [modifiers]="[color]" /></ui-slot>
  }`,
  host: {
    '[title]': 'title()',
    '[systemImage]': 'systemImage()',
    '[modifiers]': 'modifiers()',
  },
})
export class UiLabel {
  protected readonly nativeView = nativeView();
  readonly title = input<string>();
  /** An SF Symbol name. */
  readonly systemImage = input<string>();
  /**
   * The colour of the symbol alone, drawn as the label's icon in that colour, since SwiftUI's
   * label takes no colour. The `foregroundStyle` modifier colours the title too.
   */
  readonly color = input<string>();
  readonly modifiers = input<readonly UiModifier[]>();

  /** The icon's colour, when there is a symbol to draw in it. */
  protected readonly iconColor = computed(() =>
    this.systemImage() === undefined ? undefined : foregroundColor(this.color()),
  );
}

/**
 * A SwiftUI `Link`: opens `destination`, a URL, when tapped. It shows `label`, or the views
 * written inside it. In a widget, a link is how a tap opens the app at a deep link.
 */
@Component({
  selector: 'ui-link',
  template: '<ng-content />',
  host: {
    '[destination]': 'destination()',
    '[label]': 'label()',
    '[modifiers]': 'modifiers()',
  },
})
export class UiLink {
  protected readonly nativeView = nativeView();
  readonly destination = input.required<string>();
  readonly label = input<string>();
  readonly modifiers = input<readonly UiModifier[]>();
}

/** A SwiftUI `LabeledContent`: a label, and its content beside it. */
@Component({
  selector: 'ui-labeled-content',
  imports: [UiSlot],
  template: '<ui-slot name="content"><ng-content /></ui-slot>',
  host: { '[label]': 'label()', '[modifiers]': 'modifiers()' },
})
export class UiLabeledContent {
  protected readonly nativeView = nativeView();
  readonly label = input<string>();
  readonly modifiers = input<readonly UiModifier[]>();
}

/** A SwiftUI `Form`: settings-style grouped rows. */
@Component({
  selector: 'ui-form',
  template: '<ng-content />',
  host: { '[modifiers]': 'modifiers()' },
})
export class UiForm {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();
}

/**
 * A SwiftUI `Section` of a form or a list, under `title`, iOS only. A `<ui-slot name="header">`
 * is its header in place of a `title`, and a `<ui-slot name="footer">` is the note under its rows.
 * When both a non-empty `title` and a header slot are set, `@expo/ui`'s `SectionView` draws the
 * `title` and drops the slot; an empty `title` counts as unset. The slot's `name` is written as it is,
 * not bound, as that is what picks it out of the rows.
 */
@Component({
  selector: 'ui-section',
  imports: [UiSlot],
  template: `<ng-content select="ui-slot[name=header]" />
    <ui-slot name="content"><ng-content /></ui-slot>
    <ng-content select="ui-slot[name=footer]" />`,
  host: { '[title]': 'title()', '[modifiers]': 'modifiers()' },
  providers: [{ provide: MENU_ENTRY, useExisting: forwardRef(() => UiSection) }],
})
export class UiSection {
  protected readonly nativeView = nativeView();
  readonly title = input<string>();
  readonly modifiers = input<readonly UiModifier[]>();
  /** Its buttons and dividers, for the dropdown menu a `ui-menu` is on Android. */
  readonly entries = contentChildren(MENU_ENTRY);
}

/**
 * A SwiftUI `Group`, iOS only: its children as they are, with no layout of its own. What it is for
 * is `modifiers` that belong to several views at once, or to content that takes none itself, as a
 * sheet's presentation modifiers go on a group around a `ui-view-host`.
 */
@Component({
  selector: 'ui-group',
  template: '<ng-content />',
  host: { '[modifiers]': 'modifiers()' },
})
export class UiGroup {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();
}

/**
 * A SwiftUI `NavigationStack`, iOS only: the bar a `ui-toolbar` inside it puts its items in, and
 * that a `navigationTitle` modifier on its content titles.
 */
@Component({
  selector: 'ui-navigation-stack',
  template: '<ng-content />',
  host: { '[modifiers]': 'modifiers()' },
})
export class UiNavigationStack {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();
}

/**
 * SwiftUI's `toolbar`, iOS only. Its children are the view the toolbar belongs to, and its items go
 * in `<ui-slot name="content">`, each a `ui-toolbar-item`. It shows in the bar of the
 * `ui-navigation-stack` around it.
 */
@Component({
  selector: 'ui-toolbar',
  template: '<ng-content />',
  host: { '[modifiers]': 'modifiers()' },
})
export class UiToolbar {
  protected readonly nativeView = nativeView();
  readonly modifiers = input<readonly UiModifier[]>();
}

/** Where a `ui-toolbar-item` sits, as SwiftUI's `ToolbarItemPlacement` names them. */
export type UiToolbarItemPlacement =
  | 'automatic'
  | 'principal'
  | 'navigation'
  | 'primaryAction'
  | 'secondaryAction'
  | 'status'
  | 'confirmationAction'
  | 'cancellationAction'
  | 'destructiveAction'
  | 'keyboard'
  | 'topBarLeading'
  | 'topBarTrailing'
  | 'topBarPinnedTrailing'
  | 'largeTitle'
  | 'bottomBar';

/**
 * One item of a `ui-toolbar`, SwiftUI's `ToolbarItem`: a `ui-button`, or a `ui-text` as a title
 * with `placement="principal"`. Unplaced, SwiftUI places it. A placement the OS does not have is
 * read as `automatic`.
 *
 * Written inside a `ui-bottom-sheet` it goes in the sheet's own toolbar, which is how a sheet
 * shows the system's close button.
 */
@Component({
  selector: 'ui-toolbar-item',
  template: '<ng-content />',
  host: { '[name]': '"item"', '[extraProps]': 'extraProps()' },
})
export class UiToolbarItem {
  protected readonly nativeView = nativeView();
  readonly placement = input<UiToolbarItemPlacement>();
  /** How readily the item gives up its place when the bar runs out of room, from iOS 27. */
  readonly visibilityPriority = input<'automatic' | 'low' | 'high'>();

  /** What the slot tells the toolbar about itself: only what is set, so SwiftUI decides the rest. */
  protected readonly extraProps = computed(() => {
    const placement = this.placement();
    const visibilityPriority = this.visibilityPriority();
    if (!placement && !visibilityPriority) return undefined;
    return { ...(placement && { placement }), ...(visibilityPriority && { visibilityPriority }) };
  });
}

/**
 * A height a SwiftUI sheet rests at, as `@expo/ui`'s `PresentationDetent`: about half the screen,
 * all of it, a fraction of it from 0 to 1, or a height in points.
 */
export type UiPresentationDetent =
  'medium' | 'large' | { readonly fraction: number } | { readonly height: number };

/**
 * Whether the screen behind a SwiftUI sheet takes touches, as `presentationBackgroundInteraction`
 * says it: as the system decides, always, never, or while the sheet rests at or below a detent.
 */
export type UiBottomSheetBackgroundInteraction =
  'automatic' | 'enabled' | 'disabled' | { readonly upThrough: UiPresentationDetent };

/** The detents of a sheet given none and not sized to its content. */
const HALF_AND_FULL: readonly UiPresentationDetent[] = ['medium', 'large'];

/** The functions `@expo/ui` defines on Compose's sheet, called with the view's tag as `this`. */
export interface UiBottomSheetViewFunctions {
  /** Slides the sheet away, answering once it has gone. */
  hide?(this: { nativeTag: number }): Promise<void>;
}

/** The window's width as the engine knows it, or undefined before the platform has said. */
function windowWidth(): Signal<number | undefined> {
  const node = inject(ElementRef).nativeElement as HostNode;
  const engine = (node.engine ?? inject(HostEngine)) as Partial<
    Pick<Engine, 'viewport' | 'watchViewport'>
  >;
  const read = () => engine.viewport?.width || undefined;
  const width = signal(read());
  const stop = engine.watchViewport?.(() => width.set(read()));
  if (stop) inject(DestroyRef).onDestroy(stop);
  return width;
}

/**
 * A sheet that slides up from the bottom of the screen, opened from any component: SwiftUI's on
 * iOS, Material's on Android.
 *
 * ```html
 * <ui-bottom-sheet [(open)]="sorting" fitToContents>
 *   <app-sort-options (done)="sorting.set(false)" />
 * </ui-bottom-sheet>
 * ```
 *
 * `open` presents and dismisses it, and is written back when the user dismisses it. Its content is
 * what is written inside it, the app's own components, in the tree while the sheet is on screen.
 *
 * A `ui-toolbar-item` written inside it is not content: on iOS it goes in a toolbar of the sheet's
 * own, in a bar across its top, which is where the system's close button belongs.
 *
 * ```html
 * <ui-bottom-sheet [(open)]="sorting">
 *   <ui-toolbar-item placement="cancellationAction">
 *     <ui-button role="close" (buttonPress)="sorting.set(false)" />
 *   </ui-toolbar-item>
 *   <app-sort-options />
 * </ui-bottom-sheet>
 * ```
 *
 * Compose's sheet has no toolbar, so Android draws no item. Nor does an iOS build whose `@expo/ui`
 * is older than 57.0.20, which Expo Go's can be: it warns, and shows the sheet without one.
 *
 * The two platforms drive a sheet differently, and this is where that difference ends. SwiftUI's
 * stays in the tree and is presented by `isPresented`, reporting `isPresentedChange` and
 * `dismiss`. Compose's shows for as long as it is in the tree, and reports `dismissRequest`.
 *
 * Unlike the other components here, the element this is mounted on is a plain view, which takes
 * no room and needs no `ui-host` around it. The sheet is inside it, wrapped as `@expo/ui`'s own
 * React component wraps one: a `ui-host`, the sheet, on iOS a `ui-group` that carries the
 * presentation modifiers, and a `ui-view-host` holding the one view the content goes in. Where the
 * build has SwiftUI's toolbar and the sheet is not sized to its content, the view host is in a
 * `ui-navigation-stack` under the group, over a `ui-toolbar` that holds the items.
 */
@Component({
  selector: 'ui-bottom-sheet',
  imports: [
    UiBottomSheetContent,
    UiBottomSheetView,
    UiGroup,
    UiHost,
    UiNavigationStack,
    UiSlot,
    UiSpacer,
    UiToolbar,
    UiViewHost,
    UiZStack,
  ],
  template: `
    <ng-template #content><ng-content /></ng-template>
    @if (swiftUI) {
      <ui-host style="position: absolute" pointerEvents="none" [style.width.px]="width()">
        <ui-bottom-sheet-view
          #sheet
          [isPresented]="open()"
          [fitToContents]="fits()"
          (isPresentedChange)="presented($event)"
          (dismiss)="gone($event)"
        >
          @if (mounted()) {
            <ui-group [modifiers]="presentation()">
              @if (stacked()) {
                <ui-navigation-stack>
                  <ui-zstack [modifiers]="modifiers()">
                    <ui-toolbar [modifiers]="inlineTitle">
                      <ui-spacer />
                      <ui-slot name="content"><ng-content select="ui-toolbar-item" /></ui-slot>
                    </ui-toolbar>
                    <ui-view-host layoutRoot [matchContents]="fits() || undefined">
                      <ui-bottom-sheet-content [style]="body()" [content]="content" />
                    </ui-view-host>
                  </ui-zstack>
                </ui-navigation-stack>
              } @else {
                <ui-view-host layoutRoot [matchContents]="fits() || undefined">
                  <ui-bottom-sheet-content [style]="body()" [content]="content" />
                </ui-view-host>
              }
            </ui-group>
          }
        </ui-bottom-sheet-view>
      </ui-host>
    } @else if (mounted()) {
      <ui-host style="position: absolute" pointerEvents="none" [style.width.px]="width()">
        <ui-bottom-sheet-view
          #sheet
          [showDragHandle]="showDragIndicator()"
          [containerColor]="color()"
          [scrimColor]="scrimColor()"
          [skipPartiallyExpanded]="fits()"
          [sheetGesturesEnabled]="!interactiveDismissDisabled()"
          [properties]="dismissal()"
          (dismissRequest)="dismissRequested($event)"
        >
          <ui-view-host layoutRoot [matchContents]="fits() || undefined">
            <ui-bottom-sheet-content [style]="body()" [content]="content" />
          </ui-view-host>
        </ui-bottom-sheet-view>
      </ui-host>
    }
  `,
  host: { '[style.position]': '"absolute"' },
})
export class UiBottomSheet {
  /**
   * The functions of Compose's sheet, none of them on iOS, or null where `@expo/ui` is not in the
   * build and there is no sheet. Overridden in a test to hide a sheet without a device.
   */
  static readonly SOURCE = new InjectionToken<UiBottomSheetViewFunctions | null>(
    'angular-native.bottomSheetSource',
    {
      factory: () =>
        optional(() => {
          const core = require('expo') as typeof import('expo');
          const module = core.requireOptionalNativeModule<{
            ViewPrototypes?: Record<string, UiBottomSheetViewFunctions>;
          }>('ExpoUI');
          return module ? (module.ViewPrototypes?.['ExpoUI_ModalBottomSheetView'] ?? {}) : null;
        }),
    },
  );

  /**
   * Whether the build has SwiftUI's toolbar. `@expo/ui` has had it since 57.0.20, and Expo Go has
   * the version its SDK shipped with. A SwiftUI view under one the build lacks is a crash, so a
   * sheet there leaves its toolbar out. Overridden in a test.
   */
  static readonly TOOLBAR = new InjectionToken<boolean>('angular-native.bottomSheetToolbar', {
    factory: () => {
      const expo = (
        globalThis as { expo?: { getViewConfig?(module: string, view: string): unknown } }
      ).expo;
      return ['NavigationStackView', 'ToolbarView'].every(
        (view) => optional(() => expo?.getViewConfig?.('ExpoUI', view)) != null,
      );
    },
  });

  private readonly functions = inject(UiBottomSheet.SOURCE);
  private readonly toolbarInBuild = inject(UiBottomSheet.TOOLBAR);
  private readonly engine = inject(Engine, { optional: true });
  private readonly injector = inject(Injector);
  private readonly sheet = viewChild<unknown, ElementRef<EngineNode>>('sheet', {
    read: ElementRef,
  });

  /** Whether the sheet is on screen. Written back as false when the user dismisses it. */
  readonly open = model(false);
  /**
   * The sheet is as tall as its content. Without it the sheet rests at half the screen's height
   * and drags up to all of it. Read as the sheet opens. A sheet with a toolbar on iOS is not
   * sized to its content: it rests at its `detents`, or at half and full height.
   */
  readonly fitToContents = input(false, { transform: booleanAttribute });
  /**
   * The heights the sheet rests at, iOS only: SwiftUI's `presentationDetents`. Compose's sheet has
   * a half and a full height and no others, so Android takes no notice of this. On iOS a sheet
   * given detents rests at them rather than at the height of its content, whatever `fitToContents`
   * says, as `@expo/ui`'s own sheets do. None, or an empty list, is the sheet without them.
   */
  readonly detents = input<readonly UiPresentationDetent[]>();
  /** Whether the grabber shows at the top of the sheet. */
  readonly showDragIndicator = input(true, { transform: booleanOr(true) });
  /**
   * The colour of the sheet behind its content: SwiftUI's `presentationBackground` on iOS, where
   * a sheet below its full height is otherwise drawn as glass, and Compose's `containerColor` on
   * Android. Over a `background-color` the element has from CSS, which colours the sheet the same
   * way. Neither is the sheet as the system draws it.
   */
  readonly backgroundColor = input<string>();
  /**
   * The colour of the scrim that dims the screen behind the sheet, Android only: Compose's
   * `scrimColor`, such as a stronger one in dark mode or behind a sheet opened from another. Unset,
   * Material's default. SwiftUI has no scrim colour, so iOS takes no notice of it.
   */
  readonly scrimColor = input<string>();
  /**
   * The user cannot dismiss the sheet; only `open` closes it. On iOS it is SwiftUI's
   * `interactiveDismissDisabled`: a swipe down takes the sheet to its smallest detent and no
   * further, and a tap outside it does nothing. On Android a swipe, the back button and a tap
   * outside the sheet are all turned off, as `@expo/ui`'s own sheet does; Compose's sheet has no
   * way to keep the drag between its heights without the swipe that dismisses it, so that drag is
   * off too.
   */
  readonly interactiveDismissDisabled = input(false, { transform: booleanAttribute });
  /**
   * Whether the screen behind the sheet takes touches, iOS 16.4 and later only: SwiftUI's
   * `presentationBackgroundInteraction`. `'enabled'` always, `'disabled'` never, `'automatic'` as
   * the system decides, and `{ upThrough: 'medium' }` while the sheet rests at that detent or
   * below it, which should be one of its `detents`. Unset, SwiftUI decides. Android has no
   * equivalent: Compose's sheet is in a window of its own over the screen, which takes no touch
   * while it shows.
   */
  readonly backgroundInteraction = input<UiBottomSheetBackgroundInteraction>();
  /**
   * More SwiftUI modifiers, iOS only, for presentation modifiers such as `presentationCornerRadius`
   * and for ones that apply to the content, such as `ignoreSafeArea`. Where the content is in a
   * navigation stack (the build has SwiftUI's toolbar and the sheet is not sized to its content)
   * they are on the `ui-zstack` inside that stack, since the stack sets up the safe area again for
   * what is inside it, and a content modifier such as `background` or `padding` applies below the
   * sheet's bar, where it has one. Otherwise they are after the sheet's own on the `ui-group`
   * around its content. Android takes no notice of them.
   */
  readonly modifiers = input<readonly UiModifier[]>();
  /**
   * The sheet has finished closing, whether the user dismissed it or `open` was set false: the
   * moment another sheet or a dialog can be presented.
   */
  readonly dismissed = output<void>();

  /** The toolbar items written inside the sheet, which give it a bar to hold them. */
  private readonly toolbarItems = contentChildren(UiToolbarItem);
  /** Whether the sheet has a toolbar: it has items for one, and the build has the views. */
  protected readonly toolbar = computed(
    () => this.toolbarInBuild && this.toolbarItems().length > 0,
  );

  /**
   * A sheet's bar never shows a large title, but a navigation stack leaves room for one under its
   * bar. `@expo/ui` has no modifier for the title's display mode, so `@ng-native/expo` registers
   * one natively, in a build with `@expo/ui`. One without it, Expo Go's, ignores the modifier.
   */
  protected readonly inlineTitle: readonly UiModifier[] = [
    { $type: 'ngNativeInlineNavigationTitle' },
  ];

  /**
   * SwiftUI's sheet (iOS's, and the macOS host's, which draws expo/ui's iOS views) stays in the
   * tree; Compose's is there while it shows.
   */
  protected readonly swiftUI = isApplePlatform();
  protected readonly width = windowWidth();

  /**
   * Whether the content is in the tree: from when the sheet opens until it has gone, which is
   * after `open` turns false, so that it slides away with its content still in it.
   */
  protected readonly mounted = linkedSignal<boolean, boolean>({
    source: this.open,
    computation: (open, previous) => open || (previous?.value ?? false),
  });

  /**
   * Whether the sheet is sized to its content, as it opened: a view host takes its sizing once,
   * as it mounts. SwiftUI's sheet is not where it has detents to rest at, nor where it has a
   * toolbar: a navigation stack fills what it is given, and the bar is no part of the content.
   * A toolbar that comes or goes while such a sheet is open is followed, since the view host is
   * made again around it.
   */
  protected readonly fits = computed(() => {
    this.mounted();
    const toolbar = this.toolbar();
    return untracked(
      () => this.fitToContents() && !(this.swiftUI && (this.detents()?.length || toolbar)),
    );
  });

  /**
   * Whether the content is in a navigation stack, beside a toolbar: wherever the build has one and
   * the sheet is not sized to its content, items or none, so that an item coming or going never
   * makes the view host again. `@expo/ui`'s view host takes its content's touches as it appears and
   * gives them up as it disappears, and one made again around the same content appears before the
   * old one has gone, leaving the content none. A stack with no item draws no bar. The toolbar is
   * beside the view host rather than around it, since SwiftUI makes the view a toolbar is on again
   * as its items change.
   */
  protected readonly stacked = computed(() => this.toolbarInBuild && !this.fits());

  /**
   * SwiftUI reads how a sheet is presented from modifiers on its content, not from props. The
   * detents of a sheet not sized to its content are followed while it is open.
   */
  protected readonly presentation = computed<readonly UiModifier[]>(() => [
    this.fits()
      ? { $type: 'presentationSizing', sizing: 'fitted' }
      : {
          $type: 'presentationDetents',
          detents: this.detents()?.length ? this.detents() : HALF_AND_FULL,
        },
    {
      $type: 'presentationDragIndicator',
      visibility: this.showDragIndicator() ? 'visible' : 'hidden',
    },
    ...this.background(),
    ...(this.interactiveDismissDisabled()
      ? [{ $type: 'interactiveDismissDisabled', isDisabled: true }]
      : []),
    ...this.interaction(),
    ...(this.stacked() ? [] : (this.modifiers() ?? [])),
  ]);

  /** Whether the screen behind the sheet takes touches, in `@expo/ui`'s shape, where one is set. */
  private readonly interaction = computed<readonly UiModifier[]>(() => {
    const given = this.backgroundInteraction();
    if (given === undefined) return [];
    const $type = 'presentationBackgroundInteraction';
    return typeof given === 'string'
      ? [{ $type, interactionType: given }]
      : [{ $type, interactionType: 'enabledUpThrough', detent: given.upThrough }];
  });

  /**
   * How Compose's sheet may be dismissed other than by a swipe. Always committed, so that turning
   * `interactiveDismissDisabled` off again reaches native.
   */
  protected readonly dismissal = computed(() => {
    const dismissible = !this.interactiveDismissDisabled();
    return { shouldDismissOnBackPress: dismissible, shouldDismissOnClickOutside: dismissible };
  });

  /** The `background-color` the element has from CSS, which the sheet draws rather than it. */
  private readonly painted = signal<unknown>(undefined);

  /** The sheet's colour: the input's, or else the element's from CSS. */
  protected readonly color = computed(() => this.backgroundColor() || this.painted() || undefined);

  /**
   * The sheet's own background, a colour converted as any colour is, where one is given. As a
   * shape style for `@expo/ui` 57.0.17 and later, and as the plain colour the versions before it
   * read, Expo Go's among them. Each ignores the other's field.
   */
  private readonly background = computed<readonly UiModifier[]>(() => {
    const given = this.color();
    if (given === undefined) return [];
    const color = this.engine?.color(given) ?? given;
    return [{ $type: 'presentationBackground', style: { type: 'color', color }, color }];
  });

  /**
   * The one view a view host holds. Sized to its content it needs a width of its own, the
   * window's; otherwise it fills the height the sheet gives it.
   */
  protected readonly body = computed(() =>
    this.fits() ? { width: this.width() } : { flexGrow: 1, height: 0 },
  );

  /** Whether `open` has turned false on a sheet that has yet to go. */
  private closing = false;
  /** Whether Compose is sliding the sheet away. */
  private hiding = false;

  constructor() {
    effect(() => {
      if (!this.open()) untracked(() => this.close());
    });
    const host = inject<ElementRef<EngineNode>>(ElementRef).nativeElement;
    const stop = this.engine?.takePaint?.(host, (color) => this.painted.set(color));
    if (stop) inject(DestroyRef).onDestroy(stop);
    if (this.swiftUI && !this.toolbarInBuild) {
      const warned = effect(() => {
        if (!this.toolbarItems().length) return;
        console.warn(
          '[angular-native] A ui-toolbar-item in a ui-bottom-sheet needs @expo/ui 57.0.20 or ' +
            'later in the native build. This build has no SwiftUI toolbar, as Expo Go may not, ' +
            'so the sheet is shown without the item.',
        );
        warned.destroy();
      });
    }
  }

  protected presented(event: UiBottomSheetPresentedEvent): void {
    if (!this.own(event)) return;
    const isPresented: unknown = event.nativeEvent?.isPresented;
    if (typeof isPresented === 'boolean') this.open.set(isPresented);
  }

  protected dismissRequested(event: NativeSyntheticEvent): void {
    if (this.own(event)) this.open.set(false);
  }

  /**
   * SwiftUI has finished dismissing the sheet. After a swipe it says so before it reports that the
   * sheet is no longer presented, so a sheet that has gone while `open`, and was not closing, is
   * one the user dismissed.
   */
  protected gone(event: NativeSyntheticEvent): void {
    if (!this.own(event)) return;
    if (!this.closing) this.open.set(false);
    this.finish();
  }

  /**
   * Whether an event is this sheet's own, which it then stops. Events bubble, so a `dismiss` from
   * a modal in the content arrives here too, and the sheet's own would go on to a listener around
   * it.
   */
  private own(event: NativeSyntheticEvent): boolean {
    const target = event.target;
    if (target != null && target !== this.sheet()?.nativeElement) return false;
    event.stopPropagation();
    return true;
  }

  /**
   * `open` turned false. SwiftUI dismisses its sheet on the prop, and says when it has gone.
   * Compose shows a sheet for as long as it is in the tree, so one taken out is gone at once:
   * its `hide` slides it away first, as `@expo/ui`'s own component calls it before unmounting.
   */
  private close(): void {
    if (!this.mounted()) return;
    // No `@expo/ui` in the build: no sheet is there to slide away, or to say that it has.
    if (!this.functions) return this.finish();
    this.closing = true;
    if (this.swiftUI || this.hiding) return;
    const node = this.sheet()?.nativeElement;
    const nativeTag = node ? (this.engine?.tagOf(node) ?? null) : null;
    const hidden =
      nativeTag === null ? undefined : optional(() => this.functions?.hide?.call({ nativeTag }));
    if (!hidden) return this.finish();
    this.hiding = true;
    const done = () => {
      this.hiding = false;
      this.finish();
    };
    hidden.then(done, done);
  }

  /** The sheet has gone: its content leaves the tree. */
  private finish(): void {
    this.closing = false;
    if (!this.mounted()) return;
    if (!this.open()) {
      this.mounted.set(false);
      this.dismissed.emit();
      return;
    }
    // Opened again before it had gone. SwiftUI presents the sheet it still has; Compose hid the
    // one it was asked to, and shows a sheet only as it enters the tree.
    if (this.swiftUI) return;
    this.mounted.set(false);
    afterNextRender(() => this.mounted.set(this.open()), { injector: this.injector });
  }
}
