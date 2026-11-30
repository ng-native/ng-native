/**
 * CSS property -> React Native style property.
 *
 * RN's style language is a subset of CSS with different names in places and no cascade, so this
 * is an allowlist, not a passthrough. An unknown property is dropped with a build warning that
 * names it: on native an unrecognised style key is simply dropped, which is invisible.
 */
const {
  CURRENT_COLOUR,
  CssUnsupported,
  drawnSolid,
  angle,
  camel,
  color,
  wholeColor,
  keyword,
  length,
  nearestWeight,
  number,
  round,
} = require('./values.cjs');
const { backgroundImage, placedBefore, tilePlacing } = require('./gradients.cjs');
const { filter, backgroundSize, backgroundRepeat, backgroundPosition } = require('./filters.cjs');
const { LOGICAL } = require('./shorthands.cjs');
const grid = require('./grid.cjs');

const LENGTH = new Set([
  'width',
  'height',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'top',
  'right',
  'bottom',
  'left',
  'inset-inline-start',
  'inset-inline-end',
  'inset-block-start',
  'inset-block-end',
  'margin-inline-start',
  'margin-inline-end',
  'margin-block-start',
  'margin-block-end',
  'padding-inline-start',
  'padding-inline-end',
  'padding-block-start',
  'padding-block-end',
  'outline-width',
  'outline-offset',
  'font-size',
  'letter-spacing',
  'line-height',
  'border-radius',
  'row-gap',
  'column-gap',
  'flex-basis',
  'border-inline-start-width',
  'border-inline-end-width',
  'border-block-start-width',
  'border-block-end-width',
]);

const COLOR = new Set([
  'color',
  'background-color',
  'border-color',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'text-decoration-color',
  'shadow-color',
  'tint-color',
  'outline-color',
  'border-block-start-color',
  'border-block-end-color',
  'border-inline-start-color',
  'border-inline-end-color',
]);

/**
 * CSS properties whose React Native name is not their camel-cased CSS one.
 *
 * Fabric reads the inline edges as `Start` and `End`: `borderInlineStartColor`, the camel case,
 * is a name it has no reader for, so the colour was sent and never drawn.
 */
const RN_NAME = {
  '-webkit-font-smoothing': 'fontSmoothing',
  'border-inline-start-color': 'borderStartColor',
  'border-inline-end-color': 'borderEndColor',
  'border-inline-start-width': 'borderStartWidth',
  'border-inline-end-width': 'borderEndWidth',
  // The block axis is top and bottom in the only writing mode native lays out.
  'border-block-start-width': 'borderTopWidth',
  'border-block-end-width': 'borderBottomWidth',
  // RN's own spellings of these are aliases some views never read: see `LOGICAL` in
  // shorthands.cjs. The inline edges are Yoga's Start and End; the block axis is top and bottom.
  'inset-inline-start': 'start',
  'inset-inline-end': 'end',
  'inset-block-start': 'top',
  'inset-block-end': 'bottom',
  'margin-inline-start': 'marginStart',
  'margin-inline-end': 'marginEnd',
  'margin-block-start': 'marginTop',
  'margin-block-end': 'marginBottom',
  'padding-inline-start': 'paddingStart',
  'padding-inline-end': 'paddingEnd',
  'padding-block-start': 'paddingTop',
  'padding-block-end': 'paddingBottom',
};

const rnName = (property) => RN_NAME[property] ?? camel(property);

/**
 * Other spellings of a property already mapped. The logical sizes are width and height in the one
 * writing mode native has, horizontal; the `grid-` gaps are the names `gap` had before flexbox
 * borrowed it.
 */
const ALIASES = {
  'inline-size': 'width',
  'block-size': 'height',
  'min-inline-size': 'min-width',
  'max-inline-size': 'max-width',
  'min-block-size': 'min-height',
  'max-block-size': 'max-height',
  'grid-row-gap': 'row-gap',
  'grid-column-gap': 'column-gap',
  'grid-gap': 'gap',
};

/** What native calls an `object-fit`: RN's own table, from its Image component's JavaScript. */
const OBJECT_FIT = {
  contain: 'contain',
  cover: 'cover',
  fill: 'stretch',
  'scale-down': 'contain',
  none: 'none',
};

/** What `-webkit-font-smoothing` takes. */
const FONT_SMOOTHING = new Set(['auto', 'none', 'antialiased', 'subpixel-antialiased']);

/** What `touch-action` takes: every gesture, none, or the ones named. */
const TOUCH_ACTIONS = new Set([
  ...['auto', 'none', 'manipulation', 'pinch-zoom'],
  ...['pan-x', 'pan-y', 'pan-left', 'pan-right', 'pan-up', 'pan-down'],
]);

/** What native calls a `vertical-align`: RN's own table, from its Text component's JavaScript. */
const VERTICAL_ALIGN = { auto: 'auto', top: 'top', bottom: 'bottom', middle: 'center' };

/** A keyword looked up in one of RN's own renaming tables, refused if it is not in it. */
function renamed(table, value, property) {
  if (value?.type === 'length') {
    throw new CssUnsupported(`${property}: native takes a keyword here, not a length`);
  }
  const word = keyword(value, property);
  if (!(word in table)) {
    throw new CssUnsupported(
      `${property}: '${word}' has no native equivalent (${Object.keys(table).join(', ')} do)`,
    );
  }
  return table[word];
}

/**
 * Keywords a property will actually honour, where accepting any identifier would be a lie.
 *
 * Fabric parses each of these against a fixed list of strings and drops anything else without a
 * word, so an identifier passed straight through is a style that silently does nothing. `position`
 * has a hint of its own, because the three values it cannot honour are all values a web developer
 * reaches for on purpose: `fixed` compiled cleanly, committed the string to the shadow node, and
 * left the header scrolling away.
 */
const KEYWORD_VALUES = {
  position: {
    // `fixed` and `sticky` are the engine's: Yoga has neither, so a fixed box is committed under
    // the page it is on, and a sticky one is moved by its scroll view. See fabric's engine.
    allowed: new Set(['relative', 'absolute', 'static', 'fixed', 'sticky']),
    hint: 'Native positions a box relative, absolute, static, fixed or sticky.',
  },
  'text-align': {
    allowed: new Set(['auto', 'start', 'end', 'left', 'center', 'right', 'justify']),
    hint: 'Native has start, end, left, center, right and justify.',
  },
  'text-decoration-style': {
    allowed: new Set(['solid', 'double', 'dotted', 'dashed']),
    hint: 'Native draws solid, double, dotted and dashed decorations.',
  },
  // React Native's own list. Fabric drops anything else without a word, so each of these would
  // compile cleanly and do nothing on device.
  'mix-blend-mode': {
    allowed: new Set([
      'normal',
      'multiply',
      'screen',
      'overlay',
      'darken',
      'lighten',
      'color-dodge',
      'color-burn',
      'hard-light',
      'soft-light',
      'difference',
      'exclusion',
      'hue',
      'saturation',
      'color',
      'luminosity',
      'plus-lighter',
    ]),
    hint: 'Native draws the separable and non-separable blend modes and plus-lighter.',
  },
  overflow: {
    allowed: new Set(['visible', 'hidden', 'scroll']),
    hint: 'Native has visible, hidden and scroll.',
  },
};

/**
 * CSS keywords that are another one on native. `default` is the arrow a pointer draws when it is
 * not over a link, which native calls auto. `auto` overflow is a scroll container on the web, and
 * scroll is how Yoga lays one out; `clip` hides what overflows as `hidden` does.
 */
const SAME_AS = {
  cursor: { default: 'auto' },
  overflow: { auto: 'scroll', clip: 'hidden' },
};

/** The border and outline styles native draws. `none` and `hidden` are no line, not a style. */
const DRAWN_LINES = new Set(['solid', 'dotted', 'dashed']);

/** A border or outline style native can draw, or a refusal naming the ones it can. */
function drawnLine(style, context) {
  if (!DRAWN_LINES.has(style)) {
    throw new CssUnsupported(
      `${context}: native cannot draw a '${style}' line; it draws solid, dotted and dashed.`,
    );
  }
  return style;
}

/** A keyword checked against what its property honours, where that is known. */
function honoured(property, written) {
  const found = SAME_AS[property]?.[written] ?? written;
  const allowed = KEYWORD_VALUES[property];
  if (allowed && !allowed.allowed.has(found)) {
    throw new CssUnsupported(`${property}: ${found} is not supported. ${allowed.hint}`);
  }
  return found;
}

/**
 * The alignment props, which Fabric parses against Yoga's fixed list of strings, dropping anything
 * else without a word. `reads` is that list; `means` is the CSS box-alignment spellings of one of
 * them in a flex container, where `start` is `flex-start` and `normal` is how the property
 * behaves when it is left alone. lightningcss hands `baseline` over as the `first` baseline.
 */
const YOGA_ALIGN = ['auto', 'flex-start', 'center', 'flex-end', 'stretch', 'baseline'];
const POSITIONS = {
  start: 'flex-start',
  end: 'flex-end',
  'self-start': 'flex-start',
  'self-end': 'flex-end',
  first: 'baseline',
};
const CONTENT = ['space-between', 'space-around', 'space-evenly'];
const ALIGNMENT = {
  'align-items': {
    reads: new Set(YOGA_ALIGN.filter((v) => v !== 'auto')),
    means: { ...POSITIONS, normal: 'stretch' },
  },
  'align-self': { reads: new Set(YOGA_ALIGN), means: { ...POSITIONS, normal: 'stretch' } },
  // No baseline for the lines of a wrapping box, in either engine: CSS falls back to start, and
  // React Native does not take the word, so a baseline is the start it comes to.
  'align-content': {
    reads: new Set([...YOGA_ALIGN.filter((v) => v !== 'auto' && v !== 'baseline'), ...CONTENT]),
    means: { ...POSITIONS, normal: 'stretch', first: 'flex-start', baseline: 'flex-start' },
  },
  'justify-content': {
    reads: new Set(['flex-start', 'center', 'flex-end', ...CONTENT]),
    means: { start: 'flex-start', end: 'flex-end', normal: 'flex-start' },
  },
};

/**
 * A font style. Fabric reads `oblique` as a word, with no angle, and lightningcss hands one over
 * with its angle (14deg when none is written), so the keyword is the type and not what is in it.
 */
const fontStyle = (value) => (typeof value === 'string' ? value : value.type);

/**
 * The line-height a `font` shorthand sets, beside the size it sets. A percentage of a size written
 * in points is settled here; of one in em it is deferred, as the longhand is, rather than
 * multiplied by the marker the em size is and committed as NaN. A number is deferred as the
 * longhand's is, because what a child inherits is the number and not the points it comes to here.
 * `normal` clears it, because the shorthand resets every part the author left out.
 */
function fontLineHeight(lineHeight, out) {
  const percentage = lineHeight.value?.type === 'percentage';
  if (percentage && typeof out.fontSize === 'number') {
    out.lineHeight = round(lineHeight.value.value * out.fontSize);
  } else {
    translate('line-height', lineHeight, out);
  }
}

/** An alignment keyword as the Yoga string it means, or a refusal naming the ones there are. */
function alignment(property, value) {
  const { reads, means } = ALIGNMENT[property];
  const found = keyword(value, property);
  if (value?.type === 'baseline-position' && found === 'last') {
    throw new CssUnsupported(
      `${property}: last baseline has no Yoga equivalent; write baseline, which is the first.`,
    );
  }
  const yoga = means[found] ?? found;
  if (!reads.has(yoga)) {
    throw new CssUnsupported(
      `${property}: '${found}' is not an alignment Yoga has. Use one of: ${[...reads].join(', ')}.`,
    );
  }
  return yoga;
}

const KEYWORD = new Set([
  'position',
  'flex-direction',
  'flex-wrap',
  'justify-content',
  'align-items',
  'align-self',
  'align-content',
  'text-align',
  'font-style',
  'direction',
  'resize-mode',
  'pointer-events',
  // RN 0.76 onwards. All of these were previously rejected as having no native equivalent.
  'mix-blend-mode',
  'isolation',
  'box-sizing',
  'outline-style',
  'text-decoration-style',
  'backface-visibility',
  'border-curve',
  'text-align-vertical',
]);

