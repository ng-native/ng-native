import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  booleanAttribute,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { DESKTOP, Direction } from '@ng-native/device';
import { Engine, HostEngine, type EngineNode } from '@ng-native/fabric';
import { optionalBoolean } from './transforms.ts';
import { View } from './view.ts';
import { ViewBase } from './view-base.ts';

export type ModalPresentationStyle = 'fullScreen' | 'pageSheet' | 'formSheet' | 'overFullScreen';
/**
 * What `anchor` takes: an element, its `ElementRef`, or a component such as a `<pressable>`. A
 * template reference types as `HTMLElement` for an element and as its class for a component, so
 * both are named; at run time an element is its engine node, and a component's is its `node`.
 */
export type ModalAnchor =
  ElementRef | EngineNode | HTMLElement | ViewBase | { readonly node: unknown } | null | undefined;

/** The engine node an anchor stands for. */
function anchorNode(anchor: ModalAnchor): EngineNode | null {
  if (!anchor) return null;
  if (anchor instanceof ElementRef) return anchor.nativeElement as EngineNode;
  if ('nodeKind' in anchor) return anchor as EngineNode;
  return ((anchor as { node?: unknown }).node as EngineNode | undefined) ?? null;
}

export type ModalOrientation =
  'portrait' | 'portrait-upside-down' | 'landscape' | 'landscape-left' | 'landscape-right';

/**
 * Content presented over everything else. Commits as `ModalHostView`.
 *
 * RN's `Modal.js` gives the native host `{position: 'absolute'}` (the engine's default for it)
 * and puts the children inside a full-bleed view carrying the backdrop colour. Without the
 * container the content has no backdrop and no layout box, so a modal renders as nothing.
 *
 * Events are element events: `(requestClose)` for the Android back button and an iOS swipe,
 * `(show)`, `(dismiss)`, and `(orientationChange)`.
 *
 * The container is pinned to the leading edge with `[side]: 0`, the same as RN's own Modal.js -
 * `left` in a left-to-right layout, `right` in a right-to-left one - so the backdrop starts from
 * the edge content actually begins at rather than always the physical left.
 */
@Component({
  selector: 'modal',
  imports: [View],
  template: `<view [style]="containerStyle()" collapsable="false"><ng-content /></view>`,
  host: {
    '[visible]': 'visible() && !awaitingAnchor()',
    '[transparent]': 'transparent()',
    '[animationType]': 'animationType()',
    '[presentationStyle]': 'resolvedPresentationStyle()',
    '[supportedOrientations]': 'supportedOrientations()',
    '[allowSwipeDismissal]': 'allowSwipeDismissal()',
    '[statusBarTranslucent]': 'statusBarTranslucent()',
    '[navigationBarTranslucent]': 'navigationBarTranslucent()',
    '[hardwareAccelerated]': 'hardwareAccelerated()',
    '[anchor]': 'anchorTag()',
  },
})
export class Modal extends ViewBase {
  /**
   * Whether the modal is showing. Defaults to true, as in RN. While false the engine leaves the
   * native host out of the commit, as RN's Modal returns null when hidden, because the host
   * covers the screen and takes every touch whether or not it presents; on iOS a modal that was
   * showing stays until native reports its dismissal.
   */
  readonly visible = input(true, { transform: booleanAttribute });
  /** See through to the screen behind; the container gets no backdrop. */
  readonly transparent = input(false, { transform: booleanAttribute });
  /** The container's background when not transparent. Defaults to white. */
  readonly backdropColor = input<string>();
  /** How the modal appears and leaves. Defaults to `none`. */
  readonly animationType = input<'none' | 'slide' | 'fade'>();
  /** iOS: full screen, a sheet, or over the current content. `overFullScreen` if transparent. */
  readonly presentationStyle = input<ModalPresentationStyle>();
  /** iOS: which orientations the modal may rotate to. Defaults to portrait. */
  readonly supportedOrientations = input<readonly ModalOrientation[]>();
  /** iOS: let a downward swipe dismiss the modal, reported through `(requestClose)`. */
  readonly allowSwipeDismissal = input(undefined, { transform: optionalBoolean });
  /**
   * Android: draw under the status bar. Always on under Android edge-to-edge (Expo SDK 57), where
   * React Native ignores `false`.
   */
  readonly statusBarTranslucent = input(undefined, { transform: optionalBoolean });
  /**
   * Android: draw under the navigation bar. Always on under Android edge-to-edge (Expo SDK 57),
   * where React Native ignores `false`. In an app that opts out, it needs `statusBarTranslucent`.
   */
  readonly navigationBarTranslucent = input(undefined, { transform: optionalBoolean });
  /** Android: give the modal's window a hardware-accelerated surface. */
  readonly hardwareAccelerated = input(undefined, { transform: optionalBoolean });

