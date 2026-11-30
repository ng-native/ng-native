---
title: Lists
summary: <virtual-list> and <section-list>, the windowed replacement for FlatList and SectionList.
art: lists
---

# Lists

## Virtual list

`<virtual-list>` is this project's replacement for `FlatList`, `SectionList` and
`VirtualizedList`, none of which are reachable because they are React component trees several
layers deep. It is a native scroll view sized to the full extent of the list, with only the
visible rows and a surrounding buffer (`overscan`, four rows by default, to cover fling gaps)
actually rendered and absolutely positioned inside it - the windowing a long list needs to stay
fast.

While the JS thread is idle, the window grows a viewport at a time, ahead of the scroll direction
first, so a fling lands on rows that are already drawn. `windowSize` caps it, as `FlatList`'s
does: the viewport on screen and at most `windowSize - 1` more, five in all by default, with about
two-thirds of the extra viewports ahead of the scroll and the rest behind. A list with expensive
rows can lower it, and a `windowSize` of 1 fills no extra viewports.
`<section-list>` takes the same input.

While the list scrolls, the window also reaches past the viewport in the direction of the scroll,
by about the distance the list covers in `velocityLead` milliseconds (500 by default) at its recent
speed, in steps of a quarter viewport and up to three viewports. A fast fling then lands on rows
that were rendered while the window change that needed them was still on its way through
JavaScript. The reach drops back as the scroll slows, and 200ms after the last scroll event. The
first scroll event after a `scrollToIndex`, `scrollToOffset` or `scrollToEnd` call does not count
toward the speed. Later events do, including those of an animated scroll. A `velocityLead` of 0
turns it off. `<section-list>` takes the same input.

`scrollToIndex`, `scrollToOffset`, `scrollToEnd` and a section list's `scrollToLocation` can be
called from an effect. The effect does not depend on what they read, so one that scrolls when the
items change reads the items itself:

```ts
import { afterRenderEffect, Component, signal, viewChild } from '@angular/core';
import { Text, VirtualList, VirtualListRow } from '@ng-native/components';

@Component({
  selector: 'app-transcript',
  imports: [Text, VirtualList, VirtualListRow],
  template: `
    <virtual-list #list [items]="messages()" [itemHeight]="44" style="flex: 1">
      @for (row of list.window(); track row.slot) {
        <text [virtualListRow]="row">{{ row.item }}</text>
      }
    </virtual-list>
  `,
})
export class Transcript {
  protected readonly messages = signal<string[]>([]);
  private readonly list = viewChild.required(VirtualList);

  constructor() {
    afterRenderEffect({
      write: () => {
        this.messages();
        this.list().scrollToEnd();
      },
    });
  }
}
```

A handler can also shorten the items and then scroll. The list gets its new items at the next
render, after native has started the scroll. If the new items end before where the list was or
where the scroll was going, the list calls `scrollToOffset` or `scrollToEnd` again after that
render, unless a jump (`animated: false`) to an offset already left it within them. An animated
scroll starts from the new end when the list was past it.

The list reads scroll events outside Angular's listeners, so its own listener marks no view for
checking. A scroll event that moves no row in or out of the window checks only what reads the
signals it changes, such as a pinned sticky row, and the views of any `(scroll)` handler the app
binds on the list.

The rendering loop is deliberately not something this component owns. `<virtual-list>` computes
_which_ rows should exist, as `window()`, and the caller's own `@for` renders them - so tracking,
reuse and destruction all behave exactly as they would for any other `@for`:

```html
<virtual-list #list [items]="rows()" [itemHeight]="56" (endReached)="loadMore()" class="flex-1">
  <text listHeader>{{ rows().length }} results</text>
  @for (row of list.window(); track row.slot) {
  <view [virtualListRow]="row">
    <text>{{ row.item.label }}</text>
  </view>
  }
  <text listFooter>End of list</text>
</virtual-list>
```