const NUMBER = new Set([
  'order',
  'opacity',
  'flex-grow',
  'flex-shrink',
  'z-index',
  'aspect-ratio',
  'elevation',
]);

/** The logical pairs, and which of lightningcss's two sides is which. See `LOGICAL`. */
const LOGICAL_SIDES = {
  'margin-inline': ['inlineStart', 'inlineEnd'],
  'margin-block': ['blockStart', 'blockEnd'],
  'padding-inline': ['inlineStart', 'inlineEnd'],
  'padding-block': ['blockStart', 'blockEnd'],
  'inset-inline': ['inlineStart', 'inlineEnd'],
  'inset-block': ['blockStart', 'blockEnd'],
};

/**
 * React Native's axis shorthands, which CSS has no property of that name for, as the CSS property
 * one value of each is. `paddingHorizontal` is one length on the left and the right, which is
 * `padding-inline` with one value. Compiled as that is, to the edges, a later or stronger
 * `padding-left` or `padding-inline-start` overrides it on its edge, and it overrides an earlier
 * or weaker one, as the cascade settles any two declarations of an edge.
 */
const AXIS_SHORTHANDS = {
  'padding-horizontal': 'padding-inline',
  'padding-vertical': 'padding-block',
  'margin-horizontal': 'margin-inline',
  'margin-vertical': 'margin-block',
};

/** RN's own list. Anything else is a typographic feature native has no way to ask for. */
const FONT_VARIANTS = new Set([
  'small-caps',
  'oldstyle-nums',
  'lining-nums',
  'tabular-nums',
  'proportional-nums',
  'common-ligatures',
  'no-common-ligatures',
  'discretionary-ligatures',
  'no-discretionary-ligatures',
  'historical-ligatures',
  'no-historical-ligatures',
  'contextual',
  'no-contextual',
  'stylistic-one',
  'stylistic-two',
  'stylistic-three',
  'stylistic-four',
  'stylistic-five',
  'stylistic-six',
  'stylistic-seven',
  'stylistic-eight',
  'stylistic-nine',
]);

function fontVariant(value, context) {
  const word = keyword(value, context);
  if (!FONT_VARIANTS.has(word)) {
    throw new CssUnsupported(
      `${context}: '${word}' is not a font variant native can ask a font for.`,
    );
  }
  return word;
}

/**
 * One axis of `transform-origin`, which CSS writes as a length, a percentage or a side.
 *
 * The keywords are the common spelling - `top left`, `center` - and each is the percentage it is
 * defined as, which is what RN takes and what makes the origin follow the box as it resizes.
 */
const ORIGIN_SIDES = { left: '0%', top: '0%', right: '100%', bottom: '100%' };
function origin(value, axis, context) {
  if (value?.type === 'center') return '50%';
  if (value?.type === 'side') {
    const base = ORIGIN_SIDES[value.side];
    if (base === undefined) throw new CssUnsupported(`${context}: '${value.side}' is not a side`);
    if (value.offset) {
      throw new CssUnsupported(
        `${context}: an offset from a side needs arithmetic at layout time, which native has ` +
          `nowhere to do. Write the percentage or the length on its own.`,
      );
    }
    return base;
  }
  return length(value, context);
}

/**
 * One corner, physical or logical. Both spellings take the same `[horizontal, vertical]` pair and
 * land in a prop RN names exactly as CSS does.
 */
const CORNER_RADIUS = /^border-((top|bottom)-(left|right)|(start|end)-(start|end))-radius$/;

/**
 * Web-only properties, kept apart from the merely unmapped ones so the two can be told apart in
 * the error message. Saying "no React Native equivalent" of a property RN supports is how the
 * allowlist drifted to half of RN's style API without anyone noticing.
 */
const NO_NATIVE_EQUIVALENT = new Set([
  'float',
  'clear',
  'content',
  'visibility',
  'box-decoration-break',
  'clip',
  'clip-path',
  'list-style',
  'list-style-type',
  'list-style-position',
  'list-style-image',
  'table-layout',
  'border-collapse',
  'border-spacing',
  'caption-side',
  'empty-cells',
  'grid',
  'grid-template',
  'columns',
  'column-count',
  'column-width',
  'column-rule',
  'break-inside',
  'break-before',
  'will-change',
  'contain',
  'counter-reset',
  'counter-increment',
  'quotes',
  // Found in the corpus, each reported as "not mapped yet" though RN's style API has nothing for
  // it. Yoga has no `order`, and the rest are the browser's own furniture. `white-space` and
  // `text-overflow` are not here: they become the Text component's `numberOfLines` and
  // `ellipsizeMode` props, which is how native truncates (see `truncation` below).
  'appearance',
  'word-wrap',
  'overflow-wrap',
  'line-break',
  'tab-size',
  'text-size-adjust',
  'text-underline-offset',
  'text-decoration-skip-ink',
  'print-color-adjust',
  'scroll-behavior',
  'resize',
  'accent-color',
]);

/** For each property with one, the keyword that means "none of this", as lightningcss types it. */
const RESETS = {
  'max-width': 'none',
  'max-height': 'none',
  'z-index': 'auto',
  'letter-spacing': 'normal',
};

/**
 * The display value as it was written. lightningcss reads `block` as the pair `block flow`, and
 * reporting "display: flow" named a value nobody wrote.
 */
function displayName(value, word) {
  if (value?.type !== 'pair') return word;
  const { outside, inside } = value;
  if (value.isListItem) return 'list-item';
  if (inside?.type === 'flow') return outside;
  if (inside?.type === 'flow-root') return outside === 'inline' ? 'inline-block' : 'flow-root';
  return outside === 'inline' ? `inline-${inside?.type}` : inside?.type;
}

/**
 * The display values Yoga has. `contents` is Yoga's own, and removes the box while keeping its
 * children in the layout.
 */
const DISPLAY = new Set(['flex', 'none', 'contents']);
/** The block containers, which the engine lays out as flex and commits as flex. */
const FLOW_DISPLAYS = new Set(['block', 'flow-root', 'inline-block']);
/** A grid, which the engine lays out too. */
const GRID_DISPLAYS = new Set(['grid', 'inline-grid']);

const SIDES = { top: 'Top', right: 'Right', bottom: 'Bottom', left: 'Left' };
const CORNERS = {
  topLeft: 'BorderTopLeftRadius',
  topRight: 'BorderTopRightRadius',
  bottomLeft: 'BorderBottomLeftRadius',
  bottomRight: 'BorderBottomRightRadius',
};

/** Expand a four-sided shorthand lightningcss has already split for us. */
function sides(prefix, value, out, context) {
  for (const [side, suffix] of Object.entries(SIDES)) {
    const part = value[side];
    if (part !== undefined) out[`${prefix}${suffix}`] = length(part, `${context}-${side}`);
  }
}

/**
 * A four-sided value native holds as one. Refused when the sides disagree, because dropping three
 * of them is invisible: the same rule `overflow` follows.
 */
function uniform(value, context, name) {
  const words = Object.values(SIDES).map((side) => keyword(value[side.toLowerCase()], context));
  if (new Set(words).size !== 1) {
    throw new CssUnsupported(
      `${context}: native has one ${name} for every side, and these disagree (${words.join(' ')})`,
    );
  }
  return words[0];
}

/**
 * A corner radius. lightningcss always hands back `[horizontal, vertical]`; native has one number
 * per corner, so an elliptical corner is refused rather than silently made circular.
 */
function radius(value, context) {
  if (!Array.isArray(value)) return length(value, context);
  const [horizontal, vertical] = value.map((part) => length(part, context));
  // A radius in em is a marker for the device, not a number, so the two halves are compared by
  // what they say: two markers for the same em are two objects, and were refused as elliptical.
  const shown = (radius) => (typeof radius === 'object' ? JSON.stringify(radius) : radius);
  if (vertical !== undefined && shown(vertical) !== shown(horizontal)) {
    throw new CssUnsupported(
      `${context}: elliptical corners are not supported on native ` +
        `(${shown(horizontal)} / ${shown(vertical)})`,
    );
  }
  return horizontal;
}

/**
 * A CSS transform function list, as the array of single-key objects Fabric's
 * `parseProcessedTransform` walks. Names must match its `operation ==` chain exactly: anything
 * else makes it discard the whole transform, silently.
 */
// eslint-disable-next-line complexity -- a dispatch table: one flat case per CSS form
function transformList(value, context) {
  const out = [];
  for (const op of value) {
    switch (op.type) {
      case 'translateX':
        out.push({ translateX: length(op.value, context) });
        break;
      case 'translateY':
        out.push({ translateY: length(op.value, context) });
        break;
      case 'translate':
        out.push({ translateX: length(op.value[0], context) });
        out.push({ translateY: length(op.value[1], context) });
        break;
      case 'scale':
        out.push({ scaleX: number(op.value[0], context) });
        out.push({ scaleY: number(op.value[1], context) });
        break;
      // The spellings a browser is given for a layer of its own, with nothing along z: a view
      // has no depth, so they are the flat transform, and one that does move along z is refused.
      case 'scale3d':
        out.push({ scaleX: number(op.value[0], context) });
        out.push({ scaleY: number(op.value[1], context) });
        break;
      case 'translate3d':
        flat(op.value[2], op.type, context);
        out.push({ translateX: length(op.value[0], context) });
        out.push({ translateY: length(op.value[1], context) });
        break;
      case 'translateZ':
        flat(op.value, op.type, context);
        break;
      case 'scaleX':
        out.push({ scaleX: number(op.value, context) });
        break;
      case 'scaleY':
        out.push({ scaleY: number(op.value, context) });
        break;
      case 'rotate':
        out.push({ rotate: angle(op.value, context) });
        break;
      case 'rotateX':
        out.push({ rotateX: angle(op.value, context) });
        break;
      case 'rotateY':
        out.push({ rotateY: angle(op.value, context) });
        break;
      case 'rotateZ':
        out.push({ rotateZ: angle(op.value, context) });
        break;
      case 'skewX':
        out.push({ skewX: angle(op.value, context) });
        break;
      case 'skewY':
        out.push({ skewY: angle(op.value, context) });
        break;
      case 'perspective':
        out.push({ perspective: length(op.value, context) });
        break;
      default:
        throw new CssUnsupported(`${context}: the '${op.type}()' transform is not mapped yet`);
    }
  }
  return out;
}

/** Refuse a distance along z that is not zero: a view is flat, and has nowhere to go. */
function flat(distance, name, context) {
  if (distance?.value?.value === 0) return;
  throw new CssUnsupported(
    `${context}: '${name}()' moves a box along z, and a native view is flat. Only 0 is taken.`,
  );
}

/**
 * A border or outline shorthand, into `<prefix>Width`, `<prefix>Style` and `<prefix>Color`.
 *
 * lightningcss fills in whatever the author left out with its initial value, so `border: none`
 * arrives as a `medium` width and a `currentColor` colour. Those parts only matter where the line
 * is drawn: CSS computes the width of a line styled `none` as 0, and a colour nobody can see is
 * not refused for being one native cannot spell.
 *
 * @returns the style, for a caller with its own rule about which styles it can express
 */
function line(value, prefix, out, context, { style: withStyle = true } = {}) {
  const style = value.style === undefined ? undefined : keyword(value.style, context);
  const set = (part, to) => {
    for (const side of lineSides(prefix)) out[`${side}${part}`] = to;
  };
  if (NO_LINE.has(style)) {
    set('Width', 0);
    // Cascades as the style does, so the engine can zero a width a later rule sets: see
    // `NO_BORDER` in css.ts.
    if (prefix === 'border') out.borderStyle = 'none';
    sideStyles(prefix, out, 'none');
    return style;
  }
  if (style !== undefined) sideStyles(prefix, out, style);
  const width = length(value.width, context);
  if (width !== undefined) set('Width', width);
  if (withStyle && style !== undefined) out[`${prefix}Style`] = drawnLine(style, context);
  if (drawnColor(value.color, width)) set('Color', paintColour(value.color, context));
  return style;
}

/**
 * A border, outline, background, text or text decoration colour. `currentColor`, which a line left
 * without a colour also is, is the element's text colour, own or inherited, so it is a marker the
 * engine fills in on device. On `color` itself it is the inherited colour, as CSS reads it there.
 */
