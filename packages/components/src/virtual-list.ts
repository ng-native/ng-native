import {
  Component,
  DestroyRef,
  Directive,
  ElementRef,
  TemplateRef,
  afterEveryRender,
  booleanAttribute,
  computed,
  contentChild,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  type HostNode,
  type NativeSyntheticEvent,
  type StaticTransform,
  nativePlatform,
  nextFrame,
} from '@ng-native/fabric';
import { IN_FORM_SHEET } from '@ng-native/device';
import type { Size } from './events.ts';
import { HeightIndex } from './height-index.ts';
import { type KeyboardShouldPersistTaps, dismissKeyboardOnTap } from './keyboard-taps.ts';
import { RefreshControl } from './refresh-control.ts';
import { StickyRows } from './sticky-rows.ts';
import { TemplateSlot } from './template-slot.ts';
import { ZeroSizeWarning, checksZeroSize, written } from './zero-size-warning.ts';
import { View } from './view.ts';
import { VIRTUAL_LIST_LAYOUT } from './virtual-list-layout.ts';
import { VIRTUAL_LIST_STICKY } from './virtual-list-sticky.ts';
import { ScrollViewProps } from './scroll-view-props.ts';
import { numberOr } from './transforms.ts';

/** One rendered row: the item, its index, and a stable style object for its slot. */
export interface VirtualRow<T> {
  readonly index: number;
  /**
   * A key that a row keeps while its item stays in the window, and that passes to a row arriving
   * once it has left. `track row.slot` recycles rows: the view of a row scrolling out is reused for
   * the one scrolling in, with only its bindings updated, rather than one destroyed and one created
   * each time. A slot follows its item, not its position, so an insert above the window moves no
   * row to another item.
   */
  readonly slot: number;
  /**
   * The item's identity, from `keyExtractor`, or the item itself without one. `track row.key`
   * gives each item a view of its own for as long as it is in the window and never recycles one,
   * which is what a row holding state of its own, or animating, needs.
   */
  readonly key: unknown;
  readonly item: T;
  readonly style: Record<string, unknown>;
  /**
   * A slot kept rendered but hidden, still bound to the last item it showed, so the next row of
   * its type to arrive reuses its views instead of building them. Always last in the window.
   */
  readonly parked?: true;
}

/**
 * Space around the rows, inside the scrolling content: one number for every side, or a side each,
 * as FlatList's `contentContainerStyle` padding.
 */
export type VirtualListPadding =
  | number
  | {
      readonly top?: number;
      readonly right?: number;
      readonly bottom?: number;
      readonly left?: number;
    };

/** The padding on each side, in points. */
interface Edges {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** A row height: one for every row, or one per item. */
export type VirtualItemHeight<T> = number | ((item: T, index: number) => number);

/**
 * Keep what is on screen where it is when rows are added or removed before it, as
 * `ScrollView`'s `maintainVisibleContentPosition` does in React Native.
 */
export interface VirtualListVisiblePosition {
  /** Rows before this index are never what the position is held by. Defaults to 0. */
  readonly minIndexForVisible?: number;
  /**
   * Within this many points of the start, show what arrived instead of holding position: a feed
   * at its top scrolls to the new posts, a chat at its newest message follows the next one.
   */
  readonly autoscrollToTopThreshold?: number;
}

/** What a separator template is given: the rows either side of it, as FlatList's `leadingItem`. */
export interface VirtualListSeparatorContext<T> {
  readonly $implicit: T;
  readonly leadingItem: T;
  readonly trailingItem: T;
  readonly leadingIndex: number;
}

/**
 * Marks the template drawn between two rows: `<ng-template virtualListSeparator let-leading>`.
 * FlatList's `ItemSeparatorComponent`.
 */
@Directive({ selector: 'ng-template[virtualListSeparator]' })
export class VirtualListSeparator<T = unknown> {
  readonly template = inject<TemplateRef<VirtualListSeparatorContext<T>>>(TemplateRef);

