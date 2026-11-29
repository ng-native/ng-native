import { afterRenderEffect, Component, signal, viewChild } from '@angular/core';
import { SectionHeader, SectionItem, SectionList } from '../../components/src/section-list.ts';
import { Text } from '../../components/src/text.ts';
import { View } from '../../components/src/view.ts';
import { VirtualList } from '../../components/src/virtual-list.ts';

/** A screen that scrolls its list from an effect, as one that restores where the user was does. */
@Component({
  selector: 'x-virtual-scroll-effect',
  imports: [VirtualList, Text, View],
  template: `
    <virtual-list
      #list
      [items]="rows()"
      [itemHeight]="40"
      [windowSize]="1"
      [velocityLead]="lead()"
      [maintainVisibleContentPosition]="hold()"
      [style]="fill"
    >
      @for (row of list.window(); track row.index) {
        <view [style]="row.style"
          ><text>{{ row.item }}</text></view
        >
      }
    </virtual-list>
  `,
})
export class VirtualScrollEffect {
  readonly list = viewChild.required(VirtualList);
  readonly rows = signal(Array.from({ length: 1000 }, (_, i) => 'row ' + i));
  readonly hold = signal<
    { minIndexForVisible: number; autoscrollToTopThreshold?: number } | undefined
  >(undefined);
  readonly lead = signal(0);
  readonly fill = { flex: 1 };
  /** What the effect calls on the list, given again for each new scroll. */
  readonly scroll = signal<((list: VirtualList<unknown>) => void) | null>(null);
  runs = 0;

  constructor() {
    afterRenderEffect({
      write: () => {
        const scroll = this.scroll();
        if (!scroll) return;
        this.runs++;
        scroll(this.list());
      },
    });
  }
}

/** The same for a list of sections: twenty of fifty items. */
@Component({
  selector: 'x-section-scroll-effect',
  imports: [SectionList, SectionHeader, SectionItem, Text],
  template: `
    <section-list
      [sections]="rows()"
      [itemHeight]="40"
      [sectionHeaderHeight]="30"
      [windowSize]="1"
      [velocityLead]="0"
      [style]="fill"
    >
      <ng-template sectionHeader let-section
        ><text>{{ section.title }}</text></ng-template
      >
      <ng-template sectionItem let-item
        ><text>{{ item }}</text></ng-template
      >
    </section-list>
  `,
})
export class SectionScrollEffect {
  readonly list = viewChild.required(SectionList);
  readonly rows = signal(
    Array.from({ length: 20 }, (_, s) => ({
      title: 'section ' + s,
      data: Array.from({ length: 50 }, (_, i) => 'row ' + s + '.' + i),
    })),
  );
  readonly fill = { flex: 1 };
  readonly scroll = signal<((list: SectionList<unknown>) => void) | null>(null);
  runs = 0;

  constructor() {
    afterRenderEffect({
      write: () => {
        const scroll = this.scroll();
        if (!scroll) return;
        this.runs++;
        scroll(this.list() as SectionList<unknown>);
      },
    });
  }
}