function paintColour(value, context) {
  return value?.type === 'currentcolor' ? CURRENT_COLOUR : wholeColor(value, context);
}

/** The colour properties `currentColor` is filled in for on device. */
const PAINT_COLOUR = /^(border-|outline-color$|background-color$|color$|text-decoration-color$)/;

/**
 * Each side's own border style, beside the one style native has for them all. CSS computes the
 * width of a side styled `none` as 0 whatever width another rule gives it, and a rule that
 * styles the side again draws it again: the engine settles the widths from these once the
 * cascade is done, and sends none of them on (`settleBorders` in css.ts).
 */
function sideStyles(prefix, out, style) {
  if (!prefix.startsWith('border')) return;
  // Drawn as native draws it: dashed, dotted, or the solid line every other style is.
  const drawn = style === 'dashed' || style === 'dotted' ? style : 'solid';
  for (const side of lineSides(prefix)) out[`${side}Style`] = NO_LINE.has(style) ? 'none' : drawn;
}

/** The styles that draw no line at all. */
const NO_LINE = new Set(['none', 'hidden']);

/** Whether a line's colour is one to write: given, and not a currentColor nobody can see. */
const drawnColor = (colour, width) =>
  colour !== undefined && !(width === 0 && colour?.type === 'currentcolor');

/**
 * The props a line shorthand's width and colour land in. `border` is every side, spelled out: an
 * unsided `borderWidth` loses to a `borderTopWidth` from any weaker rule, because native reads the
 * per-side prop first whatever order the two arrived in, so `* { border-width: 0 }` beat every
 * `.card { border: 1px solid }` after it. The style stays one prop, since native has only one.
 */
function lineSides(prefix) {
  return prefix === 'border' ? Object.values(SIDES).map((side) => `border${side}`) : [prefix];
}

/**
 * `rotate`, about the axis it names. lightningcss gives every form as a vector and an angle, and
 * native has a rotation about each of the three axes but none about an arbitrary vector, so
 * anything else is refused rather than turned about the wrong one.
 */
function rotation({ x, y, z, angle: amount }, context) {
  const axis = x === 1 && !y && !z ? 'rotateX' : y === 1 && !x && !z ? 'rotateY' : null;
  if (axis) return { [axis]: angle(amount, context) };
  if (!x && !y && z === 1) return { rotate: angle(amount, context) };
  throw new CssUnsupported(
    `${context}: native rotates about x, y or z only, not about the axis (${x}, ${y}, ${z})`,
  );
}

/**
 * The keys `translate`, `rotate` and `scale` compile to. Not the CSS names, and not anything a
 * native prop could be called, because the engine takes them out of the props and folds them
 * into `transform` before a commit. `@ng-native/fabric`'s engine reads the same three names.
 */
const INDIVIDUAL_TRANSFORMS = {
  translate: '__translate',
  rotate: '__rotate',
  scale: '__scale',
};

/**
 * A shadow list, as the maps Fabric's `parseProcessedBoxShadow` reads.
 *
 * Not a CSS string: `enableNativeCSSParsing` defaults to false, and on that path a string is
 * rejected outright. The nested colour stays an `rgba()` string here and is processed at commit
 * time, because only the device knows what a colour is.
 */
function shadowList(value, context) {
  return value
    .map((shadow) => ({
      offsetX: length(shadow.xOffset, context),
      offsetY: length(shadow.yOffset, context),
      blurRadius: length(shadow.blur, context),
      spreadDistance: length(shadow.spread, context),
      // A shadow with no colour is in currentColor, the colour of the text, filled in on device.
      color: shadow.color?.type === 'currentcolor' ? CURRENT_COLOUR : color(shadow.color, context),
      inset: shadow.inset ?? false,
    }))
    .filter((shadow) => !fullyTransparent(shadow.color));
}

/**
 * A shadow nobody can see, and there are usually four of them.
 *
 * `box-shadow` in Tailwind composes five slots - inset, inset ring, ring offset, ring, and the
 * shadow itself - and a utility that wanted only a drop shadow leaves the other four as
 * `0 0 #0000`. Keeping them means four extra shadow maps per node, each painting nothing.
 *
 * A hand-written transparent shadow is dropped too. It paints nothing either, and this project
 * does not transition shadows, so there is nothing it could be a starting value for.
 */
function fullyTransparent(value) {
  return typeof value === 'string' && /^rgba\(.*,\s*0\)$/.test(value);
}

/**
 * CSS timing keywords as the curve each one names. The engine evaluates a cubic bezier and knows
 * no keywords, which keeps one table here rather than a second vocabulary at runtime.
 */
const EASINGS = {
  linear: [0, 0, 1, 1],
  ease: [0.25, 0.1, 0.25, 1],
  'ease-in': [0.42, 0, 1, 1],
  'ease-out': [0, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1],
};

/** lightningcss keeps the unit; the engine only ever wants milliseconds. */
const milliseconds = (time) =>
  time === undefined ? 0 : time.type === 'seconds' ? Math.round(time.value * 1000) : time.value;

function easing(timingFunction, context) {
  if (timingFunction === undefined) return EASINGS.ease;
  const named = EASINGS[timingFunction.type];
  if (named) return named;
  if (timingFunction.type === 'cubic-bezier') {
    const { x1, y1, x2, y2 } = timingFunction;
    // Rounded like every other number here. lightningcss stores these as f32, so Tailwind's
    // `cubic-bezier(.4, 0, .2, 1)` arrives as 0.4000000059604645 and would ship that way in
    // every bundle, on every transition.
    return [round(x1), round(y1), round(x2), round(y2)];
  }
  throw new CssUnsupported(
    `${context}: '${timingFunction.type}' easing is not a curve, and approximating it with one ` +
      `would animate the wrong thing. Use a keyword or cubic-bezier().`,
  );
}

/**
 * `transition: opacity 200ms ease-in 50ms` becomes a spec the engine reads, keyed by the React
 * Native prop the property compiles to, because that is the name it will see change.
 *
 * `all` is kept as itself: the engine reads it as "whatever changed".
 *
 * The shorthand is held as the four lists its longhands would give, replacing any longhand
 * already read, so that declarations apply in order: a longhand after it changes one part, and a
 * shorthand after a longhand resets it. `finishTransition` builds the spec once the rule is read.
 */
function transition(list, out) {
  out[LONGHANDS] = {
    // `transition: none` is a list with no entries in lightningcss, which is no properties.
    property: list.map((entry) => entry.property ?? { property: 'all' }),
    duration: list.map((entry) => entry.duration),
    delay: list.map((entry) => entry.delay),
    'timing-function': list.map((entry) => entry.timingFunction),
  };
}

/**
 * Where the transition parts are collected until the rule is finished.
 *
 * A symbol so it cannot collide with a React Native prop name and never survives into a sheet:
 * `finishTransition` deletes it, and anything left would be visible in every bundle.
 */
const LONGHANDS = Symbol('transition-longhands');

/**
 * `transition-property`, `-duration`, `-timing-function` and `-delay`, held until the whole rule
 * has been read.
 *
 * These used to be refused, on the grounds that the shorthand says the same thing and spares this
 * the list-repeating rules. That was true right up until Tailwind, which never emits the
 * shorthand: `transition-colors` and every other `transition-*` utility is these three, so
 * refusing them refused the family. `finishTransition` implements the repeating rule, which is
 * the whole of what was being avoided and turns out to be one line.
 */
function transitionLonghand(property, value, out) {
  const parts = (out[LONGHANDS] ??= {});
  parts[property.slice('transition-'.length)] = value;
}

/** The nth entry of a list that repeats, which is how CSS matches the longhands up. */
const cycle = (list, index) => (list?.length ? list[index % list.length] : undefined);

/**
 * Combine the rule's transition parts, from the shorthand and the longhands in the order they
 * were written, into the spec the engine reads.
 *
 * Called once per rule rather than per declaration, because a list is only meaningful against
 * `transition-property`'s length and that may be declared after the durations it sizes.
 *
 * A rule with timing and no properties is kept for the rule that names them: see `finishTiming`.
 * A property list that names nothing, as `transition: none` does, is still kept, so it can stop a
 * weaker rule's transition.
 */
function finishTransition(out, context, refuse) {
  const parts = out[LONGHANDS];
  if (!parts) return;
  delete out[LONGHANDS];
  if (!parts['property']) return finishTiming(parts, out, context, refuse);

  const spec = {};
  for (const [index, entry] of parts['property'].entries()) {
    const name = entry?.property ?? 'all';
    // A custom property is not something this engine can animate, and Tailwind puts four of them
    // in `transition-colors` for its gradient slots. Listing them is dead weight in every bundle.
    if (name === 'none' || name.startsWith('--')) continue;
    const timing = {
      duration: milliseconds(cycle(parts['duration'], index)),
      delay: milliseconds(cycle(parts['delay'], index)),
      easing: easing(cycle(parts['timing-function'], index), context),
    };
    for (const key of name === 'all' ? ['all'] : propNames(name, context)) spec[key] = timing;
  }
  // Not `transition`: that is also a prop some native views take, `expo-image`'s among them.
  out['$transition'] = spec;
  // A list that names nothing transitions nothing, and still stops a weaker rule's: a timing
  // part refused there costs only itself.
  cascadingTiming(parts, out, context, Object.keys(spec).length ? undefined : refuse);
}

/**
 * Each timing part a rule with a property list wrote, cascading on its own as a longhand does: a
 * stronger rule that names only the properties keeps this rule's duration, and a weaker one's is
 * replaced. A list of more than one pairs with this rule's properties alone, so it is baked into
 * the spec and replaces a weaker part without standing in for itself.
 */
function cascadingTiming(parts, out, context, refuse) {
  for (const [part, key] of Object.entries(TIMING_KEYS)) {
    const list = parts[part];
    if (!list) continue;
    try {
      if (list.length > 1) out[key] = null;
      else out[key] = part === 'timing-function' ? easing(list[0], context) : milliseconds(list[0]);
    } catch (error) {
      if (!refuse) throw error;
      refuse(`transition-${part}`, error);
    }
  }
}

/** The timing parts, and the key each cascades under when a rule sets it with no property list. */
const TIMING_KEYS = {
  duration: '$transitionDuration',
  'timing-function': '$transitionEasing',
  delay: '$transitionDelay',
};

/**
 * Timing with no property list: `.duration-700` beside `.transition`, which names the properties.
 *
 * On the web each longhand cascades on its own, so this is kept for the engine to lay over the
 * spec a matching rule builds, rather than dropped for having nothing to apply to. So one that is
 * refused goes to `refuse`, where there is one, and the others are kept.
 */
function finishTiming(parts, out, context, refuse) {
  for (const [part, key] of Object.entries(TIMING_KEYS)) {
    const list = parts[part];
    if (!list) continue;
    try {
      // Which entry goes with which property depends on the property list in some other rule.
      if (list.length > 1) {
        throw new CssUnsupported(
          `${context}: a transition-${part} list needs the transition-property it pairs with in ` +
            `the same rule. Write a single value, or the property list beside it.`,
        );
      }
      out[key] = part === 'timing-function' ? easing(list[0], context) : milliseconds(list[0]);
    } catch (error) {
      if (!refuse) throw error;
      refuse(`transition-${part}`, error);
    }
  }
}

/**
 * What React Native calls the property being transitioned. Compiling a probe declaration is the
 * honest way to ask: it goes through the same table as the real one, so a property that has a
 * different name in React Native, or none at all, answers for itself.
 *
 * A shorthand is every prop it compiles to, since those are the names the engine sees change:
 * `padding` is four sides. `background` is `backgroundColor` alone, though it compiles to an
 * image too: a browser eases the colour, and a gradient changes at once.
 */
function propNames(property, context) {
  // A probe value of 0 is not a rotation, and would be named after the CSS spelling.
  if (Object.hasOwn(INDIVIDUAL_TRANSFORMS, property)) return [INDIVIDUAL_TRANSFORMS[property]];
  if (property === 'background') return ['backgroundColor'];
  const probe = {};
  try {
    translate(property, 0, probe, context);
  } catch {
    // Not a length. A colour, say, or a property this table cannot express, which is not a
    // property that can change: then naming it after the CSS spelling is enough for the engine
    // to never match it.
  }
  const names = Object.keys(probe);
  if (names.length === 1) return names;
  const longhands = shorthandProps(property);
  return longhands.length ? longhands : [camel(property)];
}