  static ngTemplateContextGuard<T>(
    _directive: VirtualListSeparator<T>,
    context: unknown,
  ): context is VirtualListSeparatorContext<T> {
    return true;
  }
}

/** One separator the list is drawing: its slot, and what its template is told. */
interface Gap<T> {
  readonly index: number;
  readonly style: Record<string, unknown>;
  readonly context: VirtualListSeparatorContext<T>;
}

/**
 * A parked slot: out of the flow, out of sight and out of reach, with its view kept to be used
 * again. Not `display: none`, which is an element with no view. A screen reader passes over a
 * view with no opacity, and `VirtualListRow` says so outright where a row uses it. Moved off the
 * list as well, since `pointer-events: none` is CSS's: something inside a row with a
 * `pointer-events` of its own would still take a touch where the row was left.
 */
const PARKED: Record<string, unknown> = Object.freeze({
  position: 'absolute',
  opacity: 0,
  pointerEvents: 'none',
  transform: 'translateX(-100000px)',
});

/** How many hidden slots of each row type are kept ready for reuse. */
const PARK_LIMIT = 6;

/** The style of a row that sizes itself and needs nothing else: in flow, where it falls. */
const IN_FLOW: Record<string, unknown> = Object.freeze({});

/** Points of drift below which a held position is left alone, as UIKit rounds to half-points. */
const HOLD_TOLERANCE = 0.5;
/**
 * How long the JS thread has to be free of window changes before the window grows another
 * viewport: FlatList's `updateCellsBatchingPeriod`.
 */
const FILL_BATCH_MS = 50;
/** How long without a scroll event counts as the scroll having stopped. */
const PAUSE_MS = 200;
/**
 * How long a scroll the app makes waits for the render its handler schedules. Angular starts that
 * from a timer of zero or the next frame, whichever is first, so this one is due after it.
 */
const ASKED_MS = 50;

/**
 * Wait until Android has mounted what was rendered in this task. Its views are queued by the time
 * the first frame's callback runs, and each frame mounts them before it runs any callback, so
 * they are mounted by the second's.
 */
const framesToMount = async (): Promise<void> => {
  await nextFrame();
  await nextFrame();
};

/** The row a held position is held by: its key, and how far into it the viewport starts. */
interface Anchor<T> {
  readonly key: unknown;
  readonly within: number;
  /** The items the anchor was taken against, to look for a successor in if its row goes. */
  readonly items: readonly T[];
  readonly index: number;
}

/** A scroll the app made, and what it was made against. */
interface AskedScroll<T> {
  command: 'scrollTo' | 'scrollToEnd';
  animated: boolean;
  /** Where it was going, in the rows' own space, no further than the rows native had. */
  landing: number;
  items: readonly T[];
  /** Make it again. */
  send: () => void;
}

/** No row takes a line to itself but the sticky ones. */
const noFullLine = (): boolean => false;

/**
 * Items in columns: the line each item is on, and the first item of each line. A sticky row takes
 * a line to itself, as does a row the layout says is a full line, so lines are not every `columns`
 * items once there is one.
 */
interface Lines {
  readonly of: Int32Array;
  readonly starts: readonly number[];
  /** 1 for a row with a line to itself. */
  readonly alone: Uint8Array;
}

/** What the window is built from: the visible row and the edges of what is rendered. */
interface Span {
  readonly first: number;
  readonly last: number;
}

/**
 * Windowed list: a native scroll view whose content is sized to the full list, with only the
 * visible slice rendered. Commits as `RCTScrollView`.
 *
 * RN's FlatList, SectionList and VirtualizedList are a large React component tree, and none of
 * it is reachable. This is the small equivalent. Angular's own `@for` does the rendering, so
 * tracking, reuse and destruction all behave normally, and the loop stays in the caller's
 * template:
 *
 * ```html
 * <virtual-list #list [items]="rows()" [itemHeight]="44" (endReached)="loadMore()">
 *   <text listHeader>Header</text>
 *   @for (row of list.window(); track row.slot) {
 *     <view [virtualListRow]="row"><text>{{ row.item.label }}</text></view>
 *   }
 *   <text listFooter>Footer</text>
 * </virtual-list>
 * ```
 *
 * With `itemHeight`, every row's size is known up front and each is absolutely positioned at its
 * offset. Without it, rows size themselves, as a feed's posts and a chat's messages do: the window
 * is laid out in normal flow after a spacer standing in for the rows above it, so native places
 * every row correctly in the frame it first appears, and each row's layout tells the list its
 * height for sizing what is not rendered. Until a row has been measured it counts as
 * `estimatedItemHeight`. Measurements are kept by `keyExtractor`, so they follow their item across
 * inserts, removals and moves. `virtualListRow` on each row's view applies its style and reports
 * its layout; `[style]="row.style"` still works for fixed heights, which need no measuring.
 *
 * Content marked `listHeader` and `listFooter` renders above and below the rows in normal flow,
 * as FlatList's header and footer components do. A `<refresh-control>` projects like any child.
 *
 * `<ng-template virtualListSeparator let-leading let-trailing="trailingItem">` is drawn between
 * each pair of rows and not after the last, as FlatList's `ItemSeparatorComponent` is. It is drawn
 * inside the leading row's slot, at its trailing edge, so `itemHeight` includes it the way
 * `getItemLayout`'s `length` includes it in RN; a measured row has it drawn over its trailing edge
 * once its height is known. The slot it sits in lets touches through to the row underneath.
 *
 * `horizontal` swaps the axis: rows are placed by `left` and sized by `width`, and the offset is
 * read from `contentOffset.x`. `inverted` is a scale of -1 on the list and on each row, which is
 * how FlatList does it too - the list scrolls from the bottom and each row is flipped back the
 * right way up. The first item is the one at the bottom, so a chat passes its messages newest
 * first.
 *
 * `stickyIndices` pins a row to the leading edge while the rows under it scroll past, which is
 * FlatList's `stickyHeaderIndices` counted without the header. `stickyHeader` pins the
 * `listHeader` content the same way, FlatList's index 0 when it has a `ListHeaderComponent`, and
 * the first sticky row pushes it off as RN's sticky headers push each other. Neither is native:
 * RN's `ScrollView.js` translates a sticky child against the scroll offset in JavaScript, and a
 * row here follows the offset the same way while it is the current one - by its `top` when
 * absolutely positioned, by a transform when in flow. `[virtualListStickyLevel]` on the list pins
 * rows at more than one level, each under the rows of the levels further out.
 *
 * What is on screen stays on screen when a measured row above it turns out taller or shorter than
 * its estimate: the offset is corrected by the difference. `maintainVisibleContentPosition` does
 * the same for rows inserted or removed above it, which a feed receiving new posts and a chat
 * loading older messages above the ones being read both need.
 *
 * ponytail: viewability is `itemVisiblePercentThreshold` only: `minimumViewTime` and
 * `waitForInteraction` are timing policy on top of the same measurement, and nothing has needed
 * them. A separator is not told `highlighted`, which RN drives from the row's press state. A
 * sticky header follows the scroll a commit behind native, where RN's is on the native driver. A
 * held position is restored by a `scrollTo` after the commit, not in the mount as native
 * `maintainVisibleContentPosition` is, so a correction made mid-fling lands where the last scroll
 * event said the list was.
 */
@Component({
  selector: 'virtual-list',
  exportAs: 'virtualList',
  imports: [TemplateSlot, View],
  // One content view holds the header, the rows and the footer, as ScrollView.js's content
  // container does: Android's ScrollView takes one child and throws on a second. It is never
  // collapsed, or Fabric would flatten it away and hand the scroll view all three again.
  // See ScrollView: the canvas carries only a height, so Fabric would flatten it away and drags
  // over the gaps between rows would not scroll. Separators come after the rows so they draw over
  // the slot they share. The spacer is there only when rows are in flow.
  // A refresh control comes first, as the scroll view's own child; see ScrollView.
  template: `
    <ng-content select="refresh-control" />
    <view [style]="content()" collapsable="false" (layout)="onContentLayout($event)">
      <view #header [style]="headerStyle()" (layout)="onHeaderLayout($event)"
        ><ng-content select="[listHeader]"
      /></view>
      <view #rows [style]="canvas()" collapsable="false">
        @if (measuring()) {
          <view [style]="spacer()"></view>
        }
        <ng-content />
        @if (separator(); as separator) {
          @for (gap of gaps(); track gap.index) {
            <view [style]="gap.style"
              ><ng-container
                [templateSlot]="separator.template"
                [templateSlotContext]="gap.context"
            /></view>
          }
        }
      </view>
      <view [style]="footerStyle()"><ng-content select="[listFooter]" /></view>
    </view>
  `,
  host: {
    // ScrollView.js's `baseHorizontal`: a column would stack the header, canvas and footer, and
    // the canvas, holding only absolutely positioned rows, would have no height to give them. A
    // top-level prop, as on <scroll-view>, so the caller's own [style] still applies over it.
    '[flexDirection]': "horizontal() ? 'row' : 'column'",
    '[horizontal]': 'horizontal()',
    '[nestedScrollEnabled]': 'nestedScroll()',
    // A prop rather than `[style.transform]`: Angular stringifies a style binding, and a
    // transform is a list of objects. The engine flattens style into props anyway, so this is
    // where it would have ended up.
    '[transform]': 'flip()',
    '[scrollEventThrottle]': 'scrollEventThrottle()',
    '(scrollBeginDrag)': 'onDragBegin()',
    '(momentumScrollEnd)': 'onScrollEnd()',
    '(layout)': 'onLayout($event)',
  },
})
export class VirtualList<T> extends ScrollViewProps {
  readonly items = input.required<readonly T[]>();
  /**
   * A fixed height, or a function for variable ones, when every row's size is known up front. The
   * function form builds a cumulative offset table and binary-searches it, which is what section
   * lists need: a header row and an item row are different heights, so uniform maths cannot place
   * them. Leave it unset for rows that size themselves.
   */
  readonly itemHeight = input<VirtualItemHeight<T>>();
  /**
   * What a row that sizes itself counts as until it has been measured. The closer it is, the more
   * honest the scroll bar is and the less a jump to an unmeasured row has to correct.
   */
  readonly estimatedItemHeight = input<VirtualItemHeight<T>>(50);
  /**
   * Space around the rows, inside the scrolling content. The leading side comes before the first
   * row and the trailing side after the last; the sides across the axis inset every row. The
   * header and footer sit outside it, as FlatList's do outside `contentContainerStyle`.
   */
  readonly contentPadding = input<VirtualListPadding>(0);
  /** Space between one row and the next, along the axis: not before the first or after the last. */
  readonly rowGap = input(0, { transform: numberOr(0) });
  /**
   * An item's identity, as FlatList's `keyExtractor`: what a measured height, a slot and a held
   * position follow across an insert. Without it an item is its own key, which is enough for items
   * that are replaced, not copied, when they change.
   */
  readonly keyExtractor = input<(item: T, index: number) => unknown>();
  /**
   * What kind of row an item is, when rows of different kinds share the list: a text post and a
   * photo post, a message and a date divider. A slot is only ever recycled into a row of the same
   * type, so its views are reused rather than torn down for another kind's, as UIKit's reuse
   * identifiers and FlashList's `getItemType` do.
   */
  readonly itemType = input<(item: T, index: number) => unknown>();
  /** Keep what is on screen still when rows are inserted or removed before it. */
  readonly maintainVisibleContentPosition = input<VirtualListVisiblePosition>();
  /** Rows rendered beyond each edge of the viewport, to cover fling gaps. */
  readonly overscan = input(4, { transform: numberOr(4) });
  /**
   * How many viewports of rows the list fills, as FlatList's `windowSize`: the one on screen and
   * up to `windowSize - 1` more around it. While the JS thread is
   * idle the window grows a viewport at a time, ahead of the scroll direction first, so a fling
   * lands on rows already drawn. About two-thirds of the extra viewports go ahead of the scroll and
   * the rest behind. `1` fills no extra viewports, though a fast scroll still renders ahead of
   * itself unless `velocityLead` is `0`.
   */
  readonly windowSize = input(5, { transform: numberOr(5) });
  /**
   * How far past the viewport a scroll renders in the direction it is going, in milliseconds of
   * its speed, up to three viewports: the rows the list will reach by the time a window change has
   * been through JavaScript and back to native. `0` renders only the visible rows, the overscan
   * and the fill.
   */
  readonly velocityLead = input(500, { transform: numberOr(500) });
  /** How close to the end, in viewport heights, `(endReached)` fires. RN's default is 2. */
  readonly endReachedThreshold = input(2, { transform: numberOr(2) });

  /** Lay the rows out along x instead of y, and scroll that way. */
  readonly horizontal = input(false, { transform: booleanAttribute });
  /** Start at the end and scroll backwards, with every row flipped back the right way up. */
  readonly inverted = input(false, { transform: booleanAttribute });
  /**
   * Rows that pin to the leading edge while the ones under them scroll past. Ascending; a row is
   * pinned from the moment it would leave until the next sticky row pushes it off.
   */
  readonly stickyIndices = input<readonly number[]>([]);
  /** Pin the `listHeader` content to the leading edge until the first sticky row pushes it off. */
  readonly stickyHeader = input(false, { transform: booleanAttribute });
  /** What a tap in the list does while a text input has the keyboard up. See `ScrollView`. */
  readonly keyboardShouldPersistTaps = input<KeyboardShouldPersistTaps>('never');
  /** How much of a row must be on screen to count as viewable. RN's default is 0, meaning any. */
  readonly itemVisiblePercentThreshold = input(0, { transform: numberOr(0) });

  /**
   * The scroll position is within `endReachedThreshold` of the end: once per item count, and again
   * after the list has scrolled away from the end and come back.
   */
  readonly endReached = output<{ distanceFromEnd: number }>();

  /** The content's size changed: the header, the rows and the footer together, as `<scroll-view>` reports its own. */
  readonly contentSizeChange = output<Size>();

  /** Which rows are on screen, and what changed since last time. */
  readonly viewableItemsChanged = output<{
    viewable: readonly VirtualRow<T>[];
    entered: readonly number[];
    left: readonly number[];
  }>();

  private readonly viewport = signal(0);
  private readonly headerHeight = signal(0);
  /** What native reported the content measures along the axis, once it has. */
  private contentSize = 0;
  /** The rows' own extent when native reported that, so a report for other rows is not used. */
  private contentSizeFor = -1;
  /** The item count `endReached` last fired for, cleared once the list is away from the end. */
  private endReachedFor = -1;

  /** Slot styles are cached so a scroll does not hand Fabric new prop objects for stable rows. */
  private readonly slots = new Map<number, Record<string, unknown>>();
  /** A separator's slot style, per row slot style, so it is as stable as the row's own. */
  private readonly gapStyles = new WeakMap<object, Record<string, unknown>>();
  /** The same for a measured row's separator, by key, while its place and size stay put. */
  private readonly measuredGaps = new Map<unknown, Record<string, unknown>>();

  protected readonly separator = contentChild<VirtualListSeparator<T>>(VirtualListSeparator);
  private readonly refreshControl = contentChild(RefreshControl);
  private readonly inSheet = inject(IN_FORM_SHEET);

  /** See ScrollView: inside Android's swipe layout or a form sheet the list must see a drag first. */
  protected readonly nestedScroll = computed(() =>
    nativePlatform() === 'android' && (this.inSheet || this.refreshControl()) ? true : undefined,
  );