`virtualListRow` applies the row's style and reports its layout back to the list;
`[style]="row.style"` does the first half alone, which is all a list of fixed heights needs.

### Rows that size themselves

Leave `itemHeight` unset and each row takes the height its content gives it, as a feed's posts
and a chat's messages do. The rendered rows are laid out in normal flow after a spacer standing in
for the rows above them, so native places every row correctly in the frame it first appears in,
and each row's layout tells the list its height for sizing what is not rendered. A row that has not
been measured yet counts as `estimatedItemHeight` (a number, or a function of the item and its
index; 50 by default). Measurements are kept by `keyExtractor`, so they follow their item across
inserts, removals and moves:

```html
<virtual-list
  #feed
  [items]="posts()"
  [estimatedItemHeight]="estimateOf"
  [keyExtractor]="idOf"
  [maintainVisibleContentPosition]="{ minIndexForVisible: 0, autoscrollToTopThreshold: 40 }"
>
  @for (row of feed.window(); track row.slot) {
  <view [virtualListRow]="row"><app-post [post]="row.item" /></view>
  }
</virtual-list>
```

When a row above the one on screen turns out taller or shorter than its estimate, the offset is
corrected by the difference, so what the user is reading does not move. The correction is a
`scrollTo` made after the commit, so one made mid-fling lands where the last scroll event said the
list was.

### Keeping position when rows change

`maintainVisibleContentPosition` holds what is on screen still when rows are inserted or removed
before it: new posts arriving at the top of a feed, older messages loaded above the ones being
read. It takes React Native's shape. Rows before `minIndexForVisible` never anchor the position,
and within `autoscrollToTopThreshold` points of the start the list scrolls to what arrived instead,
which is what a feed at its top and a chat at its newest message want. Without it an insert above
the viewport moves the content, as `UITableView` and `FlatList` do.

`scrollToOffset` or `scrollToEnd` called in the handler that changes the rows takes the place of
holding the position. An animated one starts from the held position.

### Identity, recycling and row state

A row's `key` is `keyExtractor`'s answer for its item, or the item itself without one. Each
item in the window holds a `slot`, and keeps it for as long as it stays in the window, inserts
and removals included. `track row.slot` recycles: a row scrolling in takes the slot, and so the
views, of one that has scrolled out, and only its bindings are updated. On a fast fling that is
most of the work a frame does.

A slot whose item leaves the window is not destroyed at once: up to six per row type are kept
rendered but hidden (out of the flow with no opacity and taking no touch, marked `row.parked`, and
always last in `window()`), so the next row to arrive reuses their views however many passes later,
as a `UITableView` reuse queue does. When rows come in different kinds - a text post and a photo
post, a message and a date divider - `itemType` (a function of the item and its index) keeps a pool
per kind, so a slot is only recycled into a row of its own kind and its views fit without being
rebuilt.

