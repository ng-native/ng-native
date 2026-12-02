/**
 * Compile a component's CSS into a rule set the runtime can match against.
 *
 * Build time does the parsing, longhand expansion, value conversion and specificity maths, so
 * the device only ever does selector matching and a merge. Anything native cannot express is an
 * error here rather than a style that quietly does nothing.
 */
const lightning = require('lightningcss');
const {
  colourExpression,
  isRelative,
  isRelativeFunction,
  mentionsLightDark,
  schemeSide,
  shadowsWithColourTokens,
} = require('./colour-expression.cjs');
const {
  calcLength,
  CssUnsupported,
  CURRENT_COLOUR,
  fallbackChain,
  fallbacks,
  tokenValue,
  formOf,
  length,
  keyword,
  meaningful,
  PER_TURN,
  round,
  withRefusals,
  refusePart,
  mixedToken,
  OF_A_BOX,
  color,
  cssText: writtenText,
} = require('./values.cjs');
const {
  translate,
  translates,
  finishTransition,
  animationTimeWithTokens,
  finishAnimation,
  noTextShadow,
  frameEasing,
  finishBox,
  clampNegatives,
  unsupported,
  kindOf,
  propsFor,
  camel,
  ALIASES,
  AXIS_SHORTHANDS,
} = require('./properties.cjs');
const { deferGradient, isTilePlaced, tiledBy, GRADIENTS } = require('./gradients.cjs');
const {
  calcWithTokens,
  fits,
  mixedTypes,
  motionWithTokens,
  typeOf,
} = require('./token-arithmetic.cjs');
const { filter, undrawnOnIos, undrawnOnMacos } = require('./filters.cjs');
const { expandShorthand } = require('./shorthands.cjs');
const { readMask } = require('./mask.cjs');
const { readBackgroundUrl, clearBackgroundUrl } = require('./background-url.cjs');
const { FONT_PROPS } = require('./font-token.cjs');

/** Angular's emulated encapsulation marker, which we strip: scoping is per rule set already. */
const NG_ATTR = /^_ngcontent-|^_nghost-/;

/** Standard CSS specificity, packed so it sorts numerically. */
const pack = (ids, classes, types) => ids * 1_000_000 + classes * 1_000 + types;

/**
 * Arithmetic around a `var()`, worked out at build time so the device never sees an expression.
 *
 * This exists because of the safe-area insets. An inset says where the system's furniture ends,
 * not where a layout should begin, so nearly every honest use of one is "the inset plus the
 * padding this design wanted" (`calc(var(--x) + 12px)`) or "whichever of the two is larger"
 * (`max(var(--x), 16px)`). Tailwind writes those with the spacing scale inside, so what arrives
 * here is `calc(var(--x) + calc(.25rem * 4))` - nested, and in units that are not points.
 *
 * Everything linear in one unknown is understood: the value is reduced to `scale * var + offset`,
 * optionally floored by a `max()` around the whole thing. Anything else - two variables, a
 * variable in a divisor, a `min()` - returns null and is refused, because the alternative is a
 * calc engine on device, which is a CSS parser by another name.
 */
function linear(part, context, ofABox = false) {
  const { name, arguments: args } = part.value ?? {};
  if (name !== 'calc' && name !== 'max') return null;

  const found = variables(part);
  if (found.length !== 1) return null;
  const reference = found[0];

  if (name === 'max') {
    const floor = floored(meaningful(args), reference, context);
    return floor?.scale ? { reference, adjust: trim(floor) } : null;
  }
  const adjust = linearSum(meaningful(args), reference, context, ofABox);
  return adjust && { reference, adjust };
}

/** A `calc()` as `scale * var + offset`, with the percentage it is added to where one is of a box. */
function linearSum(list, reference, context, ofABox) {
  // Only where a percentage is of a box: anywhere else it is a number, or nothing at all.
  const { rest, percent } = ofABox ? withoutPercentage(list) : { rest: list };
  const value = evaluateLinear(rest, reference, context);
  if (!value?.scale) return null;
  return { ...trim(value), ...(percent === undefined ? {} : { percent: round(percent) }) };
}

const isPercentage = (term) => term?.type === 'token' && term.value?.type === 'percentage';
const NOTHING = { type: 'length', value: { unit: 'px', value: 0 } };
const isSign = (term) => operator(term) === '+' || operator(term) === '-';
const multiplied = (list, i) =>
  operator(list[i - 1]) === '*' || ['*', '/'].includes(operator(list[i + 1]));

/**
 * A sum with the percentages added in it taken out, and what they come to: `100% - var(--x)` is
 * `0px - var(--x)` and 100. The device settles the rest to a length, and the engine adds it to
 * the percentage once the box the percentage is of has been laid out, as it does a written
 * `calc(100% - 24px)`. A percentage that is multiplied is left in, and refused with the rest.
 */
function withoutPercentage(list) {
  const rest = [];
  let percent;
  let sign = 1;
  list.forEach((term, i) => {
    if (isSign(term)) sign = operator(term) === '+' ? 1 : -1;
    if (!isPercentage(term) || multiplied(list, i)) return void rest.push(term);
    percent = (percent ?? 0) + sign * term.value.value * 100;
    // The sign before it goes too, or stays in front of nothing where it was the first term.
    if (isSign(rest.at(-1))) rest.pop();
  });
  return { rest: isSign(rest[0]) ? [NOTHING, ...rest] : rest, percent };
}

/** `max(<linear>, <length>)` in either order: the same value, with a lower bound on it. */
function floored(list, reference, context) {
  const sides = split(list, 'comma');
  if (sides.length !== 2) return null;
  const [a, b] = sides.map((side) => evaluateLinear(side, reference, context));
  const [value, bound] = a?.scale ? [a, b] : [b, a];
  if (!value || !bound || bound.scale) return null;
  return { ...value, floor: bound.offset };
}

/** Every `var()` in a math function, however deeply nested. One is understood; two are not. */
function variables(node) {
  if (node?.type === 'var') return [node];
  const args = node?.value?.arguments;
  return Array.isArray(args) ? args.flatMap(variables) : [];
}

/** The delimiter a term is, if it is one: `+`, `-`, `*`, `/` or `comma`. */
function operator(term) {
  if (term?.type !== 'token') return null;
  if (term.value?.type === 'comma') return 'comma';
  return term.value?.type === 'delim' ? term.value.value : null;
}

/** Split a term list on one operator, dropping it. */
function split(list, on) {
  /** @type {any[][]} */
  const parts = [[]];
  for (const term of list) {
    if (operator(term) === on) parts.push([]);
    else parts[parts.length - 1].push(term);
  }
  return parts;
}

/**
 * A term list reduced to `scale * reference + offset`, or null if it is not linear in it.
 *
 * Sums first, because `+` and `-` bind loosest, exactly as they do in CSS.
 */
function evaluateLinear(list, reference, context) {
  let total = { scale: 0, offset: 0 };
  let sign = 1;
  let current = [];

  const take = () => {
    const value = evaluateProduct(current, reference, context);
    if (!value) return false;
    total = {
      scale: total.scale + sign * value.scale,
      offset: total.offset + sign * value.offset,
      // A sum of lengths is a length, so a nested `calc(1px + 1px)` still gives a number its unit.
      ...(total.unit || value.unit ? { unit: true } : {}),
      ...(total.number || value.number ? { number: true } : {}),
    };
    current = [];
    return true;
  };

  for (const term of list) {
    const op = operator(term);
    if (op !== '+' && op !== '-') {
      current.push(term);
      continue;
    }
    if (!take()) return null;
    sign = op === '+' ? 1 : -1;
  }
  return take() ? total : null;
}

/** One product or quotient of leaves. At most one of them may be the reference. */
function evaluateProduct(list, reference, context) {
  let total = null;
  let op = '*';

  for (const term of list) {
    const delimiter = operator(term);
    if (delimiter === '*' || delimiter === '/') {
      op = delimiter;
      continue;
    }
    const value = leaf(term, reference, context);
    if (!value) return null;
    if (total === null) {
      total = value;
      continue;
    }
    // A variable may be scaled but never multiplied by or divided into another variable: that is
    // not linear, and there is nothing to fold it into.
    if (value.scale && (op === '/' || total.scale)) return null;
    const [a, b] = op === '*' ? [total, value] : [total, { scale: 0, offset: 1 / value.offset }];
    if (a.scale && b.scale) return null;
    total = product(a, b);
  }
  return total;
}

/** Two linear terms multiplied, at most one of them holding the reference. */
function product(a, b) {
  // A variable a length multiplies is a number: `var(--n) * 1px`.
  const number = (a.scale && b.unit) || (b.scale && a.unit) || a.number || b.number;
  return {
    scale: a.scale * b.offset + b.scale * a.offset,
    offset: a.offset * b.offset,
    ...(a.unit || b.unit ? { unit: true } : {}),
    ...(number ? { number: true } : {}),
  };
}

/** A single term: the reference itself, a nested `calc()`, a length in points, or a number. */
function leaf(term, reference, context) {
  if (term === reference) return { scale: 1, offset: 0 };
  const constant = (value) => ({ scale: 0, offset: value });

  switch (term?.type) {
    case 'var':
      return null;
    case 'function':
      return term.value?.name === 'calc'
        ? evaluateLinear(meaningful(term.value.arguments), reference, context)
        : null;
    case 'token':
      return term.value?.type === 'number' ? constant(term.value.value) : null;
    default: {
      const points = length(term, context);
      return typeof points === 'number' ? { ...constant(points), unit: true } : null;
    }
  }
}

/**
 * The adjustment, with the parts that say nothing left out, so a plain `var()` stays plain.
 *
 * @param {{ scale?: number, offset?: number, floor?: number, number?: boolean }} adjustment
 */
function trim({ scale, offset, floor, number }) {
  return {
    ...(scale === 1 ? {} : { scale }),
    ...(offset === 0 ? {} : { offset }),
    ...(floor === undefined ? {} : { floor }),
    ...(number ? { number: true } : {}),
  };
}

/**
 * `color-mix(in <space>, var(--x) N%, transparent)`: a token at reduced opacity.
 *
 * The one form Tailwind writes, for `bg-primary/90` and every other slashed colour. It cannot be
 * folded here, because the colour is a themed token whose value depends on where in the tree it is
 * read, so it becomes the same deferred reference a plain `var()` does with the percentage carried
 * along as an alpha to apply once the token is known.
 *
 * Any other mix - two real colours, a token on both sides - is carried to the device as a colour
 * expression and worked out there in the space it names (see `colour-expression.cjs` and the
 * engine's `color-mix.ts`): the `in oklab` is not decoration, it changes the result.
 */
function deferColorMix(fn, property, context) {
  if (kindOf(property) !== 'color') {
    throw new CssUnsupported(`${context}: color-mix() in '${property}', which is not a colour`);
  }
  const { varPart, percentage, faded } = mixParts(fn.arguments ?? []);
  const reference = varPart?.value?.name?.ident;
  if (!faded || !reference || percentage === undefined) {
    return {
      props: propsFor(property),
      within: { __colour: colourExpression([{ type: 'function', value: fn }], context) },
    };
  }
  if (!reference || percentage === undefined) {
    throw new CssUnsupported(
      `${context}: color-mix() needs a var() and a percentage to be deferred. Without a var() it ` +
        `should have been folded at build time, which is a bug here rather than in the sheet.`,
    );
  }

  return {
    props: propsFor(property),
    kind: 'color',
    reference,
    adjust: { alpha: round(percentage) },
    ...fallbacks(varPart, 'color', context),
  };
}

/**
 * `rgba(var(--channels), <alpha>)`: a colour whose channels are a token, with an alpha written
 * beside them or taken from a token of its own.
 *
 * It is how Bootstrap writes every colour utility - `.text-primary` is
 * `rgba(var(--bs-primary-rgb), var(--bs-text-opacity))` - so that `.text-opacity-50` can change
 * the one token and not the colour. Both are read on device, where the cascade has settled them.
 *
 * @returns the deferred declaration, or null if this is not that shape
 */
function deferChannels(part, property, context) {
  const name = part?.type === 'function' ? part.value?.name?.toLowerCase() : null;
  const space = CHANNEL_SPACES[name];
  if (!space) return null;
  const [channels, alpha, ...rest] = channelArguments(part);
  if (channels?.type !== 'var' || rest.length || kindOf(property) !== 'color') return null;

  const kind = space === 'hsl' ? 'hslChannels' : 'channels';
  const fallback = varFallback(channels, kind, context);
  return {
    props: propsFor(property),
    kind,
    reference: channels.value.name.ident,
    space,
    ...(fallback === undefined ? {} : { fallback }),
    ...opacityOf(alpha, context),
  };
}

/** A colour function's channels and alpha, with the commas and the slash between them gone. */
function channelArguments(part) {
  return meaningful(part.value.arguments).filter((arg) => {
    const op = operator(arg);
    return op !== 'comma' && op !== '/';
  });
}

/** The colour functions a channels token can be read through, and the space each reads it in. */
const CHANNEL_SPACES = { rgb: 'rgb', rgba: 'rgb', hsl: 'hsl', hsla: 'hsl' };

/** The alpha of a channels colour: none, written, or a token of its own. */
function opacityOf(alpha, context) {
  if (alpha === undefined) return {};
  if (alpha.type !== 'var') return { adjust: { alpha: alphaOf(alpha, context) } };
  const fallback = varFallback(alpha, 'number', context);
  return {
    alpha: { reference: alpha.value.name.ident, ...(fallback === undefined ? {} : { fallback }) },
  };
}

/**
 * `--x: hsl(var(--h), var(--s), var(--l))`, comma or space syntax, with an optional alpha: how
 * Bulma writes every colour, so `.has-text-primary-05` can change one lightness token and not the
 * whole hue. Only a `--` definition takes this shape; a declaration with `var()` mixed into a
 * colour otherwise still needs a parser on device, which is `deferVar`'s existing refusal.
 *
 * Unlike `deferChannels`, which finishes at the use site, this settles nothing here: the channels
 * may themselves be tokens the cascade has not resolved yet, so the whole thing is carried as a
 * deferred form on the token and turned into a colour once, alongside its aliases (see
 * `resolveAliases` in css.ts), rather than at every place the token is read.
 *
 * A channel that is neither a `var()` nor a plain number - `calc(var(--l) + var(--delta))`, which
 * is Bulma's own shade arithmetic - falls through to null rather than being reported here, so it
 * keeps the ordinary "has a value native cannot express in any form" refusal: calc() between two
 * tokens is out of scope everywhere in this compiler, not specially so inside hsl().
 *
 * @returns `{ hsl }`, or null if this is not that shape or a channel cannot be read
 */
function deferHslToken(parts) {
  if (parts.length !== 1) return null;
  const part = parts[0];
  const name = part?.type === 'function' ? part.value?.name?.toLowerCase() : null;
  if (name !== 'hsl' && name !== 'hsla') return null;

  const all = meaningful(part.value.arguments);
  const legacy = all.some((arg) => operator(arg) === 'comma');
  const args = all.filter((arg) => {
    const op = operator(arg);
    return op !== 'comma' && op !== '/';
  });
  if (args.length !== 3 && args.length !== 4) return null;

  const channels = args.map((arg, index) => hslChannel(arg, HSL_SLOTS[index], legacy));
  if (channels.some((channel) => channel === undefined)) return null;

  const [h, s, l, alpha] = channels;
  const hsl = { h, s, l, alpha, legacy: legacy || undefined };
  return { hsl: Object.fromEntries(Object.entries(hsl).filter(([, v]) => v !== undefined)) };
}

/**
 * `--x: rgba(var(--channels), <alpha>)`: a colour token made of a channels token and an alpha
 * written beside it or taken from a token of its own. Bootstrap's colours as a token, and how
 * Tailwind 3's `ring-opacity-50` fades a ring, whose colour is a token the ring reads.
 *
 * Settled on the node that defines it, as an hsl() token is: see `resolveAliases` in css.ts.
 *
 * @returns `{ deferredColour }`, or null if this is not that shape
 */
function deferChannelsToken(parts, context) {
  if (parts.length !== 1) return null;
  const deferred = deferChannels(parts[0], 'color', context);
  if (!deferred) return null;
  const alpha = deferred.alpha ?? deferred.adjust?.alpha;
  return {
    deferredColour: {
      channels: {
        reference: deferred.reference,
        ...(deferred.fallback === undefined ? {} : { fallback: deferred.fallback }),
        space: deferred.space,
      },
      ...(alpha === undefined ? {} : { alpha }),
    },
  };
}

/**
 * `--x: color-mix(in oklab, var(--y) 50%, transparent)`: a colour token mixed from another, which
 * is how Tailwind colours a shadow, a text shadow and a drop shadow once the palette colour it
 * names is live; or a relative colour of one, `oklch(from var(--y) l c h / 50%)`. Settled on the
 * node that defines it, as a channels token is.
 *
 * @returns `{ deferredColour }`, or null if this is not that shape
 */
function deferMixToken(parts, context) {
  const [part, ...rest] = parts;
  if (rest.length || part?.type !== 'function') return null;
  if (part.value?.name?.toLowerCase() !== 'color-mix' && !isRelativeFunction(part)) return null;
  if (!mentionsVar(parts)) return null;
  return { deferredColour: colourExpression(parts, context) };
}

/**
 * `--x: calc(var(--spacing) * 4)`: a token worked out from another, which is how Tailwind builds a
 * translate or a line height from the spacing scale. Read as a length and as a number, whichever
 * its tokens make, and settled on the node that defines it, as the web computes it there.
 *
 * @returns `{ deferredCalc }`, or null if this is not arithmetic of tokens
 */
function deferCalcToken(parts, context) {
  const markers = [];
  for (const kind of ['length', 'number']) {
    try {
      const slot = /** @type {any} */ (calcWithTokens(parts, kind, context));
      // One whose terms cannot come to this kind is refused for it: no width from `1px + 2`.
      if (slot?.__calc) markers.push(slot.__calc);
    } catch (error) {
      if (!(error instanceof CssUnsupported)) throw error;
    }
  }
  return markers.length ? { deferredCalc: markers } : null;
}

/** What each argument of an hsl() is: a hue, a saturation and a lightness, then an alpha. */
const HSL_SLOTS = ['hue', 'percentage', 'percentage', 'alpha'];

/**
 * One channel of an hsl() token: a `var()` naming another token, with its fallback read the same
 * way a literal channel is; a value settled here; or undefined, when it is neither.
 */
function hslChannel(term, slot, legacy) {
  if (term?.type === 'var') {
    const literal = meaningful(term.value?.fallback ?? [])[0];
    const fallback = literal ? hslLiteral(literal, slot, legacy) : undefined;
    return {
      reference: term.value.name.ident,
      ...(fallback === undefined ? {} : { fallback }),
    };
  }
  return hslLiteral(term, slot, legacy);
}

/** Degrees per unit, so a hue written in any angle unit reads as the degrees hslToRgb expects. */

/** A hue lightningcss has already parsed as an angle: `221deg`, the shape it prefers as an hsl()'s first argument. */
function angleLiteral(term) {
  if (term?.type !== 'angle') return undefined;
  const unit = term.value?.type;
  return round(term.value.value * (PER_TURN[unit] ?? 1));
}

/** A number, a percentage, or a hue left as a raw dimension token rather than parsed as an angle. */
function tokenLiteral(term) {
  const token = term?.type === 'token' ? term.value : null;
  if (token?.type === 'number' || token?.type === 'percentage') return round(token.value);
  if (token?.type === 'dimension' && token.value?.unit === 'deg') return round(token.value.value);
  return undefined;
}

/**
 * A literal hsl() channel, as CSS Color 4 reads it in its slot: a hue in degrees, never a
 * percentage; a saturation or a lightness as a fraction, which a percentage already is here (see
 * `length`'s percentage case) and a bare number is once divided by 100, `hsl(var(--h) 100 50)`,
 * though only in the space syntax, as the legacy comma one takes a percentage alone; an alpha as a
 * number or a fraction. Undefined for anything else, which a browser makes nothing of.
 */
function hslLiteral(term, slot, legacy) {
  const value = angleLiteral(term) ?? tokenLiteral(term);
  const type = literalType(term);
  if (slot === 'hue') return type === 'percentage' ? undefined : value;
  if (type !== 'number' && type !== 'percentage') return undefined;
  if (slot === 'alpha' || type === 'percentage') return value;
  return legacy ? undefined : round(value / 100);
}

/** What a written value is: `number`, `percentage`, `dimension`, `angle` and so on. */
function literalType(term) {
  return term?.type === 'token' ? term.value?.type : term?.type;
}

/** A written alpha: a number, or a percentage of one. */
function alphaOf(term, context) {
  const value = term?.value;
  if (value?.type === 'number') return round(value.value);
  if (value?.type === 'percentage') return round(value.value);
  throw new CssUnsupported(`${context}: could not read the alpha of an rgba()`);
}

/** A `var()`'s fallback, converted to the form the use site needs, or undefined if it has none. */
function varFallback(varPart, kind, context) {
  const raw = varPart.value?.fallback;
  const converted = raw ? tokenValue(raw, `${context} (fallback)`) : null;
  return formOf(converted, kind);
}

/** The three things that matter in a `color-mix()`, picked out of its argument tokens. */
function mixParts(args) {
  const parts = args.filter(
    (part) => !(part.type === 'token' && part.value?.type === 'white-space'),
  );
  const words = parts.filter((part) => part.type === 'token' && part.value?.type === 'ident');
  return {
    varPart: parts.find((part) => part.type === 'var'),
    percentage: parts.find((part) => part.value?.type === 'percentage')?.value?.value,
    faded: words[words.length - 1]?.value?.value === 'transparent',
  };
}

/** The layers of a background that is gradients and commas only, or null if it is anything else. */
function gradientLayers(parts) {
  const meaningfulParts = parts.filter(
    (part) => !(part.type === 'token' && part.value?.type === 'white-space'),
  );
  const layers = meaningfulParts.filter(
    (part) => !(part.type === 'token' && part.value?.type === 'comma'),
  );
  const isGradient = (part) => part?.type === 'function' && GRADIENTS.has(part.value?.name);
  if (layers.length < 2 || !layers.every(isGradient)) return null;
  return meaningfulParts.length === layers.length * 2 - 1 ? layers : null;
}

/**
 * The list properties that can be written as slots of tokens, the marker each slot is, and the
 * prop the list lands in.
 */
const SLOTTED = {
  filter: { marker: '__filters', prop: 'filter' },
  transform: { marker: '__transforms', prop: 'transform' },
  'font-variant-numeric': { marker: '__variants', prop: 'fontVariant' },
};

/**
 * One slot of a list that is all tokens, `var(--tw-blur,)`: a token holding a function, or
 * nothing. Tailwind gives each filter utility, and each 3D rotation and skew, a slot of its own
 * and has every one of them read all the slots, so `blur-sm grayscale` is one list made of two
 * classes, spliced on device.
 */
function listSlot(part, marker, context, alone) {
  const fallback = part.value?.fallback;
  const written = fallback && meaningful(fallback).length;
  // A list a token falls back to, where the token is the whole value: read as the property
  // reads one. Beside other slots there is no telling where one fallback's functions end.
  const entries = written && alone ? slotFallback(alone, fallback, context) : written ? null : [];
  if (entries === null) {
    throw new CssUnsupported(
      `${context}: a slot's fallback in a list of tokens can only be empty, as in 'var(--x,)'. ` +
        `Put the function in the token instead.`,
    );
  }
  return {
    [marker]: { reference: part.value?.name?.ident, ...(fallback ? { fallback: entries } : {}) },
  };
}

/** What a property makes of a fallback written out, or null where it makes nothing of it. */
function slotFallback(property, fallback, context) {
  const typed = reparsed(property, cssText(fallback, context), context);
  if (typed?.property !== property) return null;
  const out = {};
  translate(property, typed.value, out, context);
  const [list] = Object.values(out);
  return Array.isArray(list) ? list : null;
}

/**
 * A declaration whose value contains `var()`, recorded for resolution at match time.
 *
 * The reference and the fallback are settled here, along with which RN property the result lands
 * in and what sort of value it must be converted to, so the device only does a map lookup.
 */