  /** Viewports filled past the overscan, before and after the visible rows in index order. */
  private readonly fill = signal({ before: 0, after: 0 });
  /** The way the visible row last moved: 1 toward the end of the list, -1 toward the start. */
  private readonly direction = signal(1);
  /** The fill, cut to what `windowSize` allows ahead of the scroll and behind it. */
  private readonly reach = computed(() => {
    const { before, after } = this.fill();
    const { ahead, behind } = this.fillCaps();
    const forward = this.direction() > 0;
    return {
      before: Math.min(before, forward ? behind : ahead),
      after: Math.min(after, forward ? ahead : behind),
    };
  });
  private fillTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly canvasView = viewChild.required('rows', { read: ElementRef });
  private readonly headerView = viewChild.required('header', { read: ElementRef });

  /** The sticky rows and header: see `StickyRows`. */
  private readonly sticky = new StickyRows(this.engine, this.node, {
    indices: this.stickyIndices,
    levels: inject(VIRTUAL_LIST_STICKY, { self: true, optional: true }),
    items: this.items,
    header: this.stickyHeader,
    headerHeight: this.headerHeight,
    horizontal: () => this.horizontal(),
    measuring: () => this.measuring(),
    topOf: (index) => this.topOf(index),
    heightOf: (index) => this.heightOf(index),
    slotStyle: (index) => this.slotStyle(index),
    flowSpacing: () => this.flowSpacing(),
    flip: () => this.flip(),
    flipText: () => this.flipText(),
  });

  /** Rows size themselves and are laid out in flow, rather than placed at a known offset. */
  readonly measuring = computed(() => this.itemHeight() === undefined);

  /** The padding on each side. */
  private readonly edges = computed<Edges>(() => {
    const padding = this.contentPadding();
    if (typeof padding === 'number') {
      return { top: padding, right: padding, bottom: padding, left: padding };
    }
    const { top = 0, right = 0, bottom = 0, left = 0 } = padding ?? {};
    return { top, right, bottom, left };
  });

  /** The padding before the first row, along the axis. */
  private readonly lead = computed(() =>
    this.horizontal() ? this.edges().left : this.edges().top,
  );

  /** The rows' insets across the axis, as the props that place an absolutely positioned row. */
  private readonly across = computed((): Record<string, number> => {
    const { top, right, bottom, left } = this.edges();
    return this.horizontal() ? { top, bottom } : { left, right };
  });

  /** How items are laid out across the width, when a directive on the list says: see the token. */
  private readonly columnLayout = inject(VIRTUAL_LIST_LAYOUT, { self: true, optional: true });

  /**
   * Items to a line. Only for a vertical list whose rows have known heights: a line's height
   * would otherwise wait on every item in it measuring, and FlatList's `numColumns` is vertical
   * only too. The directive says so in development.
   */
  private readonly columns = computed(() => {
    const columns = this.columnLayout?.columns() ?? 1;
    return this.measuring() || this.horizontal() ? 1 : columns;
  });

  /** Which line each item is on, when there is more than one to a line. */
  private readonly lines = computed<Lines | null>(() => {
    const columns = this.columns();
    if (columns === 1) return null;
    const items = this.items();
    const count = items.length;
    const sticky = this.sticky.rows();
    const fullLine = this.columnLayout?.fullLineOf?.() ?? noFullLine;
    const of = new Int32Array(count);
    const alone = new Uint8Array(count);
    const starts: number[] = [];
    let column = columns;
    for (let i = 0; i < count; i++) {
      const own = sticky.has(i) || fullLine(items[i], i);
      if (own || column === columns) {
        starts.push(i);
        column = 0;
      }
      of[i] = starts.length - 1;
      alone[i] = own ? 1 : 0;
      column = own ? columns : column + 1;
    }
    return { of, starts, alone };
  });

  /** The props across each column, built once per change of columns, gap or padding. */
  private readonly columnAcross = computed(() => {
    const layout = this.columnLayout;
    if (!layout || !this.lines()) return [];
    const { left, right } = this.edges();
    return Array.from({ length: this.columns() }, (_, column) =>
      layout.across(column, left, right),
    );
  });

  /** An item's insets across the axis: its column's, or the whole width's. */
  private acrossOf(index: number): Record<string, unknown> {
    const lines = this.lines();
    if (!lines || lines.alone[index] === 1) return this.across();
    return this.columnAcross()[index - lines.starts[lines.of[index]!]!]!;
  }

  /** The line an item is on: the item itself, when each has a line to itself. */
  private lineOf(index: number): number {
    const lines = this.lines();
    // An index past the items, a sticky one given for rows not there yet, is past the last line.
    return lines ? (lines.of[index] ?? lines.starts.length) : index;
  }

  /** Whether a row is on the list's last line, which no separator comes after. */
  private onLastLine(index: number): boolean {
    const lines = this.lines();
    return lines ? lines.of[index] === lines.starts.length - 1 : index >= this.items().length - 1;
  }

  /** The first item on a line, or the item count for a line past the last. */
  private lineStart(line: number): number {
    const lines = this.lines();
    if (!lines) return Math.min(line, this.items().length);
    return line < lines.starts.length ? lines.starts[line]! : this.items().length;
  }

  /** Heights native has reported, by key. */
  private readonly measured = new Map<unknown, number>();
  /** Bumped when a measurement changes, which is what re-sizes the list. */
  private readonly measuredVersion = signal(0);

  /** Each item's key, or null when items are their own. */
  private readonly keys = computed<readonly unknown[] | null>(() => {
    const extract = this.keyExtractor();
    return extract ? this.items().map(extract) : null;
  });

  private keyAt(index: number): unknown {
    return this.keys()?.[index] ?? this.items()[index];
  }

  /**
   * Each row's size and where it starts, for variable heights; uniform rows need no index at all.
   * Built once per change of items. A measurement changes it in place and bumps
   * `measuredVersion`, which is what everything that reads it depends on, so a row laying out
   * costs a walk of the tree rather than a rebuild of every offset.
   */
  private readonly table = computed<HeightIndex | null>(() => {
    const height = this.itemHeight();
    const lines = this.lines();
    if (typeof height === 'number' && !lines) return null;

    // Each row's entry is its size and the gap after it, so where a row starts counts the gaps
    // before it without a second table.
    const gap = this.rowGap();
    const items = this.items();
    if (lines) {
      // An entry a line, as tall as the tallest item on it.
      const sizes = new Float64Array(lines.starts.length);
      for (let i = 0; i < items.length; i++) {
        const size = (typeof height === 'function' ? height(items[i]!, i) : height!) + gap;
        const line = lines.of[i]!;
        sizes[line] = Math.max(sizes[line]!, size);
      }
      return new HeightIndex(sizes);
    }
    const sizes = new Float64Array(items.length);
    if (typeof height === 'function') {
      for (let i = 0; i < items.length; i++) sizes[i] = height(items[i]!, i) + gap;
      return new HeightIndex(sizes);
    }
    const estimate = this.estimatedItemHeight();
    const keys = this.keys();
    for (let i = 0; i < items.length; i++) {
      const size =
        this.measured.get(keys ? keys[i] : items[i]) ??
        (typeof estimate === 'number' ? estimate : estimate(items[i]!, i));
      sizes[i] = size + gap;
    }
    return new HeightIndex(sizes);
  });

  /** Where each key is, so a measurement finds its row without a search. */
  private readonly indexOfKey = computed(() => {
    if (!this.measuring()) return null;
    const map = new Map<unknown, number>();
    (this.keys() ?? this.items()).forEach((key, index) => map.set(key, index));
    return map;
  });

  /** The index, with a dependency on its measurements for whoever is reading it. */
  private layout(): HeightIndex | null {
    const table = this.table();
    if (table) this.measuredVersion();
    return table;
  }

  /**
   * The list's own total extent along its axis: the padding at both ends, the rows, and a gap
   * between each two of them.
   */
  private readonly extent = computed(() => {
    const table = this.layout();
    const count = this.items().length;
    const rows = table ? table.total : count * this.stride();
    const { top, right, bottom, left } = this.edges();
    const padding = this.horizontal() ? left + right : top + bottom;
    return padding + (count ? rows - this.rowGap() : 0);
  });

  /** A fixed-height row and the gap after it. */
  private stride(): number {
    return (this.itemHeight() as number) + this.rowGap();
  }

  /** ScrollView.js's `contentContainerHorizontal`: the header, rows and footer side by side. */
  protected readonly content = computed(() =>
    this.horizontal() ? { flexDirection: 'row' } : undefined,
  );

  protected readonly canvas = computed(() =>
    this.horizontal() ? { width: this.extent(), flexDirection: 'row' } : { height: this.extent() },
  );

  /**
   * `scaleY: -1` on the list, and the same on every row.
   *
   * The list ends up scrolled from the far end with its rows in reverse, and the second flip puts
   * each row's own content back the right way up. It is what `FlatList` does, and it is why an
   * inverted list needs no reversed maths: the first item is at offset 0, which is the bottom.
   */
  protected readonly flip = computed<StaticTransform[] | undefined>(() => {
    if (!this.inverted()) return undefined;
    const scale: StaticTransform = this.horizontal() ? { scaleX: -1 } : { scaleY: -1 };
    return [scale];
  });

  /**
   * The flip as a style's transform: CSS text, which the engine turns into the list native reads.
   * A style binding validates its values as the DOM's, and warns on a list in development.
   */
  private readonly flipText = computed(() => {
    if (!this.inverted()) return undefined;
    return this.horizontal() ? 'scaleX(-1)' : 'scaleY(-1)';
  });