/**
 * Values a shorthand can be compiled with to learn the props it fills. More than one, because
 * which it fills can hang on the value: `padding-inline: 1px` is left and right, and
 * `padding-inline: 1px 2px` is start and end.
 */
const SHORTHAND_PROBES = ['1px', '1px 2px', '1px solid red', 'red', '1'];

/** Every prop a shorthand compiles to, through the whole compiler; cached by property. */
const shorthandCache = new Map();
function shorthandProps(property) {
  if (shorthandCache.has(property)) return shorthandCache.get(property);
  // Required here rather than at the top: compile.cjs requires this module.
  const { compileCss } = require('./compile.cjs');
  const names = new Set();
  for (const value of SHORTHAND_PROBES) {
    try {
      for (const rule of compileCss(`a{${property}:${value}}`, 'probe').rules) {
        for (const name of Object.keys(rule.declarations)) names.add(name);
        for (const deferred of rule.deferred ?? [])
          for (const name of deferred.props) names.add(name);
      }
    } catch {
      // Not a value this property takes.
    }
  }
  const found = [...names];
  shorthandCache.set(property, found);
  return found;
}

/** Where a rule's animation parts wait for the rule to finish, as `LONGHANDS` does for transitions. */
const ANIMATION_PARTS = Symbol('animation-parts');

/**
 * `animation: fade-in 300ms ease-out 100ms 2 forwards`.
 *
 * Unlike a transition, this plays from the frames themselves rather than from whatever was on
 * screen, which is what lets an element animate in without anything about it having changed.
 *
 * Held as the lists its longhands would give, replacing any longhand already read, and built into
 * a spec by `finishAnimation`: a longhand after it changes one part, as in CSS.
 */
function animation(list, out, context) {
  const parts = {
    name: list.map((entry) => entry.name),
    duration: list.map((entry) => entry.duration),
    'timing-function': list.map((entry) => entry.timingFunction),
    delay: list.map((entry) => entry.delay),
    'iteration-count': list.map((entry) => entry.iterationCount),
    direction: list.map((entry) => entry.direction),
    'fill-mode': list.map((entry) => entry.fillMode),
    'play-state': list.map((entry) => entry.playState),
  };
  checkAnimation('name', parts['name'], context);
  if (list[0]?.timeline) parts.timeline = timelineOf(list[0].timeline, context);
  out[ANIMATION_PARTS] = parts;
}

/**
 * `animation-name`, `-duration`, `-timing-function`, `-delay`, `-iteration-count`, `-direction`,
 * `-fill-mode` and `-play-state`, one part of the shorthand each, with the shorthand's limits.
 */
function animationLonghand(property, value, out, context) {
  const part = property.slice('animation-'.length);
  checkAnimation(part, value, context);
  (out[ANIMATION_PARTS] ??= {})[part] = value;
}

/**
 * `animation-timeline`: the clock, or a scroll view's offset. `scroll()` plays the animation by
 * the nearest scroll view's offset along an axis, on the native side (see the engine's
 * `NativeScrollDriver`); `auto` is the clock; `none` plays nothing.
 */
function scrollTimeline(list, out, context) {
  if (list.length !== 1) checkAnimation('name', list, context);
  (out[ANIMATION_PARTS] ??= {}).timeline = timelineOf(list[0], context);
}

/**
 * One timeline, as the spec's `timeline`: `x` or `y` for a scroll view's offset, or `auto` or
 * `none`. Read from `animation-timeline` and from the shorthand, which lightningcss folds the
 * longhand into when it prints a sheet back out.
 */
function timelineOf(timeline, context) {
  switch (timeline?.type) {
    case 'auto':
    case 'none':
      return timeline.type;
    case 'scroll': {
      const { scroller, axis } = timeline.value;
      if (scroller !== 'nearest') {
        throw new CssUnsupported(
          `${context}: scroll(${scroller}) is not supported. A scroll-driven animation follows the ` +
            `nearest scroll view it is inside, scroll() or scroll(nearest).`,
        );
      }
      return axis === 'inline' || axis === 'x' ? 'x' : 'y';
    }
    case 'view':
      throw new CssUnsupported(
        `${context}: view() timelines are not supported. They play by where the element is in ` +
          `its scroll view, which needs its layout on the native side; scroll() plays by the ` +
          `scroll view's offset, over animation-range.`,
      );
    default:
      throw new CssUnsupported(
        `${context}: named timelines (scroll-timeline-name, '${timeline?.value ?? timeline?.type}') ` +
          `are not supported. Write scroll() on the element that animates.`,
      );
  }
}

/**
 * `animation-range` and its longhands, for a scroll timeline: where in the scroll offset the
 * animation starts and ends, in points, or as a percentage of how far the view scrolls.
 */
function scrollRange(property, list, out, context) {
  const [range] = list;
  const parts = (out[ANIMATION_PARTS] ??= {});
  if (property === 'animation-range-start') parts.rangeStart = rangeEnd(range, context);
  else if (property === 'animation-range-end') parts.rangeEnd = rangeEnd(range, context);
  else {
    parts.rangeStart = rangeEnd(range.start, context);
    parts.rangeEnd = rangeEnd(range.end, context);
  }
}

/** One end of a range: points, a percentage as the string it is, or undefined for `normal`. */
function rangeEnd(value, context) {
  if (value === 'normal' || value?.type === 'normal') return undefined;
  if (value?.name !== undefined) {
    throw new CssUnsupported(
      `${context}: the named range '${value.name}' belongs to view() timelines, which are not ` +
        `supported. A scroll() range is lengths or percentages of the scroll.`,
    );
  }
  if (value?.type === 'percentage') return `${Math.round(value.value * 10000) / 100}%`;
  const points = length(value?.value ?? value, context);
  if (typeof points !== 'number') {
    throw new CssUnsupported(
      `${context}: an animation-range is points or a percentage here, not ${JSON.stringify(points)}`,
    );
  }
  return points;
}

/** A duration or delay with a token in it, which the device settles into the spec. */
const TOKENED = Symbol('tokened');

/**
 * `animation-delay: calc(var(--i) * 60ms)`, the way a list staggers its rows, or a duration or
 * delay that is a token of time. Kept as the marker the device fills in; the spec it ends up in
 * is then settled on device too. False for any other declaration.
 */
function animationTimeWithTokens(property, parts, out, context) {
  if (property !== 'animation-delay' && property !== 'animation-duration') return false;
  const written = parts.filter(
    (part) => !(part.type === 'token' && part.value?.type === 'white-space'),
  );
  if (written.length !== 1) {
    throw new CssUnsupported(`${context}: one ${property.slice(10)} per animation, not a list`);
  }
  const { slot } = require('./token-arithmetic.cjs');
  (out[ANIMATION_PARTS] ??= {})[property.slice(10)] = [
    { [TOKENED]: slot(written[0], 'time', context) },
  ];
  return true;
}

/** A duration or delay, written or tokened. */
const timeOf = (value) => (value?.[TOKENED] !== undefined ? value[TOKENED] : milliseconds(value));

/**
 * What the player cannot do, refused at the declaration that asks for it, so only that
 * declaration is dropped and the report names it.
 */
function checkAnimation(part, list, context) {
  if (part === 'name' && list.length !== 1) {
    throw new CssUnsupported(
      `${context}: only one animation per rule is supported. Two animations on one element need ` +
        `two players and a rule for what happens when they set the same property.`,
    );
  }
}

/** Whether two compiled values are the same one: a number, a string, or a deferred marker. */
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The sides the logical border shorthands draw, as native names them: an inline side by Start or
 * End, which Yoga lays out by the direction, both inline sides by Left and Right, and the block
 * axis, vertical on native, by Top and Bottom.
 */
const BORDER_SIDES = {
  'border-inline-start': ['Start'],
  'border-inline-end': ['End'],
  // One value for both sides, so left and right, which a later `border-left` can override as it
  // would on the web, where a start or end edge outranks a left one in Yoga whatever the order.
  'border-inline': ['Left', 'Right'],
  'border-block-start': ['Top'],
  'border-block-end': ['Bottom'],
  'border-block': ['Top', 'Bottom'],
};

/** A shorthand for one side of the border, or two, each with the side's width and colour. */
function sideBorder(property, sides, value, out) {
  for (const side of sides) {
    const style = line(value, `border${side}`, out, property, { style: false });
    if (style !== undefined && !['solid', 'none', 'hidden'].includes(style)) {
      drawnSolid(property, style);
    }
  }
}

/**
 * Build the rule's animation from its parts. With no name there is nothing to play, as in a
 * browser; a name of `none` is kept as null, so a stronger rule can stop a weaker one's animation.
 * Every other list is read at the first entry, the one that pairs with the single name.
 */
/**
 * A keyframe's `animation-timing-function`, which eases from that keyframe to the next, as the
 * curve the engine reads; undefined when it has none. The other animation longhands mean nothing
 * inside a keyframe, and CSS ignores them there too.
 */
function frameEasing(out, context) {
  const parts = out[ANIMATION_PARTS];
  if (!parts) return undefined;
  delete out[ANIMATION_PARTS];
  const timing = parts['timing-function']?.[0];
  return timing === undefined ? undefined : easing(timing, context);
}

/** Whether a rule's animation parts say to play none, which stops a weaker rule's animation. */
const stopsAnimation = (name, parts) => name?.type === 'none' || parts.timeline === 'none';

function finishAnimation(out, context, refuse) {
  const parts = out[ANIMATION_PARTS];
  if (!parts) return;
  delete out[ANIMATION_PARTS];
  const first = (part) => parts[part]?.[0];
  const name = first('name');
  // With no name, or `none`, the rule plays nothing itself, and a part refused costs only itself.
  const stopped = stopsAnimation(name, parts);
  cascadingAnimation(parts, first, out, context, !name || stopped ? refuse : undefined);
  if (!name) return;
  // Not `animation`, for the same reason as `$transition`.
  if (stopped) {
    out['$animation'] = null;
    return;
  }
  /** @type {Record<string, any>} */
  const spec = animationSpec(name, first, context);
  if (parts.timeline === 'x' || parts.timeline === 'y') {
    spec.timeline = parts.timeline;
    const range = {
      ...(parts.rangeStart === undefined ? {} : { start: parts.rangeStart }),
      ...(parts.rangeEnd === undefined ? {} : { end: parts.rangeEnd }),
    };
    if (Object.keys(range).length) spec.range = range;
  }
  out['$animation'] = spec;
}

function cascadingAnimation(parts, first, out, context, refuse) {
  for (const [part, key] of Object.entries(ANIMATION_KEYS)) {
    const value = first(part);
    if (value === undefined) continue;
    switch (part) {
      case 'duration':
      case 'delay': {
        const time = timeOf(value);
        out[key] = typeof time === 'number' ? time : null;
        break;
      }
      case 'timing-function':
        try {
          out[key] = easing(value, context);
        } catch (error) {
          if (!refuse) throw error;
          refuse(`animation-${part}`, error);
        }
        break;
      case 'iteration-count':
        out[key] = value.type === 'infinite' ? 'infinite' : value.value;
        break;
      default:
        out[key] = value;
    }
  }
}

const ANIMATION_KEYS = {
  duration: '$animationDuration',
  delay: '$animationDelay',
  'timing-function': '$animationEasing',
  'iteration-count': '$animationIterations',
  direction: '$animationDirection',
  'fill-mode': '$animationFill',
  'play-state': '$playState',
};

