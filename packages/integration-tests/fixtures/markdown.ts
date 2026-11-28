import { Component, signal, viewChild } from '@angular/core';
import type { Token } from 'marked';
import {
  Markdown,
  type MarkdownClasses,
  type MarkdownLinkPress,
} from '../../components/src/markdown.ts';
import { MarkdownColumns } from '../../components/src/markdown-columns.ts';
import type { MarkdownBlock } from '../../components/src/markdown-blocks.ts';

/** A plain app's screen with a document on it: no router, no Analog, just the component. */
@Component({
  selector: 'x-markdown-screen',
  imports: [Markdown],
  template: `
    <markdown
      [source]="source()"
      [tokens]="tokens()"
      [streaming]="streaming()"
      [classes]="classes()"
      [linkSchemes]="linkSchemes()"
      (linkPress)="pressed($event)"
    />
  `,
})
export class MarkdownScreen {
  readonly source = signal<string | undefined>(undefined);
  readonly tokens = signal<readonly Token[] | undefined>(undefined);
  readonly classes = signal<MarkdownClasses>({});
  readonly streaming = signal(false);
  readonly linkSchemes = signal<readonly string[] | undefined>(undefined);
  readonly presses: { href: string; title: string | null }[] = [];
  prevent = false;

  pressed(event: MarkdownLinkPress): void {
    this.presses.push({ href: event.href, title: event.title });
    if (this.prevent) event.preventDefault();
  }
}

/** A document whose element carries a class of the app's, as a note set smaller than the default is. */
@Component({
  selector: 'x-markdown-sized-screen',
  imports: [Markdown],
  template: `<markdown class="note" [source]="source()" />`,
  styles: `
    .note {
      font-size: 13px;
      line-height: 20px;
    }
  `,
})
export class MarkdownSizedScreen {
  readonly source = signal<string | undefined>(undefined);
}

/** A table's columns on their own, measured directly rather than through a layout pass. */
@Component({
  selector: 'x-markdown-columns-screen',
  imports: [MarkdownColumns],
  template: `<view [markdownColumns]="table()"></view>`,
})
export class MarkdownColumnsScreen {
  readonly table = signal<Extract<MarkdownBlock, { kind: 'table' }>>({
    kind: 'table',
    header: [],
    rows: [],
  });
  readonly columns = viewChild.required(MarkdownColumns);
}

/** The provider, from the same compiled copy of `<markdown>` the screen uses. */
export { provideMarkdownLinkSchemes } from '../../components/src/markdown.ts';