// Navigating lightningcss's untyped AST. Every `?.` and `??` counts as a branch, so the
// complexity score here measures defensiveness rather than logic: one line of
// `v?.a ?? v?.b ?? 'x'` scores 7 on its own.
// eslint-disable-next-line complexity
function deferVar(value, context) {
  const property = value?.propertyId?.property ?? 'a property';
  const parts = value?.value ?? [];

  if (parts.length === 1 && parts[0]?.type === 'function' && GRADIENTS.has(parts[0].value?.name)) {
    return deferGradient(parts[0], context);
  }
  const layers = gradientLayers(parts);
  if (layers) {
    // A layered background with a var() in any layer: every layer a template, painted together.
    const templates = layers.map((layer) => deferGradient(layer, context).gradient);
    return { props: ['experimental_backgroundImage'], gradient: templates };
  }

  if (
    parts.length === 1 &&
    parts[0]?.type === 'function' &&
    parts[0].value?.name?.toLowerCase() === 'color-mix'
  ) {
    return deferColorMix(parts[0].value, property, context);
  }
  // A transition's timing from a token, laid over the rule's spec by the engine as `.duration-700`
  // is, which is how `.transition` reads Tailwind's `--default-transition-duration`; or a whole
  // animation, as `.animate-spin` reads `--animate-spin`.
  const timing = MOTION_FROM_TOKEN[property];
  if (timing && parts.length === 1 && parts[0]?.type === 'var') {
    const [key, kind] = timing;
    return {
      props: [key],
      kind,
      reference: parts[0].value.name.ident,
      ...fallbacks(parts[0], kind, context),
    };
  }
  // A relative colour from a token, `oklch(from var(--brand) l c h / 0.2)`, worked out on device;
  // or one colour with no token in it at all, a light-dark() side beside one that has.
  if (kindOf(property) === 'color' && (isRelativeColour(parts) || isLoneLiteral(parts))) {
    return { props: propsFor(property), within: { __colour: colourExpression(parts, context) } };
  }

  // A shadow written out with a token in its colour. A whole shadow that is one token, as
  // Bootstrap's `var(--bs-box-shadow-sm)`, is a shadow token and read as one below.
  const written = parts.filter(
    (part) => !(part.type === 'token' && part.value?.type === 'white-space'),
  );
  if (property === 'box-shadow' && !(written.length === 1 && written[0].type === 'var')) {
    return { props: ['boxShadow'], within: shadowsWithColourTokens(parts, context) };
  }

  if (SLOTTED[property] && written.every((part) => part.type === 'var')) {
    const { marker, prop } = SLOTTED[property];
    const alone = written.length === 1 && property === 'transform' ? property : undefined;
    const within = written.map((part) => listSlot(part, marker, context, alone));
    return { props: [prop], within };
  }

  const channels = parts.length === 1 ? deferChannels(parts[0], property, context) : null;
  if (channels) return channels;

  const motion = motionWithTokens(property, parts, context);
  if (motion) return motion;

  const arithmetic =
    parts.length === 1 && parts[0]?.type === 'function'
      ? linear(parts[0], context, OF_A_BOX.test(property))
      : null;
  const varPart = arithmetic ? arithmetic.reference : parts.length === 1 ? parts[0] : null;

  if (varPart?.type !== 'var') {
    // More than one token in a calc(), worked out on device as a tree.
    const tokened = calcWithTokens(parts, kindOf(property), context);
    // A percentage is a share of a box: of none where the property has no box to be one of.
    if (tokened !== null && holdsShare(tokened) && !OF_A_BOX.test(property)) {
      throw new CssUnsupported(
        `${context}: '${property}' has no box for a percentage in calc() to be a share of`,
      );
    }
    if (tokened !== null) return { props: propsFor(property), within: tokened };
    throw new CssUnsupported(
      `${context}: '${property}' mixes var() with other values, which needs a parser on device. ` +
        `calc() of tokens, numbers and points, max(var(--x), <length>), colours and transforms ` +
        `are understood; anything else has to be worked out at build time.`,
    );
  }

  if (property === 'background-image' && !arithmetic) return imagesOfToken(varPart, context);
  // `font: var(--typography)`: every longhand, each from the token's font form. See `font-token.cjs`.
  if (property === 'font' && !arithmetic && varPart.value?.name?.ident) {
    const reference = varPart.value.name.ident;
    return { props: FONT_PROPS, kind: 'font', reference, ...fallbacks(varPart, 'font', context) };
  }

  // Arithmetic on a length is a length, which a line height takes as it is: `leading-6` is
  // `calc(var(--spacing) * 6)`.
  const kind = kindOf(property);
  // A property refused whatever its value is refused for that, a token in it included.
  if (kind === null && !translates(property)) throw unsupported(property, context);
  if (kind === null) {
    throw new CssUnsupported(
      `${context}: var() cannot be used in the '${property}' shorthand, because which native ` +
        `property the value lands in depends on the value, and there is no CSS parser on device. ` +
        `Use the longhand.`,
    );
  }

  const reference = varPart.value?.name?.ident;
  if (!reference) throw new CssUnsupported(`${context}: could not read the var() reference`);

  if (arithmetic && !ARITHMETIC_KINDS.has(kind)) {
    throw new CssUnsupported(
      `${context}: arithmetic on var() only makes sense for a length, and '${property}' is not`,
    );
  }
  if (arithmetic && !fits(parts[0], kind)) throw mixedTypes(context);

  return {
    props: propsFor(property),
    kind,
    reference,
    ...(arithmetic?.adjust ? { adjust: lineHeightAdjust(arithmetic.adjust, kind, parts[0]) } : {}),
    // `calc(var(--n, 2) * 1px)`: the arithmetic gives the fallback its unit, as it does the token.
    ...fallbacks(varPart, arithmetic?.adjust?.number ? 'number' : kind, context),
    ...(property in UNSET ? { unset: UNSET[property] } : {}),
    ...(property === 'background' ? backgroundLayers() : {}),
  };
}

/**
 * A line height's arithmetic that comes to a number, `calc(var(--l) + 1)`: a multiple of the font
 * size, so what is added is added to the multiple, not in points.
 */
const lineHeightAdjust = (adjust, kind, math) =>
  kind === 'lineHeight' && typeOf(math) === 'number' ? { ...adjust, multiple: true } : adjust;

/** The kinds a token with arithmetic around it is read as: a length, a number, a line height. */
const ARITHMETIC_KINDS = new Set(['length', 'number', 'lineHeight']);

/**
 * What only the `background` shorthand's token has: it may hold the images as well as the colour,
 * where `background-color`'s never does. The image and its placing are named among its props so
 * that each is ranked in the cascade by itself, against a `background-image` or a
 * `background-size` another rule declares: the shorthand puts back the placing it does not say.
 */
const backgroundLayers = () => ({
  props: ['backgroundColor', 'experimental_backgroundImage', ...Object.keys(INITIAL_PLACING)],
  layers: true,
});

/**
 * `background: linear-gradient(...), var(--primary)`: layers written out over a token's colour, as
 * design systems in the shadcn family write their buttons. The token is the whole of the last
 * layer, where only a colour can be, so the shorthand is split here: the layers before it are read
 * as `background` reads them, colour aside, and the token is read on device with the images over
 * it, which go with it where it makes the whole shorthand invalid.
 * False for any other value, a token in another place included, which is refused as before.
 */
function layersOverToken(value, out, deferred, context) {
  if (value?.propertyId?.property !== 'background') return false;
  const parts = value.value ?? [];
  const comma = parts.findLastIndex(
    (part) => part.type === 'token' && part.value?.type === 'comma',
  );
  const last = meaningful(parts.slice(comma + 1));
  const above = parts.slice(0, comma);
  if (comma < 0 || last.length !== 1 || last[0].type !== 'var') return false;
  // The token's layer is a colour alone, which `transparent` stands in for until the device reads
  // the token, so the layers are read exactly as the same shorthand with the colour written out.
  // Text is null for a layer with a token in it, or a term that cannot be written back.
  const text = writtenText(above);
  const typed = text === null ? null : reparsed('background', `${text}, transparent`, context);
  if (typed?.property !== 'background') return false;
  const layers = {};
  translate('background', typed.value, layers, context);
  const { backgroundColor, ...over } = layers;
  out.backgroundColor = backgroundColor;
  deferred.push(tokenUnderLayers(last, over, context));
  return true;
}

/** The token that is a background's last layer, read on device with the layers over it. */
function tokenUnderLayers(last, over, context) {
  const token = deferVar({ propertyId: { property: 'background-color' }, value: last }, context);
  return {
    ...token,
    layers: true,
    props: ['backgroundColor', ...Object.keys(over)],
    over,
    ...layerFallback(last[0].value?.fallback, context),
  };
}

/**
 * `background-image: var(--g)`: the images the token holds, read on device as the layers of a
 * `background: var()` are, with the colour left out. A token with a colour in it, or with
 * nothing that is images or `none`, makes the declaration invalid, which leaves no image.
 */
function imagesOfToken(varPart, context) {
  const token = deferVar(
    { propertyId: { property: 'background-color' }, value: [varPart] },
    context,
  );
  return {
    ...token,
    layers: 'images',
    props: ['experimental_backgroundImage'],
    ...layerFallback(varPart.value?.fallback, context),
  };
}

/** A token's fallback as the layers it is, through the `var()`s in it: `var(--y, center red)`. */
function layerFallback(raw, context) {
  const chained = fallbackChain(raw, context).token;
  const layer = backgroundForm(innermostFallback(raw));
  return chained || layer.background ? { fallbackLayer: { ...chained, ...layer } } : {};
}

/** A fallback through the `var()`s it is made of: `var(--y, 10px 20px)` is `10px 20px`. */
function innermostFallback(raw) {
  const parts = meaningful(raw ?? []);
  return parts.length === 1 && parts[0].type === 'var' && parts[0].value?.fallback
    ? innermostFallback(parts[0].value.fallback)
    : raw;
}

/** The props `background: <text>` compiles to, or null for text that is no background. */
function backgroundWritten(text) {
  const out = {};
  try {
    const typed = text === null ? null : reparsed('background', text, 'token');
    if (typed?.property !== 'background') return null;
    translate('background', typed.value, out, 'token');
  } catch {
    return null;
  }
  return out;
}

/** Where a background layer is drawn when it says nothing of it, as `translate` writes it. */
const INITIAL_PLACING = {
  experimental_backgroundPosition: JSON.stringify({ left: '0%', top: '0%' }),
  experimental_backgroundSize: JSON.stringify({ x: 'auto', y: 'auto' }),
  experimental_backgroundRepeat: JSON.stringify({ x: 'repeat', y: 'repeat' }),
};

/**
 * What a token is as the layers of a `background`, read as the shorthand reads them written out:
 * `{ background: { images, color } }`. A list of several words, or a gradient, the device has no
 * parser for: `10% 20%`, `center / cover`, `center red` or `linear-gradient(...)`. Nothing for a
 * value that is no background, one with a layer native cannot draw, such as a `url()`, or an image
 * placed anywhere but the initial place, which a token's images are drawn at. A single word or
 * colour is left to the forms the device reads it in already.
 */
function backgroundForm(parts) {
  const terms = meaningful(parts ?? []);
  const gradient = terms.some(
    (part) => part.type === 'function' && GRADIENTS.has(part.value?.name),
  );
  if (terms.length < 2 && !gradient) return {};
  // lightningcss reads a bare number as a length in `background`, where a browser takes only 0.
  if (terms.some((part) => part.value?.type === 'number' && part.value.value !== 0)) return {};
  const out = backgroundWritten(writtenText(parts));
  if (!out) return {};
  const images = out.experimental_backgroundImage ?? [];
  const placed = Object.entries(INITIAL_PLACING).some(([prop, initial]) =>
    images.some((_, at) => JSON.stringify(out[prop]?.[at]) !== initial),
  );
  if (placed) return {};
  // `currentColor` is the colour where the token is used, which the device fills in there.
  const color = out.backgroundColor === CURRENT_COLOUR ? 'currentcolor' : out.backgroundColor;
  if (typeof color !== 'string') return {};
  // lightningcss reads a last layer with no colour as transparent, as it reads `transparent`
  // written there. Only one written leaves no room for a second, and makes a
  // `background-image: var()` of the token invalid.
  const written = color !== 'rgba(0, 0, 0, 0)' || !backgroundWritten(`${writtenText(parts)} red`);
  return {
    background: { images, ...(written ? { color } : {}), ...imagelessPlacing(images, out) },
  };
}

/**
 * Where a layer with no image says an image goes, `center / cover`, as one layer's placing: what a
 * stronger rule's `background-image` is drawn at, as in a browser. Nothing where it says nothing.
 */
function imagelessPlacing(images, out) {
  if (images.length) return {};
  const layer = Object.fromEntries(
    Object.keys(INITIAL_PLACING).map((prop) => [prop, out[prop]?.[0]]),
  );
  const placed = Object.entries(INITIAL_PLACING).some(
    ([prop, initial]) => layer[prop] !== undefined && JSON.stringify(layer[prop]) !== initial,
  );
  return placed ? { placing: [layer] } : {};
}

/** The motion a token can be read into whole, and the key and token form each reads it as. */
const MOTION_FROM_TOKEN = {
  'transition-duration': ['$transitionDuration', 'time'],
  'transition-delay': ['$transitionDelay', 'time'],
  'transition-timing-function': ['$transitionEasing', 'easing'],
  animation: ['$animation', 'animation'],
};

/**
 * A property's initial value, where it differs from leaving the property out on native: what a
 * browser gives a property whose `var()` cannot be substituted, and what the engine writes then.
 */
const UNSET = { 'flex-grow': 0, 'flex-shrink': 1, 'flex-basis': 'auto' };

/** Why an at-rule where a style rule was expected is refused, naming the at-rule as written. */
function refusedAtRule(rule, context) {
  if (rule.type === 'keyframes') {
    // Only reachable from inside a query: at the top level `compileRule` takes them first.
    return new CssUnsupported(
      `${context}: a @keyframes inside @media is not supported. Keyframes are global here, so ` +
        `there is nothing for the condition to attach to; write it at the top level.`,
    );
  }
  // The rule type is the at-rule's own keyword. Only an at-rule lightningcss does not know
  // carries its keyword in `name`: a container query's `name` is the container's.
  const name =
    rule.type === 'unknown' && typeof rule.value?.name === 'string'
      ? rule.value.name
      : (AT_RULE_NAMES[rule.type] ?? rule.type);
  return new CssUnsupported(
    `${context}: '@${name}' is not supported. Media queries, keyframes, font faces and cascade ` +
      `layers are the only at-rules with a runtime meaning here.`,
  );
}

/**
 * One cascade layer: its name from the outermost layer in, the layers nested in it in the order
 * each was first named, and where it is in the sheet's list of layers.
 */
function layerNode(path = [], all = []) {
  return { path, all, nested: new Map(), rank: 0, index: all.length };
}

/** The layer `name` names inside `parent`, made on first mention: `a.x` is `x` inside `a`. */
function layerNamed(parent, name) {
  let node = parent;
  for (const part of name) {
    if (!node.nested.has(part)) {
      const nested = layerNode([...node.path, part], node.all);
      node.all.push(nested);
      node.nested.set(part, nested);
    }
    node = node.nested.get(part);
  }
  return node;
}

/**
 * Numbers every layer from the weakest, as CSS orders them: layers in the order they were first
 * named, and a layer's own rules after the layers nested in it, which they beat.
 */
function rankLayers(root, next = { rank: 0 }) {
  for (const nested of root.nested.values()) {
    rankLayers(nested, next);
    nested.rank = next.rank++;
  }
}

/** Two rules' layers, weakest first. A rule in no layer is stronger than any rule in one. */
function layerOrder(a, b) {
  if (a === b) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  return a - b;
}

const isLayer = (rule) => rule.type === 'layer-block' || rule.type === 'layer-statement';

/** Rule types whose at-rule is spelled differently in a stylesheet. */
const AT_RULE_NAMES = { 'layer-block': 'layer', 'layer-statement': 'layer' };

/** Range operators, as the runtime spells them. */
const RANGE_OPS = {
  'greater-than': 'gt',
  'greater-than-equal': 'gte',
  'less-than': 'lt',
  'less-than-equal': 'lte',
  equal: 'eq',
};

/** An operator read from the other side: '300px < width' is 'width > 300px'. */
const FLIPPED = {
  'greater-than': 'less-than',
  'greater-than-equal': 'less-than-equal',
  'less-than': 'greater-than',
  'less-than-equal': 'greater-than-equal',
  equal: 'equal',
};

/** The size of an em in a media query, which is the initial font size and not the one in scope. */
const MEDIA_EM = 16;

/** A width or height a media query compares the viewport with, in points. */
function mediaLength(value, context) {
  const dimension = value?.value?.value;
  if (value?.type === 'length' && dimension?.unit === 'em') return dimension.value * MEDIA_EM;
  const points = length(value, `${context} (media query)`);
  if (typeof points !== 'number') {
    throw new CssUnsupported(`${context}: a media query compares the viewport with px, em or rem`);
  }
  return points;
}

/** Features answerable from a viewport size and the user's settings. */
const PLAIN_FEATURES = new Set(['orientation', 'prefers-color-scheme', 'prefers-reduced-motion']);

/**
 * Features about the pointer, each with the values it can have. The engine answers them from the
 * OS: a desktop hovers with a fine pointer, a phone has a coarse one that cannot hover.
 */
const POINTER_FEATURES = {
  hover: ['hover', 'none'],
  'any-hover': ['hover', 'none'],
  pointer: ['fine', 'coarse', 'none'],
  'any-pointer': ['fine', 'coarse', 'none'],
};

/** A pointer feature as a condition, or null for any other feature. */
function pointerCondition(feature, context) {
  if (!Object.hasOwn(POINTER_FEATURES, feature.name)) return null;
  const values = POINTER_FEATURES[feature.name];
  // With no value a feature is true for any value but its "none".
  if (feature.type === 'boolean') {
    const some = values.filter((value) => value !== 'none');
    return some.length === 1
      ? { feature: feature.name, value: some[0] }
      : { any: some.map((value) => ({ feature: feature.name, value })) };
  }
  const value = feature.type === 'plain' && keyword(feature.value, `${context} (${feature.name})`);
  if (!values.includes(value)) {
    throw new CssUnsupported(
      `${context}: '${feature.name}' is one of ${values.join(', ')}, not '${value || feature.type}'`,
    );
  }
  return { feature: feature.name, value };
}

/**
 * A media query condition, compiled to a tree the runtime can walk without parsing anything.
 *
 * Only features a device can actually answer are accepted. The print media type has no meaning
 * here, and a query that silently never matches is worse than a build warning.
 */
// Navigating lightningcss's untyped AST. Every `?.` and `??` counts as a branch, so the
// complexity score here measures defensiveness rather than logic: one line of
// `v?.a ?? v?.b ?? 'x'` scores 7 on its own.
// eslint-disable-next-line complexity
function mediaCondition(condition, context) {
  if (!condition) return null;

  if (condition.type === 'operation') {
    const parts = condition.conditions.map((c) => mediaCondition(c, context));
    if (condition.operator === 'and') return { all: parts };
    if (condition.operator === 'or') return { any: parts };
    throw new CssUnsupported(
      `${context}: the '${condition.operator}' media operator is not supported`,
    );
  }

  if (condition.type === 'feature') {
    const feature = condition.value;
    const pointer = pointerCondition(feature, context);
    if (pointer) return pointer;
    const measured = feature.name === 'width' || feature.name === 'height';
    if (measured && feature.type === 'plain') {
      return { feature: feature.name, op: 'eq', value: mediaLength(feature.value, context) };
    }
    if (measured && feature.type === 'interval') {
      // '300px < width <= 400px': the start is on the left of the feature, so its operator reads
      // the other way round from the feature's side.
      const start = RANGE_OPS[FLIPPED[feature.startOperator]];
      const end = RANGE_OPS[feature.endOperator];
      return {
        all: [
          { feature: feature.name, op: start, value: mediaLength(feature.start, context) },
          { feature: feature.name, op: end, value: mediaLength(feature.end, context) },
        ],
      };
    }
    if (feature.type === 'boolean' && PLAIN_FEATURES.has(feature.name)) {
      // With no value a feature is true for any value but its "none": for the motion asked for
      // that is `reduce`, the one value it has beside `no-preference`.
      if (feature.name === 'prefers-reduced-motion')
        return { feature: feature.name, value: 'reduce' };
      throw new CssUnsupported(
        `${context}: '${feature.name}' with no value is not read: write the value it is to have, ` +
          `as in (${feature.name}: ${feature.name === 'orientation' ? 'portrait' : 'dark'})`,
      );
    }
    if (feature.type === 'range' || feature.type === 'boolean') {
      const op = RANGE_OPS[feature.operator];
      if (!op || !measured) {
        throw new CssUnsupported(
          `${context}: '${feature.name}' is not a media feature a device can answer ` +
            `(width, height, orientation, prefers-color-scheme, prefers-reduced-motion, hover, any-hover, pointer and any-pointer are)`,
        );
      }
      return { feature: feature.name, op, value: mediaLength(feature.value, context) };
    }
    if (feature.type === 'plain' && PLAIN_FEATURES.has(feature.name)) {
      return {
        feature: feature.name,
        value: keyword(feature.value, `${context} (${feature.name})`),
      };
    }
    throw new CssUnsupported(
      `${context}: '${feature.name ?? feature.type}' is not a media feature a device can answer ` +
        `(width, height, orientation, prefers-color-scheme, prefers-reduced-motion, hover, any-hover, pointer and any-pointer are)`,
    );
  }

  throw new CssUnsupported(`${context}: unsupported media condition '${condition.type}'`);
}

/** Whether a media type is one a device is not: `print`, `speech`. */
const neverOnADevice = (type) => Boolean(type) && type !== 'all' && type !== 'screen';

/** The whole query list. A comma is an or, so several queries become `any`. */
function mediaQuery(query, context) {
  const queries = query?.mediaQueries ?? [];
  // One that never matches on a device adds nothing to an or, so the rest are the query. Alone,
  // it is a rule that never applies, and is refused below with its reason. `only` changes nothing
  // about that, and `not print` is the one kind that does match.
  const live = queries.filter((one) => one.qualifier === 'not' || !neverOnADevice(one.mediaType));
  const parts = (live.length ? live : queries).map((one) => {
    if (one.qualifier === 'not') {
      throw new CssUnsupported(`${context}: 'not' media queries are not supported yet`);
    }
    if (neverOnADevice(one.mediaType)) {
      throw new CssUnsupported(
        `${context}: the '${one.mediaType}' media type has no meaning on a device`,
      );
    }
    return mediaCondition(one.condition, context) ?? { all: [] };
  });
  return parts.length === 1 ? parts[0] : { any: parts };
}

/** CSS attribute operators we can answer from a prop. */
const ATTR_OPERATORS = {
  equal: 'equal',
  prefix: 'prefix',
  suffix: 'suffix',
  substring: 'substring',
  includes: 'includes',
  'dash-match': 'dash-match',
};

/**
 * Compile one compound: the run of simple selectors between combinators.
 *
 * Returns the compound plus its specificity parts, because `:is()` and `:not()` take the
 * specificity of their most specific argument and `:where()` takes none, so the caller cannot
 * work it out from the shape alone.
 */
// eslint-disable-next-line complexity -- a dispatch table: one flat case per CSS form
function compound(parts, context) {
  const out = { classes: /** @type {string[]} */ ([]) };
  // What a `::ng-deep` is written after: an element of the component the sheet is of.
  if (parts.some((part) => part.ownAnchor)) out.own = true;
  let ids = 0;
  let classes = 0;
  let types = 0;

  for (const part of parts) {
    switch (part.type) {
      case 'type':
        // No element on native is called `html`. The document element is the top of the tree,
        // which is what `:root` already answers, and that is where a stylesheet written for the
        // web puts its tokens: Open Props defines every one of them under `:where(html)`.
        if (part.name === 'html') out.root = true;
        else out.type = part.name;
        types++;
        break;
      case 'class':
        out.classes.push(part.name);
        classes++;
        break;
      case 'id':
        out.id = part.name;
        ids++;
        break;
      case 'universal':
        break;
      case 'attribute': {
        // Angular's own encapsulation attributes are noise here.
        if (NG_ATTR.test(part.name)) break;
        const operation = part.operation;
        if (operation && !ATTR_OPERATORS[operation.operator]) {
          throw new CssUnsupported(
            `${context}: the '${operation.operator}' attribute operator is not supported yet`,
          );
        }
        (out.attributes ??= []).push(
          operation
            ? {
                name: part.name,
                operator: ATTR_OPERATORS[operation.operator],
                // The i flag: `[type="submit" i]` compares without case.
                ...(operation.caseSensitivity === 'ascii-case-insensitive'
                  ? { value: operation.value.toLowerCase(), insensitive: true }
                  : { value: operation.value }),
              }
            : { name: part.name, ...(part.state ? { state: true } : {}) },
        );
        classes++;
        break;
      }
      case 'pseudo-class': {
        // `:disabled` is not really state: it is a prop, so it reduces to the attribute test we
        // already have, and inherits its specificity for free.
        if (part.kind === 'disabled') {
          (out.attributes ??= []).push({ name: 'disabled' });
          classes++;
          break;
        }
        if (TRACKED_STATE.has(part.kind)) {
          (out.pseudo ??= []).push(part.kind);
          classes++;
          break;
        }
        if (part.kind === 'root') {
          out.root = true;
          classes++;
          break;
        }
        if (part.kind === 'empty') {
          out.empty = true;
          classes++;
          break;
        }
        {
          const counts = positionTests(part);
          if (counts) {
            (out.nth ??= []).push(...counts);
            classes++;
            break;
          }
        }
        if (part.kind === 'host') {
          out.host = true;
          // `:host` counts as a class, exactly as Angular's `[_nghost-x]` attribute does.
          classes++;
          if (part.selectors) {
            const inner = compound(part.selectors, context);
            // One compound: a list either side wrote, of classes, states or attributes, is joined.
            for (const [key, value] of Object.entries(inner.compound)) {
              out[key] =
                Array.isArray(value) && Array.isArray(out[key]) ? out[key].concat(value) : value;
            }
            ids += inner.ids;
            classes += inner.classes;
            types += inner.types;
          }
          break;
        }
        if (part.kind === 'custom-function' && part.name === 'host-context') {
          out.host = true;
          classes++;
          const inner = compound(tokensToCompoundParts(part.arguments, context), context);
          (out.hostContext ??= []).push(inner.compound);
          ids += inner.ids;
          classes += inner.classes;
          types += inner.types;
          break;
        }
        if (part.kind === 'has') {
          const test = hasTest(part, context);
          (out.has ??= []).push(test.has);
          // As specific as its most specific argument, as `:is()` is.
          ids += test.ids;
          classes += test.classes;
          types += test.types;
          break;
        }
        const nested = functionalPseudo(part, context);
        if (nested === null) {
          // lightningcss files a pseudo-class it does not know as `custom`, with its name beside.
          const name = part.kind.startsWith('custom') ? part.name : part.kind;
          throw refusedPseudoClass(part, name, context);
        }
        // `:is()` and `:not()` take their most specific argument; `:where()` takes nothing.
        if (part.kind !== 'where') {
          ids += nested.ids;
          classes += nested.classes;
          types += nested.types;
        }
        if (nested.ancestors?.length) (out.ancestors ??= []).push(...nested.ancestors);
        if (nested.parents?.length) (out.parents ??= []).push(...nested.parents);
        if (part.kind === 'not') {
          if (nested.compounds.length) (out.not ??= []).push(...nested.compounds);
          if (nested.complex.length) {
            // With `not` beside it, so the engine asks for these only of a compound with a `:not()`.
            out.not ??= [];
            (out.notComplex ??= []).push(...nested.complex);
          }
        } else if (nested.complex.length) {
          // One list: the compounds alongside are selectors of one compound each.
          const alone = nested.compounds.map((one) => ({ compounds: [one], combinators: [] }));
          // With `is` beside it, so the engine asks for these only of a compound with an `:is()`.
          out.is ??= [];
          (out.isComplex ??= []).push([...alone, ...nested.complex]);
        } else if (nested.compounds.length) (out.is ??= []).push(nested.compounds);
        break;
      }
      case 'pseudo-element':
        if (part.name === 'ng-deep') {
          throw new CssUnsupported(
            `${context}: '::ng-deep' is read once in a selector, between what it is under and ` +
              `what it styles: ':host ::ng-deep .inner'.`,
          );
        }
        if (String(part.kind).startsWith('webkit-scrollbar')) {
          throw new CssUnsupported(
            `${context}: '::-webkit-scrollbar' is not supported: the scroll bar is the system's. ` +
              `Use 'scrollbar-width: none' or 'thin', and 'scrollbar-gutter: stable'.`,
          );
        }
        throw new CssUnsupported(
          `${context}: pseudo-elements like ::before are never supported. They would mean ` +
            `synthesising nodes no template declares, which puts the style engine in the ` +
            `business of creating view hierarchy.`,
        );
      default:
        throw new CssUnsupported(`${context}: unsupported selector part '${part.type}'`);
    }
  }

  return { compound: out, ids, classes, types };
}

