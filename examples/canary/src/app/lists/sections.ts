import { Component, computed, signal } from '@angular/core';
import {
  Pressable,
  Text,
  View,
  VirtualList,
  VirtualListRow,
  VirtualListStickyLevel,
  flattenSections,
  type SectionRow,
} from '@ng-native/components';
import { NativeHeader } from '@ng-native/router';

interface Contact {
  readonly id: string;
  readonly name: string;
  /** Long enough on some to wrap, so rows size themselves. */
  readonly note?: string;
}

interface ContactSection {
  readonly key: string;
  readonly title: string;
  readonly data: readonly Contact[];
}

type Row = SectionRow<Contact, ContactSection>;

const FIRST = ['Ada', 'Ben', 'Chloe', 'Dan', 'Eli', 'Fay', 'Gus', 'Hana', 'Ivo', 'Jade', 'Kai'];
const NOTES = [
  'Met at the conference in the spring, works on lists and scrolling.',
  'Call back after the release.',
];

/**
 * Contacts from A to Z as sections built on `<virtual-list>` itself with `flattenSections`: the
 * letter pinned while its contacts scroll under it, every row sizing itself, down the screen or
 * across it, and inverted, which `<section-list>` does not do.
 */
@Component({
  selector: 'x-sections',
  imports: [
    NativeHeader,
    Pressable,
    Text,
    View,
    VirtualList,
    VirtualListRow,
    VirtualListStickyLevel,
  ],
  template: `
    <native-header title="Virtual sections" />
    <view class="screen grow">
      <view class="bar">
        <pressable
          class="chip"
          [class.current]="horizontal()"
          accessibilityRole="switch"
          [accessibilityState]="{ checked: horizontal() }"
          accessibilityLabel="Across"
          (press)="horizontal.set(!horizontal())"
        >
          <text class="chip-label" [class.current-label]="horizontal()">Across</text>
        </pressable>
        <pressable
          class="chip"
          [class.current]="inverted()"
          accessibilityRole="switch"
          [accessibilityState]="{ checked: inverted() }"
          accessibilityLabel="Inverted"
          (press)="inverted.set(!inverted())"
        >
          <text class="chip-label" [class.current-label]="inverted()">Inverted</text>
        </pressable>
      </view>
      <virtual-list
        #list
        class="grow"
        [items]="rows()"
        [estimatedItemHeight]="48"
        [keyExtractor]="keyOf"
        [horizontal]="horizontal()"
        [inverted]="inverted()"
        [virtualListStickyLevel]="levelOf"
      >
        @for (row of list.window(); track row.key) {
          <view [virtualListRow]="row">
            @if (row.item.kind === 'header') {
              <view class="header" [class.across]="horizontal()"
                ><text class="header-label">{{ row.item.context.section.title }}</text></view
              >
            } @else if (row.item.kind === 'item') {
              <view class="contact" [class.wide]="horizontal()"
                ><text class="name">{{ row.item.context.item.name }}</text>
                @if (row.item.context.item.note) {
                  <text class="note">{{ row.item.context.item.note }}</text>
                }
              </view>
            } @else {
              <text class="footer" [class.across]="horizontal()"
                >{{ row.item.context.section.data.length }} contacts</text
              >
            }
          </view>
        }
      </virtual-list>
    </view>
  `,
  styles: `
    .grow {
      flex: 1;
    }
    .bar {
      flex-direction: row;
      gap: 8px;
      padding: 8px 12px;
    }
    .chip {
      padding: 6px 12px;
      border-radius: 14px;
      background-color: var(--card);
    }
    .current {
      background-color: var(--accent);
    }
    .chip-label {
      color: var(--accent);
      font-size: 13px;
      font-weight: 600;
    }
    .current-label {
      color: white;
    }
    .header {
      padding: 6px 12px;
      background-color: var(--card);
    }
    .across {
      justify-content: center;
    }
    .header-label {
      color: var(--text-strong);
      font-size: 15px;
      font-weight: 700;
    }
    .contact {
      padding: 12px;
    }
    .wide {
      width: 160px;
    }
    .name {
      color: var(--text-strong);
      font-size: 15px;
    }
    .note {
      margin-top: 4px;
      color: var(--text-muted);
      font-size: 13px;
    }
    .footer {
      padding: 4px 12px 12px;
      color: var(--text-muted);
      font-size: 12px;
    }
  `,
})
export class SectionsPage {
  protected readonly horizontal = signal(false);
  protected readonly inverted = signal(false);
  protected readonly rows = computed(() => flattenSections<Contact, ContactSection>(contacts()));
  protected readonly levelOf = (row: Row) => (row.kind === 'header' ? 0 : null);
  protected readonly keyOf = (row: Row) =>
    row.kind === 'item' ? row.context.item.id : `${row.kind} ${row.context.section.key}`;
}

/** A section for each letter, of a few contacts each, some with a note. */
function contacts(): ContactSection[] {
  return Array.from({ length: 26 }, (_, s) => {
    const letter = String.fromCharCode(65 + s);
    return {
      key: letter,
      title: letter,
      data: Array.from({ length: 3 + ((s * 5) % 6) }, (_, c) => ({
        id: `${letter}${c}`,
        name: `${FIRST[(s + c) % FIRST.length]} ${letter}${'abcdefgh'[c % 8]}ton`,
        note: (s + c) % 4 === 0 ? NOTES[(s + c) % NOTES.length] : undefined,
      })),
    };
  });
}