/** One animation's spec, from the first entry of each part. */
function animationSpec(name, first, context) {
  const count = first('iteration-count');
  return {
    name: name.value ?? name,
    duration: timeOf(first('duration')),
    delay: timeOf(first('delay')),
    easing: easing(first('timing-function'), context),
    // `null`, not `Infinity`: the sheet is serialised into the bundle with `JSON.stringify`,
    // which has no way to write an infinity and turns it into null anyway. Emitting what
    // survives means the value a test sees is the value a device gets.
    iterations: count?.type === 'infinite' ? null : (count?.value ?? 1),
    fill: first('fill-mode') ?? 'none',
    // `normal` is left out, which is the default and what most animations say.
    ...(first('direction') && first('direction') !== 'normal'
      ? { direction: first('direction') }
      : {}),
    // And `running`, likewise.
    ...(first('play-state') === 'paused' ? { paused: true } : {}),
  };
}

/**
 * Truncation, which native does with a paragraph's props rather than a style: `numberOfLines`
 * cuts it to that many lines, and `ellipsizeMode` says where the ellipsis goes. CSS says the
 * same three ways, and Tailwind's `truncate` and `line-clamp-*` are made of them: `white-space:
 * nowrap` is one line, `line-clamp` is a number of them, and `text-overflow` is the ellipsis.
 */
function truncation(property, value, out, context) {
  if (property === 'text-overflow') {
    const word = keyword(value, property);
    if (!(word in ELLIPSIS)) {
      throw new CssUnsupported(
        `${context}: text-overflow: ${word} is not something native can draw; ellipsis and ` +
          `clip are.`,
      );
    }
    out.ellipsizeMode = ELLIPSIS[word];
    return;
  }
  if (property === 'white-space') {
    const word = keyword(value, property);
    if (!(word in WRAPPING)) {
      throw new CssUnsupported(
        `${context}: white-space: ${word} is not supported: native text has no switch for how ` +
          `spaces and line breaks are kept. nowrap, read as one line, and normal are.`,
      );
    }
    out.numberOfLines = WRAPPING[word];
    return;
  }
  out.numberOfLines = lineClamp(value, context);
}

/** `text-overflow`, as the `ellipsizeMode` native takes. `clip` is drawn on iOS only. */
const ELLIPSIS = { ellipsis: 'tail', clip: 'clip' };

/** `white-space`, as a number of lines: one, or no limit. */
const WRAPPING = { nowrap: 1, normal: null };

/** The words that mean no clamp. `unset` is how Tailwind's `line-clamp-none` says it. */
const NO_CLAMP = new Set(['none', 'unset', 'initial']);

function lineClamp(value, context) {
  if (NO_CLAMP.has(value)) return null;
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  throw new CssUnsupported(
    `${context}: line-clamp takes a whole number of lines, or none; got ${JSON.stringify(value)}`,
  );
}

/**
 * How wrapped text picks its breaks, which native says with a paragraph's props: iOS's
 * `lineBreakStrategyIOS` and Android's `textBreakStrategy`. `pretty` is iOS's `standard`, the
 * strategy UILabel and SwiftUI's Text use, which keeps a short word off a line of its own;
 * `balance` is Android's `balanced`, which evens the lines out. Each value writes both, as one
 * `text-wrap-style` it is: a later `balance` undoes an earlier `pretty`.
 */
const TEXT_WRAP_STYLES = {
  auto: { lineBreakStrategyIOS: 'none', textBreakStrategy: 'highQuality' },
  stable: { lineBreakStrategyIOS: 'none', textBreakStrategy: 'highQuality' },
  pretty: { lineBreakStrategyIOS: 'standard', textBreakStrategy: 'highQuality' },
  balance: { lineBreakStrategyIOS: 'none', textBreakStrategy: 'balanced' },
};

/** `text-wrap` and its longhand `text-wrap-style`. The shorthand's `wrap` is the style `auto`. */
function textWrap(property, value, out, context) {
  const written = keyword(value, property);
  const word = property === 'text-wrap' && written === 'wrap' ? 'auto' : written;
  if (property === 'text-wrap' && word === 'nowrap') {
    throw new CssUnsupported(
      `${context}: text-wrap: nowrap is not read here. Write white-space: nowrap, which is one line.`,
    );
  }
  if (!Object.hasOwn(TEXT_WRAP_STYLES, word)) {
    throw new CssUnsupported(
      `${context}: ${property}: ${written} is not one native breaks lines by; ` +
        `${Object.keys(TEXT_WRAP_STYLES).join(', ')} are.`,
    );
  }
  Object.assign(out, TEXT_WRAP_STYLES[word]);
}

/**
 * `word-break: keep-all`, which keeps a Korean word whole: iOS's `hangul-word` line-break
 * strategy. `normal` is the strategy iOS starts with. It shares the prop with `text-wrap`, so of
 * the two the later declaration wins, where CSS keeps both.
 */
const WORD_BREAKS = { normal: 'none', 'keep-all': 'hangul-word' };

function wordBreak(property, value, out, context) {
  const word = keyword(value, property);
  if (!Object.hasOwn(WORD_BREAKS, word)) {
    throw new CssUnsupported(
      `${context}: word-break: ${word} has no native equivalent; normal and keep-all, on iOS, are read.`,
    );
  }
  out.lineBreakStrategyIOS = WORD_BREAKS[word];
}

/** The numeric font variants native has. `ordinal`, `slashed-zero` and the fractions it has not. */
const NUMERIC_VARIANTS = new Set([
  'lining-nums',
  'oldstyle-nums',
  'proportional-nums',
  'tabular-nums',
]);

/** `font-variant-numeric`, as the variant list RN wants. `normal` clears it. */
function numericVariants(value, context) {
  const words = Array.isArray(value) ? value : [keyword(value, context)];
  if (words.length === 1 && words[0] === 'normal') return null;
  for (const word of words) {
    if (!NUMERIC_VARIANTS.has(word)) {
      throw new CssUnsupported(
        `${context}: '${word}' is not a font variant native can ask a font for.`,
      );
    }
  }
  return words;
}

/** Set by `display: -webkit-box`, and read with the axis once the rule is complete. */
const WEBKIT_BOX = Symbol('webkit-box');
/** `box-orient`, which means something only beside `display: -webkit-box`, as on the web. */
const BOX_ORIENT = Symbol('box-orient');

/** The axis of an old flexbox. Its default is horizontal, as it is in a browser. */
const BOX_AXIS = {
  horizontal: 'row',
  'inline-axis': 'row',
  vertical: 'column',
  'block-axis': 'column',
};

/**
 * The old flexbox's axis, once a rule is complete: `box-orient` is read only where the rule also
 * made an old flexbox, because a browser ignores it anywhere else. Tailwind's `line-clamp-none`
 * writes `-webkit-box-orient: horizontal` beside `display: block`, and a row there would lay a
 * view's children out side by side.
 */
function finishBox(out, context) {
  const box = out[WEBKIT_BOX];
  const orient = out[BOX_ORIENT];
  delete out[WEBKIT_BOX];
  delete out[BOX_ORIENT];
  if (!box) return;
  if (orient !== undefined && !(orient in BOX_AXIS)) {
    throw new CssUnsupported(`${context}: box-orient: ${orient} is not an axis`);
  }
  out.flexDirection = BOX_AXIS[orient ?? 'horizontal'];
}

/**
 * The props CSS has nothing below zero for, by the style keys both forms of them land in. The same
 * list as `NEVER_NEGATIVE` in `packages/fabric/src/css-math.ts`, for what the device works out.
 */
const NEVER_NEGATIVE =
  /^(?:(?:min|max)?(?:Width|Height)|width|height|padding.*|fontSize|lineHeight|border.*(?:Width|Radius)|outlineWidth|gap|rowGap|columnGap|flexBasis|flexGrow|flexShrink|aspectRatio|opacity)$/;

/**
 * A math function below zero on a prop that takes nothing below it is 0. lightningcss folds one to
 * a plain negative, so this is every negative left: `markWritten` has refused those written out.
 * A sum with a percentage in it comes out on device, where the engine clamps it.
 */
function clampNegatives(out) {
  for (const prop of Object.keys(out)) {
    if (!NEVER_NEGATIVE.test(prop)) continue;
    const value = out[prop];
    if (value < 0) out[prop] = 0;
    else if (typeof value === 'string' && /^-[\d.]+%$/.test(value)) out[prop] = '0%';
  }
}

/** `[property, handler]` for each of several properties that one handler reads. */
const each = (properties, handler) => properties.map((property) => [property, handler]);

/**
 * The properties with a form of their own, each with the handler that writes it. A handler takes
 * `(property, value, out, context)`; `translate` tries `FALLBACKS` for a name that is not here.
 */
/** A grid property the engine reads as text, under the prop it is kept in. */
const gridText = (prop, read) => (property, value, out) => {
  out[prop] = read(value, property);
};

const GRID = [
  ['grid-template-columns', gridText('gridTemplateColumns', grid.trackList)],
  ['grid-template-rows', gridText('gridTemplateRows', grid.trackList)],
  ['grid-template-areas', gridText('gridTemplateAreas', grid.areas)],
  ['grid-auto-columns', gridText('gridAutoColumns', grid.autoTracks)],
  ['grid-auto-rows', gridText('gridAutoRows', grid.autoTracks)],
  [
    'grid-auto-flow',
    (property, value, out) => {
      // As a browser computes it: `row dense` is `dense`, since row is the flow already.
      const { direction, dense } = value;
      out.gridAutoFlow = !dense ? direction : direction === 'row' ? 'dense' : `${direction} dense`;
    },
  ],
  // Each shorthand as its longhands, so a later `grid-column-start` replaces only the start.
  ...['column', 'row'].map((axis) => [
    `grid-${axis}`,
    (property, value, out) => {
      // Both sides read before either is written: one refused is the declaration refused.
      const sides = [grid.line(value.start, property), grid.line(value.end, property)];
      [out[camel(`grid-${axis}-start`)], out[camel(`grid-${axis}-end`)]] = sides;
    },
  ]),
  ['grid-column-start', gridText('gridColumnStart', grid.line)],
  ['grid-column-end', gridText('gridColumnEnd', grid.line)],
  ['grid-row-start', gridText('gridRowStart', grid.line)],
  ['grid-row-end', gridText('gridRowEnd', grid.line)],
  [
    'grid-area',
    (property, value, out) => {
      const side = (key) => grid.line(value[key], property);
      const sides = [side('rowStart'), side('rowEnd'), side('columnStart'), side('columnEnd')];
      [out.gridRowStart, out.gridRowEnd, out.gridColumnStart, out.gridColumnEnd] = sides;
    },
  ],
  ['justify-items', gridText('justifyItems', grid.justify)],
  ['justify-self', gridText('justifySelf', grid.justify)],
  [
    'place-items',
    (property, value, out) => {
      out.alignItems = alignment('align-items', value.align);
      out.justifyItems = grid.justify(value.justify, property);
    },
  ],
  [
    'place-self',
    (property, value, out) => {
      out.alignSelf = alignment('align-self', value.align);
      out.justifySelf = grid.justify(value.justify, property);
    },
  ],
];