/** Whether a value is one relative colour, `oklch(from var(--brand) l c h)`. */
function isRelativeColour(parts) {
  const written = meaningful(parts);
  return written.length === 1 && written[0].type === 'function' && isRelative(written[0]);
}

/** Whether a value is one term with no `var()` in it: a colour to read as written. */
function isLoneLiteral(parts) {
  const written = meaningful(parts);
  return written.length === 1 && !mentionsVar(written);
}

/** Whether a sum of tokens holds a share of a box, `-50%`, which only a box works out. */
const holdsShare = (value) =>
  value !== null &&
  typeof value === 'object' &&
  (value.relative?.unit === '%' || Object.values(value).some(holdsShare));

/** A rule with each control's state in its selectors as the prop the control keeps it in. */
function withControlStates(rule) {
  const selectors = rule.value.selectors.map((written) => written.map(controlState));
  return { ...rule, value: { ...rule.value, selectors } };
}

const attribute = (name) => ({ type: 'attribute', namespace: null, name, operation: null });

/**
 * A control's state as the property the control has it as, which is where an element made for a
 * browser's `<input>` keeps it: `:checked` is `[checked]`, and `:enabled` is not `[disabled]`.
 * Through any `:not()` or `:is()` it is written in, and the one compound of a `:host()`.
 */
function controlState(part) {
  if (part.type !== 'pseudo-class') return part;
  if (part.kind === 'checked' || part.kind === 'indeterminate') {
    return { ...attribute(part.kind), state: true };
  }
  // A field that shows its placeholder: empty, with one. A state the field keeps, as `:checked` is.
  if (part.kind === 'placeholder-shown') {
    return { ...attribute('placeholder-shown'), state: true };
  }
  if (part.kind === 'enabled') {
    return { type: 'pseudo-class', kind: 'not', selectors: [[attribute('disabled')]] };
  }
  if (!part.selectors) return part;
  // `:host()` holds the parts of one compound, where `:is()` holds a list of selectors.
  if (part.kind === 'host') return { ...part, selectors: part.selectors.map(controlState) };
  return { ...part, selectors: part.selectors.map((parts) => parts.map(controlState)) };
}

/**
 * Take a declaration only a sheet read as a browser reads it has a meaning for: a clip along one
 * axis, a box that is clipped to nothing or to a band of itself, a box that is not seen, a
 * table's layout. Answers whether it was one.
 */
function asABrowserReads(declaration, out) {
  return (
    clippedOnAnAxis(declaration, out) ||
    clippedToNothing(declaration, out) ||
    clippedToABand(declaration, out) ||
    seenOrNot(declaration, out) ||
    tableLaidOut(declaration, out)
  );
}

/**
 * `table-layout`, in a sheet read as a browser reads it: kept for what lays a table out in
 * `@ng-native/web-compat`, which gives a `fixed` table columns of one width, and taken off what
 * native is sent. A value that is a token is left to be refused.
 */
function tableLaidOut(declaration, out) {
  // lightningcss has no parser of its own for it: a custom property by the name it is written.
  if (declaration.property !== 'custom' || declaration.value.name !== 'table-layout') return false;
  const [only, ...rest] = declaration.value.value;
  if (rest.length || only?.type !== 'token' || only.value.type !== 'ident') return false;
  out.tableLayout = only.value.value === 'fixed' ? 'fixed' : 'auto';
  return true;
}

/**
 * `visibility`, in a sheet read as a browser reads it: kept as it is written, for the engine to
 * draw a hidden box with no opacity and no touch, which is what hidden is where a box keeps its
 * room. `collapse` is `hidden` for anything but a table's rows. A value that is a token is left
 * to be refused.
 */
function seenOrNot(declaration, out) {
  if (declaration.property !== 'visibility' || typeof declaration.value !== 'string') return false;
  out.visibility = declaration.value === 'visible' ? 'visible' : 'hidden';
  return true;
}

/** A `clip` rectangle with nothing in it: four edges that are all the same length. */
const EMPTY_RECT = /^rect\(\s*(\d+(?:px)?)(?:[\s,]+\1){3}\s*\)$/;

/**
 * `clip` or `clip-path` that leaves nothing of a box, in a sheet read as a browser reads it: how
 * a library hides what is for a screen reader alone. Kept as a mark for the engine, which draws
 * nothing of the box and leaves it there to be read: no other declaration draws a box that is
 * clipped away, whatever its rule's place in the cascade. Any other clip is left to be refused.
 */
function clippedToNothing(declaration, out) {
  const nothing = emptyClip(declaration) || insetByHalf(declaration);
  if (nothing) out.clipped = true;
  return nothing;
}

/**
 * `clip-path` that is a band of the box from side to side, in a sheet read as a browser reads
 * it: `polygon(a 0, b 0, b 100%, a 100%)`, one picture over another cut where a slider is. Kept
 * as that text, with each edge a percentage, as `clipBand`: for what draws an image through a band
 * of itself (`@ng-native/web-compat`), and taken off what a view is sent. An edge that is a token
 * is `tokenedBand`'s. Any other shape, an edge that is a length, and a band of any box but the
 * border box are left to be refused.
 */
function clippedToABand({ property, value }, out) {
  if (property !== 'clip-path') return false;
  // No clip: no band, over one a rule before gave the box.
  if (value?.type === 'none') {
    out.clipBand = 'none';
    return true;
  }
  if (value?.shape?.type !== 'polygon') return false;
  if (value.referenceBox !== 'border-box') return false;
  const points = value.shape.value.points.map(({ x, y }) => `${share(x)} ${share(y)}`);
  const [, from, to] = BAND.exec(points.join(', ')) ?? [];
  if (from === undefined) return false;
  out.clipBand = `polygon(${from}% 0%, ${to}% 0%, ${to}% 100%, ${from}% 100%)`;
  return true;
}

/**
 * `clip-path` that is a band of the box with a token for an edge, in a sheet read as a browser
 * reads it: a slider sets the token as it is dragged. Left for the engine to settle for the box,
 * as `band`: each of the two edges a percentage, or a token with what is beside it. Answers
 * whether it was one; a token anywhere else in the shape, or in a fallback, is left to be refused.
 */
function tokenedBand({ property, value }, deferred) {
  if (property !== 'unparsed' || value?.propertyId?.property !== 'clip-path') return false;
  const edges = bandEdges(polygonPoints(value.value).map((point) => point.map(bandEdge)));
  if (!edges) return false;
  deferred.push({ props: ['clipBand'], band: edges });
  return true;
}

/** A band's two edges, where `points` are its four corners as `bandEdge` reads each; or null. */
function bandEdges(points) {
  const [from, to] = [points[0]?.[0], points[1]?.[0]];
  const band = [
    [from, '0%'],
    [to, '0%'],
    [to, '100%'],
    [from, '100%'],
  ];
  return from && to && JSON.stringify(points) === JSON.stringify(band) ? [from, to] : null;
}

/** The terms of each point of a value that is one `polygon()`, as the parser left it; or none. */
function polygonPoints(parts) {
  const [polygon, ...rest] = meaningful(parts);
  // The box it is a band of, where it is named: the border box alone, as for a band with no token.
  const box = rest.length === 1 && rest[0].type === 'token' ? rest[0].value : undefined;
  const boxed = !rest.length || (box?.type === 'ident' && box.value === 'border-box');
  if (!boxed || polygon?.type !== 'function' || polygon.value.name !== 'polygon') return [];
  /** @type {unknown[][]} */
  const points = [[]];
  for (const part of polygon.value.arguments) {
    if (isComma(part)) points.push([]);
    else points[points.length - 1].push(part);
  }
  return points.map(meaningful);
}

/** An edge of a band as written: a percentage, or a token with a percentage or nothing beside it. */
function bandEdge(term) {
  if (term.type !== 'var') {
    const edge = shareOfTerm(term);
    return edge === '?' ? null : `${edge}%`;
  }
  const reference = term.value.name.ident;
  if (!term.value.fallback) return { reference };
  const [fallback, ...rest] = meaningful(term.value.fallback);
  const edge = rest.length ? '?' : shareOfTerm(fallback);
  return edge === '?' ? null : { reference, fallback: `${edge}%` };
}

/** A term the parser left as written, read as `share` reads an edge: a bare 0 is one too. */
function shareOfTerm(term) {
  if (term?.type !== 'token') return '?';
  const { type, value } = term.value;
  if (type === 'number' || type === 'dimension') return value === 0 ? '0' : '?';
  return share(term.value);
}

/** A band's four corners, as `share` writes each: the same two edges at the top and the bottom. */
const BAND = /^([\d.]+) 0, ([\d.]+) 0, \2 100, \1 100$/;

/** An edge of a shape as a percentage of its box: one, or a zero length. `?` for any other. */
function share(edge) {
  if (edge.type === 'percentage') return String(Number((edge.value * 100).toFixed(4)));
  return edge.type === 'dimension' && edge.value.value === 0 ? '0' : '?';
}

/** `clip: rect()` with nothing in it. The parser has no name for `clip`, and hands its terms over. */
function emptyClip({ property, value }) {
  if (property !== 'custom' || value?.name !== 'clip') return false;
  try {
    return EMPTY_RECT.test(cssText(value.value, 'clip').trim());
  } catch {
    return false;
  }
}

/** `clip-path: inset(50%)`: each edge brought in to the middle. */
function insetByHalf({ property, value }) {
  if (property !== 'clip-path' || value?.shape?.type !== 'inset') return false;
  return value.shape.value.rect.every((edge) => edge.type === 'percentage' && edge.value === 0.5);
}

/**
 * `overflow-x: hidden`, in a sheet read as a browser reads it: a view clips on both axes or on
 * neither, so what a library clips along one is clipped. A progress bar's track clips the bar
 * that slides across it. A list that scrolls down the page, `overflow-y: auto`, is a scroll
 * overflow, which clips a plain view on both axes and scrolls only a scroll view. Any other value
 * on one axis is no clipping, which a view has by default.
 */
function clippedOnAnAxis(declaration, out) {
  if (declaration.property !== 'overflow-x' && declaration.property !== 'overflow-y') return false;
  if (declaration.value === 'hidden' || declaration.value === 'clip') out.overflow = 'hidden';
  // Down the page is the way a scroll view scrolls.
  //
  // ponytail: across is left unclipped, as before. A scroll view has `horizontal` for it; set
  // that from `overflow-x` if a library scrolls a row of tabs or a wide table this way.
  else if (declaration.property === 'overflow-y' && SCROLLS.has(declaration.value)) {
    // `scroll`, as `overflow: auto` is written: a view has no `auto`, and draws what is past it.
    out.overflow = 'scroll';
  }
  return true;
}

const SCROLLS = new Set(['auto', 'scroll']);

/** The query a rule's dark side is under: native has the app's one scheme, which this reads. */
const DARK = { feature: 'prefers-color-scheme', value: 'dark' };

/**
 * A declaration with a token of its own rule read in place. A custom property whose value no one
 * form of a token holds, a transform with a token and a sum inside it, is kept as written
 * rather than refused, and a declaration of the same rule that is that token alone is the value
 * itself: the declaration it stands in for. Null for the custom property, which is done with.
 *
 * ponytail: only its own rule's. The same token read by another rule, or set again by a
 * stronger one for the same element, is not followed; give a token a form for a deferred
 * transform if a stylesheet does that.
 */
function ownToken(declaration, raw) {
  const value = declaration.value;
  if (declaration.property === 'custom') {
    // Only one a declaration beside it reads: any other is refused as it was, and said so.
    return raw.has(value?.name) && unheld(value.value) ? null : declaration;
  }
  const own = raw.get(aloneIn(declaration));
  return own ? { ...declaration, value: { ...value, value: own } } : declaration;
}

/** The token a declaration's whole value is, `transform: var(--move)`, or nothing. */
function aloneIn(declaration) {
  if (declaration.property !== 'unparsed') return undefined;
  const [only, ...others] = meaningful(declaration.value?.value ?? []);
  return others.length || only?.type !== 'var' ? undefined : only.value.name.ident;
}

/**
 * The custom properties of a list of declarations that no one form holds and a declaration of
 * the list reads whole, by name, as their value was written: the last of each name, which is the
 * one the cascade has, wherever in the list it is read.
 */
function ownTokens(list) {
  const read = new Set(list.map(aloneIn).filter(Boolean));
  const raw = new Map();
  for (const { property, value } of list) {
    if (property !== 'custom' || !read.has(value?.name)) continue;
    if (unheld(value.value)) raw.set(value.name, value.value);
    else raw.delete(value.name);
  }
  return raw;
}

/** Whether a custom property's value is transform functions with a token inside one of them. */
function unheld(parts) {
  const terms = meaningful(parts ?? []);
  const inside = (term) =>
    term.type === 'var' ||
    (term.type === 'function' && meaningful(term.value.arguments).some(inside));
  return (
    terms.length > 0 &&
    terms.every((term) => term.type === 'function' && TRANSFORM_FUNCTIONS.test(term.value.name)) &&
    terms.some((term) => meaningful(term.value.arguments).some(inside))
  );
}

const TRANSFORM_FUNCTIONS = /^(translate|scale|rotate|skew)(X|Y|Z|3d)?$/i;

/** The pseudo-elements a browser draws a box for inside the element, first and last. */
const GENERATED = new Set(['before', 'after']);

/**
 * The bar a `<progress>` fills to its value, which each browser names its own way: the element
 * `@ng-native/web-compat` keeps in a progress bar for it.
 */
const VALUE_BARS = new Set(['-webkit-progress-value', '-moz-progress-bar']);
const VALUE_BAR = '::-webkit-progress-value';

/** The element a generated box's rules are for, or none for any other pseudo-element. */
function boxName(part) {
  if (GENERATED.has(part.kind)) return `::${part.kind}`;
  // Its name in any case, as Lightning CSS keeps a vendor's name as written.
  return part.kind === 'custom' && VALUE_BARS.has(part.name.toLowerCase()) ? VALUE_BAR : undefined;
}

/**
 * A rule with each `X::before` and `X::after` among its selectors as `X > ::before`: a rule for
 * an element of that name under X, which is what the engine keeps there for the box. Only for a
 * sheet compiled with `generated`; any other is refused its pseudo-elements where they are read.
 */
function withGeneratedBoxes(rule) {
  const selectors = rule.value.selectors.map((parts) => {
    const last = parts.at(-1);
    const name = last?.type === 'pseudo-element' ? boxName(last) : undefined;
    if (!name) return parts;
    const box = { type: 'type', name };
    return [...parts.slice(0, -1), { type: 'combinator', value: 'child' }, box];
  });
  return { ...rule, value: { ...rule.value, selectors } };
}

const isContent = (declaration) =>
  declaration.property === 'custom' && declaration.value?.name === 'content';

/**
 * What a `content` makes of a generated box: `none` for no box at all, or the string written,
 * which the engine draws as the box's text. Null for a value it cannot draw, which is no box and
 * is reported.
 *
 * ponytail: a `content` of anything but one string, an `attr()` or a counter, is no box. Read
 * each when a library is seen to need one.
 */
function contentOf(declaration) {
  const terms = meaningful(declaration.value.value);
  const [first] = terms;
  if (terms.length !== 1 || first.type !== 'token') return null;
  if (first.value.type === 'string') return first.value.value;
  const word = first.value.type === 'ident' ? first.value.value : '';
  return word === 'none' || word === 'normal' ? 'none' : null;
}

function lightSide(rule) {
  const declarations = schemeSide(rule.value.declarations, 'light');
  return { ...rule, value: { ...rule.value, declarations } };
}

/** A rule with only its declarations that have a `light-dark()` in them, on their dark side. */
function darkSide(rule) {
  const { declarations, importantDeclarations } = rule.value.declarations;
  const dark = (list) => schemeSide((list ?? []).filter(mentionsLightDark), 'dark');
  return {
    ...rule,
    value: {
      ...rule.value,
      declarations: {
        declarations: dark(declarations),
        importantDeclarations: dark(importantDeclarations),
      },
    },
  };
}

/**
 * Interaction state the engine tracks on each node: focus from the native focus and blur events
 * (and whether the host said it came from the keyboard), a press from the responder, and a
 * pointer from the pointer events of a view a `:hover` rule could match.
 */
const TRACKED_STATE = new Set(['focus', 'active', 'hover', 'focus-visible', 'focus-within']);

/** Form-control state the web keeps on the element and native keeps in a component's inputs. */
const CONTROL_STATE = new Set(['checked', 'indeterminate', 'default']);

/** Why a pseudo-class the matcher has no answer for is refused, said for the one it is. */
function refusedPseudoClass(part, name, context) {
  if (part.kind === 'nth-child' || part.kind === 'nth-last-child') {
    return new CssUnsupported(
      `${context}: ':${name}()' with 'of <selector>' is not supported: counting only the siblings ` +
        `that match a selector needs a second matching pass for every sibling. ':${name}()' ` +
        `without 'of' is supported.`,
    );
  }
  if (CONTROL_STATE.has(part.kind)) {
    return new CssUnsupported(
      `${context}: ':${name}' has no state on native to read: whether a control is checked is ` +
        `an input of its component, not a prop a selector can see. Bind an attribute from the ` +
        `same signal, such as [attr.data-checked], and select on that.`,
    );
  }
  return new CssUnsupported(
    `${context}: ':${name}' is not supported. Nothing on native answers it; bind a class or an ` +
      `attribute from the state it stands for, and select on that.`,
  );
}

/**
 * Rebuild selector parts from the raw token list lightningcss hands back for `:host-context()`,
 * which it does not recognise and so reports as a custom function.
 *
 * Only a single compound of type, class and id is recoverable this way, which is all
 * `:host-context()` is used for in practice.
 */
// Navigating lightningcss's untyped AST. Every `?.` and `??` counts as a branch, so the
// complexity score here measures defensiveness rather than logic: one line of
// `v?.a ?? v?.b ?? 'x'` scores 7 on its own.
// eslint-disable-next-line complexity
function tokensToCompoundParts(tokens, context) {
  const parts = [];
  let pending = null;

  for (const token of tokens ?? []) {
    const value = token?.value;
    if (value?.type === 'delim' && value.value === '.') {
      pending = 'class';
    } else if (value?.type === 'hash' || value?.type === 'id-hash') {
      parts.push({ type: 'id', name: value.value });
    } else if (value?.type === 'ident') {
      parts.push({ type: pending === 'class' ? 'class' : 'type', name: value.value });
      pending = null;
    } else if (value?.type === 'whitespace') {
      throw new CssUnsupported(
        `${context}: ':host-context()' takes one compound selector, not a combinator`,
      );
    } else {
      throw new CssUnsupported(`${context}: could not read the argument of ':host-context()'`);
    }
  }

  if (!parts.length) throw new CssUnsupported(`${context}: ':host-context()' needs an argument`);
  return parts;
}

/**
 * `:is(<compound> *)`: an ancestor test, read as a test of one compound rather than a selector.
 *
 * Tailwind's whole `group-*` family compiles to this shape - `group-data-[size=sm]:w-6` becomes
 * `:is(:where(.group)[data-size="sm"] *)`. "Some ancestor matches this compound" is what
 * `:host-context()` already means, and the matcher already walks the tree to answer it.
 *
 * @returns the ancestor compound, or null if this is not that shape.
 */
function ancestorArgument(argument) {
  return aboveArgument(argument, 'descendant');
}

/**
 * `:is(<compound> > *)`: a test of the parent, which is how Tailwind 4 writes its `*:` variant.
 * The same shape as the ancestor test, one step up and no further.
 *
 * @returns the parent compound, or null if this is not that shape.
 */
function parentArgument(argument) {
  return aboveArgument(argument, 'child');
}

/**
 * `<scope> <compound>`: the element itself, where it is somewhere under the scope. A class
 * written inside a scope and then named by a variant. The scope is kept on the parts as `under`.
 *
 * @returns the compound, or null if this is not that shape.
 */
function underArgument(argument) {
  const joins = argument.flatMap((piece, at) => (piece.type === 'combinator' ? [at] : []));
  if (joins.length !== 1 || argument[joins[0]].value !== 'descendant') return null;
  const tested = argument.slice(joins[0] + 1);
  if (!tested.length || tested.at(-1).type === 'universal') return null;
  return Object.assign(tested, { under: argument.slice(0, joins[0]) });
}

/**
 * `<compound> <combinator> *`, as the compound, or null. The compound may be under one other,
 * `<scope> <compound> > *`, which is the same test of a compound that has an ancestor of its
 * own: a `*:` variant written inside a scope. The scope is kept on the parts as `under`.
 */
function aboveArgument(argument, relation) {
  if (argument.length < 3) return null;
  const last = argument[argument.length - 1];
  const combinator = argument[argument.length - 2];
  if (last?.type !== 'universal') return null;
  if (combinator?.type !== 'combinator' || combinator.value !== relation) return null;
  const rest = argument.slice(0, -2);
  const joins = rest.flatMap((piece, at) => (piece.type === 'combinator' ? [at] : []));
  if (!joins.length) return rest;
  if (joins.length > 1 || rest[joins[0]].value !== 'descendant') return null;
  return Object.assign(rest.slice(joins[0] + 1), { under: rest.slice(0, joins[0]) });
}

/**
 * A selector as the selectors it is the union of, wherever `:is()` or `:where()` has an ancestor
 * test among other alternatives: `.x:where(.dark, .dark *)` is `.x:where(.dark)` or
 * `.x:where(.dark *)`.
 *
 * An ancestor test is a requirement of the whole compound, not one alternative of a list, so kept
 * in the list it was required alongside the others: an element that was dark and inside something
 * dark. That is Tailwind's own class-based dark mode, and it matched nothing, silently. Split, each
 * alternative is a rule of its own and any one of them matching is a match, which is what a list is.
 */
function alternatives(parts) {
  let variants = [[]];
  for (const part of parts) {
    const options = partAlternatives(part);
    variants = variants.flatMap((variant) => options.map((option) => [...variant, ...option]));
  }
  return variants;
}

/** One part of a selector as the parts it may be instead: itself, or one per alternative. */
function partAlternatives(part) {
  const functional = part.type === 'pseudo-class' && (part.kind === 'is' || part.kind === 'where');
  if (!functional || !part.selectors) return [[part]];
  // An argument can hold alternatives of its own, which are more alternatives of this one.
  const args = part.selectors.flatMap(alternatives);
  const above = (argument) => ancestorArgument(argument) || parentArgument(argument);
  if (args.length < 2 || !args.some(above)) return [[{ ...part, selectors: args }]];
  return args.map((argument) => [{ ...part, selectors: [argument] }]);
}

/** The two combinators that relate a node to its siblings rather than its ancestors. */
const SIBLING = new Set(['next-sibling', 'later-sibling']);

/**
 * `:is(<compound> ~ *)` in a compound, taken out of it: a sibling test, which is how Tailwind 4
 * writes every `peer-*` variant. `.x:is(:where(.peer):focus ~ *)` is an element with an earlier
 * sibling that matches, which is `:where(.peer):focus ~ .x` - and that the matcher already does.
 *
 * Moving the sibling out in front keeps the rest of the selector true: a sibling has the same
 * parent and ancestors as the element, so whatever came before the element comes before it.
 * Only one argument is read this way, which is the only form Tailwind writes; a list of them is
 * a selector the engine matches from the element, as any other argument with a combinator is.
 *
 * @returns the compound's own parts, and the sibling test if there was one.
 */
function siblingTest(parts) {
  const at = parts.findIndex(
    (part) =>
      part.type === 'pseudo-class' &&
      (part.kind === 'is' || part.kind === 'where') &&
      part.selectors?.length === 1 &&
      siblingArgument(part.selectors[0]),
  );
  if (at === -1) return { own: parts, sibling: null };
  const { kind, selectors } = parts[at];
  const argument = selectors[0];
  return {
    own: [...parts.slice(0, at), ...parts.slice(at + 1)],
    sibling: { kind, parts: argument.slice(0, -2), combinator: argument.at(-2).value },
  };
}

