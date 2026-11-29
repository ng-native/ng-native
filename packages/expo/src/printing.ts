/**
 * `Printing`, bound to `expo-print`: the system's print dialog, and HTML rendered to a PDF file.
 *
 * ```ts
 * private readonly printing = inject(Printing);
 * private readonly window = inject(CURRENT_WINDOW);
 * await this.printing.print({ html: '<h1>Invoice</h1>' });
 * if (this.window) await this.printing.print({ window: this.window }); // macOS: the window's view
 * const pdf = await this.printing.printToPdf(invoiceHtml);
 * ```
 *
 * The module is reached through a slice of its own functions written here, so this entry point
 * needs no types from the package. Where the service is absent - on the web, and in a test that
 * provides no module - every call is inert: `print()` does nothing, and `printToPdf()` and
 * `selectPrinter()` answer null. Where the module is missing from the build, a call throws a
 * `MissingModuleError`.
 */
import { InjectionToken, Service, inject, type Signal } from '@angular/core';
import { OS } from '@ng-native/device';
import { currentPlatform, expoModule, presence } from './native.ts';

/** A printer, as iOS's picker answers it. */
export interface Printer {
  readonly name: string;
  readonly url: string;
}

/**
 * The slice of `expo-print` this calls. The real module is one; a test provides a fake. Each
 * function may be absent, as from a desktop host built before it had it.
 */
export interface NativePrinting {
  printAsync?(options: {
    html?: string;
    uri?: string;
    /** macOS: the surface of the window whose content prints. */
    window?: number;
    printerUrl?: string;
    orientation?: 'portrait' | 'landscape';
  }): Promise<void>;
  printToFileAsync?(options: {
    html: string;
    width?: number;
    height?: number;
  }): Promise<{ uri: string; numberOfPages: number } | null | undefined>;
  /** iOS only: the system's printer picker. */
  selectPrinterAsync?(): Promise<Printer>;
}

/** A window, as `AppWindows` and `CURRENT_WINDOW` answer it: only its surface is read. */
export interface PrintableWindow {
  readonly surface: number;
}

/**
 * What `print()` prints: HTML, a file such as a PDF, or on the desktop what a window shows; and on
 * iOS the printer to use.
 */
export type PrintOptions = (
  | { readonly html: string; readonly uri?: never; readonly window?: never }
  | { readonly uri: string; readonly html?: never; readonly window?: never }
  | {
      /**
       * macOS and Linux: what this window shows, laid out on the paper the print panel has. On
       * macOS web views print their page, and video, the camera preview and Metal content print
       * blank; on Linux it is scaled down to fit one page. Absent on every other OS, where the call
       * does nothing.
       */
      readonly window: PrintableWindow;
      readonly html?: never;
      readonly uri?: never;
    }
) & {
  /** iOS: print to this printer, from `selectPrinter()`, without showing the dialog. */
  readonly printer?: Printer;
  readonly orientation?: 'portrait' | 'landscape';
};

@Service()
export class Printing {
  /** Overridden in a test to print without a printer. */
  static readonly SOURCE = new InjectionToken<NativePrinting | null>(
    'angular-native.printingSource',
    {
      factory: () =>
        // expo-print's web module opens the browser's print dialog, so the web is left absent.
        expoModule('expo-print', () =>
          currentPlatform() === 'web' ? null : (require('expo-print') as NativePrinting),
        ),
    },
  );

  private readonly native = inject(Printing.SOURCE);
  private readonly os = inject(OS, { optional: true }) ?? currentPlatform();

  /**
   * Whether the module is here. False where the service is absent, on an OS the module is not for,
   * and every call is inert; false too in a build missing the module, where a call can throw a
   * `MissingModuleError`.
   */
  readonly available: Signal<boolean> = presence(this.native);

  /**
   * Shows the print dialog for HTML, a file, or on macOS and Linux a window's content. Resolves
   * once it closes, printed or not. A window prints nothing on a phone or the web.
   */
  async print(options: PrintOptions): Promise<void> {
    if (!this.native) return;
    const { printer, window, ...rest } = options;
    if (window) {
      if (this.os !== 'macos' && this.os !== 'linux' && this.os !== 'windows') return;
      await this.native.printAsync?.({ ...rest, window: window.surface });
      return;
    }
    await this.native.printAsync?.(printer ? { ...rest, printerUrl: printer.url } : rest);
  }

  /**
   * Renders HTML to a PDF file in the cache and answers its uri, to share or save. `width` and
   * `height` are the page size in points, US Letter by default. Null where the service is absent,
   * and where the module made no file.
   */
  async printToPdf(
    html: string,
    page: { width?: number; height?: number } = {},
  ): Promise<string | null> {
    if (!this.native) return null;
    return (await this.native.printToFileAsync?.({ html, ...page }))?.uri ?? null;
  }

  /**
   * iOS's printer picker: answers the printer chosen, or null when it is dismissed and on an OS
   * with no picker. Any other failure is rethrown.
   */
  async selectPrinter(): Promise<Printer | null> {
    const pick = this.native?.selectPrinterAsync;
    if (!pick) return null;
    try {
      return await pick.call(this.native);
    } catch (error) {
      // Dismissed, or Android, where expo-print has the function and no picker behind it.
      const code = String((error as { code?: unknown } | null)?.code ?? '');
      if (/cancel/i.test(code) || code === 'ERR_UNAVAILABLE') return null;
      throw error;
    }
  }
}