  /**
   * What places a row in flow: the gap after it and the padding across the axis, as margins, since
   * native lays the row out. Empty when there are none, so a plain list commits no margins.
   */
  private readonly flowSpacing = computed<Record<string, unknown>>(() => {
    const gap = this.rowGap();
    const { top, right, bottom, left } = this.edges();
    const spacing: Record<string, number> = this.horizontal()
      ? { marginRight: gap, marginTop: top, marginBottom: bottom }
      : { marginBottom: gap, marginLeft: left, marginRight: right };
    return Object.fromEntries(Object.entries(spacing).filter(([, value]) => value !== 0));
  });

  /** A row in flow, flipped back when the list is inverted. One object, so rows never re-clone. */
  private readonly flowStyle = computed(() => {
    const flip = this.flipText();
    const spacing = this.flowSpacing();
    if (!flip && Object.keys(spacing).length === 0) return IN_FLOW;
    return flip ? { ...spacing, transform: flip } : spacing;
  });

  /** Top of a row: the leading padding, and every row and gap before it. In columns, its line's. */
  private topOf(index: number): number {
    const table = this.layout();
    return this.lead() + (table ? table.topOf(this.lineOf(index)) : index * this.stride());
  }

  /** A row's own size, without the gap after it. In columns, its line's. */
  private heightOf(index: number): number {
    const table = this.layout();
    if (!table) return this.itemHeight() as number;
    return table.heightOf(this.lineOf(index)) - this.rowGap();
  }

  /** First row whose bottom, or the gap after it, is past `y`. In columns, the first on its line. */
  private indexAt(y: number): number {
    const table = this.layout();
    const along = y - this.lead();
    if (!table) return Math.max(0, Math.floor(along / this.stride()));
    const at = table.indexAt(along);
    return this.lines() ? this.lineStart(at) : at;
  }

  // --- holding position -------------------------------------------------------------------

  /** The row the viewport's leading edge is in, taken at each scroll. */
  private anchor: Anchor<T> | null = null;
  /** The last offset seen. A field rather than a signal: reading it renders nothing. */
  private lastOffset = 0;
  /**
   * A correction to make once the commit that needs it is on its way to native: an offset in the
   * rows' own space, after the header, or the very start of the list.
   */
  private pendingScroll: { offset: number; animated: boolean } | 'start' | null = null;
  /**
   * The app's last scroll, kept for the render its handler schedules. Native makes the scroll with
   * the rows it has, and that render may be what gives the list its new ones.
   */
  private asked: AskedScroll<T> | null = null;
  private askedTimer: ReturnType<typeof setTimeout> | undefined;

  /** The rows' extent at the last render, and what native is sure to have mounted of it. */
  private renderedExtent = 0;
  private mountedExtent = 0;
  /** Counts the times the rows got shorter, after which an earlier render's extent is stale. */
  private shortened = 0;
  /** Counts the scrolls sent, so one waiting to be made again gives way to what came after it. */
  private scrollsSent = 0;

  /** What moves the rows: which items, and where each one is. */
  private readonly placement = computed(() => ({
    items: this.items(),
    table: this.table(),
    version: this.measuredVersion(),
  }));

  /**
   * The first *visible* row, not the first rendered one, and not the raw scroll offset. A fling
   * produces a scroll event per frame, and setting a signal on each one costs a change-detection
   * pass even when the visible rows are identical. Deriving the index in the handler means most
   * scroll events change nothing and cost nothing.
   *
   * Linked to the rows' placement, because that is when the row on screen can move without the
   * user scrolling: an insert above it, or a row above it measuring differently from its estimate.
   * The index follows the anchored row there, and the offset follows it too.
   */
  private readonly visible = linkedSignal<
    { items: readonly T[]; table: HeightIndex | null; version: number },
    number
  >({
    source: this.placement,
    computation: (placement) => this.reanchor(placement.items),
  });

  /** Take the anchor at a row, keeping the viewport where it is. */
  private anchorAt(at: number, offset: number): void {
    const items = this.items();
    if (!items.length) {
      this.anchor = null;
      return;
    }
    const index = Math.min(at, items.length - 1);
    this.anchor = { key: this.keyAt(index), within: offset - this.topOf(index), items, index };
  }

  /**
   * Where the row on screen went when the rows moved under it, and the offset that keeps it where
   * the user left it. An insert or a removal is only held when the caller asked for it; a row
   * above measuring differently always is, since nothing the user did moved anything.
   */
  private reanchor(items: readonly T[]): number {
    const anchor = this.anchor;
    // Empty for a moment, as a filter typed through leaves it: the offset is kept for what comes.
    if (!items.length) return 0;
    if (!anchor) return this.atOffset();

    const index = this.heldIndex(anchor, items);
    if (index === 'start') return this.showStart();
    if (index < 0) return this.atOffset();
    // No further than the content lets native scroll, past the footer and the inset after it:
    // Android stops a scroll there and iOS would show blank space past it, and the window must be
    // built for where it is. Not cut at the start, where an inset before the rows, or a bounce,
    // puts native above zero.
    const header = this.headerHeight();
    const want = this.topOf(index) + anchor.within;
    const held = Math.min(want, this.reachable(header + want) - header);
    if (Math.abs(held - this.lastOffset) > HOLD_TOLERANCE) {
      this.pendingScroll = { offset: held, animated: false };
      this.lastOffset = held;
    }
    // The window is built from the row the held offset lands in, which is not the anchored one
    // when that row came out shorter than the way into it: a new column count can move an item
    // off a line made tall by another item, onto a short one.
    // In a single column the anchored row is kept, so a row scrolled to stays held there.
    const top = this.lines() ? Math.max(0, Math.min(this.indexAt(held), items.length - 1)) : index;
    if (top === index) {
      this.anchor = { ...anchor, items, index };
      return index;
    }
    this.anchorAt(top, held);
    return top;
  }

  /**
   * The row under the offset native is still at, in rows that have just replaced the old ones, as
   * a filter replaces them. Native keeps its offset whatever the items became, so the window is
   * worked out from that, not from the old row's index, which in the new rows sits somewhere else.
   * When the new rows end before that offset, the list is scrolled back to their end: native
   * would otherwise stay scrolled past it, showing nothing until the next drag.
   */
  private atOffset(): number {
    const end = Math.max(0, this.extent() - this.viewport());
    if (this.viewport() > 0 && this.lastOffset > end + HOLD_TOLERANCE) {
      this.pendingScroll = { offset: end, animated: false };
      this.lastOffset = end;
    }
    const index = Math.max(0, Math.min(this.indexAt(this.lastOffset), this.items().length - 1));
    this.anchorAt(index, this.lastOffset);
    return index;
  }

  /**
   * The index to hold the viewport at, -1 to let it move, or the start of the list when an
   * insert lands within the autoscroll threshold of it.
   */
  private heldIndex(anchor: Anchor<T>, items: readonly T[]): number | 'start' {
    if (items === anchor.items) return anchor.index;
    // Already at the offset the app asked for, which is where it wants the new items seen from.
    if (this.asked?.command === 'scrollTo' && !this.asked.animated) return -1;
    const hold = this.maintainVisibleContentPosition();
    if (!hold) return -1;
    const threshold = hold.autoscrollToTopThreshold;
    if (threshold !== undefined && this.lastOffset <= threshold) return 'start';
    const index = this.successorOf(anchor, items);
    return index < (hold.minIndexForVisible ?? 0) ? -1 : index;
  }

  /** Scroll to what arrived at the start, rather than holding the viewport past it. */
  private showStart(): number {
    this.anchorAt(0, 0);
    if (this.lastOffset !== 0) this.pendingScroll = 'start';
    this.lastOffset = 0;
    return 0;
  }

  /**
   * The anchored row's new index, or the first row after it that survived when it did not. Only
   * the rows that were rendered are searched for a successor: past those the viewport has moved
   * on, and holding it by something off screen would be holding it by nothing the user saw.
   */
  private successorOf(anchor: Anchor<T>, items: readonly T[]): number {
    const keys = this.keys() ?? items;
    const index = keys.indexOf(anchor.key);
    if (index !== -1) return index;
    const extract = this.keyExtractor();
    const was = anchor.items;
    const limit = Math.min(was.length, anchor.index + this.overscan() * 4 + 1);
    for (let i = anchor.index + 1; i < limit; i++) {
      const successor = keys.indexOf(extract ? extract(was[i]!, i) : was[i]);
      if (successor !== -1) return successor;
    }
    return -1;
  }

  /**
   * Make a queued correction, after the commit that moved the rows has gone to native, and then
   * the app's scroll again when the correction would undo it, or when it was to past the end the
   * new items have. A jump takes the correction's place; an animation starts from it.
   */
  private flushScroll(): void {
    const pending = this.pendingScroll;
    const asked = this.asked;
    if (!pending && !asked) return;
    this.pendingScroll = null;
    this.forgetAsked();
    if (pending && (!asked || asked.animated)) {
      // A jump when the app's animation follows, which would replace one to the start.
      if (pending === 'start') this.sendScrollTo(0, !asked);
      else this.sendScrollTo(this.headerHeight() + pending.offset, false);
    }
    if (asked && (pending || this.endsBefore(asked))) asked.send();
  }

  /** Whether the items given since a scroll end before where it was going. */
  private endsBefore({ items, landing }: AskedScroll<T>): boolean {
    const end = Math.max(0, this.extent() - this.viewport());
    return items !== this.items() && landing > end + HOLD_TOLERANCE;
  }