/** Whether an argument is `<compound> ~ *` or `<compound> + *`. */
function siblingArgument(argument) {
  if (argument.length < 3 || argument.at(-1)?.type !== 'universal') return false;
  const combinator = argument.at(-2);
  if (combinator?.type !== 'combinator' || !SIBLING.has(combinator.value)) return false;
  return !argument.slice(0, -2).some((piece) => piece.type === 'combinator');
}

/**
 * The arguments of `:is()`, `:where()` or `:not()`: compounds, the ancestor, parent and scoped
 * forms each read as a test of one compound, and any other selector as the engine's own, which
 * it matches from the node leftwards as it does a rule: `complex`.
 */
function functionalPseudo(part, context) {
  if (part.kind !== 'is' && part.kind !== 'where' && part.kind !== 'not') return null;

  const found = {
    compounds: [],
    ancestors: [],
    parents: [],
    complex: /** @type {object[]} */ ([]),
  };
  let top = { ids: 0, classes: 0, types: 0 };

  // `:not()` of a list matches none of it, so an argument that is a list with an ancestor test in
  // it is each of its alternatives, as it is at the top of a selector: see `alternatives`.
  const args = part.kind === 'not' ? part.selectors.flatMap(alternatives) : part.selectors;
  for (const argument of args) {
    const { list, parts } = functionalArgument(part, argument);
    let whole;
    if (list === 'complex') {
      whole = complexArgument(parts, context);
      found.complex.push(whole.selector);
    } else {
      const built = compound(parts, context);
      const scope = parts.under && compound(parts.under, context);
      found[list].push(under(built.compound, scope?.compound));
      whole = scope ? sum(built, scope) : built;
    }
    // The single most specific argument wins, taken whole. Not the maximum of each component
    // independently: `:is(.a, #b)` is as specific as `#b`, not as `#b.a`.
    if (weight(whole) > weight(top)) top = whole;
  }
  if (found.complex.length) aboveAsComplex(found);

  return { ...found, ids: top.ids, classes: top.classes, types: top.types };
}

/**
 * An ancestor or parent test beside a selector in one list, as the selector it is, `.p *` or
 * `.p > *`: either may match, where a test kept apart would be one the node must pass as well.
 */
function aboveAsComplex(found) {
  for (const [list, combinator] of [
    ['ancestors', 'descendant'],
    ['parents', 'child'],
  ]) {
    for (const above of found[list]) {
      found.complex.push({ compounds: [above, { classes: [] }], combinators: [combinator] });
    }
    found[list] = [];
  }
}

/**
 * A selector of compounds and combinators inside a pseudo-class, as the engine has one, and what
 * its compounds weigh together.
 */
function complexArgument(argument, context) {
  const compounds = [];
  const combinators = [];
  let total = { ids: 0, classes: 0, types: 0 };
  let current = [];
  const flush = () => {
    const built = compound(current, context);
    compounds.push(built.compound);
    total = sum(total, built);
    current = [];
  };
  for (const piece of argument) {
    if (piece.type !== 'combinator') {
      current.push(piece);
      continue;
    }
    flush();
    combinators.push(combinatorOf(piece, context));
  }
  flush();
  return { selector: { compounds, combinators }, ...total };
}

/** A combinator the engine matches, or a refusal of one it has no meaning for. */
function combinatorOf(piece, context) {
  if (COMBINATORS.has(piece.value)) return piece.value;
  throw new CssUnsupported(
    `${context}: the '${piece.value}' combinator has no meaning here. Descendant, child and ` +
      `the two sibling combinators are the ones a node's position can answer.`,
  );
}

const weight = (built) => pack(built.ids, built.classes, built.types);

/** The specificity parts of two compounds together. */
const sum = (a, b) => ({
  ids: a.ids + b.ids,
  classes: a.classes + b.classes,
  types: a.types + b.types,
});

/** A compound that is itself under another, where its argument said so: see `aboveArgument`. */
function under(tested, scope) {
  if (!scope) return tested;
  return { ...tested, ancestors: [...(tested.ancestors ?? []), scope] };
}

/**
 * One argument of `:is()`, `:where()` or `:not()`: the compound it tests, and which of the node,
 * its parent or an ancestor it tests it against, or `complex` for any other selector.
 */
function functionalArgument(part, argument) {
  const above = part.kind !== 'not';
  const ancestor = above && ancestorArgument(argument);
  if (ancestor) return { list: 'ancestors', parts: ancestor };
  const parent = above && parentArgument(argument);
  if (parent) return { list: 'parents', parts: parent };
  const scoped = above && underArgument(argument);
  if (scoped) return { list: 'compounds', parts: scoped };
  if (argument.some((piece) => piece.type === 'combinator')) {
    return { list: 'complex', parts: argument };
  }
  return { list: 'compounds', parts: argument };
}

/** Which elements a `:has()` argument is looked for among, by its leading combinator. */
const RELATION = { null: false, descendant: false, child: true };

/**
 * The arguments of `:has()`: compounds all for a descendant, or all for a child after `>`, as a
 * list of compounds, and otherwise each a selector from the node, `:has(+ .a)` or `:has(.a > .b)`,
 * as `relative`: its first combinator joins the node to its first compound.
 */
function hasTest(part, context) {
  const parsed = part.selectors.map((argument) => hasArgument(argument, context));
  // As specific as its most specific argument, taken whole, as `:is()` is.
  const top = parsed.reduce((a, b) => (weigh(b) > weigh(a) ? b : a));
  const single = parsed.every((one) => one.selector.compounds.length === 1);
  const leading = new Set(parsed.map((one) => one.leading));
  let has;
  if (single && leading.size === 1 && RELATION[parsed[0].leading] !== undefined) {
    // Each argument's compound, or the compounds an `:is()` in it is split into: see `hasArgument`.
    const any = parsed.flatMap((one) => one.any ?? [one.selector.compounds[0]]);
    has = RELATION[parsed[0].leading] ? { child: true, any } : { any };
  } else {
    // An argument `hasArgument` split is one compound, so each alternative is a selector of its own.
    const relative = parsed.flatMap(({ leading, selector, any }) =>
      (any ?? [null]).map((alternative) => ({
        compounds: alternative ? [alternative] : selector.compounds,
        combinators: [leading ?? 'descendant', ...selector.combinators],
      })),
    );
    has = { any: [], relative };
  }
  return { has, ids: top.ids, classes: top.classes, types: top.types };
}

const weigh = (built) => pack(built.ids, built.classes, built.types);

/**
 * One argument of `:has()`: the combinator it starts with, if any, and the selector after it.
 *
 * An ancestor test among the alternatives of an `:is()` in an argument of one compound is split
 * out as it is at the top of a selector (see `alternatives`), each alternative a compound of its
 * own in `any`: `:has(.x:is(.p *, .y))` is `:has(.x:is(.p *), .x.y)`. Kept in one compound it
 * asked for both. The argument stays as specific as written, which is what `:is()` makes each
 * alternative.
 */
function hasArgument(argument, context) {
  // `:has(> x)` is parsed as `:scope > x`, the node itself standing at the front.
  const scoped = argument[0]?.type === 'pseudo-class' && argument[0].kind === 'scope';
  const joined = scoped && argument[1]?.type === 'combinator' ? argument[1] : null;
  const leading = joined ? combinatorOf(joined, context) : null;
  const rest = joined ? argument.slice(2) : argument;
  const built = complexArgument(rest, context);
  if (built.selector.compounds.some(asksBeneath)) {
    throw new CssUnsupported(
      `${context}: ':has()' inside another ':has()' is not a valid selector, and a browser ` +
        `drops the rule.`,
    );
  }
  const split = built.selector.compounds.length === 1 ? alternatives(rest) : [rest];
  const any = split.length > 1 ? split.map((one) => compound(one, context).compound) : undefined;
  return { ...built, leading, any };
}

/** Whether a compound, or any compound nested in it, uses `:has()`. */
function asksBeneath(compound) {
  if (compound.has !== undefined) return true;
  return nestedCompounds(compound).some(asksBeneath);
}

/** The selectors of more than a compound in a compound's `:is()` and `:not()`. */
const nestedSelectors = (compound) => [
  ...(compound.isComplex ?? []).flat(),
  ...(compound.notComplex ?? []),
];

/** The compounds nested in one, a `:has()`'s apart. */
const nestedCompounds = (compound) => [
  ...(compound.not ?? []),
  ...(compound.is ?? []).flat(),
  ...(compound.ancestors ?? []),
  ...(compound.parents ?? []),
  ...(compound.hostContext ?? []),
  ...nestedSelectors(compound).flatMap((selector) => selector.compounds),
];

const isPlaceholder = (part) => part?.type === 'pseudo-element' && part.kind === 'placeholder';

/** What a placeholder rule's two properties are on the field, a token in either included. */
const PLACEHOLDER_PROPS = { color: 'placeholderTextColor', opacity: 'placeholderOpacity' };

const takesPlaceholder = (from) => 'color' in from || 'opacity' in from;

/**
 * What a placeholder rule sets on the field: its colour, and an opacity the engine fades that
 * colour by, which is how a stylesheet hides a placeholder and shows it again.
 */
const placeholderOf = (from) => ({
  ...('color' in from ? { placeholderTextColor: from.color } : {}),
  ...('opacity' in from ? { placeholderOpacity: from.opacity } : {}),
});

const subject = (compiled, placeholder) => (placeholder ? onTextInput(compiled) : compiled);

/** The elements with a placeholder: the text input, and HTML's two names for one. */
const TEXT_FIELDS = ['text-input', 'input', 'textarea'];

/**
 * A `::placeholder` rule, as a rule on the field itself. One that names a field keeps the name;
 * one that names none, `.f::placeholder`, is any of them, and one that names anything else is
 * no field's.
 */
function onTextInput(compiled) {
  const subject = compiled?.compounds.at(-1);
  if (!subject || (subject.type && !TEXT_FIELDS.includes(subject.type))) return null;
  if (subject.type) return compiled;
  const fields = TEXT_FIELDS.map((type) => ({ type, classes: [] }));
  return {
    ...compiled,
    compounds: [
      ...compiled.compounds.slice(0, -1),
      { ...subject, is: [...(subject.is ?? []), fields] },
    ],
  };
}

const isDeep = (part) => part.type === 'pseudo-element' && part.name === 'ng-deep';

/**
 * A selector with `::ng-deep` taken out of it, and whether it had one. All that is written
 * before it, a host or elements of the component, is marked as the component's own: the rule is for
 * what is under that, in the views of the components it holds as well, which is what it is for
 * in a browser. With nothing before it the rule would be one for the whole app, and is refused.
 */
function pierced(parts, context) {
  const at = parts.findIndex(isDeep);
  if (at === -1) return { parts, deep: false };
  const before = parts.slice(0, at);
  // `:host ::ng-deep .x` is the host, a space, the mark by itself, a space, and `.x`: the mark
  // goes with one of the two spaces. `:host::ng-deep .x` has it on the host.
  const alone = before.at(-1)?.type === 'combinator';
  const anchor = before.findLast((part) => part.type !== 'combinator');
  if (!anchor) {
    throw new CssUnsupported(
      `${context}: '::ng-deep' with nothing before it is a rule for the whole app, written in ` +
        `a component: say what it is under, ':host ::ng-deep .inner', or write it in the global ` +
        `sheet.`,
    );
  }
  const after = parts.slice(at + 1);
  const rest = alone && after[0]?.type === 'combinator' ? after.slice(1) : after;
  // No more than a mark on a copy: the parts are lightningcss's own.
  const kept = before.map((part) =>
    part.type === 'combinator' ? part : { ...part, ownAnchor: true },
  );
  return {
    parts: [...(rest.length ? kept : kept.slice(0, alone ? -1 : undefined)), ...rest],
    deep: true,
  };
}

function selector(written, context) {
  const { parts, deep } = pierced(written, context);
  const compounds = [];
  const combinators = [];
  let current = [];
  let ids = 0;
  let classes = 0;
  let types = 0;

  const add = (built, counts = true) => {
    compounds.push(built.compound);
    if (!counts) return;
    ids += built.ids;
    classes += built.classes;
    types += built.types;
  };

  const flush = () => {
    // After a sibling combinator the two siblings could be in either order, which one selector
    // cannot say: the test stays in the compound, for the engine to match from the node.
    const { own, sibling } = SIBLING.has(combinators.at(-1))
      ? { own: current, sibling: null }
      : siblingTest(current);
    if (sibling) {
      // `:is()` counts its argument, which is the sibling's compound; `:where()` counts nothing.
      add(compound(sibling.parts, context), sibling.kind === 'is');
      combinators.push(sibling.combinator);
    }
    add(compound(own, context));
    current = [];
  };

  for (const part of parts) {
    if (part.type === 'combinator') {
      const combinator = combinatorOf(part, context);
      flush();
      combinators.push(combinator);
    } else {
      current.push(part);
    }
  }
  flush();

  return {
    compounds,
    combinators,
    specificity: pack(ids, classes, types),
    ...(deep ? { deep: true } : {}),
  };
}

/**
 * @returns {{rules: Array<{compounds: object[], combinators: string[], specificity: number,
 *   order: number, declarations: object, important?: object}>}}
 */
/**
 * Serialise the raw token list lightningcss hands back for a property it does not know, so a
 * value like `isolate` can still be read as a keyword. Only single-word values are worth
 * recovering; anything longer is a shorthand we would be guessing at.
 */
function tokenKeyword(tokens) {
  if (!Array.isArray(tokens) || tokens.length !== 1) return null;
  const token = tokens[0];
  // A plain token only: a length or an angle holds its number here too, and read as one it lost
  // its unit, so `line-clamp: 13px` was thirteen lines.
  if (token?.type !== 'token') return null;
  const value = token?.value?.value ?? token?.value;
  return typeof value === 'string' || typeof value === 'number' ? value : null;
}

/**
 * Several words, as a list, for a property lightningcss does not know that takes a list of them:
 * `font-variant-numeric: oldstyle-nums proportional-nums`. Null for anything that is not words.
 */
function tokenWords(tokens) {
  const words = (tokens ?? []).filter((token) => token?.value?.type !== 'white-space');
  if (words.length < 2 || words.some((token) => token?.value?.type !== 'ident')) return null;
  return words.map((token) => token.value.value);
}

/**
 * A colour CSS has no property for, `tint-color` or `shadow-color`. lightningcss hands it over as
 * the same raw terms it leaves a `color` with a var() in as, so a colour written out settles here
 * and anything else is read as that `color` is: a platform or system colour, a relative colour or
 * a mix of a token, a light-dark() side, and a var().
 */
function addCustomColor(name, parts, out, deferred, context) {
  const value = tokenValue(parts, context);
  if (value?.color !== undefined) {
    out[camel(name)] = value.color;
    return;
  }
  const word = onlyWord(meaningful(parts));
  // The element's text colour, as it is in a `background-color`, which only the device knows.
  if (word?.toLowerCase() === 'currentcolor') {
    deferred.push({ props: propsFor(name), within: CURRENT_COLOUR });
    return;
  }
  const raw = { propertyId: { property: name }, value: parts };
  addUnparsed({ property: 'unparsed', value: raw }, out, deferred, context);
}

/** The clamps, which lightningcss does not parse and which take a number of lines. */
const LINE_CLAMP = new Set(['line-clamp', '-webkit-line-clamp']);

/** Lengths CSS gives no percentage to, which lightningcss does not know and so cannot refuse. */
const NO_PERCENT = new Set(['outline-offset']);

/**
 * A length lightningcss does not know: an older spelling, `grid-column-gap` for `column-gap`, or
 * a property it has no parser for, `outline-offset`. It arrives as raw tokens, and is read as a
 * token is, so a unit is not lost on the way: read as a word, 1.25rem was 1.25.
 */
function addAliased(name, parts, out, deferred, context) {
  const value = tokenValue(parts, context);
  if (value?.alias) {
    deferred.push(deferVar({ propertyId: { property: name }, value: parts }, context));
    return;
  }
  const declared = { propertyId: { property: name }, value: parts };
  // A function of a token or an `env()`, `calc(var(--x) * -1)` as Tailwind negates one: worked
  // out on device, as a longhand lightningcss parses is with one.
  if (mentionsVar(withEnvAsVar(declared, context).value)) {
    addUnparsed({ property: 'unparsed', value: declared }, out, deferred, context);
    return;
  }
  const settled = value?.length ?? calcLength(parts, context);
  if (NO_PERCENT.has(name) && mentionsPercent(parts)) {
    throw new CssUnsupported(`${context}: '${name}' takes a length, not a percentage`);
  }
  if (settled === undefined) throw unsupported(name, context);
  for (const prop of propsFor(name)) out[prop] = settled;
}

/** Whether unparsed terms hold a percentage, inside a function or not. */
function mentionsPercent(parts) {
  return (parts ?? []).some(
    (part) => part?.value?.type === 'percentage' || mentionsPercent(part?.value?.arguments),
  );
}

/**
 * A value made of other tokens, in the form the device works out where it is defined: an hsl(),
 * a colour of channels, a mix or arithmetic. Null for anything else.
 */
function derivedToken(parts, context) {
  return (
    deferHslToken(parts) ??
    deferChannelsToken(parts, context) ??
    deferMixToken(parts, context) ??
    deferCalcToken(parts, context)
  );
}

/** A `--x` definition's value, in every form it can be read as. */
function customToken(name, parts, context) {
  const value =
    mixedToken(parts) ?? derivedToken(parts, context) ?? tokenValue(parts, `${context} (${name})`);
  // Tailwind's own slots never hold an animation, and `--tw-inset-shadow: inset 200ms` parses as
  // one named inset: kept, a shadow that is not one would go unreported.
  if (value?.animation && name.startsWith('--tw-')) delete value.animation;
  const layers = backgroundForm(parts);
  if ((value === null || Object.keys(value).length === 0) && !layers.background) {
    throw new CssUnsupported(`${context}: '${name}' has a value native cannot express in any form`);
  }
  const several = lengthsOf(parts, context);
  return { ...value, ...several, ...layers };
}

/**
 * A value of two to four lengths, each as a single length is read: `0.5rem 0.75rem`, which a
 * design token holds for a `padding` or a `border-width` to take a value a side from. As
 * `lengths` where each is a length the device has without working it out, and as
 * `deferredLengths` where a part is a `var()`, which is followed where the token is defined:
 * `0 var(--modal-padding) var(--modal-padding)`. Nothing where a part is anything else.
 */
function lengthsOf(parts, context) {
  const each = (parts ?? []).filter((part) => part?.value?.type !== 'white-space');
  if (each.length < 2 || each.length > 4 || each.length * 2 - 1 !== parts.length) return null;
  const isLength = (value) => typeof value === 'number' || typeof value === 'string';
  const read = each.map((part) => {
    try {
      const token = tokenValue([part], context);
      return token?.alias ? token : token?.length;
    } catch {
      return undefined;
    }
  });
  if (!read.every((value) => isLength(value) || value?.alias)) return null;
  return read.every(isLength) ? { lengths: read } : { deferredLengths: read };
}

/** A `--x` definition, or a property lightningcss does not know but React Native supports. */
function addCustom(declaration, out, tokens, deferred, context) {
  const name = String(declaration.value?.name ?? '(unknown)');
  const parts = declaration.value?.value;

  if (name.startsWith('--')) {
    tokens[name] = customToken(name, parts, context);
    return;
  }

  if (kindOf(name) === 'color') {
    addCustomColor(name, parts, out, deferred, context);
    return;
  }

  if (ALIASES[name] || kindOf(name) === 'length') {
    addAliased(name, parts, out, deferred, context);
    return;
  }

  // `font-variant-numeric: var(--tw-ordinal,) ...`: a list of slots, which lightningcss hands over
  // as a property it does not know.
  if (SLOTTED[name] && parts?.some((part) => part.type === 'var')) {
    deferred.push(deferVar({ propertyId: { property: name }, value: parts }, context));
    return;
  }

  if (deferredWord(name, parts, deferred, context)) return;

  refuseSlottedTouchAction(name, parts, context);
  addCustomWord(name, parts, out, context);
}

/**
 * A word from a token, `-webkit-font-smoothing: var(--x)`, which the device reads where it is
 * used, or the parent's value, `inherit`, which it has there. False for any other value.
 */
function deferredWord(name, parts, deferred, context) {
  if (kindOf(name) === 'keyword' && parts?.some((part) => part.type === 'var')) {
    deferred.push(deferVar({ propertyId: { property: name }, value: parts }, context));
    return true;
  }
  return inherited(name, onlyWord(meaningful(parts))?.toLowerCase(), deferred);
}

/**
 * `padding-horizontal: 12px` as the declaration of the CSS property it is the one-value form of,
 * `padding-inline: 12px`, so it takes every value that does and lands on the same edges. A value
 * with a `var()` or an `env()` in it is what lightningcss makes of that property with one, and
 * any other is read again as written. Any other declaration is returned as it is.
 */
function axisAsCss(declaration, context) {
  const name = declaration.property === 'custom' ? declaration.value?.name : undefined;
  if (!Object.hasOwn(AXIS_SHORTHANDS, name ?? '')) return declaration;
  const property = AXIS_SHORTHANDS[name];
  const parts = declaration.value.value ?? [];
  if (meaningful(parts).length !== 1) {
    throw new CssUnsupported(
      `${context}: '${name}' takes one value, as React Native's own does. Write '${property}' ` +
        `for a different value on each side.`,
    );
  }
  const value = { propertyId: { property }, value: parts };
  if (mentionsVar(withEnvAsVar(value, context).value)) return { property: 'unparsed', value };
  return reparsed(property, cssText(parts, context), context);
}

/**
 * `touch-pan-x`: Tailwind makes the value of three tokens, each set by a class of its own.
 *
 * ponytail: refused, and said. `touch-none` and a `touch-action` written out are read; give the
 * three slots a form as `font-variant-numeric` has if an app composes them.
 */
function refuseSlottedTouchAction(name, parts, context) {
  if (name !== 'touch-action' || !parts?.some((part) => part.type === 'var')) return;
  throw new CssUnsupported(
    `${context}: 'touch-action' made of tokens is not read. Write the value: touch-action: pan-y, ` +
      `or Tailwind's touch-none.`,
  );
}

/**
 * A property lightningcss does not know that takes a word or a number: `line-clamp: 3`, or
 * `font-variant-numeric: oldstyle-nums proportional-nums`.
 */
function addCustomWord(name, parts, out, context) {
  const word = tokenKeyword(parts) ?? tokenWords(parts);
  // A clamp given a length or an angle: the value is wrong, not the property, and the fallback
  // below would call `-webkit-line-clamp` a vendor property native does not read, which it does.
  const kind = parts?.length === 1 ? parts[0]?.type : undefined;
  if (word === null && LINE_CLAMP.has(name) && ['length', 'angle', 'time'].includes(kind)) {
    throw new CssUnsupported(`${context}: '${name}' takes no ${kind} here`);
  }
  if (word === null) throw unsupported(name, context);
  translate(name, word, out, context);
}

/**
 * The shorthands whose colour part is a prop of its own, which takes `platform-color()` as `color`
 * does. A `box-shadow`'s colour is not one, and refuses it.
 */
const NAMED_COLOUR_SHORTHAND =
  /^(text-shadow|border(-(top|right|bottom|left|inline|block)(-(start|end))?)?|outline|text-decoration)$/;

/** Whether a raw value is one of those shorthands with `platform-color()` written in it. */
const writtenPlatformColour = (value) =>
  NAMED_COLOUR_SHORTHAND.test(value?.propertyId?.property ?? '') &&
  (value.value ?? []).some(
    (part) => part?.type === 'function' && part.value?.name === PLATFORM_COLOR,
  );

/** The styles a text decoration's line is drawn in. */
const DECORATION_STYLES = new Set(['solid', 'double', 'dotted', 'dashed', 'wavy']);

/** One term of a written-out `text-decoration`, into the lines, style and colour it sets. */
function decorationTerm(part, found, context) {
  const word = part.type === 'token' && part.value?.type === 'ident' && part.value.value;
  if (part.type === 'function' && part.value?.name === PLATFORM_COLOR) {
    found.color = platformColor(part, context);
  } else if (DECORATION_STYLES.has(word)) found.style = word;
  else if (word === 'none') return;
  else if (word) found.line.push(word);
  else throw new CssUnsupported(`${context}: could not read 'text-decoration'`);
}

/**
 * `text-decoration: underline platform-color(link)`, which lightningcss cannot parse, read from its
 * terms as the shorthand is: lines, a style, solid unless one is written, and the colour, a prop
 * of its own, which takes the names as `color` does. False for any other property.
 */
function writtenTextDecoration(value, out, context) {
  if (value.propertyId.property !== 'text-decoration') return false;
  const found = { line: [], style: 'solid', color: undefined };
  for (const part of meaningful(value.value)) decorationTerm(part, found, context);
  translate('text-decoration', { line: found.line, style: found.style }, out, context);
  out.textDecorationColor = found.color;
  return true;
}

/**
 * Whether a raw value has nothing in it for the device to settle. One side of a light-dark() may
 * have no var() left in it, but it is still raw terms, which the path for tokens reads, literal
 * colours and all.
 */
const settledAsWritten = (declaration) =>
  !mentionsVar(declaration.value?.value) && !declaration.schemeSide;

/** Whether a raw value has a `var()` anywhere in it, however deeply inside a function. */
function mentionsVar(parts) {
  return (parts ?? []).some((part) => part?.type === 'var' || mentionsVar(part?.value?.arguments));
}

/** The value's one word, if it is a single identifier. */
function onlyWord(parts) {
  const [only, ...rest] = parts;
  if (rest.length || only?.type !== 'token' || only.value?.type !== 'ident') return null;
  return only.value.value;
}

/** The CSS-wide keywords, which every property takes and which lightningcss leaves unparsed. */
const CSS_WIDE = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);

const CORNERS = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].map(
  (corner) => `border${corner}Radius`,
);
const FONT = ['fontFamily', 'fontSize', 'fontStyle', 'fontWeight', 'lineHeight'];