const TRANSLATORS = new Map([
  ...GRID,
  ...each(['white-space', 'text-overflow', 'line-clamp', '-webkit-line-clamp'], truncation),
  ...each(['text-wrap', 'text-wrap-style'], textWrap),
  ['word-break', wordBreak],
  [
    'box-orient',
    (property, value, out) => {
      out[BOX_ORIENT] = keyword(value, property);
    },
  ],
  [
    'font-variant-numeric',
    (property, value, out) => {
      out.fontVariant = numericVariants(value, property);
    },
  ],
  [
    'object-fit',
    (property, value, out) => {
      out.resizeMode = renamed(OBJECT_FIT, value, property);
    },
  ],
  [
    'vertical-align',
    (property, value, out) => {
      // A length is how far over the baseline a box in a line sits, which the engine lays the
      // line out by: see `onBaseline` in the engine. A percentage is of the line height.
      const shift = value?.type === 'length' ? length(value, property) : undefined;
      if (typeof shift === 'number') out.baselineShift = shift;
      else out.textAlignVertical = renamed(VERTICAL_ALIGN, value, property);
    },
  ],
  [
    'touch-action',
    (property, value, out) => {
      // Kept as written for the engine, which holds a screen's swipe back off for a touch on an
      // element that keeps a sideways drag to itself. No view takes it.
      const words = (Array.isArray(value) ? value : [keyword(value, property)]).map((word) =>
        String(word).toLowerCase(),
      );
      for (const word of words) {
        if (!TOUCH_ACTIONS.has(word)) {
          throw new CssUnsupported(`${property}: '${word}' is not a touch action`);
        }
        if (words.length > 1 && !word.startsWith('pan-') && word !== 'pinch-zoom') {
          throw new CssUnsupported(`${property}: '${word}' stands alone`);
        }
      }
      out.touchAction = words.join(' ');
    },
  ],
  [
    'user-select',
    (property, value, out) => {
      // RN's own reading: every value but `none` leaves the text selectable.
      out.selectable = keyword(value, property) !== 'none';
    },
  ],
  [
    '-webkit-font-smoothing',
    (property, value, out, context) => {
      // Kept for the macOS host, which draws it, as Chrome and Safari read it only on a Mac.
      // `initial` is `auto`; `inherit` and `unset` are the parent's, which the compiler defers.
      const written = String(value).toLowerCase();
      const word = written === 'initial' ? 'auto' : written;
      if (!FONT_SMOOTHING.has(word)) {
        throw new CssUnsupported(`${context}: ${property}: '${value}' is not one of its keywords`);
      }
      out.fontSmoothing = word;
    },
  ],
  [
    // Firefox's, which Chrome ignores: written beside the webkit property, which is read.
    '-moz-osx-font-smoothing',
    () => {},
  ],
  [
    'border-inline-width',
    (property, value, out) => {
      // One width for both is left and right, as `margin-inline` is: see `LOGICAL` in
      // shorthands.cjs.
      const [start, end] = [length(value.start, property), length(value.end, property)];
      if (sameValue(start, end)) out.borderLeftWidth = out.borderRightWidth = start;
      else [out.borderStartWidth, out.borderEndWidth] = [start, end];
    },
  ],
  [
    'border-block-width',
    (property, value, out) => {
      out.borderTopWidth = length(value.start, property);
      out.borderBottomWidth = length(value.end, property);
    },
  ],
  ['transition', (property, value, out) => transition(value, out)],
  ...each(
    [
      'transition-property',
      'transition-duration',
      'transition-timing-function',
      'transition-delay',
    ],
    transitionLonghand,
  ),
  ['animation', (property, value, out, context) => animation(value, out, context)],
  ...each(
    [
      'animation-name',
      'animation-duration',
      'animation-timing-function',
      'animation-delay',
      'animation-iteration-count',
      'animation-direction',
      'animation-fill-mode',
      'animation-play-state',
    ],
    animationLonghand,
  ),
  ['animation-timeline', (property, value, out, context) => scrollTimeline(value, out, context)],
  ...each(['animation-range', 'animation-range-start', 'animation-range-end'], scrollRange),
  ['padding', (property, value, out) => sides('padding', value, out, property)],
  ['margin', (property, value, out) => sides('margin', value, out, property)],
  [
    'inset',
    (property, value, out) => {
      for (const [side, suffix] of Object.entries(SIDES)) {
        if (value[side] !== undefined) out[suffix.toLowerCase()] = length(value[side], property);
      }
    },
  ],
  [
    'border-width',
    (property, value, out) => {
      for (const [side, suffix] of Object.entries(SIDES)) {
        if (value[side] !== undefined) out[`border${suffix}Width`] = length(value[side], property);
      }
    },
  ],
  [
    'border-color',
    (property, value, out) => {
      for (const [side, suffix] of Object.entries(SIDES)) {
        if (value[side] !== undefined) {
          out[`border${suffix}Color`] = paintColour(value[side], property);
        }
      }
    },
  ],
  [
    'border-radius',
    (property, value, out) => {
      for (const [corner, rnName] of Object.entries(CORNERS)) {
        if (value[corner] !== undefined) {
          out[rnName.charAt(0).toLowerCase() + rnName.slice(1)] = radius(value[corner], property);
        }
      }
    },
  ],
  [
    'gap',
    (property, value, out) => {
      // Both axes, always, as CSS defines the shorthand. Collapsed to RN's own `gap` when they
      // agreed, it lost to a `column-gap` from any weaker rule, which native reads first.
      out.rowGap = length(value.row, property);
      out.columnGap = length(value.column, property);
    },
  ],
  [
    'font-family',
    (property, value, out) => {
      // A list on the web, one family on native: the first is the one the author wanted most.
      out.fontFamily = value[0];
    },
  ],
  [
    'border-style',
    (property, value, out) => {
      const style = uniform(value, property, 'border-style');
      // CSS computes the width of a line styled none as 0. No width is written here for it: a
      // stronger rule may draw a side again, with the width an earlier rule gave it. The style
      // is kept, and the engine zeroes each side that none is what it ends with: see css.ts.
      if (NO_LINE.has(style)) out.borderStyle = 'none';
      else out.borderStyle = drawnLine(style, property);
      sideStyles('border', out, style);
    },
  ],
  ...['Top', 'Right', 'Bottom', 'Left'].map((side) => [
    `border-${side.toLowerCase()}-style`,
    (property, value, out) => {
      const style = keyword(value, property);
      // No width here for a side styled none: a stronger rule may style the side again, and the
      // width an earlier rule gave it is the one it then has. The engine zeroes the side where
      // none is what it ends with: see `settleBorders` in css.ts.
      if (!NO_LINE.has(style)) drawnLine(style, property);
      sideStyles(`border${side}`, out, style);
    },
  ]),
  [
    'pointer-events',
    (property, value, out) => {
      // The rest of CSS's values are SVG ones, which a browser reads as auto on any other element:
      // Bulma's is-clickable is pointer-events: all. Fabric drops a value it does not know.
      const found = keyword(value, property);
      // `inherit`, and `unset` on a property that inherits, are the parent's value: the engine
      // drops the declaration there, over whatever a weaker rule set.
      if (found === 'inherit' || found === 'unset') out.pointerEvents = 'inherit';
      else out.pointerEvents = ['none', 'box-none', 'box-only'].includes(found) ? found : 'auto';
    },
  ],
  [
    'outline-style',
    (property, value, out) => {
      const style = keyword(value, property);
      if (NO_LINE.has(style)) out.outlineWidth = 0;
      else out.outlineStyle = drawnLine(style, property);
    },
  ],
  [
    'aspect-ratio',
    (property, value, out) => {
      if (value.auto || !value.ratio) {
        throw new CssUnsupported(
          `${property}: native has no 'auto'; leave the property out to get the same effect`,
        );
      }
      out.aspectRatio = round(value.ratio[0] / value.ratio[1]);
    },
  ],
  [
    'flex',
    (property, value, out) => {
      out.flexGrow = round(value.grow);
      out.flexShrink = round(value.shrink);
      if (value.basis !== undefined) out.flexBasis = length(value.basis, property);
    },
  ],
  [
    'display',
    (property, value, out) => {
      const word = value?.inside?.type ?? keyword(value, property);
      // The old flexbox, which is what `line-clamp` is written with. A flex box, laid out along
      // the axis `box-orient` names; see `finishBox`.
      if (word === 'box' && value.inside.vendorPrefix?.includes('webkit')) {
        out.display = 'flex';
        out[WEBKIT_BOX] = true;
        return;
      }
      // A block container is kept as one: the engine lays it out as a flex column, which stacks
      // its children as a block does, and settles from the tree what a column does differently
      // (`flow.ts` in fabric). It commits `flex`, so `.d-none` then `.d-md-block` shows an
      // element again. An inline-block is a block container too, and sits in a line with others.
      const written = displayName(value, word);
      if (FLOW_DISPLAYS.has(written)) {
        out.display = written;
        return;
      }
      // An inline box has no layout of its own on native, where every view is a box: read as flex,
      // which is what a browser computes for one that is a flex item.
      if (written === 'inline') {
        out.display = 'flex';
        return;
      }
      // A grid and a flex box that sit in a line are kept as that: in a block the engine keeps
      // them at their content's width, and anywhere else they are the grid or flex box they hold.
      if (GRID_DISPLAYS.has(written) || written === 'inline-flex') {
        out.display = written;
        return;
      }
      if (!DISPLAY.has(word)) {
        throw new CssUnsupported(
          `display: ${displayName(value, word)} does not exist on native; only flex, block, inline-block, inline-flex, grid, contents and none do`,
        );
      }
      out.display = word;
    },
  ],
  [
    'background-image',
    (property, value, out) => {
      // `none` is no image, which native reads from an empty list.
      out.experimental_backgroundImage =
        Array.isArray(value) && value.every((layer) => layer?.type === 'none')
          ? []
          : backgroundImage(value, property);
      // A repeating gradient is drawn as tiles, which places its layer as well as painting it,
      // over what the rule placed before it, which is checked and kept as the shorthand's is.
      Object.assign(
        out,
        tilePlacing(Array.isArray(value) ? value : [value], property, placedBefore(out)),
      );
    },
  ],
  [
    'background-size',
    (property, value, out) => {
      out.experimental_backgroundSize = backgroundSize(value, property);
    },
  ],
  [
    'background-repeat',
    (property, value, out) => {
      out.experimental_backgroundRepeat = backgroundRepeat(value, property);
    },
  ],
  [
    'background-position',
    (property, value, out) => {
      out.experimental_backgroundPosition = backgroundPosition(value, property);
    },
  ],
  [
    'filter',
    (property, value, out) => {
      // `none` is no filters, which native reads from an empty list.
      out.filter = value?.type === 'none' ? [] : filter(value, property);
    },
  ],
  [
    'background',
    (property, value, out) => {
      // A list of layers, each with an image, and a colour on the last of them. The shorthand
      // says all of a background at once, so what it leaves out is back at its initial value:
      // no colour is transparent, and no image takes away one a rule before it gave. Honouring
      // half of it is the kind of quiet half-application this compiler exists to prevent.
      const layers = Array.isArray(value) ? value : [value];
      const last = layers[layers.length - 1];
      out.backgroundColor =
        last?.color === undefined ? 'transparent' : paintColour(last.color, property);
      // A layer of no image paints nothing, so one beside a layer that paints is passed over,
      // with where it would have been placed. Where no layer paints, no image is said too, and
      // where one would be placed: an image a later rule gives is placed as this says, and not
      // as a rule before it did.
      const painted = layers.filter((layer) => layer.image && layer.image.type !== 'none');
      const placed = painted.length ? painted : layers;
      out.experimental_backgroundImage = backgroundImage(
        painted.map((layer) => layer.image),
        property,
      );
      out.experimental_backgroundPosition = backgroundPosition(
        placed.map((layer) => layer.position),
        property,
      );
      out.experimental_backgroundSize = backgroundSize(
        placed.map((layer) => layer.size),
        property,
      );
      out.experimental_backgroundRepeat = backgroundRepeat(
        placed.map((layer) => layer.repeat),
        property,
      );
      Object.assign(
        out,
        tilePlacing(
          painted.map((layer) => layer.image),
          property,
          {
            size: out.experimental_backgroundSize,
            position: out.experimental_backgroundPosition,
            repeat: out.experimental_backgroundRepeat,
          },
        ),
      );
    },
  ],
  // Written side by side, so a per-side longhand from a weaker rule cannot win over it (see
  // `lineSides`). The engine adds the unsided width and colour where the four sides agree
  // (`settleUnsidedBorder` in css.ts).
  ['border', (property, value, out) => line(value, 'border', out, property)],
  ...each(['border-top', 'border-right', 'border-bottom', 'border-left'], (property, value, out) =>
    sideBorder(property, [SIDES[property.slice('border-'.length)]], value, out),
  ),
  ...each(
    [
      'border-inline-start',
      'border-inline-end',
      'border-block-start',
      'border-block-end',
      'border-inline',
      'border-block',
    ],
    (property, value, out) => sideBorder(property, BORDER_SIDES[property], value, out),
  ),
  ['outline', (property, value, out) => line(value, 'outline', out, property)],
  [
    'font',
    (property, value, out) => {
      if (value.size !== undefined) out.fontSize = length(value.size, property);
      if (value.family?.length) out.fontFamily = value.family[0];
      if (value.style !== undefined) out.fontStyle = fontStyle(value.style);
      if (value.weight !== undefined) translate('font-weight', value.weight, out);
      if (value.lineHeight !== undefined) fontLineHeight(value.lineHeight, out);
    },
  ],
  [
    'overflow',
    (property, value, out) => {
      // Native has one overflow, not one per axis, so axes that disagree cannot be honoured and
      // quietly picking one would be exactly the silent failure this compiler exists to prevent.
      const { x, y } = value;
      if (x !== y) {
        throw new CssUnsupported(
          `${property}: native has one overflow for both axes, so '${x} ${y}' cannot be applied`,
        );
      }
      out.overflow = honoured(property, keyword(x, property));
    },
  ],
  [
    'text-decoration',
    (property, value, out) => {
      if (value.line !== undefined) translate('text-decoration-line', value.line, out);
      if (value.style !== undefined) {
        out.textDecorationStyle = honoured('text-decoration-style', keyword(value.style, property));
      }
      // currentColor, written or left out, is the colour of the text where the rule applies, as
      // the longhand reads it, so the shorthand resets an earlier colour just as it does on the web.
      if (value.color !== undefined) out.textDecorationColor = paintColour(value.color, property);
    },
  ],
  [
    'text-decoration-line',
    (property, value, out) => {
      // RN spells a combination as one space-separated string, e.g. 'underline line-through'.
      const lines = Array.isArray(value) ? value : [keyword(value, property)];
      if (lines.includes('overline') || lines.includes('blink')) {
        throw new CssUnsupported(
          `${property}: native draws underline and line-through, and no ${lines.includes('blink') ? 'blink' : 'overline'}.`,
        );
      }
      out.textDecorationLine = lines.length ? lines.join(' ') : 'none';
    },
  ],
  [
    'flex-flow',
    (property, value, out) => {
      if (value.direction !== undefined) out.flexDirection = keyword(value.direction, property);
      if (value.wrap !== undefined) out.flexWrap = keyword(value.wrap, property);
    },
  ],
  [
    'transform',
    (property, value, out) => {
      out.transform = transformList(value, property);
    },
  ],
  // CSS's individual transform properties, which are what Tailwind v4 writes: `translate-x-4`
  // is `translate: 1rem 0`, not `transform: translateX(1rem)`. They are properties of their own,
  // so each compiles to a key of its own and cascades on its own: `.rotate-45.translate-x-4`
  // keeps both. Native has only the list, so the engine builds it at commit time, in the spec's
  // order (translate, rotate, scale, then `transform`); see `INDIVIDUAL_TRANSFORMS`.
  //
  // `none` is null rather than nothing, so that it still overrides a weaker rule's value.
  [
    'translate',
    (property, value, out) => {
      out[INDIVIDUAL_TRANSFORMS.translate] =
        value === 'none'
          ? null
          : [{ translateX: length(value.x, property) }, { translateY: length(value.y, property) }];
    },
  ],
  [
    'rotate',
    (property, value, out) => {
      out[INDIVIDUAL_TRANSFORMS.rotate] = value === 'none' ? null : [rotation(value, property)];
    },
  ],
  [
    'scale',
    (property, value, out) => {
      out[INDIVIDUAL_TRANSFORMS.scale] =
        value === 'none'
          ? null
          : [{ scaleX: number(value.x, property) }, { scaleY: number(value.y, property) }];
    },
  ],
  [
    'transform-origin',
    (property, value, out) => {
      // Exactly three entries: Fabric discards an origin of any other length, without a word.
      out.transformOrigin = [origin(value.x, 'x', property), origin(value.y, 'y', property), 0];
    },
  ],
  [
    'text-transform',
    (property, value, out) => {
      // lightningcss reads this as a record, because CSS has three independent transforms in one
      // property. Native has only the case, and the other two are Japanese text features it does
      // not offer at all.
      if (value.fullWidth || value.fullSizeKana) {
        throw new CssUnsupported(
          `${property}: native transforms the case only; full-width and full-size-kana have no ` +
            `equivalent.`,
        );
      }
      out.textTransform = value.case ?? 'none';
    },
  ],
  [
    'font-style',
    (property, value, out) => {
      out.fontStyle = fontStyle(value);
    },
  ],
  [
    'font-variant',
    (property, value, out) => {
      // RN takes a list, because several variants can apply at once. CSS has no shorthand this
      // simple, so lightningcss hands the word over unparsed and it is checked here.
      out.fontVariant = [fontVariant(value, property)];
    },
  ],
  ...each(['border-block-color', 'border-inline-color'], (property, value, out) => {
    // One CSS property, two edges, and RN has a single prop for the pair. Edges that disagree
    // cannot be honoured, and picking one silently is the failure this compiler exists to stop.
    const start = paintColour(value.start, property);
    const end = paintColour(value.end, property);
    // The inline edges are two props in Fabric, `borderStartColor` and `borderEndColor`, and
    // there is no `borderInlineColor` for the pair. The block edges do have a pair prop.
    if (property === 'border-inline-color') {
      if (sameValue(start, end)) out.borderLeftColor = out.borderRightColor = start;
      else [out.borderStartColor, out.borderEndColor] = [start, end];
      return;
    }
    if (!sameValue(start, end)) {
      throw new CssUnsupported(
        `${property}: native has one colour for both edges, and these differ. Use the ` +
          `per-edge longhands.`,
      );
    }
    out[camel(property)] = start;
  }),
  [
    'box-shadow',
    (property, value, out) => {
      out.boxShadow = shadowList(value, property);
    },
  ],
  [
    'text-shadow',
    (property, value, out) => {
      if (value.length > 1) {
        throw new CssUnsupported(
          `${property}: native has room for only one text shadow, not ${value.length}`,
        );
      }
      const [shadow] = value;
      if (!shadow) return noTextShadow(out);
      out.textShadowOffset = {
        width: length(shadow.xOffset, property),
        height: length(shadow.yOffset, property),
      };
      out.textShadowRadius = length(shadow.blur, property);
      // A shadow with no colour is in currentColor, the colour of the text, filled in on device.
      out.textShadowColor =
        shadow.color?.type === 'currentcolor' ? CURRENT_COLOUR : wholeColor(shadow.color, property);
    },
  ],
  ['cursor', cursor],
  ['scrollbar-width', scrollbarWidth],
  ['scrollbar-gutter', scrollbarGutter],
  ['scrollbar-color', scrollbarColor],
  ['corner-shape', cornerShape],
  ['font-weight', fontWeight],
]);