  /**
   * Keep a scroll the app made, to `offset`, for the next render. A jump is there already, so the
   * list is too. An animation has yet to leave: the rows stay those on screen, and follow it.
   */
  private ask(scroll: Pick<AskedScroll<T>, 'command' | 'animated' | 'send'>, offset: number): void {
    this.forgetAsked();
    // Nothing is corrected before the first layout, and native may have no view to scroll.
    if (this.viewport() <= 0) return;
    // Only its end stops it: an inset before the rows puts native above zero.
    const landing = Math.min(offset, this.reachable(offset)) - this.headerHeight();
    this.asked = { ...scroll, landing, items: this.items() };
    this.askedTimer = setTimeout(() => this.forgetAsked(), ASKED_MS);
    if (scroll.animated) return;
    this.lastOffset = landing;
    this.anchorAt(this.indexAt(landing), landing);
  }

  private forgetAsked(): void {
    clearTimeout(this.askedTimer);
    this.asked = null;
  }

  /** In development, a list with rows that stays at zero size; see `ZeroSizeWarning`. */
  private readonly zeroSize = checksZeroSize()
    ? new ZeroSizeWarning(
        () => written(this.node),
        () => !!this.horizontal(),
      )
    : null;

  constructor() {
    super();
    afterEveryRender(() => {
      this.flushScroll();
      this.trackMounted();
      if (this.sticky.native) this.driveStickyRows();
      this.recheckItems();
    });
    // Not a host `(scroll)` listener: Angular marks every view above one dirty on each event, so a
    // fling would check the whole screen every frame. What a scroll changes is in signals, which
    // schedule the views that read them.
    const stopScroll = this.engine.setEventListener(this.node, 'topScroll', (event) =>
      this.onScroll(event as NativeSyntheticEvent<{ contentOffset?: { x?: number; y?: number } }>),
    );
    const stop = dismissKeyboardOnTap(this.engine, this.node, () =>
      this.keyboardShouldPersistTaps(),
    );
    inject(DestroyRef).onDestroy(() => {
      stopScroll();
      stop();
      this.sticky.destroy();
      clearTimeout(this.fillTimer);
      clearTimeout(this.speedTimer);
      this.forgetAsked();
      this.scrollsSent++;
      this.zeroSize?.stop();
    });
    if (this.zeroSize) this.checkZeroSize(this.zeroSize);
    effect(() => this.scheduleFill());
  }

  /** The items the end and viewability were last checked against after a render. */
  private checkedItems: readonly T[] | null = null;
  /** And the table placing them, which a new column count makes again for the same items. */
  private checkedTable: HeightIndex | null = null;

  /**
   * New items can bring the end within reach or change what is on screen with no scroll: a list
   * shorter than its viewport, a page appended while at the end, a filter. Checked once the rows
   * they make are rendered, and only when they changed, so any other render costs a comparison.
   */
  private recheckItems(): void {
    const items = this.items();
    const table = this.table();
    if (items === this.checkedItems && table === this.checkedTable) return;
    this.checkedItems = items;
    this.checkedTable = table;
    this.checkEnd(this.headerHeight() + this.lastOffset);
    this.announceViewable(this.lastOffset);
  }

  /** Whether the viewport has been laid out yet, so a zero in it is a measurement. */
  private viewportMeasured = false;

  /**
   * In development, rows that arrive in a list already measured at zero, or go from one, with no
   * new layout to say so: an update to `items` alone does not lay the viewport out again.
   */
  private checkZeroSize(warning: ZeroSizeWarning): void {
    effect(() => {
      const hasRows = this.items().length > 0;
      if (this.viewportMeasured) warning.laidOut(untracked(this.viewport), hasRows);
    });
  }

  // --- the window ---------------------------------------------------------------------------

  /** The rows to render, and the edges of the run they sit in. */
  private readonly span = computed<Span | null>(() => {
    const items = this.items();
    const viewport = this.viewport();
    const overscan = this.overscan();
    if (!items.length) return null;

    // Counted in lines, which are rows unless items are in columns.
    const line = this.lineOf(Math.min(this.visible(), items.length - 1));
    const visible = this.lineStart(line);
    // In viewports, so nothing before the first layout.
    const fill = this.reach();
    // Before the first layout we have no viewport, so render a screen's worth optimistically
    // rather than nothing: an empty first frame is worse than a few extra rows.
    const overscanned = this.lineStart(Math.max(0, line - overscan));
    const budget = viewport > 0 ? viewport : this.heightOf(overscanned) * overscan * 2;
    /*
     * Measured from the top of the first *visible* row, not the first rendered one.
     *
     * Anchoring it at `first` - which is already backed off by the overscan - spent the budget
     * on rows above the viewport, so the window ran out that far before the bottom of the
     * screen. The trailing `+ overscan` hid it whenever every row was the same height, because
     * then the rows added below happened to be worth exactly the rows wasted above. With mixed
     * heights they are not, and the list clips short of its own bottom.
     */
    // Within three viewports of the viewport as it is now, which may have shrunk since.
    const reach = 3 * Math.max(0, viewport);
    const ahead = this.velocityLead() ? Math.max(-reach, Math.min(reach, this.ahead())) : 0;
    const top = this.topOf(visible);
    const first = Math.max(
      0,
      Math.min(overscanned, this.indexAt(top - fill.before * viewport - Math.max(0, -ahead))),
    );

    let last = visible;
    while (last < items.length && this.topOf(last) < top + budget) last++;
    /*
     * The viewport starts anywhere inside the visible row, so it can end up to that row's size
     * past `top + budget`. The overscan below covers that for a row no taller than the rows after
     * it; a taller one, a photo over its comments, needs the rows down to there as well. Taken
     * from the scroll offset instead, the window would change on every scroll event rather than
     * when the visible row does.
     */
    let end = last < items.length ? this.lineStart(this.lineOf(last) + overscan) : items.length;
    const deepest =
      top +
      this.heightOf(visible) +
      this.rowGap() +
      budget +
      fill.after * viewport +
      Math.max(0, ahead);
    while (end < items.length && this.topOf(end) < deepest) end++;
    return { first, last: end };
  });

  readonly window = computed<VirtualRow<T>[]>(() => {
    const span = this.span();
    if (!span) return [];
    const rows = this.rowsFor(this.items(), span.first, span.last);
    this.trimParked();
    for (const pool of this.parked.values()) rows.push(...pool);
    // The cache exists for rows that stay in the window between scrolls; anything that has left
    // it is rebuilt if it comes back, so the map stays the size of the window, not of the list.
    for (const index of this.slots.keys()) {
      if (index < span.first || index >= span.last) this.slots.delete(index);
    }
    return rows;
  });

  /**
   * What stands in for the rows above the window when rows are in flow: their total extent, less
   * a pinned row's, which is rendered in flow ahead of the window.
   */
  protected readonly spacer = computed(() => {
    const span = this.span();
    const lead = span ? Math.max(0, this.flowStart(span.first, this.rendersAhead())) : 0;
    return this.horizontal() ? { width: lead } : { height: lead };
  });

  /**
   * Where the first row rendered in flow starts: `first`'s place, less each row rendered ahead of
   * it, or where native moves them, the first of those rows' own place. Less than nothing where a
   * negative gap overlaps the rows not rendered, which the spacer cannot be: the first row takes
   * the rest as a margin (`rowsFor`).
   */
  private flowStart(first: number, ahead: readonly number[]): number {
    if (this.sticky.native && ahead.length > 0) return this.topOf(ahead[0]!);
    let start = this.topOf(first);
    for (const index of ahead) start -= this.heightOf(index) + this.rowGap();
    return start;
  }

  /**
   * The rows rendered ahead of the window: the pinned rows it has left behind, and where native
   * moves rows in flow, the row before each pinned row after the outermost. Flow places a row
   * after the row before it, so with that row rendered too, a pinned row is at its own place
   * with no margin of its own, and its props stay as they are as the window moves past it.
   */
  private readonly rendersAhead = computed<readonly number[]>(
    () => {
      const span = this.span();
      if (!span) return [];
      const pinned = this.sticky.pinned();
      const ahead = new Set(pinned.filter((index) => index < span.first));
      if (this.sticky.native && this.measuring()) {
        for (const index of pinned.slice(1)) {
          if (index <= span.first && index - 1 < span.first) ahead.add(index - 1);
        }
      }
      return [...ahead].sort((a, b) => a - b);
    },
    { equal: (a, b) => a.length === b.length && a.every((index, at) => index === b[at]) },
  );

  /** The rows from `first` up to `last`, and the rows ahead of them if there are any. */
  private rowsFor(items: readonly T[], first: number, last: number): VirtualRow<T>[] {
    const rows: VirtualRow<T>[] = [];
    const pinned = this.sticky.pinned();
    const ahead = this.rendersAhead();
    this.releaseRecycled(first, last, ahead);
    // Where flow puts each row ahead of the window, where JavaScript moves the pinned ones.
    const start = this.flowStart(first, ahead);
    let at = start;
    // A pinned row is on screen even when its own place in the list is not, which is the whole
    // point of it, so it is rendered whether or not the window reaches that far.
    for (const index of ahead) {
      const key = this.keyAt(index);
      rows.push(
        this.hold({
          index,
          slot: this.recycledSlot(key, items[index]!, index),
          key,
          item: items[index]!,
          style: this.sticky.native
            ? pinned.includes(index)
              ? this.sticky.style(index)
              : this.flowStyle()
            : this.measuring()
              ? this.sticky.flowStyle(index, at)
              : this.sticky.slotStyle(index),
        }),
      );
      at += this.heightOf(index) + this.rowGap();
    }
    for (let index = first; index < last; index++) {
      const key = this.keyAt(index);
      rows.push(
        this.hold({
          index,
          slot: this.recycledSlot(key, items[index]!, index),
          key,
          item: items[index]!,
          style: this.styleFor(index, pinned.includes(index)),
        }),
      );
    }
    if (ahead.length > 0 && this.sticky.native && this.measuring()) {
      this.placeAhead(rows, ahead.length + 1, pinned);
    }
    if (start < 0) this.startBefore(rows, start);
    return rows;
  }