/** Take an `inherit` the device can settle as a deferred declaration; false for any other word. */
function inherited(property, word, deferred) {
  // `color: inherit` is the parent's colour, which is what currentColor is on `color` itself, so
  // it is the same marker the device fills in. `unset` is `inherit` on a property CSS inherits.
  if (property === 'color' && (word === 'inherit' || word === 'unset')) {
    deferred.push({ props: ['color'], within: CURRENT_COLOUR });
    return true;
  }
  const inherits = word === 'inherit' || (word === 'unset' && INHERITED_IN_CSS.has(property));
  if (!inherits || !INHERITS[property]) return false;
  deferred.push({ props: INHERITS[property], inherit: true });
  return true;
}

/**
 * Of `INHERITS`, the properties CSS inherits, whose `unset` is `inherit`.
 *
 * ponytail: `-webkit-font-smoothing` alone, as yet. The font properties are inherited too, and
 * their `unset` is refused as a CSS-wide keyword.
 */
const INHERITED_IN_CSS = new Set(['-webkit-font-smoothing']);

/**
 * The properties `inherit` is taken for, and the props it is the parent's values of: the ones
 * with a value a child can simply have. Any other, a `display` or a `transition`, is refused as
 * every CSS-wide keyword is.
 */
const INHERITS = {
  'border-radius': CORNERS,
  ...borderInherits(),
  // The colour, which is the part of a background a view has a value of to hand on.
  background: ['backgroundColor'],
  font: FONT,
  ...Object.fromEntries(
    [
      ...['top-left', 'top-right', 'bottom-right', 'bottom-left'].map((c) => `border-${c}-radius`),
      ...['width', 'height', 'min-width', 'min-height', 'max-width', 'max-height'],
      ...['font-family', 'font-size', 'font-style', 'font-weight', 'line-height'],
      ...['letter-spacing', 'text-align', 'text-transform', 'background-color', 'opacity'],
    ].map((property) => [property, [camel(property)]]),
  ),
  '-webkit-font-smoothing': ['fontSmoothing'],
};

/**
 * The border properties `inherit` is taken for, each with the props it is the parent's values of:
 * a side's width and colour, and the one style native has for every side. `border: inherit` is
 * all of them, as Chrome inherits all twelve longhands. A side's style has no prop of its own, so
 * `border-top-style: inherit` is refused as a side's style is, and so is `border-top: inherit`,
 * which would take the side's width and colour and leave its style.
 */
function borderInherits() {
  // The physical sides: a logical one is an alias of one of them, resolved by the direction.
  const physical = ['Top', 'Right', 'Bottom', 'Left'];
  const widths = ['borderWidth', ...physical.map((side) => `border${side}Width`)];
  const colours = ['borderColor', ...physical.map((side) => `border${side}Color`)];
  // ponytail: `border-inline-start: inherit` stays refused. Its parent may set the physical side,
  // which has to be found through the direction; add it when a library needs it.
  const sides = { top: 'Top', right: 'Right', bottom: 'Bottom', left: 'Left' };
  // A side's own style, which `border: none` sets and would otherwise keep each side drawn as none.
  const styles = ['borderStyle', ...physical.map((side) => `border${side}Style`)];
  const table = {
    border: [...widths, ...colours, ...styles],
    'border-width': widths,
    'border-color': colours,
    'border-style': styles,
  };
  for (const [side, prop] of Object.entries(sides)) {
    table[`border-${side}-width`] = [`border${prop}Width`];
    table[`border-${side}-color`] = [`border${prop}Color`];
  }
  return table;
}

/** `box-shadow: none` or `text-shadow: none` written to `out`, and whether `property` was one. */
function noShadow(property, out) {
  if (property === 'box-shadow') out.boxShadow = [];
  else if (property === 'text-shadow') noTextShadow(out);
  else return false;
  return true;
}

/**
 * A value lightningcss could not parse that has no `var()` in it either.
 *
 * These arrive exactly as a `var()` does: `color: inherit` and `flex-basis: content` included.
 * They get their own message, and the ones native can say are said: `box-shadow: none` and
 * `text-shadow: none`, which lightningcss leaves unparsed for reasons of its own, and
 * `color: inherit`.
 */
function unparsedValue(value, out, deferred, context) {
  const property = value?.propertyId?.property ?? 'a property';
  const parts = meaningful(value?.value);
  const word = onlyWord(parts);
  if (word === 'none' && noShadow(property, out)) return;
  if (inherited(property, word, deferred)) return;
  if (CSS_WIDE.has(word)) {
    throw new CssUnsupported(
      `${context}: '${property}: ${word}' is a CSS-wide keyword, which this cascade does not ` +
        `implement. Write the value it stands for.`,
    );
  }
  const order = property === 'z-index' ? integerOfMath(parts, context) : undefined;
  if (order !== undefined) return void (out.zIndex = order);
  // A bare number `markUnitless` tagged, which lightningcss hands over as an unknown dimension.
  const bare = parts.find((part) => /^__(?:unitless|negative)$/.test(part.value?.unit));
  if (bare) length({ type: 'dimension', value: bare.value }, context);
  const text = parts.map((part) => part.value?.value ?? part.value?.name ?? part.type).join(' ');
  throw new CssUnsupported(`${context}: '${property}: ${text}' is not a value native can take`);
}

/** The environment values a device supplies, which the host publishes as tokens of these names. */
const ENVIRONMENT = new Set([
  'safe-area-inset-top',
  'safe-area-inset-right',
  'safe-area-inset-bottom',
  'safe-area-inset-left',
]);

/**
 * An unparsed value with every `env()` in it read as the `var()` of the token the host publishes,
 * so `env(safe-area-inset-top, 20px)` is `var(--safe-area-inset-top, 20px)`. A stylesheet shared
 * with the web writes the first, and it was refused as an '[object Object]' value.
 */
function withEnvAsVar(value, context) {
  const rewrite = (parts) =>
    Array.isArray(parts)
      ? parts.map((part) => {
          if (part?.type === 'env') {
            const name = part.value?.name?.value;
            if (!ENVIRONMENT.has(name)) {
              throw new CssUnsupported(
                `${context}: env(${name}) is not something a device supplies. The safe-area ` +
                  `insets are, as env(safe-area-inset-top) and the other three sides.`,
              );
            }
            const fallback = part.value.fallback ? rewrite(part.value.fallback) : null;
            return { type: 'var', value: { name: { ident: `--${name}`, from: null }, fallback } };
          }
          const args = part?.value?.arguments;
          return Array.isArray(args)
            ? { ...part, value: { ...part.value, arguments: rewrite(args) } }
            : part;
        })
      : parts;
  return value?.value ? { ...value, value: rewrite(value.value) } : value;
}

/** A declaration lightningcss left as raw terms: a var() in it, or a side of a light-dark(). */
function addUnparsed(declaration, out, deferred, context) {
  declaration = { ...declaration, value: withEnvAsVar(declaration.value, context) };
  // A platform colour is not deferred: it is a static value that only needs the platform, which
  // the device knows and the build does not. It belongs in the declarations like any colour.
  const platform = asPlatformColor(declaration.value, context);
  if (platform) {
    // `background` is all of a background, so what it leaves out is back at its initial value: no
    // image, and the initial place, as `background: red` writes them.
    if (declaration.value.propertyId?.property === 'background') {
      Object.assign(out, backgroundWritten('transparent'));
    }
    for (const prop of platform.props) out[prop] = platform.value;
    return;
  }
  // `text-shadow: 0 1px 2px platform-color(link)` or `border: 1px solid platform-color(link)`,
  // which lightningcss cannot parse: the colour is a prop of its own, which takes the names as
  // `color` does.
  if (settledAsWritten(declaration)) {
    if (!writtenPlatformColour(declaration.value)) {
      unparsedValue(declaration.value, out, deferred, context);
      return;
    }
    if (writtenTextDecoration(declaration.value, out, context)) return;
  }
  if (!layersOverToken(declaration.value, out, deferred, context)) {
    addWithTokens(declaration.value, out, deferred, context);
  }
}

/** A raw value with a token in it, taken apart where its shape allows and deferred whole where not. */
function addWithTokens(value, out, deferred, context) {
  const property = value?.propertyId?.property;
  if (animationTimeWithTokens(property, value.value ?? [], out, context)) return;
  // Before a shorthand is taken apart, which gives every part of it the one fallback.
  const sided = sidedFallback(value, context);
  if (sided) {
    deferred.push(...sided);
    return;
  }
  const expanded = expandShorthand(value, context, linear);
  if (expanded) {
    Object.assign(out, expanded.declarations);
    deferred.push(...expanded.deferred);
    return;
  }
  deferred.push(deferVar(value, context));
}

const SIDES = ['Top', 'Right', 'Bottom', 'Left'];

/**
 * `margin: var(--m, 0 24px)`: a token for all four sides, and a fallback with a value per side.
 * One declaration per side, each with its own part of the fallback, where a single one has room
 * for one value and would have none. Null for anything else, which is left as it was.
 *
 * ponytail: the token itself is still one length. One set to two values is not read; give a
 * token a form per side if a library sets such a token and does not just leave the fallback.
 */
function sidedFallback(value, context) {
  const box = value?.propertyId?.property;
  if (box === 'border-radius') return corneredFallback(value, context);
  if (box !== 'margin' && box !== 'padding') return null;
  const lone = loneVar(value);
  const lengths = lone && sideLengths(lone.value.fallback, context);
  if (!lengths) return null;
  const [top, right, bottom = top, left = right] = lengths;
  const reference = lone.value.name.ident;
  const invalid = box === 'padding' ? lengths.find(writtenBelowZero) : undefined;
  return [top, right, bottom, left].map((part, side) => ({
    props: [`${box}${SIDES[side]}`],
    kind: 'length',
    reference,
    ...(invalid ?? part),
  }));
}

/** The `var()` a declaration's whole value is, or nothing. */
function loneVar(value) {
  const [only, ...others] = meaningful(value?.value ?? []);
  return others.length || only?.type !== 'var' ? undefined : only;
}

/**
 * `border-radius: var(--r, 50% 50% 50% 0)`: a token for every corner, and a fallback with a
 * radius per corner, as `sidedFallback` reads a margin's. Null for anything else: one radius,
 * or the two radii of an ellipse after a slash.
 */
function corneredFallback(value, context) {
  const lone = loneVar(value);
  const radii = lone && sideLengths(lone.value.fallback, context);
  if (!radii) return null;
  const [topLeft, topRight, bottomRight = topLeft, bottomLeft = topRight] = radii;
  const reference = lone.value.name.ident;
  const invalid = radii.find(writtenBelowZero);
  return [topLeft, topRight, bottomRight, bottomLeft].map((part, corner) => ({
    props: [CORNERS[corner]],
    kind: 'length',
    reference,
    ...(invalid ?? part),
  }));
}

/**
 * A side's fallback written below zero, in points, a percentage or a unit the device settles, and
 * not the result of a math function, which is clamped instead. A box that takes nothing below zero
 * finds the whole value invalid for one such side, as CSS does: so every side is given it, and the
 * device unsets each, where keeping the others would draw half of it.
 */
function writtenBelowZero({ fallback, fallbackMath }) {
  if (fallbackMath) return false;
  if (typeof fallback === 'number') return fallback < 0;
  if (typeof fallback === 'string') return /^-/.test(fallback.trim());
  return (fallback?.__defer?.factor ?? 0) < 0;
}

/**
 * Two to four lengths written one after the other, or null for anything else. Each as a fallback
 * of one value is read: points, a percentage, or an `em` the device settles.
 */
function sideLengths(written, context) {
  const parts = meaningful(written ?? []);
  if (parts.length < 2 || parts.length > 4) return null;
  // Each side's fallback, and whether it is a math function's, which the device clamps.
  const lengths = parts.map((part) => {
    const { fallback, fallbackMath } = fallbacks(
      { value: { fallback: [part] } },
      'length',
      context,
    );
    return { fallback, ...(fallbackMath ? { fallbackMath } : {}) };
  });
  return lengths.every((each) => each.fallback !== undefined) ? lengths : null;
}

/**
 * `transition: opacity linear var(--duration, 0ms)`: one transition whose only time is a token,
 * which is how a library gives an element the time its opening takes as it opens. Read as the
 * shorthand with that time left out, and the time as `transition-duration` reads a token, for
 * the device to settle. Answers whether it was one.
 *
 * ponytail: one transition, and one time in it. A list of them, or a token for the delay beside
 * a written duration, is still refused; read each in turn if a stylesheet writes one.
 */
function easedByToken(declaration, out, deferred, context) {
  if (declaration.property !== 'unparsed') return false;
  if (declaration.value?.propertyId?.property !== 'transition') return false;
  const parts = declaration.value.value ?? [];
  const timed = parts.filter((part) => part.type === 'var');
  // A token alone is the whole transition, or none: not a time, and not this to read.
  if (timed.length !== 1 || meaningful(parts).length < 2 || parts.some(isListOrTime)) return false;
  // A token in a transition may as well be its easing: one that falls back to a time is the time.
  if (!fallsBackToTime(timed[0])) return false;
  const rest = parts.map((part) => (part === timed[0] ? PLACEHOLDER_TIME : part));
  const typed = reparsed('transition', cssText(rest, context), context);
  if (typed?.property !== 'transition') return false;
  translate('transition', typed.value, out, context);
  deferred.push(
    deferVar({ propertyId: { property: 'transition-duration' }, value: timed }, context),
  );
  return true;
}

/**
 * `animation: enter var(--duration, 0.15s) var(--ease, ease) var(--delay, 0s) ...`: one
 * animation whose parts are tokens that each fall back to what the part is, which is how an
 * animation utility lets the utilities beside it time it. Read as the shorthand with each
 * token's fallback in its place, and then its two times as `animation-duration` and
 * `animation-delay` read a token, for the device to settle. Answers whether it was one.
 *
 * ponytail: the times follow their tokens. The easing, the count, the direction and the fill
 * are the ones fallen back to, whatever sets their tokens; read each as the times are if a
 * stylesheet is seen to set one.
 */
function animatedByTokens(declaration, add, context) {
  if (declaration.property !== 'unparsed') return false;
  if (declaration.value?.propertyId?.property !== 'animation') return false;
  const parts = meaningful(declaration.value.value ?? []);
  const tokens = parts.filter((part) => part.type === 'var');
  // Beside one part at least: a token alone is the whole animation, read where it is set.
  if (!tokens.length || parts.length < 2 || parts.some(isComma)) return false;
  const written = parts.map((part) => (part.type === 'var' ? fallenBackTo(part) : [part]));
  // Each token one part of it: a token that is the whole animation is read as one elsewhere.
  if (written.some((one) => one?.length !== 1)) return false;
  const text = written.map((one) => cssText(one, context)).join(' ');
  const typed = reparsed('animation', text, context);
  if (typed?.property !== 'animation') return false;
  add(typed);
  // The first time is how long and the second the wait, written out or a token.
  const times = parts.filter((_, at) => isTime(written[at]));
  ['animation-duration', 'animation-delay'].forEach((property, at) => {
    if (times[at]?.type !== 'var') return;
    add({ property: 'unparsed', value: { propertyId: { property }, value: [times[at]] } });
  });
  return true;
}

/** A declaration as it is written, or as the animation of tokens it is: see `animatedByTokens`. */
function declareOrAnimate(declaration, add, context) {
  if (!animatedByTokens(declaration, add, context)) add(declaration);
}

/** What a token falls back to in the end, through any token it falls back to; null for none. */
function fallenBackTo(part) {
  const fallback = meaningful(part.value?.fallback ?? []);
  if (!fallback.length) return null;
  const [only] = fallback;
  return fallback.length === 1 && only.type === 'var' ? fallenBackTo(only) : fallback;
}

const isComma = (part) => part.type === 'token' && part.value?.type === 'comma';
const isTime = (parts) =>
  parts?.length === 1 && (parts[0].type === 'time' || /^(ms|s)$/i.test(parts[0].value?.unit ?? ''));

const fallsBackToTime = (part) => {
  const [only, ...more] = meaningful(part.value?.fallback ?? []);
  if (more.length || !only) return false;
  return only.type === 'time' || /^(ms|s)$/i.test(only.value?.unit ?? '');
};

/** A comma, which makes a list of transitions, or a time that is written out. */
const isListOrTime = (part) =>
  part.type === 'time' || (part.type === 'token' && part.value?.type === 'comma');

/**
 * `animation: spin calc(1333ms * var(--multiplier)) linear infinite`: the shorthand with a
 * duration that is arithmetic on a token, which is how a library slows all its animations by one
 * setting. Read as the shorthand with that time left out, and the time as the longhand
 * `animation-duration` reads one, for the device to settle. Answers whether it was one.
 */
function timedByToken(declaration, out, context) {
  if (declaration.property !== 'unparsed') return false;
  if (declaration.value?.propertyId?.property !== 'animation') return false;
  const parts = declaration.value.value ?? [];
  const timed = parts.filter((part) => part.type === 'function' && part.value?.name === 'calc');
  if (timed.length !== 1 || parts.some((part) => part.type === 'var')) return false;
  const rest = parts.map((part) => (part === timed[0] ? PLACEHOLDER_TIME : part));
  // Read aside, and written only once all of it is read: a time the device cannot work out
  // leaves nothing of the placeholder behind, and the declaration is refused as any other is.
  const read = {};
  try {
    const typed = reparsed('animation', cssText(rest, context), context);
    if (typed?.property !== 'animation') return false;
    translate('animation', typed.value, read, context);
    animationTimeWithTokens('animation-duration', timed, read, context);
  } catch (error) {
    if (!(error instanceof CssUnsupported)) throw error;
    return false;
  }
  // The shorthand sets every part, so what a longhand before it set goes, symbol keys and all.
  Object.assign(out, read);
  return true;
}

const PLACEHOLDER_TIME = { type: 'token', value: { type: 'dimension', unit: 'ms', value: 1 } };

/** A declaration parsed again from text: what lightningcss makes of it, or nothing. */
function reparsed(property, text, context) {
  /** @type {any} */
  let found;
  try {
    lightning.transform({
      filename: 'declaration.css',
      code: Buffer.from(`a{${property}:${text}}`),
      visitor: {
        Rule(rule) {
          if (rule.type === 'style') [found] = rule.value.declarations.declarations;
        },
      },
    });
  } catch {
    throw new CssUnsupported(`${context}: could not read '${property}: ${text}'`);
  }
  return found;
}

/**
 * Whether a term holds no percentage, which a `scale()` takes and a `z-index` does not. A length
 * is left for the `scale()` to refuse.
 */
const noPercentage = (term) =>
  term?.type === 'function'
    ? term.value.arguments.every(noPercentage)
    : term?.value?.type !== 'percentage';

/** The strategies of a `round()` that lightningcss rounds as CSS does. */
const ROUND_STRATEGIES = new Set(['up', 'down', 'to-zero']);

/**
 * Whether a term holds a `round()` to the nearest, which lightningcss rounds half away from zero
 * where CSS rounds half up: `round(-1.5, 1)` is -2 for it and -1 for Chrome.
 */
const roundsToNearest = (term) => {
  if (term?.type !== 'function') return false;
  const args = term.value.arguments;
  if (term.value.name.toLowerCase() === 'round') {
    const first = args.find((arg) => arg.value?.type !== 'white-space');
    if (!ROUND_STRATEGIES.has(String(first?.value?.value).toLowerCase())) return true;
  }
  return args.some(roundsToNearest);
};

/**
 * A term with the interval of each `round()` in it made positive, `round(up, 3, abs(-2))`:
 * lightningcss swaps up and down for a negative interval, where CSS rounds by its size alone.
 */
function positiveIntervals(term) {
  if (term?.type !== 'function') return term;
  const args = term.value.arguments.map(positiveIntervals);
  const commas = args.flatMap((arg, i) => (arg.value?.type === 'comma' ? [i] : []));
  if (term.value.name.toLowerCase() === 'round' && commas.length === 2) {
    const interval = args.splice(commas[1] + 1);
    args.push({ type: 'function', value: { name: 'abs', arguments: interval } });
  }
  return { ...term, value: { ...term.value, arguments: args } };
}

/** Whether a term holds no string, which CSS has no number for, and which `termText` unquotes. */
const noString = (term) =>
  term?.type === 'function'
    ? term.value.arguments.every(noString)
    : !(term?.type === 'token' && term.value?.type === 'string');

/**
 * Whether `parts` are one math function, of no percentage, no string and no `round()` to the
 * nearest.
 */
const oneMathOfNumbers = ([math, ...rest]) =>
  !rest.length &&
  math?.type === 'function' &&
  noPercentage(math) &&
  noString(math) &&
  !roundsToNearest(math);

/** The range of a z-index, a 32-bit integer in Chrome and in React Native. */
const Z_INDEX_MIN = -(2 ** 31);
const Z_INDEX_MAX = 2 ** 31 - 1;

/**
 * A math function of numbers, `calc(3 / 2)`, as the integer CSS rounds it to, half up: lightningcss
 * reads none in a `z-index`. Undefined for anything else: a number written out, which is no
 * integer, a length or a percentage, and a `round()` to the nearest. It is worked out as a
 * `scale()`, which takes any number.
 */
function integerOfMath(parts, context) {
  if (!oneMathOfNumbers(parts)) return undefined;
  let typed;
  try {
    typed = reparsed(
      'transform',
      `scale(${cssText(parts.map(positiveIntervals), context)})`,
      context,
    );
  } catch {
    return undefined;
  }
  const value = typed?.property === 'transform' ? typed.value[0]?.value?.[0]?.value : undefined;
  if (typeof value !== 'number') return undefined;
  // CSS reads a NaN, `sqrt(-1)`, as 0. lightningcss hands no infinity: it leaves `calc(1 / 0)`
  // unread, and clamps `calc(infinity)` to the largest float, which is clamped again to the range.
  if (Number.isNaN(value)) return 0;
  return Math.min(Math.max(Math.round(value), Z_INDEX_MIN), Z_INDEX_MAX);
}

/** Unparsed terms as the CSS they were: words, numbers, lengths and functions of them. */
function cssText(parts, context) {
  return parts.map((part) => termText(part, context)).join('');
}

/** The tokens with no value of their own, as the text they stand for. */
const TOKEN_TEXT = {
  'white-space': ' ',
  comma: ',',
  'parenthesis-block': '(',
  'close-parenthesis': ')',
};

function termText(part, context) {
  if (part.type === 'function') {
    return `${part.value.name}(${cssText(part.value.arguments, context)})`;
  }
  const value = part.value ?? {};
  if (part.type === 'time') return `${value.value}${value.type === 'seconds' ? 's' : 'ms'}`;
  if (part.type === 'angle') return `${value.value}${value.type}`;
  if (part.type === 'length') return `${value.value}${value.unit}`;
  if (part.type !== 'token') throw new CssUnsupported(`${context}: '${part.type}' in a shorthand`);
  if (Object.hasOwn(TOKEN_TEXT, value.type)) return TOKEN_TEXT[value.type];
  if (value.type === 'dimension') return `${value.value}${value.unit}`;
  if (value.type === 'percentage') return `${value.value * 100}%`;
  return String(value.value);
}

/**
 * Translate one declaration into `out`, or record it as a token or a deferred value.
 *
 * lightningcss reports anything it does not recognise as `custom`, so a genuine custom property
 * and a misspelled or web-only one arrive the same way. The `--` prefix is what tells them apart,
 * and the messages need to differ. `custom` also covers properties React Native supports but CSS
 * has no standard for, so a plain keyword is recovered rather than refusing them sight unseen.
 */
function addDeclaration(declaration, out, tokens, deferred, context) {
  declaration = axisAsCss(declaration, context);
  if (declaration.property === 'custom') {
    addCustom(declaration, out, tokens, deferred, context);
    return;
  }

  if (declaration.property === 'unparsed') {
    addUnparsed(declaration, out, deferred, context);
    return;
  }

  // All of a shorthand or none of it: one that fails on a later side has already written the
  // earlier ones, and the warning says the declaration was dropped.
  const before = { ...out };
  try {
    translate(declaration.property, declaration.value, out, context);
  } catch (error) {
    for (const key of Object.keys(out)) delete out[key];
    Object.assign(out, before);
    throw error;
  }

  // `length()` marks a unit it cannot settle at build time rather than throwing. Lift those out of
  // the declarations and into the deferred list, whatever property they landed in, so every
  // shorthand gets them for free. A shorthand that gives several props one marker, as a border's
  // currentColor does its four sides, gets one deferred declaration for them all.
  const lifted = new Map();
  for (const key of Object.keys(out)) {
    const marker = out[key]?.__defer;
    if (marker) {
      delete out[key];
      deferred.push({ props: [key], compute: marker });
    } else if (lifted.has(out[key])) {
      lifted.get(out[key]).props.push(key);
      delete out[key];
    } else if (holdsMarker(out[key])) {
      // Inside a list or a record: a transform, a shadow, a filter. Fabric drops the whole prop
      // when one part of it is a marker, so the value goes to the device to be filled in.
      const one = { props: [key], within: out[key] };
      lifted.set(out[key], one);
      deferred.push(one);
      delete out[key];
    }
  }
}

/**
 * One declaration of a rule in a sheet read as a browser reads it: as `addDeclaration` has it, or
 * one of the properties that make a box the containing block of the absolute boxes in it, for the
 * engine alone (`heldForTheEngine`). An app's own sheet is refused them, and places such a box
 * against one it gives a position. A background of no url() takes off an earlier one's image.
 */
function addBrowsersDeclaration(declaration, out, tokens, deferred, context) {
  if (heldForTheEngine(declaration, out, context)) return;
  addDeclaration(declaration, out, tokens, deferred, context);
  clearBackgroundUrl(declaration, out);
}