/**
 * The CSS cursors a desktop host draws, beside `auto` and `pointer`, which React Native's own
 * `cursor` takes and iOS draws for an iPad's pointer.
 */
const DESKTOP_CURSORS = new Set([
  'none',
  'context-menu',
  'help',
  'progress',
  'wait',
  'cell',
  'crosshair',
  'text',
  'vertical-text',
  'alias',
  'copy',
  'move',
  'no-drop',
  'not-allowed',
  'grab',
  'grabbing',
  'all-scroll',
  'col-resize',
  'row-resize',
  'n-resize',
  'e-resize',
  's-resize',
  'w-resize',
  'ne-resize',
  'nw-resize',
  'se-resize',
  'sw-resize',
  'ew-resize',
  'ns-resize',
  'nesw-resize',
  'nwse-resize',
  'zoom-in',
  'zoom-out',
]);

/**
 * `cursor`: `auto` and `pointer` as React Native's `cursor`, and any other CSS cursor as
 * `desktopCursor` beside `cursor: auto`, which a desktop host draws and iOS and Android leave.
 * `auto` and `pointer` clear `desktopCursor`, so they beat one a weaker rule set.
 */
function cursor(property, value, out) {
  if (value.images?.length) {
    throw new CssUnsupported(
      `${property}: an image cursor is not drawn. Native takes a keyword: auto, pointer, or one ` +
        `of the CSS cursors a desktop draws, such as text, grab or not-allowed.`,
    );
  }
  const word = value.keyword ?? keyword(value, property);
  const found = SAME_AS.cursor[word] ?? word;
  if (found === 'auto' || found === 'pointer') {
    out.cursor = found;
    out.desktopCursor = null;
    return;
  }
  if (!DESKTOP_CURSORS.has(found)) {
    throw new CssUnsupported(`${property}: ${found} is not a cursor native draws.`);
  }
  out.cursor = 'auto';
  out.desktopCursor = found;
}

/**
 * `scrollbar-width`: for a desktop host as written, and `none` as React Native's scroll indicators
 * hidden, which iOS and Android draw too.
 */
function scrollbarWidth(property, value, out) {
  const word = typeof value === 'string' ? value : keyword(value, property);
  if (!['auto', 'thin', 'none'].includes(word)) {
    throw new CssUnsupported(
      `${property}: ${word} is not supported. Native has auto, thin and none.`,
    );
  }
  out.scrollbarWidth = word;
  out.showsVerticalScrollIndicator = word !== 'none';
  out.showsHorizontalScrollIndicator = word !== 'none';
}

/**
 * `scrollbar-color`, for a desktop host: `auto` draws the system's scroll bar, and
 * `transparent transparent` keeps it and its strip but draws neither, which is how a page shows a
 * scroll bar on hover without its content moving. The system colours a scroll bar, so no other
 * colour is taken.
 */
function scrollbarColor(property, value, out) {
  const words = Array.isArray(value) ? value : [value];
  const hidden = words.length === 2 && words.every((word) => word === 'transparent');
  if (!hidden && !(words.length === 1 && words[0] === 'auto')) {
    throw new CssUnsupported(
      `${property} takes auto, or transparent transparent to hide a scroll bar and keep its room. The system colours a scroll bar.`,
    );
  }
  // Not `scrollbarColor`: a prop named as a colour is read as one on its way to native.
  out.scrollbarsHidden = hidden;
}

/**
 * `corner-shape`, as React Native's `borderCurve`: `squircle` is the continuous corner Apple's
 * systems draw, `round` the circular one. Nothing draws the other shapes, a bevel or a notch.
 */
function cornerShape(property, value, out) {
  const word = typeof value === 'string' ? value : keyword(value, property);
  if (word !== 'round' && word !== 'squircle') {
    throw new CssUnsupported(
      `${property}: ${word} is not supported. Native has round and squircle.`,
    );
  }
  out.borderCurve = word === 'squircle' ? 'continuous' : 'circular';
}

/** `scrollbar-gutter`, for a desktop host, which keeps the room for a scroll bar with `stable`. */
function scrollbarGutter(property, value, out) {
  const word = typeof value === 'string' ? value : keyword(value, property);
  if (word !== 'auto' && word !== 'stable') {
    throw new CssUnsupported(`${property}: ${word} is not supported. Native has auto and stable.`);
  }
  out.scrollbarGutter = word;
}

/**
 * `text-shadow: none`: no shadow at all, said in full, so it clears one a weaker rule or a parent
 * gave. Native's three props have no word for none.
 */
function noTextShadow(out) {
  out.textShadowOffset = { width: 0, height: 0 };
  out.textShadowRadius = 0;
  out.textShadowColor = 'rgba(0, 0, 0, 0)';
}

/** `font-weight`, as the absolute weight native draws. */
function fontWeight(property, value, out) {
  absoluteWeight(property, value);
  out.fontWeight =
    typeof value?.value?.value === 'number'
      ? nearestWeight(value.value.value)
      : String(value?.value?.type === 'bold' ? 700 : keyword(value, property));
}

/** Throws for a `font-weight` native cannot draw: a relative one, or one out of range. */
function absoluteWeight(property, value) {
  // Relative to the weight inherited, which native has no way to ask for. Passed through, it
  // is a weight native does not know, and the text is drawn at the one it already had.
  if (value?.type === 'bolder' || value?.type === 'lighter') {
    throw new CssUnsupported(
      `${property}: '${value.type}' is relative to the inherited weight, and native takes an ` +
        `absolute one. Write the weight: bold, or a number from 100 to 900.`,
    );
  }
  // A weight outside 1 to 1000 is invalid, and a browser drops the declaration.
  if (
    typeof value?.value?.value === 'number' &&
    !(value.value.value >= 1 && value.value.value <= 1000)
  ) {
    throw new CssUnsupported(
      `${property}: ${value.value.value} is not a weight; weights run from 1 to 1000`,
    );
  }
}

/**
 * What `translate` tries, in order, for a property `TRANSLATORS` has no handler for: each entry is
 * `[matches, handler]`, and the first whose `matches(property, value)` holds writes the value.
 */