  /** Start the first row in flow at `start`, below zero, where the spacer cannot reach. */
  private startBefore(rows: VirtualRow<T>[], start: number): void {
    const [row] = rows;
    if (!row || !this.measuring()) return;
    const margin = this.horizontal() ? 'marginLeft' : 'marginTop';
    rows[0] = this.hold({ ...row, style: { ...row.style, [margin]: start } });
  }

  /**
   * A pinned row native moves stays at its own place, so the rows that are not rendered between
   * it and the next are made up by a margin on the next row that is not pinned, up to the
   * window's first, a negative one where a negative gap overlaps them: new props on a view native
   * is moving put its transform back for a frame.
   */
  private placeAhead(rows: VirtualRow<T>[], count: number, pinned: readonly number[]): void {
    const margin = this.horizontal() ? 'marginLeft' : 'marginTop';
    let end = this.topOf(rows[0]!.index);
    for (let at = 0; at < Math.min(count, rows.length); at++) {
      const row = rows[at]!;
      const start = this.topOf(row.index);
      if (start !== end && !pinned.includes(row.index)) {
        rows[at] = this.hold({ ...row, style: { ...row.style, [margin]: start - end } });
      }
      // A row's own gap already follows it in flow.
      end = start + this.heightOf(row.index) + this.rowGap();
    }
  }

  private styleFor(index: number, pinned: boolean): Record<string, unknown> {
    if (this.sticky.native && this.sticky.rows().has(index)) return this.sticky.style(index);
    if (this.measuring()) {
      return pinned ? this.sticky.flowStyle(index, this.topOf(index)) : this.flowStyle();
    }
    return pinned ? this.sticky.slotStyle(index) : this.slotStyle(index);
  }

  /**
   * Hand each rendered sticky row's view to native to move. The rows' views are the canvas's
   * element children in window order, after the spacer, which is how `@for` over `window()`
   * leaves them.
   */
  private driveStickyRows(): void {
    const views = () =>
      (this.canvasView().nativeElement as HostNode).childList
        .filter((child) => child.nodeKind === 'element')
        .slice(this.measuring() ? 1 : 0);
    this.sticky.drive(
      () => this.window(),
      views,
      () => this.headerView().nativeElement as HostNode,
    );
  }

  /** Which recycling slot each rendered item holds, by key: its type, and the row it last drew. */
  private readonly recycled = new Map<
    unknown,
    { slot: number; type: unknown; row: VirtualRow<T> | null }
  >();
  /** Slots that have left the window and are kept hidden, by the type of row that held them. */
  private readonly parked = new Map<unknown, VirtualRow<T>[]>();
  private nextSlot = 0;

  /** Note the row a slot is drawing, for parking it once it leaves. */
  private hold(row: VirtualRow<T>): VirtualRow<T> {
    const held = this.recycled.get(row.key);
    if (held) held.row = row;
    return row;
  }

  /**
   * Park the slots of the items that have left the window, for the items arriving.
   *
   * Parked rather than freed: a slot missing from the window is destroyed by `@for`, so a slot is
   * only reused if a row of its type arrives in the same pass as it left. Kept rendered and
   * hidden, it waits for the next row of its type however many passes later, which is what a
   * reuse queue of cells does in UIKit.
   */
  private releaseRecycled(first: number, last: number, pinned: readonly number[]): void {
    const keep = new Set<unknown>();
    for (let index = first; index < last; index++) keep.add(this.keyAt(index));
    for (const index of pinned) keep.add(this.keyAt(index));
    for (const [key, held] of this.recycled) {
      if (keep.has(key)) continue;
      this.recycled.delete(key);
      let pool = this.parked.get(held.type);
      if (!pool) this.parked.set(held.type, (pool = []));
      pool.push({ ...(held.row ?? this.placeholder(key, held.slot)), parked: true, style: PARKED });
    }
  }

  /**
   * Keep a few hidden slots of each type once this pass has taken what it needs, dropping the
   * oldest: `@for` destroys the views of a slot that leaves the window for good.
   */
  private trimParked(): void {
    for (const pool of this.parked.values()) {
      if (pool.length > PARK_LIMIT) pool.splice(0, pool.length - PARK_LIMIT);
    }
  }

  /** A parked row for a slot that never drew, which only a slot taken and left in one pass is. */
  private placeholder(key: unknown, slot: number): VirtualRow<T> {
    return { index: -1, slot, key, item: this.items()[0]!, style: PARKED };
  }

  private recycledSlot(key: unknown, item: T, index: number): number {
    // A sticky row is a type of its own: native keeps the translate it moved one by, and a plain
    // row taking its slot commits no transform to put it back. A row that stops or starts being
    // sticky takes a new slot for the same reason.
    const sticky = this.sticky.rows().has(index);
    const held = this.recycled.get(key);
    if (held && this.sticky.isType(held.type) === sticky) return held.slot;
    const type = this.sticky.recyclingType(index, this.itemType()?.(item, index));
    const slot = this.unpark(key, type) ?? this.parked.get(type)?.pop()?.slot ?? this.nextSlot++;
    this.recycled.set(key, { slot, type, row: null });
    return slot;
  }

  /**
   * Take an item's own parked row out as it comes back: its slot if it is of the type the item now
   * is, and gone either way, or the window would hold its key twice.
   */
  private unpark(key: unknown, type: unknown): number | undefined {
    for (const [kind, pool] of this.parked) {
      const at = pool.findIndex((row) => row.key === key);
      if (at < 0) continue;
      const [row] = pool.splice(at, 1);
      return kind === type ? row!.slot : undefined;
    }
    return undefined;
  }

  /**
   * A row laid itself out; what `virtualListRow` calls. Only a row that sizes itself is measured,
   * and a height that has not changed changes nothing.
   */
  measureRow(row: VirtualRow<T>, layout: { width?: number; height?: number } | undefined): void {
    if (!this.measuring() || !layout || row.parked) return;
    const size = this.horizontal() ? layout.width : layout.height;
    if (size === undefined || this.measured.get(row.key) === size) return;
    this.measured.set(row.key, size);
    this.forgetDeparted();
    const index = this.indexOfKey()?.get(row.key);
    if (index === undefined) return;
    this.table()?.set(index, size + this.rowGap());
    this.measuredVersion.update((version) => version + 1);
  }

  /**
   * A row handed a view native has laid out before. Native reports a layout only when a view's
   * frame differs from the last one it reported, so an item that lands where the view already was,
   * at the same size, is never measured; the view's last size is its own until native says
   * otherwise.
   */
  adoptRow(row: VirtualRow<T>, layout: { width?: number; height?: number }): void {
    if (!this.measured.has(row.key)) this.measureRow(row, layout);
  }

  /** Drop the measurements of items long gone, so churn cannot grow the map without bound. */
  private forgetDeparted(): void {
    const items = this.items();
    if (this.measured.size <= items.length * 2 + 64) return;
    const current = new Set(this.keys() ?? items);
    for (const key of this.measured.keys()) if (!current.has(key)) this.measured.delete(key);
  }

  /** A separator for every rendered row but the list's last, in its leading row's slot. */
  protected readonly gaps = computed<Gap<T>[]>(() => {
    if (!this.separator()) return [];
    const items = this.items();
    const gaps: Gap<T>[] = [];
    for (const row of this.window()) {
      if (row.parked || this.onLastLine(row.index)) continue;
      const style = this.measuring() ? this.measuredGapStyle(row) : this.gapStyle(row);
      if (!style) continue;
      // What follows it along the list: the next line's first item, not the one beside it.
      const trailingItem = items[this.lineStart(this.lineOf(row.index) + 1)]!;
      gaps.push({
        index: row.index,
        style,
        context: {
          $implicit: row.item,
          leadingItem: row.item,
          trailingItem,
          leadingIndex: row.index,
        },
      });
    }
    return gaps;
  });

  /** The row's own slot, laid out to put the separator at its trailing edge. */
  private gapStyle(row: VirtualRow<T>): Record<string, unknown> {
    let style = this.gapStyles.get(row.style);
    if (!style) {
      style = {
        ...row.style,
        flexDirection: this.horizontal() ? 'row' : 'column',
        justifyContent: 'flex-end',
        pointerEvents: 'box-none',
      };
      this.gapStyles.set(row.style, style);
    }
    return style;
  }

  /**
   * A measured row's slot, over the row itself: nothing until its height is known, since drawing
   * it at the estimate would put a line through the middle of a row that turns out taller.
   */
  private measuredGapStyle(row: VirtualRow<T>): Record<string, unknown> | null {
    if (!this.measured.has(row.key)) return null;
    const start = this.topOf(row.index);
    const size = this.heightOf(row.index);
    const horizontal = this.horizontal();
    const flip = this.flipText();
    const across = this.across();
    const cached = this.measuredGaps.get(row.key);
    const placed = horizontal
      ? { ...across, left: start, width: size, transform: flip }
      : { ...across, top: start, height: size, transform: flip };
    if (cached && holds(cached, placed)) return cached;
    const style: Record<string, unknown> = horizontal
      ? { position: 'absolute', ...across, left: start, width: size, flexDirection: 'row' }
      : { position: 'absolute', ...across, top: start, height: size };
    style['justifyContent'] = 'flex-end';
    style['pointerEvents'] = 'box-none';
    if (flip) style['transform'] = flip;
    this.measuredGaps.set(row.key, style);
    if (this.measuredGaps.size > 256) this.measuredGaps.clear();
    return style;
  }