A recycled row's components keep their fields, as a reused `UITableViewCell` does, so state held
in a row component passes to whichever item arrives in its slot. Keep per-item state outside the
row (in the list's data, or a store keyed by id), or derive it from the item so it resets when the
item changes, which is `prepareForReuse` in Angular's terms:

```ts
readonly expanded = linkedSignal({ source: () => this.post().id, computation: () => false });
```

Track by `row.key` instead when a row must never be recycled - a focused text input, a row
mid-animation. `track row.index` keeps a view with a position rather than an item, so after an
insert above it shows a different item; avoid it for rows with any state of their own.

Content marked `listHeader` or `listFooter` renders above and below the windowed rows in normal
flow, the way `FlatList`'s header and footer components do. `itemHeight` takes either a fixed number
or a function of the item and its index, for rows that are not all the same height. `horizontal`
lays rows out along `x` instead of `y`; `inverted` flips the list to scroll from the bottom, with
every row flipped back the right way up. Its first item is the one at the bottom, as `FlatList`'s
is, so a chat passes its messages newest first. `stickyIndices` pins specific rows to the leading
edge while the rest scroll underneath them, and `stickyHeader` pins the `listHeader` content until
the first sticky row pushes it off - between them, `FlatList`'s `stickyHeaderIndices`. A
`<refresh-control>` (see the [scroll view page](/packages/components/scroll-view)) projects like any
other child. The list is a native scroll view and takes the scroll view's own props as `FlatList`
does: `pagingEnabled`, `snapToInterval`, `decelerationRate`, `showsHorizontalScrollIndicator`,
`scrollEventThrottle`, `keyboardDismissMode`, `contentInsetAdjustmentBehavior` and the rest, with
the same defaults, so a horizontal list rubber-bands sideways and `'fast'` is resolved to the rate
UIKit takes. `horizontal`, `maintainVisibleContentPosition` and `keyboardShouldPersistTaps` are the
list's own, described above.

A separator is an `<ng-template virtualListSeparator>`, drawn between each pair of rows and not
after the last, and told the rows either side as `FlatList`'s `ItemSeparatorComponent` is. It is
drawn at the trailing edge of the leading row's slot, so `itemHeight` includes it, as
`getItemLayout`'s `length` does in React Native. A row that sizes itself has its separator drawn
over its trailing edge once its height is known:

```html
<virtual-list #list [items]="rows()" [itemHeight]="57">
  @for (row of list.window(); track row.slot) {
  <view [virtualListRow]="row"><text>{{ row.item.label }}</text></view>
  }
  <ng-template virtualListSeparator let-leading let-trailing="trailingItem">
    <view [style]="{ height: 1, backgroundColor: '#ddd' }"></view>
  </ng-template>
</virtual-list>
```

### Row actions

A row that swipes aside to show an action is a pan on the row, built on the
[gesture](/packages/components/gestures) and [worklet](/packages/components/animation) entry
points. The action sits behind the row's content, and the content slides over it:

```ts
import { Component, effect, input, output } from '@angular/core';
import { Gesture } from 'react-native-gesture-handler';
import { withTiming } from 'react-native-reanimated';
import { Pressable, Text, View } from '@ng-native/components';
import { NativeGesture } from '@ng-native/components/gestures';
import { WorkletStyle, sharedValue, workletStyle } from '@ng-native/components/reanimated';

/** How far the row opens: the width of the action behind it. */
const OPEN = 88;

@Component({
  selector: 'app-swipe-row',
  imports: [NativeGesture, Pressable, Text, View, WorkletStyle],
  template: `
    <pressable class="action" accessibilityRole="button" (press)="remove.emit()">
      <text>Delete</text>
    </pressable>
    <view class="front" [gesture]="swipe" [workletStyle]="slide"><ng-content /></view>
  `,
  styles: `
    .action {
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      width: 88px;
      align-items: center;
      justify-content: center;
      background-color: #d92d20;
    }
    .front {
      background-color: #ffffff;
    }
  `,
})
export class SwipeRow {
  /** What the row shows, so a row recycled for another item closes. */
  readonly item = input.required<unknown>();
  readonly remove = output<void>();

  private readonly x = sharedValue(0);
  protected readonly slide;
  protected readonly swipe;

  constructor() {
    // Locals, since a worklet cannot close over `this`.
    const x = this.x;
    const from = sharedValue(0);
    this.slide = workletStyle([x], (offset) => {
      'worklet';
      return { transform: [{ translateX: offset.value }] };
    });
    this.swipe = Gesture.Pan()
      .activeOffsetX([-12, 12]) // a sideways drag is the row's
      .failOffsetY([-10, 10]) // a vertical one fails it, and the list scrolls
      .onBegin(() => {
        'worklet';
        from.value = x.value;
      })
      .onUpdate((event) => {
        'worklet';
        x.value = Math.min(0, Math.max(-OPEN, from.value + event.translationX));
      })
      .onEnd(() => {
        'worklet';
        x.value = withTiming(x.value < -OPEN / 2 ? -OPEN : 0);
      });
    // The list recycles a row's views for another item: close before it shows the next one.
    effect(() => {
      this.item();
      x.value = 0;
    });
  }
}
```

```html
@for (row of list.window(); track row.slot) {
<view [virtualListRow]="row">
  <app-swipe-row [item]="row.item" (remove)="remove(row.item)">
    <text>{{ row.item.label }}</text>
  </app-swipe-row>
</view>
}
```

Three things make it sit well in a list. `failOffsetY` fails the pan on a vertical drag, so the
list keeps its scroll. The content has a background, or the action shows through it. And the
`item` input closes the row when its slot is recycled: without it, a row left open scrolls out and
the next item to take its views arrives already open, since a recycled row keeps its fields.

A long press for a menu is `(longPress)` on the row's `<pressable>` with
[`Dialogs.choose()`](/packages/device/dialogs). On iOS the system's own context menu, which lifts
the row and shows a preview, is [`UiContextMenu`](/packages/expo/expo-ui#a-context-menu), with the
row as its trigger inside a `<ui-view-host>`.

### Padding and gaps

`contentPadding` puts space around the rows inside the scrolling content, as `FlatList`'s
`contentContainerStyle` padding does: one number for every side, or `{ top, right, bottom, left }`.
The leading side comes before the first row and the trailing side after the last, and the sides
across the axis inset every row. `rowGap` puts space between one row and the next, and not before
the first or after the last. The list places its rows itself, so these are numbers it counts in
every offset, rather than classes on a container:

```html
<virtual-list #list [items]="rows()" [itemHeight]="72" [contentPadding]="24" [rowGap]="12">
  @for (row of list.window(); track row.slot) {
  <view [virtualListRow]="row" class="card"><text>{{ row.item.label }}</text></view>
  }
</virtual-list>
```

`itemHeight` stays the row's own size, without the gap. A row that sizes itself is measured
without it too. `scrollToIndex` puts a row's own top at the start of the viewport, past the
leading padding, as `FlatList`'s does. Sticky rows, viewability and `endReached` count the padding
and gaps. The header and footer sit outside the padding. An inverted list turns the padding over
with everything else, so its `top` is at the bottom of the screen. A separator is still drawn at
the trailing edge of its row, before the gap.

`endReached` fires once per change in item count, when the scroll position comes within
`endReachedThreshold` viewport-heights of the end - the hook for loading another page. It is
checked on a scroll, a layout and a change of items, so a list shorter than its viewport asks for
its next page without a drag. Scrolling away from the end and back fires it again, so a page that
failed to load is retried. `viewableItemsChanged` reports which rows are currently on screen by
`itemVisiblePercentThreshold`, and reports again when the items change under them.

The end is the end of the content: the header, the rows and the footer. `contentSizeChange` reports
that size, as `<scroll-view>`'s does, each time the content is laid out at a new one.

<!-- api: VirtualList -->

### Columns

`[virtualListNumColumns]` on the list lays items side by side, as `FlatList`'s `numColumns` does: a
photo library or a shop's products, windowed a line at a time. `[virtualListColumnGap]` spaces the
columns, and `rowGap` the lines:

```html
<virtual-list
  #list
  [items]="photos()"
  [itemHeight]="120"
  [rowGap]="2"
  [virtualListNumColumns]="3"
  [virtualListColumnGap]="2"
>
  @for (row of list.window(); track row.slot) {
  <image [virtualListRow]="row" [source]="{ uri: row.item.uri }" resizeMode="cover" />
  }
</virtual-list>
```

Each item is still its own row of the window, with its own slot and key, so the `@for` is the
same as a plain list's and recycling, `scrollToIndex`, viewability and `endReached` work by item.
Items fill a line from the leading edge, so the first column is on the right in a right-to-left
layout, and every column is the same width. A line is as tall as its tallest item, and the others
on it stretch to that height. A sticky row takes a line to itself, so a month's header can pin
across a whole grid while its photos scroll under it, which `SectionList` cannot do with columns.
`[virtualListFullLine]` gives other rows a line to themselves the same way: a function of each
item and its index, true for a row that spans the grid, such as a month's header that scrolls with
its photos rather than pinning, or a footer under them. The row after it starts a new line.
`contentPadding` insets the grid as it does rows. A separator template is drawn under each item but
those on the last line, as wide as its column, with the first item of the next line as its
`trailingItem`; `FlatList` draws one a line, given the line's items.

Columns are for a vertical list with `itemHeight`, as `numColumns` is vertical only in React
Native. On a horizontal list, or rows that size themselves, the list keeps one item a line and says
so in development. Changing the count with the same `items` lays them out again and scrolls to
where the item at the top of the viewport moved, as far into its new line as the viewport was into
its old one; on a shorter line than that, the viewport shows the rows after it. New `items` at the
same time are placed at the same offset, unless `maintainVisibleContentPosition` holds them.

<!-- api: VirtualListNumColumns -->

### Sticky levels

`[virtualListStickyLevel]` on the list pins rows at more than one level: a year at the leading
edge, its month under it and the day under that, as a calendar's agenda or a grouped table does.
It takes a function of each item and its index that returns the row's level, 0 for the outermost,
or `null` for a row that scrolls with the rest:

```html
<virtual-list
  #list
  [items]="rows()"
  [itemHeight]="44"
  [virtualListStickyLevel]="levelOf"
  [virtualListMaxStickyLevels]="2"
>
  @for (row of list.window(); track row.slot) {
  <view [virtualListRow]="row"><text>{{ row.item.label }}</text></view>
  }
</virtual-list>
```

```ts
protected readonly levelOf = (row: Row) =>
  row.kind === 'year' ? 0 : row.kind === 'month' ? 1 : row.kind === 'day' ? 2 : null;
```

A row pins under the nearest row before it of each level further out than its own, and stays
there while the rows after it scroll under it. The next row at its own level, or at one further
out, pushes it off: a new day pushes the day before it off and leaves the month and the year, a
new month pushes the month and its day off, and a new year all three. A row drawn over another is
the one further out, so a row being pushed off slides under the rows it was pinned under.
`[virtualListMaxStickyLevels]` keeps the levels from that number on from pinning: with 2, years
and months pin and days scroll with the rest. Without it every level pins.

The rows of `stickyIndices` are at level 0, so the two can be given together, and they pin
whatever `[virtualListMaxStickyLevels]` is, which limits the levels the function gives.
`stickyHeader` is pushed off by the first sticky row whatever its level. With columns, a sticky
row of any level takes a line to itself. On a horizontal list the levels pin side by side from the
leading edge.

Rows that size themselves pin at every level as rows with `itemHeight` do, each under the rows
pinned over it at the heights they were measured at. A row not measured yet pins at its estimate
until its layout arrives.

<!-- api: VirtualListStickyLevel -->

## Section list

`<section-list>` is `SectionList`: `sections` of `{ title, data }`, drawn from templates for the
section header, each item, the section footer, the separator between items of one section and the
separator at each edge of a section.
Like React Native's, it is the windowed list over flattened rows - a header, the items, then a
footer for each section - so it windows exactly as `<virtual-list>` does.

```html
<section-list
  #contacts="sectionList"
  [sections]="sections()"
  [itemHeight]="itemHeight"
  [sectionHeaderHeight]="28"
  (endReached)="loadMore()"
>
  <ng-template sectionHeader let-section><text>{{ section.title }}</text></ng-template>
  <ng-template sectionItem let-item let-index="index"><text>{{ item.name }}</text></ng-template>
  <ng-template sectionSeparator><view [style]="line"></view></ng-template>
  <ng-template sectionEdgeSeparator><view [style]="rule"></view></ng-template>
</section-list>
```

`sectionSeparator` is `ItemSeparatorComponent`, drawn between two items of one section and told
`leadingItem` and `trailingItem`. `sectionEdgeSeparator` is `SectionSeparatorComponent`, drawn
between a section's header and its first item and between its last item and its footer, and told
the `section`, `leadingSection` and `trailingSection`, plus whichever of `leadingItem` and
`trailingItem` is there. A section with no items draws neither.

Heights are fixed per row, as `getItemLayout` makes them: `itemHeight`, `sectionHeaderHeight` and
`sectionFooterHeight` are numbers or functions, and an item's height includes its separators.
A section separator is drawn in the first and last item's slots, so a section's first and last
items are taller by its height, which a number cannot express:

```ts
// 44pt items, a 1pt item separator and an 8pt section separator.
protected readonly itemHeight = (_item: Contact, index: number, section: ContactSection) =>
  44 + (index === 0 ? 8 : 0) + (index === section.data.length - 1 ? 8 : 1);
```

`stickySectionHeadersEnabled` defaults to on for iOS and off for Android, as in React Native.
`scrollToLocation({ sectionIndex, itemIndex })` counts the header as item 0, as React Native does,
and allows for a pinned header. `listHeader` and `listFooter` content, a `<refresh-control>`,
`contentPadding` and `keyboardShouldPersistTaps` pass through, as `<virtual-list>` takes them.

It has no `horizontal` or `inverted` and no viewability events, a separator is not told
`highlighted`, and its host is a plain view with the list filling it, so it takes no scroll-view
props. It has no `keyExtractor` or `maintainVisibleContentPosition` either: rows are fixed height,
so there is no measured height for a key to carry across an insert. Sections built on
`<virtual-list>` itself have all of these but `highlighted` and the scroll-view props.

<!-- api: SectionList -->

### Sections on a virtual list

`flattenSections` gives the rows `<section-list>` draws: for each section a header, its items, then
a footer, each with its `kind` and the `context` its template would be given. Bound to a
`<virtual-list>`'s `items`, they are sections that can do whatever a list can: a grid, a horizontal
or inverted list, rows that size themselves, `keyExtractor`, `maintainVisibleContentPosition` and
viewability events. `[virtualListStickyLevel]` pins the headers:

```html
<virtual-list
  #list
  [items]="rows()"
  [estimatedItemHeight]="44"
  [keyExtractor]="keyOf"
  [virtualListStickyLevel]="levelOf"
>
  @for (row of list.window(); track row.key) {
  <view [virtualListRow]="row" [class.header]="row.item.kind === 'header'">
    <text>{{ labelOf(row.item) }}</text>
  </view>
  }
</virtual-list>
```

```ts
type Row = SectionRow<Contact, ContactSection>;

protected readonly rows = computed(() => flattenSections<Contact, ContactSection>(this.sections()));
protected readonly levelOf = (row: Row) => (row.kind === 'header' ? 0 : null);
protected readonly keyOf = (row: Row) =>
  row.kind === 'item' ? row.context.item.id : `${row.kind} ${row.context.section.key}`;
protected readonly labelOf = (row: Row) =>
  row.kind === 'item' ? row.context.item.name : row.kind === 'header' ? row.context.section.title : '';
```

The rows are new objects each time the sections change, so `keyExtractor` is what carries a
row's measured height and slot across a change: key an item by its own id, and a header or
footer by its section's. Every section has its footer row, drawn in or not, as in `SectionList`,
so `rowGap` spaces it as it does any row.

For a grid, `[virtualListFullLine]` gives each header and footer a line to itself, across the
columns, whether the header pins or scrolls with the items:

```html
<virtual-list
  #list
  [items]="rows()"
  [itemHeight]="heightOf"
  [virtualListNumColumns]="3"
  [virtualListFullLine]="isEdge"
  [virtualListStickyLevel]="levelOf"
></virtual-list>
```

```ts
protected readonly isEdge = (row: Row) => row.kind !== 'item';
```

On a horizontal list the headers pin at the leading edge, and on an inverted one at the end the
list starts from, as React Native's `invertStickyHeaders` does. A deeper level, such as a
subsection's header at level 1, pins under its section's.