/** What native does not do of each property `heldForTheEngine` keeps, where the value does it. */
const NOT_DRAWN = {
  perspective: 'native gives the boxes in it no perspective',
  'backdrop-filter': 'native draws no backdrop filter',
  contain: 'native contains neither the size nor the paint of a box',
};
/** The containments native does not do: of size, which lays a box out as if it were empty, and of paint, which clips it. */
const NOT_CONTAINED = new Set(['size', 'inline-size', 'paint', 'strict', 'content']);

/**
 * `will-change`, `contain`, `perspective` and `backdrop-filter`, which can make a box what the
 * absolute boxes in it are placed against however it is positioned, as a transform does. Kept for
 * the engine, which reads that from them and sends none of them to a native view: `will-change`
 * and `contain` as the words written, `perspective` as its length and `backdrop-filter` as the
 * list `filter` is, each or `none`, as a value set on an element is. What native does not do of a
 * value is reported and the value kept. A value with a token in it is refused. Answers whether it
 * was one.
 */
function heldForTheEngine(declaration, out, context) {
  const { property, value } = declaration;
  const name =
    property === 'custom'
      ? value?.name
      : property === 'unparsed'
        ? value?.propertyId?.property
        : property;
  if (!['will-change', 'contain', 'perspective', 'backdrop-filter'].includes(name)) return false;
  if (property === 'unparsed' || (property === 'custom' && mentionsVar(value.value))) {
    throw new CssUnsupported(`${context}: '${name}' made of tokens is not read. Write the value.`);
  }
  const kept = keptValue(name, value, context);
  if (leftOut(name, kept)) refusePart(`${context}: ${NOT_DRAWN[name]}.`);
  out[camel(name)] = kept;
  return true;
}

/** Whether native leaves out something a value `heldForTheEngine` keeps does. */
function leftOut(name, kept) {
  if (name === 'contain') return kept.split(' ').some((word) => NOT_CONTAINED.has(word));
  // A `will-change` is a hint: there is nothing more to it that a box would show.
  return name !== 'will-change' && kept !== 'none';
}

/** The value `heldForTheEngine` keeps of one of its properties. */
function keptValue(name, value, context) {
  if (name === 'backdrop-filter') return value?.type === 'none' ? 'none' : filter(value, context);
  if (name === 'perspective') return keptPerspective(value, context);
  // A `will-change` is a list, its names between commas.
  const words = meaningful(value.value).filter(
    (term) => name !== 'will-change' || term.value?.type !== 'comma',
  );
  if (!words.length || words.some((term) => term.type !== 'token' || term.value.type !== 'ident')) {
    throw new CssUnsupported(`${context}: could not read '${name}'`);
  }
  return words.map((term) => term.value.value).join(name === 'will-change' ? ', ' : ' ');
}

/** A `perspective`: `none`, or its length in points. */
function keptPerspective(value, context) {
  if (value?.type === 'none') return 'none';
  const points = value?.type === 'length' ? length(value.value, context) : undefined;
  if (typeof points === 'number') return points;
  throw new CssUnsupported(`${context}: 'perspective' is read in px or rem`);
}

/** Whether a structured value has a length in it that only the device can settle. */
function holdsMarker(value) {
  if (value === null || typeof value !== 'object') return false;
  if (value.__defer || value.__colour || value.__length || value.__shadows || value.__inset) {
    return true;
  }
  return Object.values(value).some(holdsMarker);
}

/**
 * One declaration in a keyframe. A value that waits for a node, a `var()`, an em or a viewport
 * unit, is kept for the engine to settle against the element that plays the frame, as a browser
 * does: a library opens a panel to the height it measured, `to { height: var(--panel-height) }`.
 * `color: currentColor` and `color: inherit` are the colour the node inherits, which the engine
 * fills in as it plays; `currentColor` on any other property is the element's own colour, which
 * the same frames can be animating, and is refused.
 */
function addFrameDeclaration(declaration, out, tokens, deferred, context) {
  // The frame's own `color: currentColor`, held aside: `addDeclaration` lifts every marker in
  // `out`, and would take it for this declaration's.
  const held = out.color === CURRENT_COLOUR;
  if (held) delete out.color;
  const before = { ...out };
  const waiting = [];
  try {
    addDeclaration(declaration, out, tokens, waiting, context);
    const [only] = waiting;
    if (waiting.length === 1 && only.props.join() === 'color' && only.within === CURRENT_COLOUR) {
      out.color = CURRENT_COLOUR;
      return;
    }
    // A token's fallback can be the element's colour too, on any property but color, which takes it.
    const own = (one) =>
      namesCurrentColour(one.within) ||
      (one.props.join() !== 'color' && namesCurrentColour(one.fallback));
    if (waiting.some(own)) {
      // All of it, as the frame had it before, as for any other value refused.
      for (const key of Object.keys(out)) delete out[key];
      Object.assign(out, before);
      waiting.length = 0;
      throw new CssUnsupported(
        `${context}: currentColor in a keyframe is the element's own colour, which the same ` +
          `frames can be animating, so only color can take it. Write the colour out.`,
      );
    }
    deferred.push(...waiting);
  } finally {
    const coloured = 'color' in out || waiting.some((one) => one.props.includes('color'));
    if (held && !coloured) out.color = CURRENT_COLOUR;
  }
}

/** Whether a deferred value is, or is worked out from, the colour in scope. */
function namesCurrentColour(value) {
  if (value === CURRENT_COLOUR) return true;
  if (value === null || typeof value !== 'object') return false;
  if (value.color === 'currentcolor') return true;
  return Object.values(value).some(namesCurrentColour);
}

/** `from` and `to` are 0 and 1; a percentage already arrives as a fraction. */
function keyframeOffset(selector) {
  if (selector.type === 'from') return 0;
  if (selector.type === 'to') return 1;
  return Math.round(selector.value * 1e4) / 1e4;
}

/**
 * `<where>: <what>: <why>`, naming the place once. A refusal already starts with where it was
 * found, which is the same place or a line within it, so that is the one kept.
 */
function reported(context, what, message) {
  const at = message.startsWith(context) ? message.indexOf(': ', context.length) : -1;
  if (at === -1) return `${context}: ${what}: ${message}`;
  return `${message.slice(0, at)}: ${what}: ${message.slice(at + 2)}`;
}

/** A syntax error, which lightningcss places on a line of the text it was given, placed in the sheet. */
function placed(error, where) {
  if (error instanceof CssUnsupported || typeof error?.loc?.line !== 'number') return error;
  return new Error(`${where(error.loc.line)}: ${error.message}`);
}

/**
 * Each rule lightningcss dropped for not parsing, under `errorRecovery`, reported once a place: it
 * can give a rule two reasons, the last the one that decided. A pseudo-class or pseudo-element it
 * does not know is kept, as a custom one, so no rule was dropped for it, and the compile has
 * already said what it made of the selector.
 */
function reportUnparsed(warnings, where, onUnsupported) {
  const unparsed = new Map();
  for (const warning of warnings) {
    if (!warning.loc || KEPT_BY_LIGHTNINGCSS.has(warning.value?.type)) continue;
    unparsed.set(`${warning.loc.line}:${warning.loc.column}`, warning);
  }
  for (const { loc, message } of unparsed.values()) {
    onUnsupported?.(`${where(loc.line)}: dropped a rule that does not parse: ${message}`);
  }
}

/** What lightningcss warns about with `errorRecovery` but keeps in the sheet. */
const KEPT_BY_LIGHTNINGCSS = new Set(['UnsupportedPseudoClass', 'UnsupportedPseudoElement']);

/** Both native platforms, which is who a sheet is for when the build does not say. */
const NATIVE = ['ios', 'android'];

/** The platforms a build can name, each of which a sheet is then built for alone. */
const BUILDS = [...NATIVE, 'macos', 'linux'];

/**
 * What a platform leaves out of a filter list: iOS draws brightness() and opacity() alone, and the
 * macOS host every function but drop-shadow(). The GTK host on Linux draws every function. The
 * desktop host hands the toolkit the whole transform matrix, skews included, so a skew is refused
 * on Android alone.
 */
function undrawnIn(list, platforms) {
  if (platforms.includes('ios')) {
    const name = undrawnOnIos(list);
    if (name) return { name, os: 'iOS' };
  }
  if (platforms.includes('macos')) {
    const name = undrawnOnMacos(list);
    if (name) return { name, os: 'macOS' };
  }
  return null;
}

/** The class `mount` puts on the root for each platform, which is how a rule is scoped to one. */
const PLATFORM_CLASS = {
  'platform-ios': 'ios',
  'platform-android': 'android',
  'platform-macos': 'macos',
  'platform-linux': 'linux',
};

/**
 * The platforms named by `.platform-*` classes in one selector: in any compound, or inside an
 * `:is()` or `:where()` of a single argument. A class another compound must have is a condition on
 * the tree, and the root carries exactly one of these.
 */
function platformClasses(parts, found = new Set()) {
  for (const part of parts) {
    if (part.type === 'class' && PLATFORM_CLASS[part.name]) found.add(PLATFORM_CLASS[part.name]);
    const single = part.type === 'pseudo-class' && (part.kind === 'is' || part.kind === 'where');
    if (single && part.selectors?.length === 1) platformClasses(part.selectors[0], found);
  }
  return found;
}

/**
 * The platforms a rule can apply on: those its selectors are scoped to, if any, within those the
 * sheet is built for. A selector list applies wherever any one of its selectors does.
 */
function rulePlatforms(selectors, targets) {
  const platforms = new Set();
  for (const parts of selectors ?? []) {
    const named = platformClasses(parts);
    // Two platform classes in one selector ask for a root that is both, which never exists.
    const scope = named.size === 0 ? targets : named.size === 1 ? [...named] : [];
    for (const platform of scope) if (targets.includes(platform)) platforms.add(platform);
  }
  return [...platforms];
}

/**
 * Refuse a declaration that one of the platforms its rule applies on would ignore. Today that is
 * a filter function iOS does not draw. The declaration is taken back out first, so a sheet that
 * dropped with a warning keeps the rest of the rule.
 */
function assertDrawn(out, deferred, from, platforms, context) {
  const settled = undrawnIn(out.filter, platforms);
  const pending = deferred
    .slice(from)
    .filter((one) => one.props?.includes('filter') && undrawnIn(one.within, platforms));
  const found = settled ?? (pending.length ? undrawnIn(pending[0].within, platforms) : null);
  if (!found) return;

  if (settled) delete out.filter;
  for (const one of pending) deferred.splice(deferred.indexOf(one), 1);
  throw undrawn(found, context);
}

/**
 * The same for a filter token, refused where it is set: `blur-sm` sets `--tw-blur` and has every
 * filter slot read on device, so this is the last place that knows which platforms it is for.
 */
function assertTokenDrawn(tokens, name, platforms, context) {
  if (typeof name !== 'string') return;
  const found = undrawnIn(tokens[name]?.filter, platforms);
  if (!found) return;
  delete tokens[name];
  throw undrawn(found, context);
}

/**
 * Refuse a font variant list whose rule sets one of its slots to a variant native has no way to
 * ask a font for: `slashed-zero` sets `--tw-slashed-zero` and reads it in the same rule. Checked
 * there, since on device the slot would be left out without a word.
 */
function assertVariantsKnown(tokens, deferred, from) {
  for (const one of deferred.slice(from)) {
    if (!one.props?.includes('fontVariant') || !Array.isArray(one.within)) continue;
    for (const slot of one.within) {
      const token = tokens[slot?.__variants?.reference];
      if (!token || token.fontVariant) continue;
      deferred.splice(deferred.indexOf(one), 1);
      delete tokens[slot.__variants.reference];
      throw new CssUnsupported(
        `font-variant-numeric: '${token.keyword}' is not a font variant native can ask a font for.`,
      );
    }
  }
}

/**
 * Take the props a declaration just wrote out of what an earlier declaration in the same rule
 * left to the device: `flex: var(--g); flex-shrink: 0` shrinks by 0, as the web's source order
 * says. A rule's deferred values are applied after its written ones, so without this the earlier
 * one won.
 *
 * A placing a repeating gradient's tile wrote belongs to the tile's image, so what the earlier
 * declaration places is kept as `underTile`: an ordinary image that wins over the tile's is
 * placed by it, as a browser places it (`TilePlacing` in the engine).
 */
function supersede(deferred, before, written, out) {
  if (!written.size) return;
  for (let i = before - 1; i >= 0; i--) {
    const one = deferred[i];
    if (!one.props?.some((prop) => written.has(prop))) continue;
    const props = one.props.filter((prop) => !written.has(prop));
    const tiled = one.props.filter((prop) => written.has(prop) && isTilePlaced(out[prop]));
    const underTile = [...(one.underTile ?? []), ...tiled];
    if (props.length || underTile.length) {
      deferred[i] = { ...one, props, ...(underTile.length ? { underTile } : {}) };
    } else deferred.splice(i, 1);
  }
}

/** Refuse what one of the platforms a rule applies on would not draw: see the checks below. */
function assertDrawnEverywhere(declaration, out, tokens, deferred, from, platforms, context) {
  const name = declaration.value?.name;
  assertDrawn(out, deferred, from, platforms, context);
  assertTokenDrawn(tokens, name, platforms, context);
  assertSkewDrawn(out, tokens, deferred, from, name, platforms, context);
}

/**
 * The first skew in a compiled transform list, or null. React Native on Android breaks a transform
 * down into the rotation, scale and translation an Android view has, and a view has no skew:
 * `skewX()` is left out, and `skewY()` comes out as a rotation. A skew of 0 draws the same there.
 */
function skewIn(list, tokens = {}) {
  if (!Array.isArray(list)) return null;
  const entry = list.find(
    (one) => one && ['skewX', 'skewY'].some((key) => key in one && skews(one[key], tokens)),
  );
  return entry ? Object.keys(entry)[0] : null;
}

/**
 * Whether one skew angle is a skew: a written angle other than 0, or a token the same rule sets to
 * one, or a fallback that is one. Tailwind 3's every transform reads `var(--tw-skew-x)`, which the reset sets to 0, so a slot
 * the rule does not set is no skew; `skew-x-12`, which sets it to 12deg, is.
 */
function skews(angle, tokens) {
  const expression = angle?.__calc?.expression;
  if (expression?.reference === undefined) {
    return typeof angle !== 'object' && parseFloat(angle) !== 0;
  }
  // The rule's own token, or the fallback written beside it, which is what draws where the token
  // is set nowhere.
  const token = tokens[expression.reference];
  const value = token ? (token.angle ?? token.number) : expression.fallback;
  return value !== undefined && value !== 0;
}

/**
 * Refuse a skew in a rule that can apply on Android, where it is not drawn: in the transform, in
 * one settled on device, or in a transform token the rule sets. The mirror of `assertDrawn`.
 */
function assertSkewDrawn(out, tokens, deferred, from, name, platforms, context) {
  if (!platforms.includes('android')) return;
  const pending = deferred
    .slice(from)
    .filter((one) => one.props?.includes('transform') && skewIn(one.within, tokens));
  const token = typeof name === 'string' ? skewIn(tokens[name]?.transform) : null;
  const skew =
    skewIn(out.transform) ?? token ?? (pending.length ? skewIn(pending[0].within, tokens) : null);
  if (!skew) return;
  if (skewIn(out.transform)) delete out.transform;
  if (token) delete tokens[name];
  for (const one of pending) deferred.splice(deferred.indexOf(one), 1);
  throw new CssUnsupported(
    `${context}: transform: ${skew}() is not drawn on Android. React Native breaks a transform ` +
      `down into the rotation, scale and translation an Android view has, and a view has no skew, ` +
      `so this would leave the view unskewed, or turned, on an Android phone. Scope the rule to ` +
      `iOS with a .platform-ios ancestor (Tailwind's ios: variant).`,
  );
}

function undrawn({ name, os }, context) {
  if (os === 'macOS') {
    return new CssUnsupported(
      `${context}: filter: ${name}() is not drawn on macOS. The desktop host draws every other ` +
        `filter function through its layer's Core Image filters, and has no filter that adds a ` +
        `copy of the view under itself, so this would leave the view without its shadow on a Mac. ` +
        `Use box-shadow, or scope the rule to Android with a .platform-android ancestor ` +
        `(Tailwind's android: variant).`,
    );
  }
  return new CssUnsupported(
    `${context}: filter: ${name}() is not drawn on iOS. React Native draws brightness() and ` +
      `opacity() on both platforms and every other filter function on Android only, so this ` +
      `would leave the view unchanged on an iPhone. Scope the rule to Android with a ` +
      `.platform-android ancestor (Tailwind's android: variant), or use brightness() or opacity().`,
  );
}

/** A shape's lengths, which react-native-svg takes as numbers or percentages under these names. */
const SHAPE_LENGTHS = {
  'stroke-width': 'strokeWidth',
  'stroke-dashoffset': 'strokeDashoffset',
};
const PAINTS = new Set(['fill', 'stroke']);

/**
 * A declaration that paints an SVG shape, as the props a native shape is drawn with: for a sheet
 * compiled with `generated`, read as a browser reads a library's, whose `<svg>` is drawn
 * natively. Answers whether the declaration was one. A paint is kept as written, `none` and
 * `currentColor` included, for the engine to make the brush of.
 */
function shapePaint(declaration, out, deferred, context) {
  if (declaration.property === 'unparsed') {
    const name = declaration.value?.propertyId?.property;
    if (SHAPE_LENGTHS[name]) {
      // As a length is read, with its fallbacks, and written to the shape's own prop.
      const read = deferVar({ ...declaration.value, propertyId: { property: 'width' } }, context);
      deferred.push({ ...read, props: [SHAPE_LENGTHS[name]] });
      return true;
    }
    if (!PAINTS.has(name)) return false;
    // As a colour is read, with its fallbacks, and written to the paint it is for.
    const read = deferVar({ ...declaration.value, propertyId: { property: 'color' } }, context);
    deferred.push({ ...read, props: [name] });
    return true;
  }
  const { property: name, value } = declaration;
  if (PAINTS.has(name)) {
    out[name] = value.type === 'none' ? 'none' : paintOf(value.value, context);
    return true;
  }
  if (SHAPE_LENGTHS[name]) {
    strokeLength(SHAPE_LENGTHS[name], length(value, context), out, deferred);
    return true;
  }
  if (name !== 'stroke-dasharray') return false;
  // `none` is a dash the shape names as its own and sets to nothing, which react-native-svg
  // draws solid over a dash it would otherwise take from the group it is in.
  const dashes = value.type === 'none' ? null : value.value.map((dash) => length(dash, context));
  strokeLength('strokeDasharray', dashes, out, deferred);
  return true;
}

/**
 * A shape's length as `length` reads it: points, a percentage string, or an `em` left for the
 * device to settle against the shape's font, as a length of a box is.
 */
function strokeLength(prop, value, out, deferred) {
  delete out[prop];
  if (value?.__defer) deferred.push({ props: [prop], compute: value.__defer });
  else if (holdsMarker(value)) deferred.push({ props: [prop], within: value });
  else out[prop] = value;
}

const paintOf = (colour, context) =>
  colour.type === 'currentcolor' ? 'currentColor' : color(colour, context);

/**
 * @param source CSS text.
 * @param context Name used in messages, normally the file and component.
 * @param options `onUnsupported` receives a message for each declaration or rule native cannot
 *   express, naming where it is, what was dropped and why, and the compile goes on without it.
 *   Every build path passes one: Metro prints each as a build warning, and Tailwind's step and the
 *   docs preview collect them. Without one, the first thing that cannot be expressed throws a
 *   `CssUnsupported` with the same message. CSS that does not parse throws either way, unless
 *   `recover` is set: then a rule that does not parse is dropped and reported as the rest are,
 *   which is what a browser does with it. That is for a library's CSS, which the app cannot fix;
 *   the app's own fails the build, where the mistake is its author's to see. `asset` is given each
 *   font's url and the line of the sheet it is on, and answers the path to require it by: a caller
 *   that joined sheets from several directories resolves each url against its own sheet.
 *   `generated` reads the sheet as the browser it was written for reads it, for components made
 *   for one: `::before` and `::after` as boxes of their own with the `content` they are given,
 *   `visibility`, a clip to nothing, `overflow` along one axis and a control's state, which an
 *   app's own sheet is told to write another way. An SVG shape's `fill`, `stroke` and stroke lengths
 *   are kept for a drawing of it, where another sheet is refused them.
 */
