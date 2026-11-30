import { Component, computed, signal, viewChild } from '@angular/core';
import {
  Text,
  View,
  VirtualList,
  VirtualListNumColumns,
  VirtualListRow,
  VirtualListStickyLevel,
  flattenSections,
  type SectionRow,
} from '@ng-native/components';

export interface Contact {
  readonly id: string;
  readonly name: string;
}

export interface ContactSection {
  readonly key: string;
  readonly title: string;
  readonly data: readonly Contact[];
}

type Row = SectionRow<Contact, ContactSection>;

/** A header is 30 along the list, an item 40, and a footer, with nothing drawn in it, 0. */
export const HEADER = 30;
export const ITEM = 40;

const sizeOf = (row: Row) => (row.kind === 'header' ? HEADER : row.kind === 'item' ? ITEM : 0);
const levelOf = (row: Row) => (row.kind === 'header' ? 0 : null);
const keyOf = (row: Row) =>
  row.kind === 'item' ? row.context.item.id : `${row.kind} ${row.context.section.key}`;
const labelOf = (row: Row) =>
  row.kind === 'item'
    ? row.context.item.name
    : row.kind === 'header'
      ? row.context.section.title
      : '';

/**
 * Sections on `<virtual-list>` itself: `flattenSections`'s rows, the headers pinned at level 0,
 * and headers and footers across a grid's whole width.
 */
@Component({
  selector: 'x-virtual-sections',
  imports: [VirtualList, VirtualListNumColumns, VirtualListStickyLevel, Text, View],
  template: `
    <virtual-list
      #list
      [items]="rows()"
      [itemHeight]="sizeOf"
      [keyExtractor]="keyOf"
      [overscan]="1"
      [windowSize]="1"
      [velocityLead]="0"
      [horizontal]="horizontal()"
      [inverted]="inverted()"
      [virtualListStickyLevel]="levelOf"
      [virtualListNumColumns]="columns()"
      [virtualListFullLine]="isEdge"
      [style]="fill"
    >
      @for (row of list.window(); track row.slot) {
        <view [style]="row.style" [nativeID]="'row' + row.index"
          ><text>{{ label(row.item) }}</text></view
        >
      }
    </virtual-list>
  `,
})
export class VirtualSections {
  readonly list = viewChild.required(VirtualList);
  readonly sections = signal<readonly ContactSection[]>(sections());
  readonly rows = computed(() => flattenSections<Contact, ContactSection>(this.sections()));
  readonly horizontal = signal(false);
  readonly inverted = signal(false);
  readonly columns = signal(1);
  readonly fill = { flex: 1 };
  readonly sizeOf = sizeOf;
  readonly levelOf = levelOf;
  readonly keyOf = keyOf;
  readonly label = labelOf;
  readonly isEdge = (row: Row) => row.kind !== 'item';
}

/** The same sections on rows that size themselves. */
@Component({
  selector: 'x-virtual-sections-flow',
  imports: [VirtualList, VirtualListRow, VirtualListStickyLevel, Text, View],
  template: `
    <virtual-list
      #list
      [items]="rows()"
      [estimatedItemHeight]="40"
      [keyExtractor]="keyOf"
      [overscan]="1"
      [virtualListStickyLevel]="levelOf"
      [style]="fill"
    >
      @for (row of list.window(); track row.key) {
        <view [virtualListRow]="row" [nativeID]="'row' + row.index"
          ><text>{{ label(row.item) }}</text></view
        >
      }
    </virtual-list>
  `,
})
export class VirtualSectionsFlow {
  readonly list = viewChild.required(VirtualList);
  readonly sections = signal<readonly ContactSection[]>(sections());
  readonly rows = computed(() => flattenSections<Contact, ContactSection>(this.sections()));
  readonly fill = { flex: 1 };
  readonly levelOf = levelOf;
  readonly keyOf = keyOf;
  readonly label = labelOf;
}

/**
 * Four sections of ten contacts: section `s` is rows `12s` (its header) to `12s + 11` (its
 * footer), and its contact `c` row `12s + 1 + c`.
 */
export function sections(): ContactSection[] {
  return ['A', 'B', 'C', 'D'].map((letter) => ({
    key: letter,
    title: letter,
    data: Array.from({ length: 10 }, (_, c) => ({ id: `${letter}${c}`, name: `${letter} ${c}` })),
  }));
}
