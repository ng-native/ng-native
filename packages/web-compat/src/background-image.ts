import type { BackgroundDrawer, BackgroundStyle, Engine, EngineNode } from '@ng-native/fabric';
import { commitLater } from './commit-later.ts';
import { keptOwn } from './in-document.ts';
import { parseUrl } from './parse-url.ts';

/**
 * A box's background of one image, `background: url('/wallpaper.jpg') center / cover`, drawn as
 * the platform's image under what the box holds: native paints gradients alone as a background.
 * The engine tells this of each box's background image (`Engine.setBackgroundDrawer`). The image
 * is fetched from its address resolved against the page's, as an `<img>`'s is, and kept from a
 * script as the box's own.
 *
 * ponytail: sized and placed as the platform's image can be, by its `resizeMode`: `cover`,
 * `contain`, a size of the whole box both ways (`stretch`), an image of its own size repeated
 * (`repeat`), or alone and centred, scaled down where it is larger than the box. A position
 * other than the middle (the top left corner, tiled), a size in points, a repeat on one axis
 * alone, `round` and `space`, drawn as `repeat`, and a repeat of a contained image, drawn once,
 * are not read, each said with a warning in development; place the image in a view of its own if
 * a library is seen needing them. Its corners are not cut to the box's.
 */

const drawn = new WeakMap<EngineNode, EngineNode>();
const UNDER_ALL = -2147483647;

const URL_VALUE = /^url\(\s*(['"]?)([\s\S]*)\1\s*\)$/i;

/** What draws background images in an app with this package: see `Engine.setBackgroundDrawer`. */
export function backgroundDrawer(engine: Engine): BackgroundDrawer {
  return (node, background) => commitLater(engine, () => draw(node, background, engine));
}

function draw(node: EngineNode, background: BackgroundStyle | null, engine: Engine): void {
  const image = drawn.get(node);
  if (!background) {
    drawn.delete(node);
    if (image?.parent) engine.removeChild(image.parent, image);
    return;
  }
  const view = image ?? made(node, engine);
  if (view.parent !== node) {
    const first = node.childList[0];
    if (first) engine.insertBefore(node, view, first);
    else engine.appendChild(node, view);
  }
  const base = String((node as { baseURI?: unknown }).baseURI ?? 'about:blank');
  const written = JSON.parse(`"${URL_VALUE.exec(background.image)?.[2] ?? ''}"`) as string;
  // A list, as an `<img>`'s is: Android's image view reads no single source.
  engine.setProp(view, 'source', [{ uri: parseUrl(written, base)?.href ?? written }]);
  engine.setProp(view, 'resizeMode', resizeModeOf(background));
}

/** The image view a box's background is drawn by, over the whole box and under what it holds. */
function made(node: EngineNode, engine: Engine): EngineNode {
  const view = engine.createElement('image');
  // A view of this package's own, which no template writes or claims, and no rule matches or
  // counts among the box's children, for :empty and :first-child.
  view.anonymous = true;
  view.outsideCascade = true;
  keptOwn.add(view);
  engine.setProp(view, 'style', {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    // Under every box in it, one a rule sets below the rest included: a browser paints a box's
    // background before anything it holds.
    zIndex: UNDER_ALL,
    pointerEvents: 'none',
  });
  drawn.set(node, view);
  return view;
}

/** How the platform's image fills the box for a background's size and repeat. */
function resizeModeOf(background: BackgroundStyle): string {
  const mode = fillOf(background);
  // Stretched over the whole box, it is wherever it is placed.
  if (mode !== 'stretch' && !placedAs(background.position, mode === 'repeat' ? 0 : 50)) {
    unread(
      'background-position',
      background.position,
      mode === 'repeat' ? 'tiled from the top left corner' : 'placed in the middle of the box',
    );
  }
  return mode;
}

function fillOf({ size, repeat }: BackgroundStyle): string {
  // Covered, the box has no room for a second image. Contained, it may, which is left empty.
  if (size === 'contain' && repeatedOn(repeat)) {
    unread('background-repeat', repeat, 'drawn once, contained in the box');
  }
  if (size === 'cover' || size === 'contain') return size;
  const { x, y } = (size ?? {}) as { x?: unknown; y?: unknown };
  if (x === '100%' && y === '100%') return 'stretch';
  if (size !== 'auto' && (x !== 'auto' || y !== 'auto')) {
    unread('background-size', size, 'drawn at its own size. cover, contain and 100% 100% are read');
  }
  return tiledOf(repeat) ? 'repeat' : 'center';
}

/**
 * Whether an image is repeated: on both axes, or on neither where one alone is asked for. `round`
 * and `space` repeat it as `repeat` does.
 */
function tiledOf(repeat: unknown): boolean {
  const [across, down] = axesOf(repeat);
  if (across !== down) unread('background-repeat', repeat, 'repeated on neither axis');
  else if (across && /round|space/.test(JSON.stringify(repeat))) {
    unread('background-repeat', repeat, 'repeated at its own size, with no space between');
  }
  return across && down;
}

/** Whether an image is repeated across and down, as written. */
function axesOf(repeat: unknown): [boolean, boolean] {
  const axes = (repeat ?? {}) as { x?: unknown; y?: unknown };
  return [axes.x !== 'no-repeat', axes.y !== 'no-repeat'];
}

const repeatedOn = (repeat: unknown): boolean => axesOf(repeat).includes(true);

/** Whether a position is the share of the box given on both axes: 0 the top left, 50 the middle. */
function placedAs(position: unknown, share: number): boolean {
  const at = (position ?? {}) as Record<string, unknown>;
  const on = (start: string, end: string) =>
    at[start] !== undefined ? percent(at[start]) === share : percent(at[end]) === 100 - share;
  return on('left', 'right') && on('top', 'bottom');
}

const percent = (value: unknown): number | undefined =>
  value === 0 ? 0 : typeof value === 'string' && /%$/.test(value) ? parseFloat(value) : undefined;

const told = new Set<string>();

/** A part of a background the image is not drawn by, said once per value in development. */
function unread(property: string, value: unknown, drawn: string): void {
  const written = `${property}: ${JSON.stringify(value)}`;
  // A value is said once for each way it is drawn: a repeat on one axis is drawn contained too.
  if ((typeof __DEV__ !== 'undefined' && !__DEV__) || told.has(written + drawn)) return;
  told.add(written + drawn);
  console.warn(
    `[angular-native] ${written} is not read for a background image, which is ${drawn}.`,
  );
}

declare const __DEV__: boolean | undefined;