function compileCss(source, context = 'styles', options = {}) {
  const rules = [];
  /** `@keyframes` by name. Global within a sheet, exactly as they are within a document. */
  const keyframes = {};
  /** `@font-face`, in the order declared. Registered with the platform before anything is laid out. */
  const fonts = [];
  const { onUnsupported } = options;
  /** The platforms this sheet is built for: the one Metro is bundling, or both when it is not said. */
  const targets = BUILDS.includes(options.platform) ? [options.platform] : NATIVE;
  let order = 0;
  /** The tokens each declaration reads, for `reportPlatformColourReads` once the sheet is read. */
  const reads = [];
  /**
   * The sheet's cascade layers, in the order each was first named, and the one being compiled.
   * A rule carries its layer until the whole sheet is read, since a later `@layer a, b;` cannot
   * move a layer already named but a nested layer can still be added to one.
   */
  const layers = layerNode();
  let layer = layers;

  /**
   * Whether a rule ended up with nothing to apply.
   *
   * Keeping one is not free: an unselective rule (`:root`, `*`, `:host`) has no key class, so it
   * lands in the bucket every node is offered and is tested against the whole tree. Tailwind leaves
   * several behind, its theme being custom properties that are substituted at build time and its
   * resets being browser-only properties this engine drops.
   */
  function translatedToNothing(shared, important, tokens, deferred) {
    return (
      !Object.keys(shared).length &&
      !Object.keys(important).length &&
      !Object.keys(tokens).length &&
      !deferred.length
    );
  }

  /**
   * One declaration, or with `onUnsupported` given, the report of why it was dropped. Rules and
   * keyframes both come through here, so a declaration costs only itself wherever it is written.
   */
  function declare(
    declaration,
    out,
    tokens,
    deferred,
    context,
    add = addDeclaration,
    platforms = targets,
  ) {
    const before = deferred.length;
    const written = new Set();
    const tracked = new Proxy(out, {
      set(target, key, value) {
        written.add(key);
        target[key] = value;
        return true;
      },
    });
    // A var() arrives as `unparsed`, which names the parser's shape rather than the property.
    const name =
      declaration.property === 'custom'
        ? declaration.value?.name
        : declaration.property === 'unparsed'
          ? declaration.value?.propertyId?.property
          : declaration.property;
    // A part refused, such as a fallback native has no layout for, is reported and the rest kept.
    const refused =
      onUnsupported &&
      ((message) => onUnsupported(reported(context, `dropped part of '${name}'`, message)));
    try {
      withRefusals(refused, () => add(declaration, tracked, tokens, deferred, context));
      assertDrawnEverywhere(declaration, out, tokens, deferred, before, platforms, context);
      // The whole rule: a slot can be set after the declaration that reads it.
      assertVariantsKnown(tokens, deferred, 0);
      supersede(deferred, before, written, out);
      noteReads(name, tokens, deferred.slice(before), context);
    } catch (error) {
      if (!onUnsupported || !(error instanceof CssUnsupported)) throw error;
      onUnsupported(reported(context, `dropped '${name}'`, error.message));
    }
  }

  /** What a declaration reads, kept for `reportPlatformColourReads` where there is one to tell. */
  function noteReads(name, tokens, added, context) {
    const token = String(name).startsWith('--') ? tokens?.[name] : undefined;
    if (onUnsupported && (token || added.length)) {
      reads.push({ name, context, token, deferred: added });
    }
  }

  /**
   * A declaration only a sheet read as a browser reads it has a meaning for: a generated box's
   * `content`, reported where it is one no box draws, an SVG shape's paint, or what
   * `asABrowserReads` takes. Answers whether it was one.
   */
  function readAsABrowser(declaration, out, deferred, context) {
    if (shapePaint(declaration, out, deferred, context)) return true;
    if (readMask(declaration, out, deferred, context, linear)) return true;
    const add = (one) => addDeclaration(one, out, null, deferred, context);
    if (readBackgroundUrl(declaration, out, context, add)) return true;
    if (tokenedBand(declaration, deferred)) return true;
    if (!isContent(declaration)) return asABrowserReads(declaration, out);
    declareContent(declaration, out, context);
    return true;
  }

  /** A generated box's `content`, or `none` and the report of why where it is one no box draws. */
  function declareContent(declaration, out, context) {
    const content = contentOf(declaration);
    out.content = content ?? 'none';
    if (content !== null) return;
    const why = 'a generated box draws one string, so it draws none for this';
    onUnsupported?.(reported(context, "dropped 'content'", why));
  }

  /**
   * A declaration a sheet read as a browser reads it has a meaning for, read as `declare` reads
   * any: a value refused costs only that declaration, reported, and what it writes replaces what
   * an earlier one left to settle on device. Answers whether it was one.
   */
  function readBrowsers(declaration, out, deferred, context) {
    const before = deferred.length;
    const written = new Set();
    const tracked = new Proxy(out, {
      set(target, key, value) {
        written.add(key);
        target[key] = value;
        return true;
      },
    });
    try {
      if (!readAsABrowser(declaration, tracked, deferred, context)) return false;
      supersede(deferred, before, written, out);
    } catch (error) {
      if (!onUnsupported || !(error instanceof CssUnsupported)) throw error;
      // A declaration with a token in it is `unparsed`, named by the property it is for.
      const name =
        declaration.property === 'unparsed'
          ? declaration.value?.propertyId?.property
          : declaration.property;
      onUnsupported(reported(context, `dropped '${name}'`, error.message));
    }
    return true;
  }

  /**
   * A part put together once its rule is read, as a transition is from its longhands, or with
   * `onUnsupported` given, the report of why it was dropped. It is reported as the declaration it
   * came from and costs only itself, as that declaration would: what it wrote to `out` before it
   * was refused is taken out again. A longhand that cascades on its own is refused on its own.
   */
  function finishing(name, context, finish, out) {
    if (!onUnsupported) return finish();
    const drop = (dropped, error) => {
      if (!(error instanceof CssUnsupported)) throw error;
      onUnsupported(reported(context, `dropped '${dropped}'`, error.message));
    };
    const before = new Set(Object.keys(out));
    try {
      finish(drop);
    } catch (error) {
      for (const key of Object.keys(out)) if (!before.has(key)) delete out[key];
      drop(name, error);
    }
  }

  /**
   * A rule this compiler cannot express is dropped and reported to `onUnsupported`, and throws
   * when there is none to report to.
   *
   * Only the rule is dropped, and the reason is reported the same way an unsupported declaration
   * is. Inside `@media` that means the one rule, not the block around it.
   */
  function guarded(compile, location = context) {
    if (!onUnsupported) return compile();
    try {
      return compile();
    } catch (error) {
      if (!(error instanceof CssUnsupported)) throw error;
      onUnsupported(reported(location, 'dropped a rule', error.message));
      return [];
    }
  }

  /**
   * Where a line of the sheet is, as a message names it: `file:line`, which an editor turns into a
   * link. A caller that compiled several files as one text says where each line came from.
   */
  function where(line) {
    const original = flattened.lineOf(line);
    return options.locate?.(original) ?? `${context}:${original}`;
  }

  /** Where a rule is. lightningcss counts its lines from zero. */
  function locationOf(rule) {
    const loc = rule.value?.loc;
    return loc?.line === undefined ? context : where(loc.line + 1);
  }

  /** A face with its file as the caller requires it, where it said how: see `asset`. */
  function locatedFace(face, rule) {
    const line = rule.value?.loc?.line;
    if (options.asset && line !== undefined) {
      face.source.asset = options.asset(face.source.asset, flattened.lineOf(line + 1));
    }
    return face;
  }

  /** Compile one plain style rule into the flat list. */
  function styleRule(written) {
    const context = locationOf(written);
    if (written.type !== 'style') throw refusedAtRule(written, context);
    const rule = options.generated ? withControlStates(withGeneratedBoxes(written)) : written;

    // Compiled once per set of platforms its selectors can apply on, because a declaration one
    // platform ignores is refused only where it could apply there. A selector list is one rule to
    // lightningcss, which also merges identical neighbours into one, so `grayscale` and
    // `android:grayscale` can arrive as a single rule, and the second must not lose its filter.
    const selectors = rule.value.selectors;
    const first = order;
    order += selectors.length;
    if (!mentionsLightDark(rule.value.declarations)) {
      return styleVariant(rule, (parts) => first + selectors.indexOf(parts), context);
    }
    // light-dark(): the light rule, then a dark copy of what differs under the scheme's query,
    // ordered after every selector of this rule and before the next rule's.
    styleVariant(lightSide(rule), (parts) => first + selectors.indexOf(parts), context);
    const before = rules.length;
    styleVariant(darkSide(rule), () => order - 0.5, context);
    for (let i = before; i < rules.length; i++) {
      const own = rules[i].condition;
      rules[i].condition = own ? { all: [DARK, own] } : DARK;
    }
  }

  /** A style rule's selectors and declarations as rules, each at the place `orderOf` gives it. */
  function styleVariant(written, orderOf, context) {
    const clipped = withoutTextClip(written);
    const rule = clipped ?? written;
    for (const { platforms, placeholder, selectors } of groupedSelectors(rule, context)) {
      const whole = buildRule(rule, platforms, context);
      const built = whole && placeholder ? placeholderColour(whole, context) : whole;
      if (built) pushRules(selectors, built, placeholder, orderOf, context, clipped !== null);
    }
  }

  /**
   * A selector as one that matches `<gradient-text>` alone, which is the element that draws a
   * background through its letters. Written for another element, the rule is dropped and said so:
   * there it would be transparent letters on a block of colour.
   */
  function forGradientText(compiled, context) {
    const last = compiled.compounds.at(-1);
    if (last.type === undefined || last.type === GRADIENT_TEXT) {
      return {
        ...compiled,
        compounds: [...compiled.compounds.slice(0, -1), { ...last, type: GRADIENT_TEXT }],
      };
    }
    const message =
      `'background-clip: text' is drawn by <gradient-text>, from '@ng-native/components', and ` +
      `this rule is for <${last.type}>. Use <gradient-text> for the text it fills.`;
    if (!onUnsupported) throw new CssUnsupported(`${context}: ${message}`);
    onUnsupported(reported(context, 'dropped a rule', message));
    return null;
  }

  function groupedSelectors(rule, context) {
    const groups = new Map();
    const weigh = (part, others) => listWeight(part, others, context);
    for (const variant of rule.value.selectors.flatMap((one) => byDirection(one, weigh))) {
      const { written, source, direction, bump } = variant;
      const placeholder = isPlaceholder(written.at(-1));
      const parts = forgiving(placeholder ? written.slice(0, -1) : written, context);
      // One selector the engine cannot match is dropped on its own, not with the list it is in:
      // lightningcss merges neighbouring rules with the same declarations, so a list is often
      // several unrelated utilities that happen to share a colour.
      const compiled = subject(
        selectorOrDropped(parts, context, rule.value.selectors.length === 1),
        placeholder,
      );
      if (!compiled) continue;
      const platforms = rulePlatforms([written], targets);
      const key = `${platforms.join()}${placeholder ? ' placeholder' : ''}`;
      if (!groups.has(key)) groups.set(key, { platforms, placeholder, selectors: [] });
      groups.get(key).selectors.push({ source, parts, compiled, direction, bump });
    }
    return groups.values();
  }

  function pushRules(selectors, built, placeholder, orderOf, context, clipsText = false) {
    for (const { source, parts, compiled, direction, bump } of selectors) {
      // One rule per alternative an ancestor test is among; each as specific as the selector
      // written, which is what `:is()` makes all of them.
      for (const one of alternatives(parts)) {
        const matched = one === parts ? compiled : subject(selector(one, context), placeholder);
        const alternative = matched && clipsText ? forGradientText(matched, context) : matched;
        if (!alternative) continue;
        rules.push({
          ...alternative,
          specificity: compiled.specificity + (placeholder ? 1 : 0) + bump,
          order: orderOf(source),
          ...built,
          ...(direction ? { condition: { feature: 'direction', value: direction } } : {}),
          ...(layer === layers ? {} : { layer }),
        });
      }
    }
  }

  function placeholderColour(built, context) {
    reportPlaceholderDrops(built, context);
    const { declarations, important, tokens, importantTokens, deferred } = built;
    const kept = (deferred ?? [])
      .filter((entry) => entry.props?.length === 1 && entry.props[0] in PLACEHOLDER_PROPS)
      .map((entry) => ({ ...entry, props: [PLACEHOLDER_PROPS[entry.props[0]]] }));
    const out = {
      declarations: placeholderOf(declarations),
      ...(important && takesPlaceholder(important) ? { important: placeholderOf(important) } : {}),
      ...(tokens ? { tokens } : {}),
      ...(importantTokens ? { importantTokens } : {}),
      ...(kept.length ? { deferred: kept } : {}),
    };
    const empty = !Object.keys(out.declarations).length && !out.important && !out.tokens;
    return empty && !out.deferred ? null : out;
  }

  function reportPlaceholderDrops({ declarations, important, deferred }, context) {
    const unsupported = [
      ...Object.keys(declarations),
      ...Object.keys(important ?? {}),
      ...(deferred ?? []).flatMap((entry) => entry.props ?? []),
    ].filter((prop) => prop !== 'color' && prop !== 'opacity');
    for (const prop of new Set(unsupported)) {
      const name = prop.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
      const message = `${context}: a placeholder takes only a colour and an opacity on native, not '${name}'`;
      if (!onUnsupported) throw new CssUnsupported(message);
      onUnsupported(reported(context, `dropped '${name}'`, message));
    }
  }

  /**
   * A selector with the alternatives the engine cannot match taken out of its `:is()` and
   * `:where()` lists, each reported. CSS reads those lists forgivingly: an alternative a browser
   * does not know is left out and the rest still match, which is how Tailwind writes one selector
   * in the spellings different browsers know. A list with nothing left is kept as written, for
   * the selector to be dropped with what it says. With nothing to report to, nothing is forgiven:
   * the build that asked to hear of every drop fails as before.
   */
  function forgiving(parts, context) {
    if (!onUnsupported) return parts;
    return parts.map((part) => {
      const list = part.type === 'pseudo-class' && (part.kind === 'is' || part.kind === 'where');
      if (!list || !part.selectors || part.selectors.length < 2) return part;
      const kept = part.selectors.filter((argument) => matchable(part, argument, context));
      return kept.length && kept.length < part.selectors.length
        ? { ...part, selectors: kept }
        : part;
    });
  }

  /** Whether one alternative of a list compiles, saying so where it does not. */
  function matchable(part, argument, context) {
    try {
      for (const one of alternatives(argument)) {
        functionalPseudo({ ...part, selectors: [one] }, context);
      }
      return true;
    } catch (error) {
      if (!(error instanceof CssUnsupported)) throw error;
      onUnsupported(
        reported(context, `dropped an alternative of ':${part.kind}()'`, error.message),
      );
      return false;
    }
  }

  /**
   * What the alternatives of a list weigh: the most specific of them, as `:is()` does. One the
   * engine cannot match weighs nothing here, and is reported where the list itself is compiled.
   */
  function listWeight(part, others, context) {
    let most = 0;
    for (const argument of others) {
      try {
        most = Math.max(
          most,
          weight(functionalPseudo({ ...part, selectors: [argument] }, context)),
        );
      } catch (error) {
        if (!(error instanceof CssUnsupported)) throw error;
      }
    }
    return most;
  }

  /** One selector compiled, or null and reported when the engine cannot match it. */
  function selectorOrDropped(parts, context, alone) {
    if (!onUnsupported) return selector(parts, context);
    try {
      return selector(parts, context);
    } catch (error) {
      if (!(error instanceof CssUnsupported)) throw error;
      onUnsupported(
        reported(context, alone ? 'dropped a rule' : 'dropped a selector', error.message),
      );
      return null;
    }
  }

  /** A rule's declarations, as the selectors that apply on `platforms` get them; null if none. */
  function buildRule(rule, platforms, context) {
    const { declarations, importantDeclarations } = rule.value.declarations;
    const tokens = {};
    const deferred = [];
    const adds = options.generated ? addBrowsersDeclaration : addDeclaration;

    /** Translate one list of declarations, collecting tokens and deferred values as it goes. */
    const build = (list, sides) => {
      const written = {};
      // Each corner and edge as it is written, so the order the two forms came in is kept.
      const out = new Proxy(written, {
        set(target, prop, value) {
          target[prop] = value;
          sides.wrote(prop);
          return true;
        },
      });
      const raw = ownTokens(list ?? []);
      for (const stated of list ?? []) {
        const declaration = ownToken(stated, raw);
        if (declaration === null) continue;
        if (options.generated && readBrowsers(declaration, out, deferred, context)) continue;
        if (easedByToken(declaration, out, deferred, context)) continue;
        if (timedByToken(declaration, out, context)) continue;
        const before = deferred.length;
        const add = (one) => declare(one, out, tokens, deferred, context, adds, platforms);
        declareOrAnimate(declaration, add, context);
        for (let i = before; i < deferred.length; i++) deferred[i].props.forEach(sides.wrote);
      }
      // The transition longhands are meaningless one at a time: a duration list is sized by the
      // property list, which may be declared after it. This is where the rule is complete.
      finishing('transition', context, (refuse) => finishTransition(out, context, refuse), out);
      finishing('animation', context, (refuse) => finishAnimation(out, context, refuse), out);
      // A spec with a token in its timing is settled on device, as any value with one is.
      if (out['$animation'] && JSON.stringify(out['$animation']).includes('"__calc"')) {
        deferred.push({ props: ['$animation'], within: out['$animation'] });
        delete out['$animation'];
      }
      finishBox(out, context);
      clampNegatives(out);
      return written;
    };

    const sides = sideOrder();
    const importantSides = sideOrder();
    const shared = build(declarations, sides);
    const normalCount = deferred.length;
    const plainTokens = { ...tokens };
    const important = build(importantDeclarations, importantSides);
    // The custom properties the important pass set, which the cascade applies after every plain
    // one, as it does an important declaration.
    const importantTokens = Object.keys(tokens).filter(
      (name) => tokens[name] !== plainTokens[name],
    );
    // A value settled on device keeps its importance, or the cascade cannot rank it. Without it
    // an important var() lost to any later plain declaration and beat every earlier important one.
    for (let i = normalCount; i < deferred.length; i++) {
      deferred[i] = { ...deferred[i], important: true };
    }

    // A rule that translated to nothing cannot affect a node, and keeping it is not free: an
    // unselective one (`:root`, `*`, `:host`) is tested against every node in the tree. Tailwind
    // leaves several behind, because its theme rules are all custom properties and those are
    // substituted at build time.
    if (translatedToNothing(shared, important, tokens, deferred)) return null;
    // The placing a repeating gradient's tile wrote, which belongs to its image alone.
    const tiled = tiledBy(shared);
    const importantTiled = tiledBy(important);

    return {
      declarations: shared,
      ...(Object.keys(important).length ? { important } : {}),
      ...(Object.keys(tokens).length ? { tokens } : {}),
      ...(importantTokens.length ? { importantTokens } : {}),
      ...(deferred.length ? { deferred } : {}),
      ...(sides.mixed() ? { sides: sides.order } : {}),
      ...(importantSides.mixed() ? { importantSides: importantSides.order } : {}),
      ...(tiled ? { tiled } : {}),
      ...(importantTiled ? { importantTiled } : {}),
    };
  }

  /**
   * One `@keyframes` block. Every frame's declarations go through the same translation a rule's
   * do, so a property native cannot express fails here rather than silently doing nothing.
   */
  function keyframesRule(rule) {
    const name = rule.value.name?.value ?? rule.value.name;
    const context = `${locationOf(rule)} (@keyframes ${name})`;

    const frames = [];
    for (const frame of rule.value.keyframes ?? []) frames.push(...keyframeBlock(frame, context));
    frames.sort((a, b) => a.offset - b.offset);
    keyframes[name] = frames;
  }

  /** One `{ ... }` inside a keyframes block. Several offsets can share it: `0%, 100% { ... }`. */
  function keyframeBlock(frame, context) {
    const declarations = {};
    // What waits for the element that plays the frame, kept for the engine to settle.
    const deferred = [];
    for (const declaration of frame.declarations?.declarations ?? []) {
      declare(declaration, declarations, {}, deferred, context, addFrameDeclaration, targets);
    }
    finishBox(declarations, context);
    clampNegatives(declarations);
    const easing = frameEasing(declarations, context);
    return (frame.selectors ?? []).map((selector) => ({
      offset: keyframeOffset(selector),
      declarations,
      ...(easing ? { easing } : {}),
      ...(deferred.length ? { deferred } : {}),
    }));
  }

  const flattened = flatten(markNegatives(source), context, options.recover === true);
  let parsed;
  try {
    parsed = lightning.transform({
      filename: `${context}.css`,
      code: Buffer.from(markUnitless(flattened.code)),
      errorRecovery: options.recover === true,
      visitor: {
        Rule(rule) {
          return guarded(() => compileRule(rule), locationOf(rule));
        },
      },
    });
  } catch (error) {
    throw placed(error, where);
  }
  if (options.recover === true) {
    // The rules dropped as the sheet was flattened are on the lines they were written on.
    const written = (line) => options.locate?.(line) ?? `${context}:${line}`;
    reportUnparsed(flattened.warnings, written, onUnsupported);
    reportUnparsed(parsed.warnings, where, onUnsupported);
  }

  /** `@layer`, as a statement that names layers or a block of rules in one. */
  function layerRule(rule) {
    if (rule.type === 'layer-statement') {
      // `@layer a, b;` names layers, which is what gives them their place in the order.
      for (const name of rule.value.names) layerNamed(layer, name);
      return;
    }
    // A layer's rules, compiled as any others and marked with the layer they are in. A block
    // with no name is a layer of its own, which nothing can name again.
    const outer = layer;
    // No stylesheet can write a name that starts with a null, so it is this block's alone.
    layer = layerNamed(outer, rule.value.name ?? [`\0${layers.all.length}`]);
    try {
      for (const inner of rule.value.rules ?? []) {
        guarded(() => compileRule(inner), locationOf(inner));
      }
    } finally {
      layer = outer;
    }
  }

  function compileRule(rule) {
    if (rule.type === 'font-face') {
      const face = fontFace(rule.value, context);
      if (rangeUndrawn(face, options)) onUnsupported?.(rangeWarning(face, locationOf(rule)));
      fonts.push(locatedFace(face, rule));
      return [];
    }
    if (rule.type === 'keyframes') {
      keyframesRule(rule);
      // Keep it out of the emitted CSS; nothing downstream reads it.
      return [];
    }
    if (isLayer(rule)) {
      layerRule(rule);
      return [];
    }
    if (rule.type === 'media') {
      // Compile the inner rules and hang the condition off each. The visitor is not called
      // again for nested rules, so this recursion is how they are reached at all.
      const condition = mediaQuery(rule.value.query, context);
      for (const inner of rule.value.rules ?? []) {
        const before = rules.length;
        // Conditioned even when it throws: a selector list can fail part way, after the selectors
        // before the bad one were already added, and those must not apply unconditionally.
        guarded(
          () => (isLayer(inner) || inner.type === 'media' ? compileRule(inner) : styleRule(inner)),
          locationOf(inner),
        );
        for (let i = before; i < rules.length; i++) {
          const own = rules[i].condition;
          rules[i].condition = own ? { all: [condition, own] } : condition;
        }
      }
      // Replace it with nothing, or the visitor descends and compiles the inner rules a
      // second time, unconditioned, which would make every query appear to always match.
      return [];
    }
    styleRule(rule);
  }

  // Cascade order is decided here, so the device only walks the list. A layered rule is weaker
  // than every rule outside a layer, and a layer weaker than each one named after it.
  rankLayers(layers);
  rules.sort(
    (a, b) =>
      layerOrder(a.layer?.rank, b.layer?.rank) ||
      a.specificity - b.specificity ||
      a.order - b.order,
  );
  // A rule names its layer by its place in the sheet's list of them. The engine gives each name
  // one place among every sheet's layers, as a document has one order for them all.
  for (const rule of rules) if (rule.layer) rule.layer = rule.layer.index;
  reportPlatformColourReads(rules, reads, onUnsupported);
  return {
    rules,
    ...(layers.all.length ? { layers: layers.all.map((one) => one.path) } : {}),
    ...(fonts.length ? { fonts } : {}),
    ...(Object.keys(keyframes).length ? { keyframes } : {}),
    ...invalidation(rules),
    // Said on the sheet as `structural` is: the engine looks for the boxes only where one is.
    ...(rules.some(drawsABox) ? { generated: true } : {}),
  };
}

/** Whether a rule is for a generated box, `::before` or `::after`. */
const drawsABox = (rule) => {
  const type = rule.compounds[rule.compounds.length - 1]?.type;
  return type === '::before' || type === '::after' || type === VALUE_BAR;
};

/** The element that draws a background through its letters. */
const GRADIENT_TEXT = 'gradient-text';

const isTextClip = (declaration) =>
  declaration.property === 'background-clip' && declaration.value?.includes?.('text');

/**
 * A rule with its `background-clip: text` taken out, or null for a rule with none.
 *
 * No native view clips its background to its text. `<gradient-text>` does what the declaration
 * asks for, so the declaration says which element the rule is for rather than being a value to
 * convert.
 *
 * ponytail: the longhand only. A `background` shorthand with `text` as its clip is refused as any
 * unmapped clip is; read its layers here if a sheet writes it that way.
 */
function withoutTextClip(rule) {
  const { declarations = [], importantDeclarations = [] } = rule.value.declarations ?? {};
  if (![...declarations, ...importantDeclarations].some(isTextClip)) return null;
  const kept = (list) => list.filter((declaration) => !isTextClip(declaration));
  return {
    ...rule,
    value: {
      ...rule.value,
      declarations: {
        ...rule.value.declarations,
        declarations: kept(declarations),
        importantDeclarations: kept(importantDeclarations),
      },
    },
  };
}

/**
 * One `@font-face`, as the registration the platform needs.
 *
 * The source is left as a marker rather than a value: the bundler turns it into a `require` on
 * the way out, because a font file is a module the bundler has to see, not a string.
 *
 * There is no font *matching* here, and there is none on the device either: native looks a family
 * up by name and that is all. So a weight is kept beside the family rather than folded into it,
 * and two faces of one family are two families as far as anything downstream is concerned.
 */
function fontFace(value, context) {
  const properties = value?.properties ?? [];
  const read = (type) => properties.find((property) => property.type === type)?.value;

  const family = read('font-family');
  if (typeof family !== 'string') {
    throw new CssUnsupported(`${context}: an @font-face needs a font-family to be known by`);
  }

  const weight = faceWeight(read('font-weight'));
  const style = read('font-style')?.type;
  return {
    family,
    // Replaced with a `require` by the transformer. A plain string here would be a path the
    // bundler never sees and a font that is missing on device with nothing to say why.
    // The last `src` a face writes is the one it has, as of any property written twice.
    source: {
      asset: fontUrl(properties.findLast((p) => p.type === 'source')?.value, family, context),
    },
    ...(typeof weight === 'number' ? { weight } : {}),
    ...(Array.isArray(weight) ? { weightRange: weight } : {}),
    ...(style && style !== 'normal' ? { style } : {}),
  };
}

/**
 * What a face declared with a weight range draws before Expo SDK 58, which is not what a browser
 * draws. expo-font 57 registers a variable font as its default instance alone: iOS draws that at
 * every weight, and Android draws it below 700 and its system font from 700. From expo-font 58 the
 * text's weight picks the instance on both.
 */
function rangeWarning(face, location) {
  const [low, high] = face.weightRange;
  return (
    `${location}: @font-face '${face.family}' declares the weight range ${low} ${high}, and before ` +
    `Expo SDK 58 a device does not pick a variable font's weight: iOS draws the font's default ` +
    `instance at every weight, and Android draws it below 700 and its system font from 700. ` +
    `Update to Expo SDK 58, or declare one file per weight.`
  );
}

/** Whether a face declares a range the app's Expo SDK draws one weight of: before SDK 58. */
function rangeUndrawn(face, options) {
  return face.weightRange !== undefined && (options.expoSdk ?? appExpoSdk()) < 58;
}

/**
 * The app's Expo SDK, read once per working directory from its `expo`. Infinity without one, and
 * in the docs' preview, which runs this in a page with no file system: no expo means no expo-font
 * to register a face with, and the preview builds for the SDK the docs are on.
 */
const expoSdks = new Map();
function appExpoSdk() {
  try {
    const cwd = process.cwd();
    if (!expoSdks.has(cwd)) {
      const manifest = require.resolve('expo/package.json', { paths: [cwd] });
      const { version } = JSON.parse(require('node:fs').readFileSync(manifest, 'utf8'));
      expoSdks.set(cwd, Number(String(version).split('.')[0]));
    }
    return expoSdks.get(cwd);
  } catch {
    return Infinity;
  }
}

/**
 * A face's weight: `bold` as 700, `normal` as none given, and a range, which is what a variable
 * font declares, as its two ends. A range of one weight is that weight.
 */
function faceWeight(value) {
  const ends = value ?? [];
  // `normal` on its own is no weight given. As an end of a range it is 400, and the ends may be
  // written either way round.
  const ranged = ends.some((end) => end?.value?.type !== 'normal');
  const named = { bold: 700, normal: ranged && ends.length > 1 ? 400 : undefined };
  const [low, high] = ends
    .map((end) => (end?.value?.type in named ? named[end.value.type] : end?.value?.value))
    .sort((a, b) => a - b);
  return typeof high === 'number' && high !== low ? [low, high] : low;
}