  /**
   * The element the modal points at. With one, it shows as a popover at the element on macOS and
   * Linux; on every other OS, iPadOS included, it shows as it would without one. Committed as the
   * react tag of the element's view.
   */
  readonly anchor = input<ModalAnchor>();

  private readonly direction = inject(Direction);
  /** Only the desktop host reads the anchor, so only there does the modal wait for it. */
  private readonly readsAnchor = inject(DESKTOP);
  /** For the anchor view tag, which only the engine itself hands out. */
  private readonly views = inject(Engine, { optional: true });
  private readonly injector = inject(Injector);

  /** The anchor's view tag, committed as `anchor`, or undefined with none. */
  protected readonly anchorTag = signal<number | undefined>(undefined);
  /**
   * Whether the anchor's view has still to commit, which gives it its tag. On a desktop OS the modal
   * waits: the host reads the anchor as it presents, and one presented without it stays a sheet.
   */
  protected readonly awaitingAnchor = signal(false);

  protected readonly resolvedPresentationStyle = computed(
    () => this.presentationStyle() ?? (this.transparent() ? 'overFullScreen' : undefined),
  );

  protected readonly containerStyle = computed(() => ({
    [this.direction.rtl() ? 'right' : 'left']: 0,
    top: 0,
    flex: 1,
    backgroundColor: this.transparent() ? 'transparent' : (this.backdropColor() ?? 'white'),
  }));

  constructor() {
    super();
    // A modal made outside a change detection (with a routed page, by `createComponent`) is in the
    // tree before its `visible` binding has run, and a commit in between would read it as showing:
    // the host presents it, empty, for that one commit. It starts hidden, and the binding's first
    // value says whether it shows.
    this.engine.setProp(this.node, 'visible', false);
    // RN's host claims any touch that reaches it, so nothing inside the modal can hand a
    // gesture to the screen underneath.
    const stop = inject(HostEngine).setResponder(this.node, {
      onStartShouldSetResponder: () => true,
    });
    inject(DestroyRef).onDestroy(stop);

    effect(() => this.followAnchor(anchorNode(this.anchor())));

    effect(() => {
      const style = this.presentationStyle();
      if (this.transparent() && style && style !== 'overFullScreen') {
        console.warn(
          `[angular-native] <modal> is transparent, which needs presentationStyle="overFullScreen" on iOS; '${style}' will not be see-through.`,
        );
      }
    });
  }

  /**
   * Commit the anchor's tag. A view not yet committed has none, so it is read again once the
   * commit that makes it has happened.
   */
  private followAnchor(node: EngineNode | null): void {
    if (!node) {
      // The engine commits a prop that goes as null, which takes it off the native view.
      this.anchorTag.set(undefined);
      this.awaitingAnchor.set(false);
      return;
    }
    const tag = this.views?.tagOf(node);
    if (tag != null) {
      this.anchorTag.set(tag);
      this.awaitingAnchor.set(false);
      return;
    }
    // Elsewhere nothing reads the anchor, and a modal hidden to wait for it would be dismissed.
    if (this.readsAnchor) this.awaitingAnchor.set(true);
    afterNextRender(
      () => {
        if (anchorNode(this.anchor()) !== node) return;
        this.anchorTag.set(this.views?.tagOf(node) ?? undefined);
        // Once: an anchor that has still not committed is left out, and the modal shows anyway.
        this.awaitingAnchor.set(false);
      },
      { injector: this.injector },
    );
  }
}
