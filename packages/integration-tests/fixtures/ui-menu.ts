import { Component, signal } from '@angular/core';
import {
  UiButton,
  UiDivider,
  UiHost,
  UiMenu,
  UiSection,
  UiSlot,
  UiText,
} from '../../expo/src/expo-ui-components.ts';

/** The menu from the report: a label, and a button for each choice. */
@Component({
  selector: 'x-ui-menu-sort',
  imports: [UiButton, UiHost, UiMenu],
  template: `
    <ui-host [matchContents]="true">
      <ui-menu nativeID="sort" label="Sort" accessibilityLabel="Sort the list">
        <ui-button label="Name" (buttonPress)="sort('name')" />
        <ui-button label="Date" (buttonPress)="sort('date')" />
        @if (bySize()) {
          <ui-button label="Size" (buttonPress)="sort('size')" />
        }
      </ui-menu>
    </ui-host>
  `,
})
export class UiMenuSort {
  readonly sorted: string[] = [];
  readonly bySize = signal(false);

  sort(by: string): void {
    this.sorted.push(by);
  }
}

/**
 * Sections, dividers, a disabled button and a nested menu, as a SwiftUI menu has them. The last
 * divider has nothing after it.
 */
@Component({
  selector: 'x-ui-menu-sections',
  imports: [UiButton, UiDivider, UiHost, UiMenu, UiSection],
  template: `
    <ui-host [matchContents]="true">
      <ui-menu nativeID="file" label="File">
        <ui-button label="New" />
        <ui-section [title]="title()">
          <ui-button label="Copy" />
          <ui-button label="Paste" [modifiers]="[{ $type: 'disabled', disabled: true }]" />
        </ui-section>
        <ui-section>
          <ui-button label="Export" />
        </ui-section>
        <ui-button label="Share" />
        <ui-divider />
        <ui-button label="Delete" role="destructive" />
        <ui-menu label="More">
          <ui-button label="Archive" />
        </ui-menu>
        <ui-divider />
      </ui-menu>
    </ui-host>
  `,
})
export class UiMenuSections {
  readonly title = signal('Edit');
}

/** A trigger of the app's own, in the label slot. */
@Component({
  selector: 'x-ui-menu-label-slot',
  imports: [UiButton, UiHost, UiMenu, UiSlot, UiText],
  template: `
    <ui-host [matchContents]="true">
      <ui-menu nativeID="more">
        <ui-slot name="label"><ui-text nativeID="more-label" text="More" /></ui-slot>
        <ui-button label="Archive" />
      </ui-menu>
    </ui-host>
  `,
})
export class UiMenuLabelSlot {}

/** The sort menu inside a component of the app's own, which a click report names. */
@Component({
  selector: 'x-sort-bar',
  imports: [UiButton, UiMenu],
  template: `
    <ui-menu nativeID="sort" label="Sort">
      <ui-button nativeID="by-name" label="Name" />
    </ui-menu>
  `,
})
export class SortBar {}

@Component({
  selector: 'x-ui-menu-in-bar',
  imports: [SortBar, UiHost],
  template: `<ui-host [matchContents]="true"><x-sort-bar /></ui-host>`,
})
export class UiMenuInBar {}