  /** The header, pinned with the rows when `stickyHeader` says so: see `StickyRows`. */
  protected readonly headerStyle = this.sticky.headerStyle;

  /**
   * The footer, flipped back like every row when the list is inverted, as FlatList inverts its
   * header and footer cells too; otherwise both read upside down.
   */
  protected readonly footerStyle = computed(() => {
    const flip = this.flipText();
    return flip ? { transform: flip } : undefined;
  });

  /** Which rows are on screen far enough to count, by the caller's threshold. */
  private viewableAt(offset: number): number[] {
    const viewport = this.viewport();
    if (!viewport) return [];

    const threshold = this.itemVisiblePercentThreshold() / 100;
    const rows: number[] = [];
    for (const row of this.window()) {
      if (row.parked) continue;
      const start = this.topOf(row.index);
      const size = this.heightOf(row.index);
      const shown = Math.min(start + size, offset + viewport) - Math.max(start, offset);
      if (shown > 0 && shown >= size * threshold) rows.push(row.index);
    }
    return rows;
  }

  /** The last set announced, so the output fires on a change rather than on every frame. */
  private announced: number[] = [];
  /** The items the last set was announced from: new items are a change even at the same indices. */
  private announcedFrom: readonly T[] | null = null;

  /**
   * Announce a change in what is on screen.
   *
   * Deliberately not a `computed` over a signal offset. A fling produces a scroll event per
   * frame, and writing a signal on each one costs a change-detection pass whether or not anything
   * moved into view; comparing here costs an array walk over the window and emits only when the
   * set really changed.
   */
  private announceViewable(offset: number): void {
    const viewable = this.viewableAt(offset);
    const entered = viewable.filter((index) => !this.announced.includes(index));
    const left = this.announced.filter((index) => !viewable.includes(index));
    const items = this.items();
    const same = items === this.announcedFrom || viewable.length === 0;
    if (entered.length === 0 && left.length === 0 && same) return;

    this.announced = viewable;
    this.announcedFrom = items;
    this.viewableItemsChanged.emit({
      viewable: viewable.map((index) => {
        const key = this.keyAt(index);
        return {
          index,
          // What is viewable is in the window, so it holds a slot already.
          slot: this.recycled.get(key)?.slot ?? -1,
          key,
          item: items[index]!,
          style: this.styleFor(index, false),
        };
      }),
      entered,
      left,
    });
  }

  /**
   * Scroll so that a row is at the start of the viewport, less `viewOffset`. The window moves
   * there at once, and the row is held there while the rows around it are measured.
   */
  scrollToIndex(options: { index: number; animated?: boolean; viewOffset?: number }): void {
    // Untracked, as are the other scrolls: they read the list's state and write what it depends on,
    // so an effect that called one would depend on that too, and run again without end.
    untracked(() => {
      const items = this.items();
      if (!items.length) return;
      const index = Math.max(0, Math.min(options.index, items.length - 1));
      const within = -(options.viewOffset ?? 0);
      const offset = this.topOf(index) + within;
      this.lastOffset = offset;
      this.anchor = { key: this.keyAt(index), within, items, index };
      this.jumpTo(index);
      // The start of its line, which is what a scroll event there gives, so the fill keeps its way.
      this.moveTo(this.lineStart(this.lineOf(index)));
      // The list is at the row already, so the new items are placed from there.
      this.forgetAsked();
      this.sendScrollTo(this.headerHeight() + offset, options.animated ?? true);
    });
  }

  /** Scroll to an offset along the list's own axis: x when it is horizontal, y otherwise. */
  scrollToOffset(options: { offset: number; animated?: boolean }): void {
    const { offset, animated = true } = options;
    const send = () => this.sendScrollTo(offset, animated);
    untracked(() => {
      send();
      this.ask({ command: 'scrollTo', animated, send }, offset);
    });
  }

  scrollToEnd(options: { animated?: boolean } = {}): void {
    const animated = options.animated ?? true;
    const send = () => this.sendScrollToEnd(animated);
    untracked(() => {
      send();
      this.ask({ command: 'scrollToEnd', animated, send }, Infinity);
    });
  }

  private sendScrollTo(offset: number, animated: boolean): void {
    this.jumpTo(this.indexAt(offset - this.headerHeight()));
    const [x, y] = this.horizontal() ? [offset, 0] : [0, offset];
    this.sticky.jumping(this.reachable(offset), animated);
    // In place of a correction queued in this render, which would undo it once that is done.
    this.pendingScroll = null;
    // An animation is sent to the offset itself, and stopped by what is mounted as it runs.
    const short = !animated && this.stopsShort(offset, this.viewport());
    this.dispatchScroll('scrollTo', [x, y, animated], short);
  }

  private sendScrollToEnd(animated: boolean): void {
    this.sticky.jumping(this.reachable(Infinity), animated);
    this.jumpTo(this.items().length - 1);
    this.pendingScroll = null;
    // An animation is sent to the bottom of the rows, a viewport past where a jump stops.
    const short = this.stopsShort(Infinity, animated ? 0 : this.viewport());
    this.dispatchScroll('scrollToEnd', [animated], short);
  }

  /** Send a scroll, and again once the rows are mounted if it stops short without them. */
  private dispatchScroll(command: string, args: readonly unknown[], short: boolean): void {
    this.engine.dispatchCommand(this.node, command, args);
    const scroll = ++this.scrollsSent;
    if (!short) return;
    void framesToMount().then(() => {
      if (scroll !== this.scrollsSent) return;
      // Nor is the scroll that reports this one a fling.
      this.stopSpeed();
      this.engine.dispatchCommand(this.node, command, args);
    });
  }

  /**
   * Whether native may stop a scroll to `offset` short, `before` the bottom of the rows it has
   * mounted. Android runs the commands it has waiting before it mounts the views it has waiting,
   * so one sent after a render can run on the rows before it. iOS keeps them in order.
   */
  private stopsShort(offset: number, before: number): boolean {
    const extent = this.extent();
    const viewport = this.viewport();
    if (nativePlatform() !== 'android' || viewport <= 0) return false;
    const header = this.headerHeight();
    const end = Math.min(offset, header + extent - viewport);
    return end > Math.max(0, header + this.mountedExtent - before) + HOLD_TOLERANCE;
  }

  /** Follow what native has mounted: less at once, and more once the frames for it have run. */
  private trackMounted(): void {
    if (nativePlatform() !== 'android') return;
    const extent = this.extent();
    if (extent === this.renderedExtent) return;
    if (extent < this.renderedExtent) this.shortened++;
    this.renderedExtent = extent;
    this.mountedExtent = Math.min(this.mountedExtent, extent);
    const shortened = this.shortened;
    void framesToMount().then(() => {
      if (shortened === this.shortened) this.mountedExtent = extent;
    });
  }

  private slotStyle(index: number): Record<string, unknown> {
    const start = this.topOf(index);
    const size = this.heightOf(index);
    const horizontal = this.horizontal();
    const key = horizontal ? 'left' : 'top';
    const extent = horizontal ? 'width' : 'height';

    const flip = this.flipText();
    const across = this.acrossOf(index);

    let style = this.slots.get(index);
    // The flip is part of the comparison because turning the list over changes every row, and a
    // cached slot would otherwise keep the orientation it was built with.
    const placed = { ...across, [extent]: size, [key]: start, transform: flip };
    const stale = !style || !holds(style, placed);

    if (stale) {
      style = horizontal
        ? { position: 'absolute', ...across, left: start, width: size }
        : { position: 'absolute', ...across, top: start, height: size };
      // The transform is the row's half of the inversion.
      if (flip) style['transform'] = flip;
      this.slots.set(index, style);
      return style;
    }
    return style!;
  }

  protected onScroll(
    event: NativeSyntheticEvent<{ contentOffset?: { x?: number; y?: number }; timestamp?: number }>,
  ): void {
    const contentOffset = event.nativeEvent?.contentOffset;
    const along = (this.horizontal() ? contentOffset?.x : contentOffset?.y) ?? 0;
    const content = along - this.headerHeight();

    // The first *visible* row, not the first rendered one. The overscan is applied where the
    // window is built, so that both edges can be measured from the same place.
    // Not clamped to the items: an input set in the same task as this event has not reached the
    // list yet, and the window clamps when it renders.
    this.trackSpeed(content, event.nativeEvent?.timestamp);
    this.follow(content);
    this.sticky.scrolled(along);
    this.checkEnd(along);
    this.announceViewable(content);
  }

  /** Take the viewport's leading edge, in the rows' own space, as where the list is. */
  private follow(content: number): void {
    const visible = this.indexAt(content);
    if (visible !== this.visible()) this.moveTo(visible);
    this.lastOffset = content;
    this.anchorAt(visible, content);
  }