/** @type {[Function, Function][]} */
const FALLBACKS = [
  [
    (property, value) => property === 'line-height' && value?.type === 'normal',
    (property, value, out) => {
      // The CSS for "whatever the font says", and the reason it is worth supporting: line-height
      // is inherited, so a `leading-none` on a label reaches a text field inside it that meant to
      // have none of its own. Native spells "the font's own" as the absence of the prop, and
      // `null` is how a declaration says to clear one - which beats what the parent handed down.
      out.lineHeight = null;
    },
  ],
  [
    (property, value) => property in RESETS && RESETS[property] === value?.type,
    (property, value, out) => {
      // The keyword that switches the property off, which is how a later rule undoes an earlier
      // one. Native spells that as the absence of the prop, and `null` is how a declaration
      // clears one, beating whatever a weaker rule or an ancestor set.
      out[camel(property)] = null;
    },
  ],
  [
    (property, value) => property === 'line-height' && value?.value?.type === 'percentage',
    (property, value, out) => {
      // A percentage is of the element's own font size, as em is. Fabric reads a number only.
      out.lineHeight = { __defer: { unit: 'em', factor: round(value.value.value) } };
    },
  ],
  [
    (property, value) => property === 'line-height' && value?.type === 'number',
    (property, value, out) => {
      // A unitless line-height is a multiple of the font size, and native wants points. The font
      // size is not known until the cascade has run - it may be inherited, or set by a class the
      // node does not wear yet - so it is deferred as `em` is. Unlike an em it is inherited as the
      // number, which each text under it multiplies its own font size by: `multiple` says so.
      out.lineHeight = { __defer: { unit: 'em', factor: round(value.value), multiple: true } };
    },
  ],
  [
    (property) => LENGTH.has(property),
    (property, value, out) => {
      // Yoga has no such size. The engine reads it where the container is known: across the
      // container's main axis the box stops stretching, and along it nothing changes.
      if ((property === 'width' || property === 'height') && value?.type === 'fit-content') {
        out[rnName(property)] = 'fit-content';
        return;
      }
      // As big as its content, which a box here never exceeds: the same as `fit-content` for a
      // size, and for a cap the engine reads beside the size it caps.
      if (value?.type === 'max-content' && property in MAX_CONTENT) {
        out[rnName(property)] = MAX_CONTENT[property];
        return;
      }
      const settled = length(value, property);
      // A font size in percent is a share of the inherited one, which is what an em is: native's
      // fontSize takes points, so it is worked out where the inherited size is known.
      if (property === 'font-size' && typeof settled === 'string' && settled.endsWith('%')) {
        out.fontSize = { __defer: { unit: 'em', factor: round(parseFloat(settled) / 100) } };
        return;
      }
      out[rnName(property)] = settled;
    },
  ],
  [
    (property) => COLOR.has(property),
    (property, value, out) => {
      out[rnName(property)] = PAINT_COLOUR.test(property)
        ? paintColour(value, property)
        : wholeColor(value, property);
    },
  ],
  [
    (property) => property in ALIGNMENT,
    (property, value, out) => {
      out[camel(property)] = alignment(property, value);
    },
  ],
  [
    (property) => KEYWORD.has(property),
    (property, value, out) => {
      out[camel(property)] = honoured(property, keyword(value, property));
    },
  ],
  [
    (property) => NUMBER.has(property),
    (property, value, out) => {
      const found = number(value, property);
      // CSS clamps an opacity into 0 to 1 at computed-value time; `opacity-[3]` is opaque.
      out[camel(property)] = property === 'opacity' ? Math.min(1, Math.max(0, found)) : found;
    },
  ],
  // Side-specific length and colour longhands, e.g. padding-top, border-left-width.
  [
    (property) =>
      /^(padding|margin)-(top|right|bottom|left)$/.test(property) ||
      /^border-(top|right|bottom|left)-width$/.test(property),
    (property, value, out) => {
      out[camel(property)] = length(value, property);
    },
  ],
  [
    (property) => CORNER_RADIUS.test(property),
    (property, value, out) => {
      out[camel(property)] = radius(value, property);
    },
  ],
  [
    (property) => Boolean(LOGICAL_SIDES[property]),
    (property, value, out) => {
      const [startKey, endKey] = LOGICAL_SIDES[property];
      const start = value[startKey] === undefined ? undefined : length(value[startKey], property);
      const end = value[endKey] === undefined ? undefined : length(value[endKey], property);
      const [startName, endName] = start === end ? LOGICAL[property].same : LOGICAL[property].split;
      if (start !== undefined) out[startName] = start;
      if (end !== undefined) out[endName] = end;
    },
  ],
];

/**
 * Writes one declaration into `out` as React Native style props: by the property's own handler in
 * `TRANSLATORS`, or else by the first of `FALLBACKS` that matches. Throws `CssUnsupported` for a
 * property or value native cannot express.
 */
function translate(property, value, out, context = property) {
  // Vendor prefixes and custom properties are handled by the caller.
  if (ALIASES[property]) return translate(ALIASES[property], value, out, context);
  const handler = TRANSLATORS.get(property);
  if (handler) return handler(property, value, out, context);
  const fallback = FALLBACKS.find(([matches]) => matches(property, value));
  if (fallback) return fallback[1](property, value, out, context);
  throw unsupported(property, context);
}

/**
 * Whether a property is translated when its value is written out: one `translate` has a handler
 * for, rather than one it refuses whatever the value (see `unsupported`).
 */
const translates = (property) => Boolean(ALIASES[property]) || TRANSLATORS.has(property);

/** What to write instead of a property native has no equivalent for, where there is something. */
const INSTEAD = {
  visibility: 'Use opacity: 0 to hide a box and keep its space, or display: none to remove it.',
  order: 'Yoga lays children out in the order they are written: change the order in the template.',
  float: 'Lay the row out with flexbox: flex-direction: row on the parent.',
  clear: 'Lay the row out with flexbox: flex-direction: row on the parent.',
};

/** What `max-content` is set as for each property that takes it. */
const MAX_CONTENT = {
  width: 'fit-content',
  height: 'fit-content',
  'max-width': 'max-content',
  'max-height': 'max-content',
};

/**
 * Two different failures, which used to share one message.
 *
 * Saying "no React Native equivalent" of `transform` or `box-shadow`, which RN supports perfectly
 * well, is how the allowlist drifted to half of RN's style API with nobody noticing: the message
 * read like a closed question.
 */
function unsupported(property, context) {
  if (/^-(webkit|moz|ms|o)-/.test(property)) {
    return new CssUnsupported(
      `${context}: '${property}' is vendor-prefixed, for one browser engine. Native reads the ` +
        `standard property, which a stylesheet that writes this usually has beside it.`,
    );
  }
  if (property === 'overflow-x' || property === 'overflow-y') {
    return new CssUnsupported(
      `${context}: '${property}': native has one overflow for both axes. Write 'overflow'.`,
    );
  }
  if (/^mask(-|$)/.test(property)) {
    return new CssUnsupported(
      `${context}: '${property}' is drawn only for a library's stylesheet, by ` +
        `@ng-native/web-compat. In an app's own, draw an icon with <svg> or @ng-native/icons.`,
    );
  }
  if (property.startsWith('animation-')) {
    return new CssUnsupported(
      `${context}: '${property}' is not supported. The player runs one animation on the clock, ` +
        `from the parts 'animation' and its longhands name, and has nothing this could change.`,
    );
  }
  if (NO_NATIVE_EQUIVALENT.has(property)) {
    const instead = INSTEAD[property];
    return new CssUnsupported(
      `${context}: '${property}' has no React Native equivalent: no style prop of a native view ` +
        `does what it does.${instead ? ` ${instead}` : ''}`,
    );
  }
  return new CssUnsupported(
    `${context}: '${property}' is not mapped yet. React Native may well support it; nothing here translates ` +
      `it. Check RN's style types, then add it to css/properties.cjs.`,
  );
}

/**
 * What sort of value a property takes, so a `var()` can be converted at its use site.
 *
 * Only longhands answer. A shorthand expands into several RN props, and which one a substituted
 * value would land in cannot be known without parsing the substituted text, which there is no
 * parser on device to do.
 */
const SIDE_SHORTHANDS = {
  padding: ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'],
  margin: ['marginTop', 'marginRight', 'marginBottom', 'marginLeft'],
  inset: ['top', 'right', 'bottom', 'left'],
  'border-width': ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth'],
  // One value on both sides of an axis, as a written one compiles: left and right, so a later
  // `border-left` still overrides it, and top and bottom.
  'border-inline-width': ['borderLeftWidth', 'borderRightWidth'],
  'border-block-width': ['borderTopWidth', 'borderBottomWidth'],
  'border-radius': [
    'borderTopLeftRadius',
    'borderTopRightRadius',
    'borderBottomLeftRadius',
    'borderBottomRightRadius',
  ],
};

/**
 * The React Native properties a `var()` in this CSS property must be written to.
 *
 * A four-sided shorthand is unambiguous when the value is a single length, which a token always
 * is, so `padding: var(--gap)` sets all four sides rather than being refused.
 */
function propsFor(property) {
  if (ALIASES[property]) return propsFor(ALIASES[property]);
  return SIDE_SHORTHANDS[property] ?? SPELLED_OUT[property] ?? [rnName(property)];
}

/**
 * Shorthands native also has a single prop for, written as their longhands anyway: the single
 * prop loses to a longhand from any weaker rule. See `lineSides`.
 */
const SPELLED_OUT = {
  gap: ['rowGap', 'columnGap'],
  // A token in the shorthand is read as its colour: see `KINDS`.
  background: ['backgroundColor'],
  'border-color': ['borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor'],
  'border-inline-color': ['borderLeftColor', 'borderRightColor'],
  'border-block-color': ['borderTopColor', 'borderBottomColor'],
};

/** Properties whose kind is not the set they are in, or that are in none. */
const KINDS = {
  // Reads as a shorthand in CSS but is one property on native, and a token is single-valued by
  // construction, so there is nothing ambiguous to guess at.
  gap: 'length',
  // A list on the web and one name on native, so a token holding a stack is read as its first.
  'font-family': 'family',
  // A length, or a bare number that multiplies the font size: the token knows which it is.
  'line-height': 'lineHeight',
  // Two sides of one axis, and a token holds one colour for both.
  'border-inline-color': 'color',
  'border-block-color': 'color',
  // A shorthand in CSS, but one that only ever lands in the one native prop.
  'box-shadow': 'shadow',
  'font-weight': 'weight',
  // A keyword the engine reads as a display native has, or unsets display for.
  display: 'display',
  // A keyword the engine checks where the token is used: one it does not take is unset.
  '-webkit-font-smoothing': 'keyword',
  // The colour is the only part of the shorthand native has, and a token is one value, so
  // `background: var(--surface)` is `background-color: var(--surface)`. A token that is no colour
  // unsets it, as Chrome unsets every longhand of a shorthand whose token cannot be substituted;
  // a gradient in the token stays out, where Chrome would paint it as the image.
  background: 'color',
};

function kindOf(property) {
  if (ALIASES[property]) return kindOf(ALIASES[property]);
  if (KINDS[property]) return KINDS[property];
  if (SIDE_SHORTHANDS[property]) return 'length';
  if (
    LENGTH.has(property) ||
    /^(padding|margin)-(top|right|bottom|left)$/.test(property) ||
    /^border-(top|right|bottom|left)-width$/.test(property) ||
    CORNER_RADIUS.test(property)
  ) {
    return 'length';
  }
  if (COLOR.has(property)) return 'color';
  if (KEYWORD.has(property)) return 'keyword';
  if (NUMBER.has(property)) return 'number';
  return null;
}

module.exports = {
  translates,
  FONT_VARIANTS,
  noTextShadow,
  easing,
  animationTimeWithTokens,
  translate,
  finishTransition,
  finishAnimation,
  frameEasing,
  finishBox,
  clampNegatives,
  NEVER_NEGATIVE,
  unsupported,
  kindOf,
  propsFor,
  camel,
  ALIASES,
  AXIS_SHORTHANDS,
};