/** The file a face comes from. Anything but a `url()` is a font the bundle would not contain. */
function fontUrl(sources, family, context) {
  const list = sources ?? [];
  const urls = list.filter((source) => source.type === 'url').map((source) => source.value);
  // A remote or inline file is not one the bundle can hold, so it is not a choice: a face that
  // lists one first still has the local file after it.
  const remote = (file) => /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(file.url?.url ?? '');
  const files = urls.filter((file) => !remote(file));
  // A browser takes the first format it knows, and a face lists the newest first. A device
  // loads TrueType and OpenType, so that one is taken where the face has it.
  const url = (files.find(loadsOnADevice) ?? files[0])?.url?.url;
  if (!url && urls.length) {
    throw new CssUnsupported(
      `${context}: @font-face '${family}' needs a src: url() naming a file in the app ` +
        `('${urls[0].url.url.slice(0, 40)}' is not one the bundle can hold).`,
    );
  }
  // A query or a fragment is a browser's cache key or a font inside a collection, not the file.
  if (url) return url.replace(/[?#].*$/, '');

  const what = list.length ? `'${list[0].type}()' is not a file this can bundle` : 'none';
  throw new CssUnsupported(
    `${context}: @font-face '${family}' needs a src: url() naming a file in the app (${what}).`,
  );
}

/** Whether a source of a face is a TrueType or OpenType file, by its format or else its name. */
function loadsOnADevice(source) {
  const format = source.format?.type;
  if (format) return format === 'truetype' || format === 'opentype';
  return /\.(ttf|otf)([?#]|$)/i.test(source.url?.url ?? '');
}

/**
 * What the sheet's rules ask the engine to watch. Said once, on the sheet, because what it costs
 * is not matching but invalidation: adding a row changes what its neighbours match while nothing
 * about them moved, and with `:has()` what everything above it matches. The engine watches a
 * child list, or a subtree, only where some sheet asks.
 */
function invalidation(rules) {
  return {
    ...(rules.some(asksAboutSiblings) ? { structural: true } : {}),
    ...(rules.some((rule) => rule.compounds.some(asksBeneath)) ? { has: true } : {}),
  };
}

/** Whether a rule's outcome can change because a sibling appeared or left. */
function asksAboutSiblings(rule) {
  if (rule.combinators.some((one) => one === 'next-sibling' || one === 'later-sibling'))
    return true;
  return rule.compounds.some(asksAboutPosition);
}

/**
 * Whether a compound, or any compound nested in it, asks about a child list: its place in its
 * parent's, or whether its own is empty, or an element before it, `:is(.a + .b)`.
 * `:not(:last-child)` asks as much as `:last-child` does.
 */
function asksAboutPosition(compound) {
  if (compound.nth !== undefined || compound.empty !== undefined) return true;
  const beside = (selector) => selector.combinators.some((one) => SIBLING.has(one));
  if (nestedSelectors(compound).some(beside)) return true;
  return nestedCompounds(compound).some(asksAboutPosition);
}

/**
 * `platform-color(label, ?attr/colorForeground)`: a colour the *system* defines.
 *
 * Held as the list of names rather than resolved, because which one is right is a runtime
 * question - the same declaration is `{semantic: [...]}` on iOS and `{resource_paths: [...]}` on
 * Android, and a build step that produced either would be a stylesheet that works on one platform.
 * Several names are allowed for exactly that reason: native takes the first that resolves, so one
 * declaration can name iOS's colour and Android's.
 */
const PLATFORM_COLOR = 'platform-color';

/**
 * Says where a sheet works a colour out of a token it sets to a platform colour: a `color-mix()`,
 * a relative colour, a gradient or a shadow of `var(--accent)` where `--accent:
 * platform-color(link)`. The platform resolves that colour by name, so it has no channels to work
 * with, and the engine drops the declaration where the token holds one. The engine says so too,
 * in development, for a token set in one sheet and read in another, which only it can see.
 */
function reportPlatformColourReads(rules, reads, onUnsupported) {
  if (!reads.length) return;
  const { held, set } = platformColourTokens(rules);
  if (!held.size) return;
  for (const { name, context, token, deferred } of reads) {
    const worked = token ? [token.shadow, token.deferredColour] : deferred.map(workedColour);
    const found = referencesIn(worked, set).find((reference) => held.has(reference));
    if (!found) continue;
    onUnsupported(
      reported(
        context,
        `'${name}' is dropped on device`,
        `it works a colour out of var(${found}), which holds a platform colour (platform-color() ` +
          `or a system colour). The platform resolves that by name, so it has no channels to ` +
          `mix, fade or draw in a gradient or a shadow. Use var(${found}) on its own in a colour property, or a colour written out.`,
      ),
    );
  }
}

/**
 * The tokens a sheet sets to a platform colour, and those set to one of them, through their own
 * token or, where the sheet doesn't set that, their fallback. Also every token the sheet sets.
 */
function platformColourTokens(rules) {
  const tokens = rules.flatMap((rule) => Object.entries(rule.tokens ?? {}));
  const set = new Set(tokens.map(([name]) => name));
  const held = new Set();
  const holds = (token) => {
    if (token?.color?.platformColor) return true;
    if (token?.alias === undefined) return false;
    return set.has(token.alias) ? held.has(token.alias) : holds(token.fallback);
  };
  for (let size = -1; size !== held.size;) {
    size = held.size;
    for (const [name, token] of tokens) if (holds(token)) held.add(name);
  }
  return { held, set };
}

/**
 * The part of a deferred declaration that works a colour out of its tokens, or null where it
 * takes a token whole: `color: var(--x)`, a light-dark() side of one, a line's `var()`.
 */
function workedColour(entry) {
  const whole = (value) => value?.__colour && 'reference' in value.__colour;
  if (entry.kind !== undefined) return entry.adjust?.alpha === undefined ? null : entry;
  if (entry.within !== undefined) return whole(entry.within) ? null : entry.within;
  if (entry.line?.colour) return entry.line.colour;
  return entry.gradient ?? null;
}

const NAMING_KEYS = new Set(['reference', 'alias']);

/** Every token a compiled value reads, at any depth. */
function referencesIn(value, set, out = []) {
  if (Array.isArray(value)) {
    for (const part of value) referencesIn(part, set, out);
  } else if (value && typeof value === 'object') {
    // Of `var(--a, var(--b))`, the first token the sheet sets; all of them where it sets none.
    const read = firstSet(value, set);
    if (read) {
      out.push(read);
      return out;
    }
    for (const [key, part] of Object.entries(value)) {
      if (typeof part === 'string' && NAMING_KEYS.has(key)) out.push(part);
      else if (key === 'alternatives' && Array.isArray(part)) out.push(...part);
      else referencesIn(part, set, out);
    }
  }
  return out;
}

function firstSet(value, set) {
  if (!Array.isArray(value.alternatives)) return undefined;
  return [value.reference, ...value.alternatives].find((name) => set.has(name));
}

/** The declaration a `platform-color()` value produces, or null if this is not one. */
function asPlatformColor(value, context) {
  const parts = value?.value ?? [];
  const part = parts.length === 1 ? parts[0] : null;
  if (part?.type !== 'function' || part.value?.name !== PLATFORM_COLOR) return null;

  const property = value?.propertyId?.property ?? 'a property';
  const props = propsFor(property);
  if (!props.length) {
    throw new CssUnsupported(`${context}: '${property}' does not take a colour`);
  }
  return { props, value: platformColor(part, context) };
}

function platformColor(part, context) {
  const names = (part.value?.arguments ?? [])
    .filter(
      (term) => !(term.type === 'token' && ['white-space', 'comma'].includes(term.value?.type)),
    )
    .map((term) => nameOf(term, context));

  if (!names.length) {
    throw new CssUnsupported(
      `${context}: platform-color() needs at least one name, or it is a colour that never resolves`,
    );
  }
  return { platformColor: names };
}

/** A name is an ident, or a string where it has to be - Android's are `?attr/...`. */
function nameOf(term, context) {
  const token = term?.type === 'token' ? term.value : null;
  if (token?.type === 'ident' || token?.type === 'string') return token.value;
  // `?attr/colorForeground` is not one token, so it arrives as several; a quoted string is the
  // spelling that survives, and saying so beats silently taking the first word.
  throw new CssUnsupported(
    `${context}: '${JSON.stringify(term).slice(0, 40)}' is not a platform colour name. ` +
      `Quote it if it is not a plain word: platform-color("?attr/colorForeground").`,
  );
}

/**
 * The properties with a logical form and a physical one for the same corner or edge, as the
 * engine pairs them (`SIDES_LTR` in `@ng-native/fabric`'s `css.ts`). The engine settles the two
 * as one property, the later winning, and between rules it has their order. Within one rule it
 * has two lists, the values settled here and the ones settled on device, so the order the rule
 * wrote them in is sent with it, for a rule that wrote both forms.
 */
const LOGICAL_SIDES = new Set([
  ...['borderStartStartRadius', 'borderStartEndRadius', 'borderEndStartRadius'],
  ...['borderEndEndRadius', 'marginStart', 'marginEnd', 'paddingStart', 'paddingEnd'],
  ...['borderStartWidth', 'borderEndWidth', 'borderStartColor', 'borderEndColor', 'start', 'end'],
]);
const PHYSICAL_SIDES = new Set([
  ...['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius'],
  ...['borderBottomRightRadius', 'marginLeft', 'marginRight', 'paddingLeft', 'paddingRight'],
  ...['borderLeftWidth', 'borderRightWidth', 'borderLeftColor', 'borderRightColor'],
  ...['left', 'right'],
]);

/** The corners and edges one list of declarations wrote, in the order it last wrote each. */
function sideOrder() {
  const order = [];
  return {
    order,
    wrote(prop) {
      if (!LOGICAL_SIDES.has(prop) && !PHYSICAL_SIDES.has(prop)) return;
      const at = order.indexOf(prop);
      if (at !== -1) order.splice(at, 1);
      order.push(prop);
    },
    /** Whether both forms were written, which is when the order between them matters. */
    mixed: () =>
      order.some((prop) => LOGICAL_SIDES.has(prop)) &&
      order.some((prop) => PHYSICAL_SIDES.has(prop)),
  };
}

const isDir = (part) => part?.type === 'pseudo-class' && part.kind === 'dir';
const isList = (part) =>
  part?.type === 'pseudo-class' && (part.kind === 'is' || part.kind === 'where') && part.selectors;

/**
 * A selector as the selectors it is with `:dir()` taken out of it, each with the direction it
 * then holds in. The direction is the app's, the same for every element, so it is a condition on
 * the rule as a media query is, and no part of what the matcher tests.
 *
 * Two shapes are read: `:dir(rtl)` on a compound, and `:dir(rtl)` as one whole alternative of an
 * `:is()` or `:where()`, which is how Tailwind writes `rtl:` beside `[dir="rtl"]` for an element
 * that says its own. Anywhere else it is refused with the rest of what the engine cannot match.
 *
 * `bump` is the pseudo-class's own weight, which a `:dir()` on the compound has and one inside
 * `:where()` does not.
 */
/**
 * Each variant with the selector it came from, whose place among the rules it keeps. `weigh`
 * answers what a list's alternatives weigh, which a `:dir()` taken out of an `:is()` keeps.
 */
const byDirection = (written, weigh) =>
  directionVariants(written, weigh).map((variant) => ({ ...variant, source: written }));

/** One step of `directionVariants`: the first `:dir()` taken out, or null where there is none. */
function directionStep(written, weigh) {
  const at = written.findIndex(isDir);
  if (at !== -1) {
    const rest = [...written.slice(0, at), ...written.slice(at + 1)];
    return [{ written: rest, direction: written[at].direction, bump: pack(0, 1, 0) }];
  }
  const list = written.findIndex((part) => isList(part) && part.selectors.some(aloneDir));
  if (list === -1) return null;
  const part = written[list];
  const before = written.slice(0, list);
  const after = written.slice(list + 1);
  const others = part.selectors.filter((argument) => !aloneDir(argument));
  // `:is()` weighs what its most specific alternative does, for whichever one matched.
  const bump = part.kind === 'is' ? Math.max(pack(0, 1, 0), weigh(part, others)) : 0;
  return [
    ...part.selectors
      .filter(aloneDir)
      .map(([dir]) => ({ written: [...before, ...after], direction: dir.direction, bump })),
    ...(others.length ? [{ written: [...before, { ...part, selectors: others }, ...after] }] : []),
  ];
}

function directionVariants(written, weigh) {
  const step = directionStep(written, weigh);
  if (!step) return [{ written, bump: 0 }];
  // What is left may ask again. Two that ask for different directions never both hold.
  return step.flatMap((first) =>
    directionVariants(first.written, weigh)
      .filter((rest) => !first.direction || !rest.direction || rest.direction === first.direction)
      .map((rest) => ({
        written: rest.written,
        direction: first.direction ?? rest.direction,
        bump: (first.bump ?? 0) + rest.bump,
      })),
  );
}

/** Whether an alternative of a list is `:dir()` and nothing else. */
const aloneDir = (argument) => argument.length === 1 && isDir(argument[0]);

/** The combinators a node's own position can answer, which is all four of the real ones. */
const COMBINATORS = new Set(['descendant', 'child', 'next-sibling', 'later-sibling']);

/**
 * `:first-child` and its family, as the counting tests they are defined as.
 *
 * CSS says all four in terms of `an + b`: `:first-child` is the first from the start,
 * `:last-child` the first from the end, and `:only-child` is both at once. Reducing them here
 * means the matcher has one thing to evaluate rather than five.
 */
function positionTests(part) {
  switch (part.kind) {
    case 'first-child':
      return [{ a: 0, b: 1 }];
    case 'last-child':
      return [{ a: 0, b: 1, fromEnd: true }];
    case 'only-child':
      return [
        { a: 0, b: 1 },
        { a: 0, b: 1, fromEnd: true },
      ];
    case 'nth-child':
    case 'nth-last-child': {
      // `of <selector>` restricts what is counted, which needs a second matching pass per sibling.
      if (part.of) return null;
      const test = { a: part.a, b: part.b };
      return [part.kind === 'nth-last-child' ? { ...test, fromEnd: true } : test];
    }
    default:
      return ofTypeTests(part);
  }
}

/**
 * The same family among the siblings of one element name: `:first-of-type` is the first of its
 * name from the start, and `:only-of-type` that from both ends. Each test is one of `ofType`.
 */
function ofTypeTests(part) {
  const first = { a: 0, b: 1, ofType: true };
  switch (part.kind) {
    case 'first-of-type':
      return [first];
    case 'last-of-type':
      return [{ ...first, fromEnd: true }];
    case 'only-of-type':
      return [first, { ...first, fromEnd: true }];
    case 'nth-of-type':
      return [{ a: part.a, b: part.b, ofType: true }];
    case 'nth-last-of-type':
      return [{ a: part.a, b: part.b, ofType: true, fromEnd: true }];
    default:
      return null;
  }
}

/**
 * Nested rules, lowered into the flat ones they stand for.
 *
 * A visitor sees the parsed selector, where nesting is still an `&`, and lowering it is not a
 * substitution: `&` can appear anywhere in a selector, more than once, and inside `:is()`. The
 * parser already knows how to do it exactly, so it is asked, in a pass of its own.
 *
 * Skipped unless the sheet actually nests, because it is a second parse of every stylesheet.
 */
/**
 * Each bare number in a length's value tagged with a unit of its own, so it reaches the compiler
 * as the mistake it is.
 *
 * A browser drops `margin-top: 3`: only 0 may be written without a unit. lightningcss reads it as
 * 3px, so Tailwind's `m-[3]` was a margin on a phone and nothing on the web, and the compiler had
 * no way to tell. Tagged `3__unitless`, it arrives as a dimension no length has, and is refused
 * as one that needs a unit. Only at the top level of the value: a number inside `calc()` is a
 * factor, and custom properties and `line-height` take bare numbers.
 */
function markUnitless(code) {
  return code.replace(
    /([{;]\s*)([a-z][a-z-]*)(\s*:)([^;{}]*)/g,
    (whole, before, name, colon, value) =>
      takesUnits(name) ? `${before}${name}${colon}${tagBareNumbers(value)}` : whole,
  );
}

/**
 * Each negative written out on a property with nothing below zero, tagged with a unit of its own
 * so it reaches the compiler as what it is. A browser drops `width: -4px` and clamps
 * `calc(1px - 5px)`, and lightningcss folds the second to the first, so they are told apart here,
 * in the text, before it does: nesting is lowered by the same fold. A comment before a property
 * ends where it first closes: one that ran on to a later comment's end would take the properties
 * between the two.
 */
function markNegatives(code) {
  return code.replace(
    /\/\*.*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|([{;}](?:\s|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/)*)([a-z][a-z-]*)(\s*:)([^;{}]*)/gis,
    (whole, before, name, colon, value) => {
      if (NEVER_NEGATIVE_NAME.test(name?.toLowerCase())) {
        return `${before}${name}${colon}${tagNegatives(value)}`;
      }
      // The shorthand's position may be below zero, and its size, after the slash, may not.
      if (name?.toLowerCase() === 'background') {
        return `${before}${name}${colon}${tagBackgroundSizes(value)}`;
      }
      return whole;
    },
  );
}

/** The properties of `NEVER_NEGATIVE`, as a sheet names them, and the shorthands of them. */
const NEVER_NEGATIVE_NAME =
  /^(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|padding(?:-.+)?|font-size|line-height|border(?:-(?:top|right|bottom|left|inline|block)(?:-start|-end)?)?|border(?:-.+)?-(?:width|radius)|outline(?:-width)?|gap|row-gap|column-gap|grid-(?:row-|column-)?gap|flex|flex-basis|flex-grow|flex-shrink|aspect-ratio|background-size)$/;

const NEGATIVE = /^-(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:%|[a-z]+)?$/i;

/** A value's negatives at its top level, other than -0, with the unit that says they were written. */
function tagNegatives(value) {
  let depth = 0;
  let out = '';
  // `!` too, so a priority written against the value, `-1px!important`, leaves the value bare.
  for (const token of value.split(/(\/\*[\s\S]*?\*\/|\s+|,|\(|\)|!)/)) {
    if (token === '(') depth++;
    else if (token === ')') depth--;
    const negative = depth === 0 && NEGATIVE.test(token) && parseFloat(token) !== 0;
    out += negative ? `${parseFloat(token)}__negative` : token;
  }
  return out;
}

/** A `background`'s negatives in each layer's size: what follows the layer's `/`. */
function tagBackgroundSizes(value) {
  return splitTopLevel(value, ',')
    .map((layer) => {
      // More than one slash is no layer at all: left as written, for the parser to refuse.
      const [placed, size, ...more] = splitTopLevel(layer, '/');
      return size === undefined || more.length > 0 ? layer : `${placed}/${tagNegatives(size)}`;
    })
    .join(',');
}

/** `value` split at each `separator` outside parentheses, comments and quotes. */
function splitTopLevel(value, separator) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const skip = value.slice(i).match(/^(?:\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/);
    if (skip) {
      i += skip[0].length - 1;
      continue;
    }
    if (value[i] === '(') depth++;
    else if (value[i] === ')') depth--;
    else if (value[i] === separator && depth === 0) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}

/** Whether a property's bare numbers other than 0 are an error: every length but line-height. */
const takesUnits = (name) =>
  name !== 'line-height' && (kindOf(name) === 'length' || UNIT_SHORTHANDS.has(name));

/** Lengths `kindOf` does not name, whose values are one or more lengths. */
const UNIT_SHORTHANDS = new Set([
  'vertical-align',
  'grid-template-columns',
  'grid-template-rows',
  'grid-auto-columns',
  'grid-auto-rows',
  'translate',
  'gap',
  'inset',
  'inset-inline',
  'inset-block',
  'margin-inline',
  'margin-block',
  'padding-inline',
  'padding-block',
  'border-width',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-inline',
  'border-inline-start',
  'border-inline-end',
  'border-block',
  'border-block-start',
  'border-block-end',
  'outline',
  'border-inline-width',
  'border-block-width',
  'border-radius',
  'transform-origin',
  'background-size',
  'background-position',
  'background-position-x',
  'background-position-y',
]);

/** A value's top-level bare numbers, other than 0, with the unit that says they had none. */
function tagBareNumbers(value) {
  let depth = 0;
  let out = '';
  // A calc() of numbers alone is a number too: `-inset-[3]` is `calc(3 * -1)`.
  const numeric = value.replace(/calc\(([-+*/\d.\s]+)\)/gi, (whole, inside) => {
    const result = arithmetic(inside);
    return result === null ? whole : String(result);
  });
  for (const token of numeric.split(/(\s+|,|\(|\))/)) {
    if (token === '(') depth++;
    else if (token === ')') depth--;
    const bare = depth === 0 && /^[+-]?(\d+\.?\d*|\.\d+)$/.test(token) && Number(token) !== 0;
    out += bare ? `${token}__unitless` : token;
  }
  return out;
}

/** Plain-number arithmetic: `3 * -1`. Null for anything with more than numbers in it. */
function arithmetic(text) {
  if (!/^[-+*/\d.\s]+$/.test(text)) return null;
  const result = Function(`"use strict"; return (${text});`)();
  return Number.isFinite(result) ? Math.round(result * 1000) / 1000 : null;
}

function flatten(source, context, recover) {
  const unchanged = { code: source, lineOf: (line) => line, warnings: [] };
  if (!nests(source)) return unchanged;
  try {
    // Nesting is the only feature asked to be lowered. A browser target lowered everything that
    // browser lacked as well: the media range syntax became 'not' queries, which are refused, and
    // a colour became a list of fallbacks, so a sheet read differently for having a media query.
    //
    // `translate`, `rotate` and `scale` are hidden from it as custom properties, because its
    // printer folds them into a `transform` in the same block: in the wrong order, and dropping
    // them outright when `transform` comes second. They are separate properties, and the engine
    // composes them itself.
    const hidden = source.replace(INDIVIDUAL_TRANSFORM, `$1${HIDDEN_TRANSFORM}$2$3`);
    const lowered = lightning.transform({
      filename: `${context}.css`,
      code: Buffer.from(hidden),
      include: lightning.Features.Nesting,
      // A rule that does not parse inside one that does, `@keyframes` in a style rule: dropped
      // here where the sheet is one to go on with, or the rules nested beside it stay nested
      // and are lost with it. Its warning is handed on, as nothing of it is left to warn of.
      errorRecovery: recover,
      // The lowered text is printed afresh, so its lines are not the sheet's. The map says which
      // line each came from, so an error can still name the line somebody wrote.
      sourceMap: true,
    });
    return {
      code: lowered.code.toString().replaceAll(HIDDEN_TRANSFORM, ''),
      lineOf: sourceLines(lowered.map),
      warnings: lowered.warnings,
    };
  } catch {
    // Left to the real pass, which says where the syntax error is rather than that there is one.
    return unchanged;
  }
}

/** Base64's alphabet, which a source map's VLQ digits are written in. */
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * The source line of each printed line, read off a source map, as a function from a printed line
 * to the line it came from (both from 1). Only lines matter here, so each segment is read for its
 * third field and the rest skipped. Read by hand because the compiler also runs in a browser,
 * where a map comes back as bytes and there is no package to read it with.
 */
function sourceLines(map) {
  if (!map) return (line) => line;
  const { mappings } = JSON.parse(typeof map === 'string' ? map : new TextDecoder().decode(map));
  const lines = [];
  let source = 0;
  for (const printed of mappings.split(';')) {
    let first;
    for (const segment of printed.split(',')) {
      const fields = vlq(segment);
      if (fields.length < 4) continue;
      source += fields[2];
      first ??= source;
    }
    // A printed line with no segment of its own continues the one above it.
    lines.push(first ?? lines.at(-1) ?? 0);
  }
  return (line) => (lines[line - 1] ?? lines.at(-1) ?? 0) + 1;
}

/** One source map segment's fields, decoded from base64 VLQ. */
function vlq(segment) {
  const fields = [];
  let value = 0;
  let shift = 0;
  for (const character of segment) {
    const digit = BASE64.indexOf(character);
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
      continue;
    }
    fields.push(value & 1 ? -(value >>> 1) : value >>> 1);
    value = 0;
    shift = 0;
  }
  return fields;
}

/**
 * Whether a sheet nests a rule in a rule, which `flatten` lowers: an `&`, or a block opening inside
 * a style rule's block. A style rule inside an at-rule, `@media (width > 1px) { .a { ... } }` or a
 * `@keyframes` step, is not nesting, and nor is `@media` inside `@layer` or `@media`. A
 * `@keyframes` inside another at-rule is sent to `flatten` all the same, as it is lightningcss
 * that puts the keyframes of one name written in several layers in the layers' order.
 *
 * A sheet sent to `flatten` that did not need it is not only parsed once more: lightningcss's
 * printer folds an equal `padding-inline-start` and `padding-inline-end` into `padding-inline`,
 * which is left and right, so a pair written logical came out physical for the sheet having a
 * `@media` rule in it. A nested sheet kept from it is a rule that silently never matches, so a
 * comment, a string, an unquoted url and an escaped character are stepped over, as a brace in one
 * opens or closes no block.
 */
function nests(source) {
  // For each open block, whether it is an at-rule's.
  const open = [];
  let prelude = 0;
  for (let i = 0; i < source.length; i = skipOver(source, i) + 1) {
    const character = source[i];
    if (character === '&') return true;
    if (character === ';' || character === '}') prelude = i + 1;
    if (character === '}') open.pop();
    if (character !== '{') continue;
    const head = source
      .slice(prelude, i)
      .replace(/\/\*[\s\S]*?(\*\/|$)/g, '')
      .trimStart();
    if (open.includes(false)) return true;
    if (open.length > 0 && /^@(-[a-z]+-)?keyframes\b/i.test(head)) return true;
    open.push(head.startsWith('@'));
    prelude = i + 1;
  }
  return false;
}

/**
 * The last index of the comment, string, unquoted `url()` or escaped character that starts at `i`,
 * or `i`.
 */
function skipOver(source, i) {
  const character = source[i];
  if (character === '\\') return i + 1;
  if (character === 'u' || character === 'U') return urlEnd(source, i);
  if (character === '/' && source[i + 1] === '*') {
    const end = source.indexOf('*/', i + 2);
    return end === -1 ? source.length : end + 1;
  }
  if (character !== '"' && character !== "'") return i;
  let at = i + 1;
  while (at < source.length && source[at] !== character) at += source[at] === '\\' ? 2 : 1;
  return at;
}

/**
 * The `)` of the unquoted `url()` that starts at `i`, or `i`. An unquoted url runs to its `)`, so
 * an `&` or a `/*` in it is the url's. A quoted one is a string, which `skipOver` steps over.
 */
function urlEnd(source, i) {
  const url = /^url\(\s*(?=[^\s"'])/i.exec(source.slice(i, i + 64));
  if (!url) return i;
  let at = i + url[0].length;
  while (at < source.length && source[at] !== ')') at += source[at] === '\\' ? 2 : 1;
  return at;
}

/** A `translate`, `rotate` or `scale` declaration's name, and what comes before and after it. */
const INDIVIDUAL_TRANSFORM = /([{;\s])(translate|rotate|scale)(\s*:)/g;
const HIDDEN_TRANSFORM = '--ng-native-individual-';

module.exports = {
  CHANNEL_SPACES,
  channelArguments,
  compileCss,
  CssUnsupported,
  deferHslToken,
  derivedToken,
  linear,
  markUnitless,
  opacityOf,
  platformColor,
};