  /**
   * Points the window reaches past the viewport for the scroll's speed, positive toward the end,
   * in steps of a quarter viewport: written only when it moves a step, so a fling costs a pass
   * for it every few frames rather than on every scroll event.
   */
  private readonly ahead = signal(0);
  /** The speed's lead before rounding to a step, eased from one event to the next. */
  private eased = 0;
  /** The offset of the last scroll event, and when it arrived. */
  private lastScroll = { offset: 0, at: -Infinity };
  /** Lets go of the reach once scroll events stop, which is all a scroll that stops sends. */
  private speedTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Follow the scroll's speed, from each scroll event's offset and the time native sent it, in
   * milliseconds, which iOS and Android both give. Not the time it reached JavaScript: a thread
   * that fell behind gets a fling's events in a burst, which would read as no time at all between
   * them. Where native gives no time, as on the web, the time it arrived.
   */
  private trackSpeed(offset: number, sent: number | undefined): void {
    const ms = this.velocityLead();
    const now = typeof sent === 'number' && Number.isFinite(sent) ? sent : performance.now();
    const elapsed = now - this.lastScroll.at;
    const moved = offset - this.lastScroll.offset;
    this.lastScroll = { offset, at: now };
    const viewport = this.viewport();
    // A pause, or the first event of a scroll, starts the speed over.
    if (!ms || !viewport || elapsed <= 0 || elapsed > PAUSE_MS) {
      this.eased = 0;
    } else {
      const reach = 3 * viewport;
      const clamp = (value: number) => Math.max(-reach, Math.min(reach, value));
      // Halfway to the new speed, so one late event does not throw the window around.
      this.eased = clamp((this.eased + clamp((moved / elapsed) * ms)) / 2);
    }
    const step = viewport / 4;
    const ahead = step ? Math.round(this.eased / step) * step : 0;
    this.ahead.set(ahead);
    clearTimeout(this.speedTimer);
    if (ahead) this.speedTimer = setTimeout(() => this.stopSpeed(), PAUSE_MS);
  }

  /** Start the speed over: a pause, or a jump, which is no fling. */
  private stopSpeed(): void {
    clearTimeout(this.speedTimer);
    this.lastScroll = { offset: 0, at: -Infinity };
    this.eased = 0;
    this.ahead.set(0);
  }

  /** The most viewports rendered ahead of the scroll direction and behind it. */
  private fillCaps(): { ahead: number; behind: number } {
    const extra = Math.max(0, Math.floor(this.windowSize()) - 1);
    const behind = Math.floor(extra / 3);
    return { ahead: extra - behind, behind };
  }

  /** Move the window to a new visible row. */
  private moveTo(visible: number): void {
    this.turn(Math.sign(visible - this.visible()));
    this.visible.set(visible);
  }

  /**
   * Start the fill over before a scroll the list is told to make lands past the rendered rows, so
   * it renders one viewport there, not the whole filled window, in a single pass. A scroll the
   * user makes keeps it: one past the rendered rows is a fling outrunning them, which is what the
   * fill is for.
   */
  private jumpTo(index: number): void {
    const span = this.span();
    if (span && (index < span.first || index >= span.last)) this.fill.set({ before: 0, after: 0 });
    // Nor is the scroll that reports it a fling: its speed starts over from where it lands.
    this.stopSpeed();
  }

  /**
   * Follow a change of scroll direction: the rows filled behind are now ahead, and those ahead are
   * kept only up to what is kept behind.
   */
  private turn(direction: number): void {
    if (!direction || direction === this.direction()) return;
    this.direction.set(direction);
    this.fill.set(this.reach());
  }

  /** The side the window grows on next, ahead of the scroll first, or null once both are full. */
  private nextFill(reach: { before: number; after: number }): 'before' | 'after' | null {
    const { ahead, behind } = this.fillCaps();
    const [front, back] =
      this.direction() > 0 ? (['after', 'before'] as const) : (['before', 'after'] as const);
    return reach[front] < ahead ? front : reach[back] < behind ? back : null;
  }

  /**
   * Grow the window by a viewport once the JS thread has been free for a batch period, ahead of
   * the scroll first. Every window change restarts the wait, so a fling is never slowed by it.
   */
  private scheduleFill(): void {
    clearTimeout(this.fillTimer);
    const reach = this.reach();
    // Keep a cut made by a lower windowSize, so raising it again fills a batch at a time.
    const fill = untracked(this.fill);
    if (fill.before !== reach.before || fill.after !== reach.after) this.fill.set(reach);
    if (!this.span() || this.viewport() <= 0) return;
    const side = this.nextFill(reach);
    if (!side) return;
    this.fillTimer = setTimeout(
      () => this.fill.set({ ...reach, [side]: reach[side] + 1 }),
      FILL_BATCH_MS,
    );
  }

  protected onLayout(
    event: NativeSyntheticEvent<{ layout?: { width?: number; height?: number } }>,
  ): void {
    const layout = event.nativeEvent?.layout;
    this.viewport.set((this.horizontal() ? layout?.width : layout?.height) ?? 0);
    this.viewportMeasured = true;
    this.zeroSize?.laidOut(this.viewport(), this.items().length > 0);
    this.checkEnd(this.headerHeight() + this.lastOffset);
    this.announceViewable(this.lastOffset);
  }

  /** The header's extent along the axis, which every row sits after. */
  protected onHeaderLayout(
    event: NativeSyntheticEvent<{ layout?: { width?: number; height?: number } }>,
  ): void {
    const layout = event.nativeEvent?.layout;
    const height = (this.horizontal() ? layout?.width : layout?.height) ?? 0;
    if (height === this.headerHeight()) return;
    const along = this.headerHeight() + this.lastOffset;
    this.headerHeight.set(height);
    if (this.holdPastHeader()) return;
    // Native keeps its offset and sends no scroll event, so the rows moved under the viewport by
    // the difference: the window, the end and what is viewable are taken again from there.
    this.follow(along - height);
    this.checkEnd(along);
    this.announceViewable(along - height);
  }

  /**
   * The header grew or shrank - a typing indicator in a chat's, a banner in a feed's - and every
   * row moved with it. Held like an insert when the caller asked for that and the viewport is
   * past the header, among the rows; at the start the user is looking at the header, and it is
   * left to push the rows along. Made at once rather than after a render, because a layout arrives
   * outside change detection and nothing else may be about to render.
   */
  private holdPastHeader(): boolean {
    const hold = this.maintainVisibleContentPosition();
    if (!hold || this.lastOffset <= (hold.autoscrollToTopThreshold ?? 0)) return false;
    this.sendScrollTo(this.headerHeight() + this.lastOffset, false);
    return true;
  }

  /**
   * The content view was laid out: its size is the scroll view's content size, footer and all, as
   * ScrollView.js reads it. Native sends a scroll view no `contentSizeChange` of its own.
   */
  protected onContentLayout(event: NativeSyntheticEvent<{ layout?: Size }>): void {
    const layout = event.nativeEvent?.layout;
    if (!layout) return;
    this.contentSize = this.horizontal() ? layout.width : layout.height;
    this.contentSizeFor = this.headerHeight() + this.extent();
    this.contentSizeChange.emit({ width: layout.width, height: layout.height });
    this.checkEnd(this.headerHeight() + this.lastOffset);
  }

  /** The scroll view's content along the axis, header and all. */
  private contentExtent(): number {
    // Native's size is for the rows it last laid out; until it reports for these, their own extent.
    const own = this.headerHeight() + this.extent();
    return this.contentSizeFor === own ? this.contentSize : own;
  }

  /** The user took the scroll over: native's own events move the rows from here. */
  protected onDragBegin(): void {
    this.forgetAsked();
    this.scrollsSent++;
    this.sticky.dragged();
  }

  /** A scroll came to rest: see `StickyRows.rested`. */
  protected onScrollEnd(): void {
    this.sticky.rested();
  }

  /**
   * How far toward `offset` the content lets native scroll. Android stops a scroll at its end and
   * says nothing of it; iOS goes past, and its scroll end event says where it came to rest.
   */
  private reachable(offset: number): number {
    const viewport = this.viewport();
    const total = this.contentExtent();
    // Past the content by the inset after it, where the scroll view lets it go.
    const inset = this.contentInset();
    const after = (this.horizontal() ? inset?.right : inset?.bottom) ?? 0;
    const end = viewport > 0 ? Math.max(0, total - viewport + after) : total;
    return Math.min(Math.max(0, offset), end);
  }

  private checkEnd(y: number): void {
    const count = this.items().length;
    const viewport = this.viewport();
    if (!count || !viewport) return;
    const distanceFromEnd = this.contentExtent() - (y + viewport);
    // Away from the end again re-arms it, as React Native does, so a load that failed is retried
    // the next time the user comes back down.
    if (distanceFromEnd > this.endReachedThreshold() * viewport) {
      this.endReachedFor = -1;
      return;
    }
    if (this.endReachedFor === count) return;
    this.endReachedFor = count;
    this.endReached.emit({ distanceFromEnd });
  }
}

/** Whether a cached slot style already has every one of these props. */
function holds(style: Record<string, unknown>, props: Record<string, unknown>): boolean {
  return Object.entries(props).every(([prop, value]) => style[prop] === value);
}

/**
 * Put on each row's view: `<view [virtualListRow]="row">`. Applies the row's style, and reports
 * the row's layout to the list, which is how a list of rows that size themselves learns how tall
 * each one is.
 */
@Directive({
  selector: '[virtualListRow]',
  host: {
    '[style]': 'row().style',
    // A parked row is not read out: see `PARKED`.
    '[attr.aria-hidden]': 'row().parked ? true : null',
    '(layout)': 'onLayout($event)',
  },
})
export class VirtualListRow<T = unknown> {
  readonly row = input.required<VirtualRow<T>>({ alias: 'virtualListRow' });
  private readonly list = inject<VirtualList<T>>(VirtualList);
  /** The last layout native reported for this view, whichever item it held. */
  private layout: { width?: number; height?: number } | undefined;

  constructor() {
    effect(() => {
      const row = this.row();
      if (this.layout) untracked(() => this.list.adoptRow(row, this.layout!));
    });
  }

  protected onLayout(
    event: NativeSyntheticEvent<{ layout?: { width?: number; height?: number } }>,
  ): void {
    this.layout = event.nativeEvent?.layout ?? this.layout;
    this.list.measureRow(this.row(), event.nativeEvent?.layout);
  }
}
