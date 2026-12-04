/**
 * Runtime half of the CSS system: selector matching and the cascade.
 *
 * All the expensive work happened at build time (parsing, longhand expansion, value conversion,
 * specificity maths, sorting), so this only walks a pre-sorted rule list and merges. It is
 * framework-agnostic and knows nothing about Angular.
 */
import {
  type HueMethod,
  type MixSide,
  type MixSpace,
  type Rgba,
  mixChannels,
  mixColours,
} from './color-mix.ts';
import {
  type BackgroundLayers,
  BACKGROUND_PLACING,
  backgroundLayers,
  imagelessLayer,
} from './background-layers.ts';
import { transformMathRefused } from './inline-transform.ts';
import {
  MATH_FUNCTION,
  mathNumber,
  mathRefused,
  mathValue,
  NEVER_NEGATIVE,
  rounded,
  splitOutside,
  type MathValue,
} from './css-math.ts';
import { BROWSER_STYLES, ELEMENT_STYLES } from './element-styles.ts';
import { type Channel, relativeColour } from './relative-colour.ts';
import type { Keyframe } from './transition.ts';

/** One `[name]` or `[name op "value"]` test. */
export interface AttributeTest {
  readonly name: string;
  /** Absent means a presence test. */
  readonly operator?: 'equal' | 'prefix' | 'suffix' | 'substring' | 'includes' | 'dash-match';
  readonly value?: string;
  /** The `i` flag: the value is compared without case, and is written here in lower case. */
  readonly insensitive?: true;
  /**
   * A control's state, `:checked` or `:indeterminate` in a sheet read as a browser reads it: the
   * state a package keeps for the node where it keeps one (`Engine.setControlState`), and the prop
   * of the name where it does not.
   */
  readonly state?: true;
}

export interface Compound {
  readonly type?: string;
  readonly id?: string;
  /** `:root`: the node at the top of the tree. */
  readonly root?: true;
  readonly classes: readonly string[];
  readonly attributes?: readonly AttributeTest[];
  /** `:is()` / `:where()` arguments: the compound matches if any of these do. */
  readonly is?: readonly (readonly Compound[])[];
  /**
   * `:is()` / `:where()` with an argument of more than a compound, `:is(.a + .b)`, once for each
   * written: the node is the last element of one of these. Read only where `is` is set, which
   * the compiler sets beside it, so a compound with no `:is()` pays nothing for it.
   */
  readonly isComplex?: readonly (readonly ComplexSelector[])[];
  /** `:not()` arguments: the compound matches only if none of these do. */
  readonly not?: readonly Compound[];
  /**
   * `:not()` with an argument of more than a compound: the node is the last of none of these.
   * Read only where `not` is set, as `isComplex` is.
   */
  readonly notComplex?: readonly ComplexSelector[];
  /** `:host`: the node must be the host of the component whose sheet is being evaluated. */
  readonly host?: true;
  /** `:host-context()`, once for each written: the host, or one of its ancestors, must match it. */
  readonly hostContext?: readonly Compound[];
  /**
   * `:is(<compound> *)`: every one of these must match some ancestor, the node itself excluded.
   * What Tailwind's `group-*` variants compile to.
   */
  readonly ancestors?: readonly Compound[];
  /**
   * `:is(<compound> > *)`: every one of these must match the node's parent. What Tailwind's `*:`
   * variant compiles to.
   */
  readonly parents?: readonly Compound[];
  /** Interaction state the engine tracks: see `InteractionState`. */
  readonly pseudo?: readonly InteractionState[];
  /**
   * `:first-child` and its family, reduced to the counting tests CSS defines them as. More than
   * one because `:only-child` is two: first from the start and first from the end.
   */
  readonly nth?: readonly NthTest[];
  /** `:empty`: no children at all, text included. */
  readonly empty?: true;
  /**
   * What a `::ng-deep` is written after: an element of the component the sheet is of, or its
   * host. A rule with one is for what is under it, in other components' views too.
   */
  readonly own?: true;
  /** `:has()`: every one of these must find a match beneath the node. */
  readonly has?: readonly HasTest[];
}

/**
 * The pseudo-classes the engine answers from what it is told of the node: `:focus` and
 * `:focus-visible` from the native focus events, `:focus-within` from those of what is inside,
 * `:active` from the responder, and `:hover` from the pointer events of a view that opts in.
 */
export type InteractionState = 'focus' | 'active' | 'hover' | 'focus-visible' | 'focus-within';

/** One `:has()`: some element beneath the node, or some child of it, matches one of `any`. */
export interface HasTest {
  /** `:has(> x)`: a child, not any descendant. */
  readonly child?: true;
  readonly any: readonly Compound[];
  /**
   * Arguments that are more than one compound for a descendant or a child, `:has(+ .a)` or
   * `:has(.a > .b)`: some element related to the node by one of these is its last.
   */
  readonly relative?: readonly RelativeSelector[];
}

/** Compounds joined by combinators, matched leftwards from the last as a rule's are. */
export interface ComplexSelector {
  readonly compounds: readonly Compound[];
  /** Between compounds; length is `compounds.length - 1`. */
  readonly combinators: readonly Combinator[];
}

/**
 * A `:has()` argument, which starts at the node it is asked of: `combinators[0]` joins that node
 * to `compounds[0]`, and each one after joins the compound before it to the next.
 */
export interface RelativeSelector {
  readonly compounds: readonly Compound[];
  readonly combinators: readonly Combinator[];
}

/** `an + b`, counted from the start unless `fromEnd`. */
export interface NthTest {
  readonly a: number;
  readonly b: number;
  readonly fromEnd?: true;
  /** Counted among the siblings with the node's own element name: `:nth-of-type()`. */
  readonly ofType?: true;
}

export type Combinator = 'descendant' | 'child' | 'next-sibling' | 'later-sibling';

export interface StyleRule {
  readonly compounds: readonly Compound[];
  /** Between compounds; length is `compounds.length - 1`. */
  readonly combinators: readonly Combinator[];
  readonly specificity: number;
  /** Written with `::ng-deep`: for what is under its component, in other components' views too. */
  readonly deep?: true;
  /**
   * The cascade layer the rule is in, as its place in its sheet's `layers`, or nothing for a rule
   * in no layer, which beats every layered one whatever their specificity.
   */
  readonly layer?: number;
  readonly order: number;
  readonly declarations: Readonly<Record<string, unknown>>;
  readonly important?: Readonly<Record<string, unknown>>;
  /** Custom properties this rule defines, pre-converted into every form a use site might want. */
  readonly tokens?: Readonly<Record<string, TokenValue>>;
  /** The names among `tokens` declared `!important`, which beat every plain one. */
  readonly importantTokens?: readonly string[];
  /** Declarations whose value is a `var()`, resolved once the token map is known. */
  readonly deferred?: readonly DeferredDeclaration[];
  /**
   * The corners and edges the rule's plain declarations wrote, in the order it wrote them, where
   * it wrote one in both its logical form and its physical one. The cascade settles the two as
   * one property, and a value settled on device is in a list of its own, with no order between
   * it and the rest.
   */
  readonly sides?: readonly string[];
  /** The same for the rule's important declarations. */
  readonly importantSides?: readonly string[];
  /**
   * The background placing props among the plain declarations that a repeating gradient's tile
   * wrote, rather than the author, each to what the rule places without the tile: a `background`
   * shorthand's own list, or null where the rule places nothing itself, so what a weaker rule
   * placed stands. An ordinary image that wins over the tile takes these away (`TilePlacing`).
   */
  readonly tiled?: Readonly<Record<string, readonly unknown[] | null>>;
  /** The same for the rule's important declarations. */
  readonly importantTiled?: Readonly<Record<string, readonly unknown[] | null>>;
  /** The media query guarding this rule, if any. */
  readonly condition?: MediaCondition;
  /** Memo of the last condition evaluation, and the conditions version it was made against. */
  activeAt?: number;
  active?: boolean;
}

/** A feature whose value is a keyword the device answers, rather than a measurement. */
export type KeywordFeature =
  | 'orientation'
  | 'prefers-color-scheme'
  | 'prefers-reduced-motion'
  | 'direction'
  | 'hover'
  | 'any-hover'
  | 'pointer'
  | 'any-pointer';

/** The pointer features, by the condition each reads, and what a phone answers without one. */
const POINTER_FEATURES: Readonly<Record<string, readonly [keyof Conditions, string]>> = {
  hover: ['hover', 'none'],
  'any-hover': ['anyHover', 'none'],
  pointer: ['pointer', 'coarse'],
  'any-pointer': ['anyPointer', 'coarse'],
};

function pointerFeature(conditions: Conditions, feature: string): unknown {
  const [key, phone] = POINTER_FEATURES[feature]!;
  return conditions[key] ?? phone;
}

export type MediaCondition =
  | { readonly all: readonly MediaCondition[] }
  | { readonly any: readonly MediaCondition[] }
  | {
      readonly feature: 'width' | 'height';
      readonly op: 'gt' | 'gte' | 'lt' | 'lte' | 'eq';
      readonly value: number;
    }
  | {
      /** `direction` is not a media feature: it is what `:dir()` asks, of the app as a whole. */
      readonly feature: KeywordFeature;
      readonly value: string;
    };

/** What media queries are evaluated against. Pushed in by the host: the engine imports no RN. */
export interface Conditions {
  readonly width: number;
  readonly height: number;
  readonly colorScheme: 'light' | 'dark';
  /**
   * The user asked for less animation. Optional because it is a preference rather than a
   * measurement: an app that never asks the platform gets `no-preference`, which is what a
   * platform that cannot answer means anyway.
   */
  readonly reducedMotion?: boolean;
  /**
   * The system text size, as a multiplier: `PixelRatio.getFontScale()`. What native text scales
   * by; the engine scales the line box it keeps for a single-line iOS text input by it too.
   * Optional, and 1 when absent. A change reaches that line box when text is measured again
   * (`Engine.remeasureText`), which `watchConditions` does after it.
   */
  readonly fontScale?: number;
  /**
   * The screen's pixels in a point: `PixelRatio.get()`. Nothing in the engine reads it; a
   * package answering a page's `devicePixelRatio` does. Optional, and 1 when absent.
   */
  readonly pixelRatio?: number;
  /**
   * The direction the app is laid out in, which is the device's unless the app forced one:
   * `I18nManager.isRTL`. Optional, and left to right when absent. It decides which physical
   * corner or edge a logical one is, where an element has both and no `direction` of its own.
   */
  readonly direction?: 'ltr' | 'rtl';
  /**
   * Whether the primary pointer can hover, and how fine it is: `(hover)` and `(pointer)`. A
   * desktop answers `hover` and `fine`. Optional, and a phone's `none` and `coarse` when absent.
   */
  readonly hover?: 'hover' | 'none';
  readonly pointer?: 'fine' | 'coarse' | 'none';
  /** The same of any pointer the device has: `(any-hover)` and `(any-pointer)`. */
  readonly anyHover?: 'hover' | 'none';
  readonly anyPointer?: 'fine' | 'coarse' | 'none';
}

/** A run of CSS whitespace: spaces, tabs, newlines, carriage returns and form feeds, and no other. */
export const CSS_SPACE = /[ \t\n\r\f]+/;

/** A custom property's value, in each form it can legally take. Absent forms are unusable. */
/**
 * A colour only the platform resolves, `platform-color(link)` or a system colour, held by its
 * names, which the engine turns into the shape each platform reads (`Engine.color`). It has no
 * channels here, so nothing can mix, fade or shade it, or draw it in a gradient or a shadow.
 */
export interface PlatformColour {
  readonly platformColor: readonly string[];
}

export const isPlatformColour = (value: unknown): value is PlatformColour =>
  typeof value === 'object' &&
  value !== null &&
  Array.isArray((value as Partial<PlatformColour>).platformColor);

export interface TokenValue {
  /**
   * A whole `font` shorthand's longhands, `fontFamily`, `fontSize`, `fontStyle`, `fontWeight` and
   * `lineHeight`, for `font: var()`: Taiga UI's typography. A size or a family read from another
   * token is a marker the node works out.
   */
  readonly font?: Readonly<Record<string, unknown>>;
  /** Points, a percentage, or a length in em or a viewport unit worked out where it is used. */
  readonly length?: number | string | { readonly __defer: DeferredEm };
  /** An angle, in degrees whatever unit it was written in. */
  readonly angle?: number;
  /** A time, in milliseconds whatever unit it was written in. */
  readonly time?: number;
  /** A colour, or one only the platform resolves, by name: `platform-color(link)`, `LinkText`. */
  readonly color?: string | PlatformColour;
  /**
   * The token holding a platform colour that one made of others, `color-mix(in srgb, var(--x)
   * 50%, white)`, was worked out of, which leaves it with no value: what a warning names.
   */
  readonly platformColourIn?: string;
  readonly keyword?: string;
  readonly number?: number;
  /** A font weight, as the string `fontWeight` takes. */
  readonly weight?: string;
  /** The first family of a font stack. A single word is read from `keyword` instead. */
  readonly family?: string;
  /**
   * A bare number as a line-height: a multiple of the font size, settled where it is used. A
   * length is read from `length` instead.
   */
  readonly lineHeight?: { readonly __defer: DeferredDeclaration['compute'] };
  /**
   * Two to four lengths, which a shorthand of sides or corners takes a value each from:
   * `padding: var(--list-padding)` of `--list-padding: 0.25rem 0.5rem`.
   */
  readonly lengths?: readonly (number | string)[];
  /**
   * The same where a part is a `var()`, each such part as the alias a token that is one is:
   * `0 var(--modal-padding) var(--modal-padding)`. Worked out into `lengths` where it is defined.
   */
  readonly deferredLengths?: readonly (number | string | TokenValue)[];
  /**
   * What a stylesheet's token is as the layers of a `background`, where it is several words or a
   * gradient the device has no parser for: `center / cover`, `linear-gradient(...)`.
   */
  readonly background?: BackgroundLayers;
  /** A whole shadow list, in the processed shape `boxShadow` takes. */
  readonly shadow?: readonly unknown[];
  /** One filter function, as the one-entry list `filter` takes: a slot of Tailwind's filters. */
  readonly filter?: readonly unknown[];
  /** One transform function, as the one-entry list `transform` takes: a 3D rotation or skew. */
  readonly transform?: readonly unknown[];
  /** One font variant, as the one-entry list `fontVariant` takes: a numeric variant's slot. */
  readonly fontVariant?: readonly string[];
  /** Bare colour channels as `rgb()` reads them, 0 to 255: `13, 110, 253` or `100% 0% 0%`. */
  readonly channels?: readonly number[];
  /** The same as `hsl()` reads them: degrees, then saturation and lightness as fractions. */
  readonly hslChannels?: readonly number[];
  /** A transition's curve, as the cubic-bezier control points a timing keyword stands for. */
  readonly easing?: readonly number[];
  /** A whole animation, as the spec the engine plays: `--animate-spin`. */
  readonly animation?: Readonly<Record<string, unknown>>;
  /**
   * Defined as a colour made of other tokens: `rgba(var(--channels), <alpha>)`, or a `color-mix()`
   * of one. Settled on the node that defines it, as an `hsl` one is.
   */
  readonly deferredColour?: ColourExpression;
  /**
   * Defined as arithmetic of other tokens, `calc(var(--spacing) * 4)`, read as a length and as a
   * number. Settled on the node that defines it, as an `hsl` one is.
   */
  readonly deferredCalc?: readonly CalcMarker[];
  /** Worked out from `deferredCalc`: below zero it is clamped where used, not invalid there. */
  readonly fromMath?: true;
  /**
   * Defined as another token, `var(--name)`. Resolved on the node that defines it, against the
   * tokens in scope there, and passed down resolved - which is what a browser does.
   */
  readonly alias?: string;
  /** What an alias becomes when the token it names is not defined. */
  readonly fallback?: TokenValue;
  /**
   * Defined as `hsl(var(--h), var(--s), var(--l))`, or `hsla()` with an alpha: how Bulma writes
   * every colour. Resolved into `color` on the node that defines it, alongside its aliases, so a
   * use site never has to know a token was ever built this way.
   */
  readonly hsl?: {
    readonly h: HslChannel;
    readonly s: HslChannel;
    readonly l: HslChannel;
    readonly alpha?: HslChannel;
    /** Written with commas, whose saturation and lightness are percentages alone. */
    readonly legacy?: true;
  };
}

/** One channel of an `hsl()` token: settled at build time, or a token to read at match time. */
export type HslChannel = number | { readonly reference: string; readonly fallback?: number };

/** The forms a token can be read in: one per kind of value a use site can need. */
export type TokenKind =
  | 'length'
  | 'color'
  | 'keyword'
  | 'number'
  | 'weight'
  | 'family'
  | 'lineHeight'
  | 'shadow'
  | 'filter'
  | 'transform'
  | 'fontVariant'
  | 'channels'
  | 'hslChannels'
  | 'easing'
  | 'time'
  | 'animation'
  | 'display'
  | 'font';

/**
 * Where a form a token does not have can be read from instead. A length is already a
 * line-height and a single word is already a family, so neither is stored twice in every token
 * that happens to be one. The compiler reads fallbacks with the same table.
 */
const STAND_IN: Partial<Record<TokenKind, keyof TokenValue>> = {
  lineHeight: 'length',
  family: 'keyword',
};

function formOf(token: TokenValue | undefined, kind: TokenKind): unknown {
  if (!token) return undefined;
  // A display is a word, read as one native has where it is used: see `displayOf`. Two words,
  // `inline flex`, are a family when the stylesheet wrote them, as a font stack's first name is.
  if (kind === 'display') return token.keyword ?? token.family;
  const stand = STAND_IN[kind];
  return token[kind] ?? (stand ? token[stand] : undefined);
}

export interface DeferredDeclaration {
  /**
   * The React Native style properties this lands in. Usually one, but a four-sided shorthand is
   * unambiguous given a single-valued token, so `padding: var(--gap)` writes all four.
   */
  readonly props: readonly string[];
  /**
   * `background: var()`: the token may hold gradients over a colour, so `props` names the image
   * beside the colour and each is written from its own part of the token. See `layersOf`.
   * `'images'` for `background-image: var()`, which takes the token's images alone, and none
   * where the token has a colour.
   */
  readonly layers?: true | 'images';
  /**
   * `background: linear-gradient(...), var(--x)`: the layers written over the token, by prop, the
   * images and where a stylesheet places them, which are drawn with it, or not at all where it
   * makes the shorthand invalid.
   */
  readonly over?: Readonly<Record<string, readonly unknown[]>>;
  /**
   * The placing props a repeating gradient's tile later in the same rule wrote over, which this
   * places an ordinary image by where one wins over the tile's: see `TilePlacing`.
   */
  readonly underTile?: readonly string[];
  /** The fallback of such a token as a token, for what it makes of the last layer. */
  readonly fallbackLayer?: TokenValue;
  /**
   * `inherit`, written for these props: each is the parent's value for it, or nothing where the
   * parent has none.
   */
  readonly inherit?: true;
  /** The element a bound declaration is on, by name, for a message about it to say. */
  readonly on?: string;
  /** A `var()` reference. Exactly one of this and `compute` is present. */
  readonly kind?: TokenKind;
  readonly reference?: string;
  /**
   * The tokens a fallback that is itself a `var()` names, tried in turn when `reference` is not
   * defined: `var(--a, var(--b, green))` is `--a`, then `--b`, then `green`.
   */
  readonly alternatives?: readonly string[];
  readonly fallback?: unknown;
  /**
   * A fallback made of other tokens, `var(--missing, calc(var(--gap) * 2))`, worked out from the
   * tokens in scope where it is used, as a browser substitutes it there.
   */
  readonly fallbackToken?: TokenValue;
  /** A written `fallback` that is a math function's result, which is clamped, not invalid. */
  readonly fallbackMath?: true;
  /**
   * What to write when the reference resolves, whatever it resolves to: `flex: var(--grow)` sets a
   * shrink of 1 and a basis of 0%, but only when there is a grow for them to go with.
   */
  readonly whenSet?: unknown;
  /**
   * What to write when the reference resolves to nothing: the property's initial value, which is
   * what a browser gives a property whose `var()` cannot be substituted. Only where it differs
   * from leaving the property out: `flex-shrink` starts at 1 in CSS and at 0 in Yoga.
   */
  readonly unset?: unknown;
  /**
   * For a colour built from `channels`, the token its alpha comes from:
   * `rgba(var(--bs-primary-rgb), var(--bs-bg-opacity))`. A written alpha is an `adjust` instead.
   */
  readonly alpha?: { readonly reference: string; readonly fallback?: number };
  /** For a colour built from `channels`, read through `hsl()` rather than `rgb()`. */
  readonly space?: ChannelSpace;
  /**
   * A gradient whose stops are custom properties, filled in once a node's tokens are known. What
   * a utility framework's `from-*` and `to-*` classes compile to, since the class that paints the
   * gradient is not the class that supplies its colours.
   */
  readonly gradient?: GradientTemplate | readonly GradientTemplate[];
  /**
   * A band of the box from side to side whose edges are tokens, `clipBand` as a library's sheet
   * writes it for a slider: each edge a percentage, or a token with the percentage beside it.
   */
  readonly band?: readonly BandEdge[];
  /**
   * Arithmetic around the reference, settled at build time. `value * scale + offset`, then no
   * smaller than `floor`. What `calc(var(--x) + 12px)` and `max(var(--x), 16px)` become.
   */
  readonly adjust?: {
    readonly scale?: number;
    readonly offset?: number;
    readonly floor?: number;
    /**
     * A percentage the length is added to, `calc(100% - var(--x))`: written as that sum, which
     * the engine works out once the box the percentage is of has been laid out.
     */
    readonly percent?: number;
    /** A line height's arithmetic that is a number: the offset is added to the multiple. */
    readonly multiple?: true;
    /**
     * The reference is multiplied by a length, so it is a number: `calc(var(--n) * 1px)`. Without
     * this it is a length, and a number token is no such thing, as CSS types a calc().
     */
    readonly number?: true;
    /**
     * A fraction to multiply the resolved colour's alpha by. What
     * `color-mix(in oklab, var(--x) 90%, transparent)` becomes, which is Tailwind's `/90`.
     */
    readonly alpha?: number;
  };
  /** Declared `!important`: ranked with the important declarations, not the plain ones. */
  readonly important?: true;
  /**
   * A length relative to the viewport or to the font size in scope, plus an absolute `offset`
   * when it came from a sum: `calc(1.375rem + 1.5vw)` is 1.5vw with 22 added.
   */
  readonly compute?: {
    readonly unit: 'em' | 'vw' | 'vh' | 'vmin' | 'vmax';
    readonly factor: number;
    readonly offset?: number;
    /**
     * A unitless line-height: the node renders `factor` em, and what it hands down is the number,
     * which each text under it multiplies its own font size by. See `LineHeightMultiple`.
     */
    readonly multiple?: true;
  };
  /**
   * A structured value - a transform list, a shadow, a filter - with lengths like `compute`'s
   * somewhere inside it, each marked `{ __defer: compute }`. Filled in where it is used.
   */
  readonly within?: unknown;
  /** A `border` or a side's line with tokens in it, each given its role where it is used. */
  readonly line?: LineTemplate;
}

/**
 * `border: var(--w) var(--s) var(--c)`: which token is the width, the style or the colour cannot be
 * told at build time, so each is given the role its form says on device. `roles` are those the
 * written parts left open; `props` of the declaration are every longhand, which a line its tokens
 * make nothing of unsets.
 */
export interface LineTemplate {
  readonly references: readonly {
    readonly reference: string;
    readonly alternatives?: readonly string[];
    readonly fallback?: TokenValue;
    /** `var(--x,)`: nothing at all when the token is unset. */
    readonly empty?: true;
    /** `calc(var(--w) * 2)`: the arithmetic that makes the token the width, and only that. */
    readonly adjust?: DeferredDeclaration['adjust'];
  }[];
  readonly roles: readonly ('width' | 'style' | 'color')[];
  readonly widths: readonly string[];
  readonly colors: readonly string[];
  /** `color-mix(in srgb, var(--tint) 35%, transparent)`: the colour, written as a function. */
  readonly colour?: unknown;
  readonly style?: string;
  /** Each side's own style, which the line's style is written to as well: see `settleBorders`. */
  readonly marks?: readonly string[];
}

/**
 * A colour a deferred value is made of: settled at build time, a token, or a `color-mix()` of two
 * such, worked out once the tokens are known. What a gradient stop, a shadow's colour or a colour
 * property with a `var()` in a mix becomes.
 */
export type ColourExpression =
  | { readonly color: string }
  | {
      readonly reference: string;
      readonly alternatives?: readonly string[];
      readonly fallback?: string;
      /** A fallback made of other tokens, worked out from the tokens where it is used. */
      readonly fallbackToken?: TokenValue;
      /**
       * A shadow's `var(--x,)` with no colour beside it, which holds the colour or the word
       * `inset`: currentcolor when it is `inset` or unset.
       */
      readonly orInset?: true;
    }
  | {
      /** A token of bare channels, as `rgba(var(--channels), <alpha>)` reads it. */
      readonly channels: {
        readonly reference: string;
        readonly fallback?: readonly number[];
        readonly space?: ChannelSpace;
      };
      readonly alpha?: number | { readonly reference: string; readonly fallback?: number };
    }
  | { readonly hsl: NonNullable<TokenValue['hsl']> }
  | {
      /** `oklch(from <colour> <channel> <channel> <channel> [/ <alpha>])`. */
      readonly relative: {
        readonly space: MixSpace;
        readonly from: ColourExpression;
        readonly channels: readonly [Channel, Channel, Channel];
        readonly alpha?: Channel;
      };
    }
  | {
      readonly mix: {
        readonly space: MixSpace;
        readonly hue?: HueMethod;
        readonly a: ColourExpression;
        readonly aPercentage?: MixShare;
        readonly b: ColourExpression;
        readonly bPercentage?: MixShare;
      };
    };

/**
 * The share of a colour in a mix: a percentage, or a token multiplied into one, as
 * `calc(var(--opacity) * 100%)` is the token times a hundred, with the number the token falls
 * back to where it wrote one.
 */
export type MixShare =
  number | { readonly reference: string; readonly scale: number; readonly fallback?: number };

/** One component's compiled styles, pre-sorted by specificity then source order. */
/**
 * A gradient with holes in it: everything but the stop colours is settled at build time.
 *
 * The shape is React Native's own processed one, so filling it in is a copy with the references
 * resolved rather than a translation.
 */
export interface GradientTemplate {
  readonly type: 'linear-gradient' | 'radial-gradient';
  readonly colorStops: readonly {
    /** The custom property holding this stop's colour. A stop with no colour is not painted. */
    readonly reference?: string;
    /** A colour made from tokens and literals instead, such as a `color-mix()` of one. */
    readonly colour?: ColourExpression;
    readonly positionReference?: string;
    readonly position?: string | number;
  }[];
  /**
   * A radial gradient's centre, by the edges native measures from: each offset written, or a
   * token with what is written beside its name to use when it is not set.
   */
  readonly position?: Readonly<
    Record<
      string,
      string | number | { readonly reference: string; readonly fallback?: string | number }
    >
  >;
}

export interface StyleSheet {
  readonly rules: readonly StyleRule[];
  /**
   * The sheet's cascade layers, each by its name from the outermost layer in, in the order they
   * were first named. A name that starts with a null is a block with no name, which is a layer
   * no other block can name.
   */
  readonly layers?: readonly (readonly string[])[];
  /**
   * `@keyframes` by name. Global within a sheet, as they are within a document; the engine keeps
   * one registry across every sheet it sees, so a name defined in a global stylesheet is usable
   * from a component's.
   */
  readonly keyframes?: Readonly<Record<string, readonly Keyframe[]>>;
  /**
   * Whether any rule here asks about a node's position among its siblings.
   *
   * Said on the sheet because what these cost is not matching but invalidation: adding a row
   * changes what its neighbours match while nothing about those neighbours moved, so the engine
   * has to re-resolve a whole child list when it changes. It only does that where a sheet asks.
   */
  readonly structural?: true;
  /**
   * Some rule is for a generated box, `::before` or `::after`, which only a sheet compiled to
   * draw them has. Said on the sheet so the engine reads the rules of no other for one.
   */
  readonly generated?: true;
  /**
   * Some rule uses `:has()`, so what a node matches can change when something beneath it does.
   * Said on the sheet for the same reason `structural` is: the cost is invalidation, and only a
   * sheet that asks has the engine match a changed node's ancestors again.
   */
  readonly has?: true;
  /**
   * The `@font-face` rules the sheet declares, each `source` the bundler's `require` of the file.
   * The engine does not read them: `loadFonts()` in `@ng-native/expo/fonts` registers them with
   * the platform before mount.
   */
  readonly fonts?: readonly {
    readonly family: string;
    readonly source: unknown;
    readonly weight?: number;
    /** The weights a variable font covers, `font-weight: 100 900`, in place of one `weight`. */
    readonly weightRange?: readonly [number, number];
    readonly style?: string;
    /**
     * The name inside the face's file, which the build reads where it can. SwiftUI finds a face by
     * this name only, and not by the name it is registered under.
     */
    readonly postScriptName?: string;
  }[];
}

/**
 * What one node resolved to. `style` is what it renders with; `inherited` is what its children
 * start from, which is the parent's own `inherited` plus whatever inheritable values this node
 * set. Keeping the two apart is what lets resolution go downwards.
 */
/** What a node's matched rules come to: shared between nodes that match the same way. */
type Styled = Pick<StyleCache, 'style' | 'inherited' | 'tokens' | 'important' | 'tiled'>;

export interface StyleCache {
  epoch: number;
  /**
   * Identity token standing for "the ancestor chain, as far as matching is concerned". A node
   * mints a fresh one whenever it recomputes, and reuses its previous one when it does not, so a
   * descendant can tell whether anything above it moved with a single reference comparison.
   *
   * It has to cover more than the inherited values. `.wrap.dark .label` and
   * `:host-context(.dark) .label` both change what a descendant matches when a class toggles on
   * an ancestor, while nothing inherited changes at all, so watching the inherited map alone
   * leaves those stale.
   */
  context: object;
  /** The parent's `context` this was computed from. */
  parentContext: object;
  /**
   * Identity token standing for what an element under this node could match differently: minted
   * when the node is styled for a change that can alter that, and kept when it is styled again
   * for one that cannot, a custom property of its own or an inherited value from above. An
   * element whose parent's is the one it was last styled under matches the rules it did, so it
   * is styled from those it kept and they are not found again.
   */
  scope: object;
  /** The parent's `scope` this was computed from. */
  parentScope: object;
  /** The rules the node matched, for a styling that finds its parent's `scope` as it was. */
  rules?: readonly StyleRule[];
  /** The conditions version this was resolved under. */
  generation: number;
  style: Record<string, unknown>;
  inherited: Record<string, unknown>;
  /**
   * Custom properties in scope for this node and its descendants. Cascades exactly as inherited
   * values do, and by the same copy-on-write rule, so a subtree that defines none shares one map.
   */
  tokens: Readonly<Record<string, TokenValue>>;
  /**
   * The rules the node matched, kept only while a sheet uses `:has()`: what a node whose
   * subtree changed is compared against, to tell whether it has to be restyled.
   */
  matched?: readonly StyleRule[];
  /**
   * Set once a child takes a value from this node's own style, an `inherit` for a property CSS
   * does not hand down: a change to the node's inline style then restyles it, and its children
   * with it, where otherwise an inline style changes nothing a child resolves to.
   */
  heirs?: true;
  /**
   * The properties a rule declared `!important`, where any did: an inline style is the last of
   * the plain declarations, so for these what the rules say stands over it.
   */
  important?: ReadonlySet<string>;
  /**
   * The background placing a repeating gradient's tile gave the style, each prop to what stands
   * under it (undefined for nothing), where any did: an image the element sets itself wins over
   * the tile's, and is placed by what is under it (`underOwnImage`).
   */
  tiled?: Readonly<Record<string, unknown>>;
}

/** Whether two sets of animated values are the same, key for key. */
function sameValues(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => key in b && a[key] === b[key]);
}

/** What a node animating an inherited property hands its children, as of one commit. */
interface HandedOver {
  epoch: number;
  /** The node's own inherited map the values were laid over. */
  from: Record<string, unknown>;
  values: Readonly<Record<string, unknown>>;
  map: Record<string, unknown>;
}

/**
 * Whether a child is one `:empty` sees. An anchor is a comment on the web, which it does not;
 * nor text of no length, which a binding to nothing leaves behind; nor a box a rule generated,
 * which is not in the tree a selector is matched against.
 */
export function fills(child: StyleTarget): boolean {
  if (child.nodeKind === 'anchor' || (boxesDrawn && isGenerated(child.tag))) return false;
  // A view a package draws in the box, such as its mask or background image, which no template
  // wrote.
  if (child.outsideCascade) return false;
  return child.nodeKind !== 'text' || (child as { nodeText?: string }).nodeText !== '';
}

/** The name a type selector matches a node by. */
const typeOf = (node: StyleTarget): string => node.typeName ?? node.tag;

/** What the matcher needs of a node. The engine's node satisfies this structurally. */
export interface StyleTarget {
  readonly tag: string;
  /** The name a type selector reads, where it is not `tag`: see `EngineNode.typeName`. */
  readonly typeName?: string;
  /** Set on a node of a library's drawing: see `EngineNode.namespace`. */
  readonly namespace?: string;
  readonly parent: StyleTarget | null;
  /**
   * Needed only by the selectors that ask about a node's place among its siblings, which is why
   * it is read through the parent rather than kept as an index: an index would have to be right
   * after every insertion and removal, and this is right by construction.
   */
  readonly childList?: readonly StyleTarget[];
  /**
   * Only elements are counted by the selectors that ask about position. Text is not one, and
   * neither is the anchor a structural directive leaves behind - the same reason a browser does
   * not count a comment. Absent means element, so a hand-built target needs nothing extra.
   */
  readonly nodeKind?: string;
  readonly classes: ReadonlySet<string> | null;
  readonly props: Readonly<Record<string, unknown>>;
  /** Attributes a package keeps apart from props, for selectors alone: see `attributeOf`. */
  readonly keptAttributes?: Readonly<Record<string, string>>;
  /** A control's state a package keeps, by name, for `:checked`: see `Engine.setControlState`. */
  readonly controlStates?: ReadonlyMap<string, boolean>;
  /**
   * Whether `props.style` sets a property children inherit, kept by whoever sets the style so the
   * resolver reads the style only where it can matter. Absent is false.
   */
  readonly inlineInherits?: boolean;
  /**
   * The bound declarations that are a `var()`, `[style.color]="'var(--brand)'"`, as the deferred
   * declarations a rule's would be: settled with the node's tokens, last of its normal ones.
   */
  readonly boundStyle?: readonly DeferredDeclaration[] | null;
  /** A node the engine made, such as the paragraph around loose text: it only inherits. */
  readonly anonymous?: true;
  /**
   * A node the cascade leaves out: no rule matches it and it inherits nothing, so its style is
   * always empty and a change above it never styles it again. Nor is it one of its parent's
   * children to `:empty` or a selector that counts them. Set before the node is attached.
   */
  readonly outsideCascade?: true;
  /** One of HTML's text elements the engine has styles of its own for, such as `strong`. */
  readonly styled?: true;
  /** An element a package says is a browser's, given `BROWSER_STYLES`: see `giveBrowserStyles`. */
  readonly browserStyled?: true;
  /**
   * The sheet this node's own rules come from, which is the sheet of the component whose renderer
   * created it. Read from the node rather than passed in, because a node's ancestors usually
   * belong to other components and must be matched against their own sheets, not this one's.
   */
  readonly templateSheet: StyleSheet | null;
  /**
   * The sheet of the component this node is the *host* of, if it is one. Distinct from `templateSheet`,
   * which is the sheet of the component that *created* it: a host node is created by the parent,
   * so those two are always different sheets and `:host` needs the second.
   */
  hostSheet: StyleSheet | null;
  /**
   * Custom properties set on the node itself, `[style.--tint]` or `style="--tint: red"`, already
   * converted (`inline-token.ts`). In scope for its own rules and its descendants', and stronger
   * than any rule's, as inline style is on the web. Absent on a hand-built target.
   */
  readonly customProperties?: Readonly<Record<string, TokenValue>> | null;
  /** Memo slot, owned by the resolver. */
  styleCache: StyleCache | null;
  /** Set when something that could change what this node matches has changed. */
  styleDirty: boolean;
  /**
   * Set when what this node matches, or a custom property it holds, may have changed, and nothing
   * that an element under it is matched by: the node is matched and styled again, and those under
   * it are styled from the rules they matched. Absent on a hand-built target.
   */
  ownDirty?: boolean;
  /**
   * Set when something beneath this node changed and a sheet uses `:has()`: the node is matched
   * again, and restyled only if the rules it matches came out different. Absent on a hand-built
   * target.
   */
  hasDirty?: boolean;
  /**
   * Set by the engine when the node's own interaction state changed and nothing else about it
   * did: a press began or ended on it or under it. It is matched again, and keeps the style it
   * has, and everything under it, when it matches the rules it did. Not for an element a rule
   * asks about from another one, which is restyled: see `usesActive`.
   *
   * Set as well when its place among its siblings changed and nothing else about it did, which
   * is the same case: what it is asked about from another element is `placeReadElsewhere`.
   */
  stateDirty?: boolean;
  /** `:focus`. Set by the engine from the native focus and blur events. */
  focused?: boolean;
  /**
   * `:active`. Set by the engine on the responder and every one of its ancestors, because a press
   * activates the whole chain on the web too, not only the deepest element under the finger.
   */
  active?: boolean;
  /** `:hover`. Set by the engine from a mouse, trackpad or pencil entering the node, never a finger. */
  hovered?: boolean;
  /** `:focus-within`. Set by the engine on the focused node and every one of its ancestors. */
  focusWithin?: boolean;
  /** `:focus-visible`. Set by the engine on a focused node the host says the keyboard focused. */
  focusVisible?: boolean;
}

/**
 * Properties CSS inherits that mean something on native.
 *
 * RN does not inherit these: a `color` on a view has no effect on a text inside it, only a text
 * inside a text inherits. CSS authors expect otherwise, and a stylesheet written against that
 * expectation would silently lose every colour, so the cascade emulates inheritance for exactly
 * this set. NativeScript does the same.
 */
const INHERITED = new Set([
  'color',
  // Yoga inherits it for layout already; carried here as well so a paragraph can align by it.
  'direction',
  'fontFamily',
  'fontSize',
  'fontStyle',
  'fontWeight',
  'fontVariant',
  'letterSpacing',
  'lineHeight',
  'textAlign',
  'textTransform',
  'textDecorationLine',
  'writingDirection',
  // CSS inherits a text shadow, and `user-select: auto` takes the parent's, so a card's
  // `text-shadow-md` or `select-none` reaches the text inside it.
  'textShadowOffset',
  'textShadowRadius',
  'textShadowColor',
  // `-webkit-font-smoothing`, which an app sets once at its root: see `fontSmoothing` in
  // engine.ts.
  'fontSmoothing',
  // `text-wrap` and `word-break`, which CSS inherits, as the paragraph props they are.
  'lineBreakStrategyIOS',
  'textBreakStrategy',
  'selectable',
  // CSS inherits it, and its `none` is the element alone: a descendant's `auto` takes touches
  // again. The engine commits a computed `none` as native's `box-none`, which means that.
  'pointerEvents',
]);

/**
 * The `pointer-events` values CSS has. Native's own `box-none` and `box-only` say what their
 * children do already, so neither is handed down.
 */
const INHERITED_POINTER_EVENTS = new Set(['none', 'auto']);

/**
 * A shape's paint, which SVG hands down: a path under an `<svg>` with a `fill` has that fill.
 * Handed down through any element, as a browser does, `.btn { fill: currentColor }` to the
 * icon in the button, and taken only by a library's drawing (`StyleTarget.namespace`). An icon's
 * shapes are left to react-native-svg, which hands a group's paint down itself, from what the
 * shape set as its own.
 *
 * ponytail: an inline style's paint is handed down by a drawing's node alone (`setsInherited`).
 * Hand it down from any node as a rule's is if `[style.fill]` on a box around a drawing is seen.
 */
const SHAPE_PAINT_INHERITED: ReadonlySet<string> = new Set([
  ...['fill', 'stroke', 'strokeWidth'],
  // A line's cap and join: Lucide's icons set them round on the `<svg>`, and draw a dot with it.
  ...['strokeLinecap', 'strokeLinejoin'],
]);

/**
 * Whether a node takes the shape's paint it is handed: a node of a library's drawing, or one a
 * package makes in it, as web-compat makes the span a text's words are drawn by.
 */
const takesPaint = (node: StyleTarget): boolean =>
  node.namespace !== undefined || node.parent?.namespace !== undefined;

/** Whether CSS hands a property down to an element's children: see `INHERITED`. */
export const isInherited = (key: string): boolean => INHERITED.has(key);

/** Whether a node is handed a shape's paint: see `SHAPE_PAINT_INHERITED`. */
const handedPaint = (inherited: Record<string, unknown>): boolean =>
  inherited['fill'] !== undefined ||
  inherited['stroke'] !== undefined ||
  inherited['strokeWidth'] !== undefined ||
  inherited['strokeLinecap'] !== undefined ||
  inherited['strokeLinejoin'] !== undefined;

/** The styles of nodes outside a drawing with no rules, by the map they inherit: see `unpainted`. */
const unpaintedStyles = new WeakMap<Record<string, unknown>, Record<string, unknown>>();

/**
 * A style without the shape's paint it was handed, for a node outside a drawing: it hands the
 * paint on and takes none, as an icon's shape commits only the paint it was given itself.
 */
function unpainted(
  style: Record<string, unknown>,
  own: Record<string, unknown> | null,
): Record<string, unknown> {
  if (!handedPaint(style)) return style;
  if (own) {
    for (const key of SHAPE_PAINT_INHERITED) if (!(key in own)) delete style[key];
    return style;
  }
  let bare = unpaintedStyles.get(style);
  if (!bare) {
    bare = { ...style };
    for (const key of SHAPE_PAINT_INHERITED) delete bare[key];
    unpaintedStyles.set(style, bare);
  }
  return bare;
}

/** Whether a prop of a shape in a drawing is a paint it hands down: see `inheritFrom`. */
export const handsDownPaint = (key: string): boolean =>
  key === 'propList' || SHAPE_PAINT_INHERITED.has(key);

/**
 * `border-style: none`, which the compiler writes as a style native does not have. On the web it
 * makes every border width 0, whichever rule set the width, so `border-hidden border-x` draws no
 * side. Settled here, once the cascade has picked a style, and not sent on.
 */
function drawNoBorder(own: Record<string, unknown>): void {
  delete own['borderStyle'];
  for (const key of Object.keys(own)) if (/^border\w*Width$/.test(key)) own[key] = 0;
  own['borderWidth'] = 0;
}

/** Each side's own style, as the compiler keeps it, and the width it is the style of. */
const SIDE_STYLES = ['Top', 'Right', 'Bottom', 'Left', 'Start', 'End'].map(
  (side) => [`border${side}Style`, `border${side}Width`] as const,
);

/**
 * Settle a border side by side, once the cascade has picked each side's style: a side styled
 * `none` has no width, whichever rule set one, and the one style native has is that of a side
 * that is drawn. With no side drawn and no style at all, there is no border. A side's own style
 * is not sent on: native has none.
 */
function settleBorders(own: Record<string, unknown>): void {
  let drawn: unknown;
  for (const [style, width] of SIDE_STYLES) {
    if (!(style in own)) continue;
    if (own[style] === 'none') own[width] = 0;
    else drawn ??= own[style];
    delete own[style];
  }
  if (own['borderStyle'] !== 'none') return;
  if (drawn === undefined) drawNoBorder(own);
  else own['borderStyle'] = drawn;
}

/** A border's four sides and its logical ones, by the part of it they hold. */
const BORDER_SIDES = Object.fromEntries(
  (['Width', 'Color'] as const).map((part) => [
    part,
    {
      physical: ['Top', 'Right', 'Bottom', 'Left'].map((side) => `border${side}${part}`),
      logical: ['Start', 'End', 'Block', 'BlockStart', 'BlockEnd'].map(
        (side) => `border${side}${part}`,
      ),
    },
  ]),
) as Record<'Width' | 'Color', { physical: string[]; logical: string[] }>;

/**
 * A border's unsided width and colour, written beside the four sides once the cascade and every
 * token have settled them, where they agree. Android strokes a rounded border, the only way it
 * draws one dashed or dotted, from `borderWidth` and `borderColor` alone, and only when every
 * side equals them; given the sides alone it fills each in solid. A border with no width strokes
 * nothing, so preflight's `border: 0 solid` adds nothing to every element.
 */
export function settleUnsidedBorder(own: Record<string, unknown>): void {
  // No top width, its own or unsided: no four sides that agree. Most views have no border.
  if (own['borderTopWidth'] === undefined && own['borderWidth'] === undefined) return;
  const width = agreedSides(own, 'Width');
  if (width === undefined || width === 0) return;
  own['borderWidth'] = width;
  const colour = agreedSides(own, 'Color');
  if (colour !== undefined) own['borderColor'] = colour;
}

/**
 * What the four sides of a border are, each read as native reads it, where they are the same,
 * a colour held in an object by what is in it. A logical side, which a direction makes left or
 * right, leaves it unsaid.
 */
function agreedSides(own: Record<string, unknown>, part: 'Width' | 'Color'): unknown {
  const { physical, logical } = BORDER_SIDES[part];
  if (logical.some((key) => own[key] !== undefined)) return undefined;
  const unsided = own[`border${part}`];
  const [first, ...rest] = physical.map((key) => own[key] ?? unsided);
  const same = (one: unknown) => one === first || JSON.stringify(one) === JSON.stringify(first);
  return rest.every(same) ? first : undefined;
}

/**
 * Deterministic work counters for the matcher.
 *
 * Wall-clock is noise; a compound comparison is not. Asserting on these catches an algorithmic
 * regression (a walk that became quadratic, a cache that stopped hitting) in a way that a timing
 * assertion never could without being flaky. `test/css-cost.test.ts` holds the baselines.
 *
 * The cost is one integer increment per comparison, against a Set lookup and several property
 * reads, so it does not distort what it measures.
 */
/**
 * What a sheet asks about an element in one interaction state, pressed or hovered or with the
 * focus inside it. `own` is whether a rule styles one, `.button:active`, which matching the
 * elements in that state again answers. `elsewhere` is each compound that asks about such an
 * element from another one: `.card:active .title`, `.a:active + .b`, or `:active` inside `:not()`,
 * `:is()` or `:has()`. An element such a compound could be is restyled with everything under it
 * when its state changes, as what it changes is not itself alone. `asked` is every compound that
 * asks about the state, wherever it is written: the elements it could be are the ones whose state
 * is worth keeping, which is how `:hover` opts only those into pointer events.
 */
export function usesState(sheet: StyleSheet, state: InteractionState): StateUse {
  let known = STATE_USE.get(sheet);
  if (!known) STATE_USE.set(sheet, (known = new Map()));
  const cached = known.get(state);
  if (cached) return cached;
  let own = false;
  const elsewhere: Compound[] = [];
  const asked: Compound[] = [];
  const isIn = (compound: Compound): boolean => {
    const yes = compound.pseudo?.includes(state) === true;
    if (yes) asked.push(compound);
    return yes;
  };
  for (const rule of sheet.rules) {
    rule.compounds.forEach((compound, at) => {
      const subject = at === rule.compounds.length - 1;
      // Asked of the element itself, on the compound or in its `:is()` and `:not()`: the
      // subject's is its own, and any other compound's is of the element that compound is.
      if (stateItself(compound, elsewhere, isIn)) {
        if (subject) own = true;
        else elsewhere.push(compound);
      }
      stateAround(compound, elsewhere, isIn);
    });
  }
  const use = { own, elsewhere, asked };
  known.set(state, use);
  return use;
}

/** `usesState` for `:active`. */
export function usesActive(sheet: StyleSheet): StateUse {
  return usesState(sheet, 'active');
}

/**
 * Whether a compound asks about the state of the element it matches: on itself, in a `:not()`,
 * or as the last compound of an `:is()` argument. The compounds before the last in such an
 * argument are other elements, and are collected as they are.
 */
function stateItself(
  compound: Compound,
  elsewhere: Compound[],
  isIn: (compound: Compound) => boolean,
): boolean {
  let itself = isIn(compound);
  for (const inner of compound.not ?? []) {
    if (stateItself(inner, elsewhere, isIn)) itself = true;
    stateAround(inner, elsewhere, isIn);
  }
  for (const chain of compound.is ?? []) {
    chain.forEach((inner, at) => {
      const asked = stateItself(inner, elsewhere, isIn);
      if (asked && at === chain.length - 1) itself = true;
      else if (asked) elsewhere.push(inner);
      stateAround(inner, elsewhere, isIn);
    });
  }
  return itself;
}

/** Each compound that asks about the state of an element around the one a compound matches. */
function stateAround(
  compound: Compound,
  elsewhere: Compound[],
  isIn: (compound: Compound) => boolean,
): void {
  const collect = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) return value.forEach(collect);
    if (isIn(value as Compound)) elsewhere.push(value as Compound);
    for (const inside of Object.values(value)) collect(inside);
  };
  for (const [key, inside] of Object.entries(compound)) {
    if (key !== 'is' && key !== 'not' && key !== 'pseudo') collect(inside);
  }
}
export interface StateUse {
  readonly own: boolean;
  readonly elsewhere: readonly Compound[];
  readonly asked: readonly Compound[];
}
/** The name it had when `:active` was the one state asked about. */
export type ActiveUse = StateUse;
const STATE_USE = new WeakMap<StyleSheet, Map<InteractionState, StateUse>>();

export const styleStats = {
  /** Calls to `matchesCompound`, the innermost unit of matching work. */
  compoundTests: 0,
  /** Rules considered, i.e. calls to `matches`. */
  ruleTests: 0,
  /** Nodes cascaded, as opposed to handed back from the memo. */
  nodesResolved: 0,
  /** Nodes given the rules an element alike matched in the same commit: see `matchedShared`. */
  matchesShared: 0,
  /** Rules filed by key selector: each sheet's once, however many sheets come after it. */
  rulesFiled: 0,
  /** Nodes asked whether a rule `:has()` was asked for could be for them: see `isFor`. */
  subjectTests: 0,
  /** Children whose place in a list `:has()` noted, to step from one to the next. */
  placesIndexed: 0,
};

export function resetStyleStats(): void {
  styleStats.compoundTests = 0;
  styleStats.ruleTests = 0;
  styleStats.nodesResolved = 0;
  styleStats.matchesShared = 0;
  styleStats.rulesFiled = 0;
  styleStats.subjectTests = 0;
  styleStats.placesIndexed = 0;
}

/** A prop's value as an attribute test compares it: in lower case, under the i flag. */
const attributeText = (actual: unknown, test: AttributeTest): string =>
  test.insensitive ? String(actual).toLowerCase() : String(actual);

/**
 * `[disabled]`, and the value operators.
 *
 * A prop set to `false` or `null` counts as absent, matching the web, where an attribute is either
 * present or not and a `disabled` binding that evaluates false removes it. Everything else is
 * compared as a string, so `[tabIndex="0"]` works against a numeric prop. `class` is no prop: it
 * is the element's class list, as the attribute would spell it.
 */
function matchesAttribute(node: StyleTarget, test: AttributeTest): boolean {
  const state = test.state ? node.controlStates?.get(test.name) : undefined;
  if (state !== undefined) return state;
  const actual = test.name === 'class' ? classAttribute(node) : attributeOf(node, test.name);
  if (actual === undefined || actual === null || actual === false) return false;
  if (test.operator === undefined) return true;
  // `^=`, `$=`, `*=` and `~=` with an empty value match nothing, as Selectors 4 says.
  if (test.value === '' && !EMPTY_MATCHES.has(test.operator)) return false;
  return matchesValue(attributeText(actual, test), test.operator, test.value!);
}

/**
 * A node's attribute as a selector reads it: the one a package keeps for it apart from its props,
 * where it keeps one by that name, and otherwise its prop. See `Engine.keepAttribute`.
 */
export const attributeOf = (node: StyleTarget, name: string): unknown =>
  node.keptAttributes?.[name] ?? node.props[name];

/** The classes of a node in the order they were set, one space between each; none is absent. */
const classAttribute = (node: StyleTarget): string | undefined =>
  node.classes?.size ? [...node.classes].join(' ') : undefined;

/** The operators an empty value can still match by: `=` and `|=`. */
const EMPTY_MATCHES: ReadonlySet<AttributeTest['operator']> = new Set(['equal', 'dash-match']);

/** Whether an attribute's value, as `attributeText` gives it, passes an operator's test. */
function matchesValue(
  value: string,
  operator: NonNullable<AttributeTest['operator']>,
  expected: string,
): boolean {
  switch (operator) {
    case 'equal':
      return value === expected;
    case 'prefix':
      return value.startsWith(expected);
    case 'suffix':
      return value.endsWith(expected);
    case 'substring':
      return value.includes(expected);
    case 'includes':
      // `~=` matches one whole word of a list split at CSS's spaces, which a no-break space is not.
      return value.split(CSS_SPACE).includes(expected);
    case 'dash-match':
      // `|=` matches the value itself or the value followed by a hyphen, as `lang` uses.
      return value === expected || value.startsWith(`${expected}-`);
  }
}

/**
 * Whether a node is one a compound written before `::ng-deep` may be: an element of the view of
 * the component the sheet is of. Its host is one only where the compound says `:host`, which is
 * asked of it already: a class a parent gives the host is no anchor.
 */
function ownedBy(node: StyleTarget, compound: Compound, sheet: StyleSheet | null): boolean {
  if (compound.host !== undefined || compound.hostContext !== undefined) return true;
  return node.templateSheet === sheet;
}

/*
 * Exempt from the complexity limit deliberately. This is a flat conjunction of independent
 * guards, not nested logic: cyclomatic complexity scores the two the same, and they are not the
 * same thing. It is also the hottest function in the matcher, called tens of thousands of times
 * per commit, so splitting each guard into its own call would cost more than it reads better.
 */
/** The first character of a generated box's tag, `::before` or `::after`. */
const COLON = 58;

/**
 * Whether any sheet in the process has drawn a generated box: until one has, no node is one, and
 * the checks for one below cost a boolean read. Set once and left set.
 *
 * ponytail: never turned off again, as the checks are only a cost once it is on; count the
 * engines with boxes if an app that drops its last library sheet needs the matching back.
 */
let boxesDrawn = false;

/** Note that a sheet in play draws generated boxes: see `boxesDrawn`. */
export function noteGeneratedBoxes(): void {
  boxesDrawn = true;
}

function inState(node: StyleTarget, state: InteractionState): boolean | undefined {
  switch (state) {
    case 'focus':
      return node.focused;
    case 'active':
      return node.active;
    case 'hover':
      return node.hovered;
    case 'focus-within':
      return node.focusWithin;
    case 'focus-visible':
      return node.focusVisible;
  }
}

// eslint-disable-next-line complexity
function matchesCompound(node: StyleTarget, compound: Compound, sheet: StyleSheet | null): boolean {
  styleStats.compoundTests++;
  if (compound.host !== undefined && node.hostSheet !== sheet) return false;
  if (compound.root !== undefined && node.parent !== null) return false;
  if (compound.pseudo !== undefined) {
    for (const state of compound.pseudo) if (!inState(node, state)) return false;
  }
  if (compound.type !== undefined) {
    // `typeOf`, asked here without the call: this is asked of every compound tested.
    if (compound.type !== (node.typeName ?? node.tag)) return false;
    // A generated box is no element to a compound that names none, `*` or a class alone, as a
    // pseudo-element is none in a browser: one character told from any element's name.
  } else if (boxesDrawn && node.tag.charCodeAt(0) === COLON) return false;
  if (compound.own !== undefined && !ownedBy(node, compound, sheet)) return false;
  if (compound.id !== undefined && node.props['nativeID'] !== compound.id) return false;
  for (const className of compound.classes) {
    if (!node.classes?.has(className)) return false;
  }
  if (compound.attributes) {
    for (const test of compound.attributes) {
      if (!matchesAttribute(node, test)) return false;
    }
  }
  if (compound.empty !== undefined && node.childList?.some(fills)) return false;
  if (compound.nth !== undefined) {
    for (const test of compound.nth) {
      if (!matchesNth(node, test)) return false;
    }
  }
  // `:not()`: the node is none of its arguments, a compound or a longer selector.
  if (compound.not) {
    for (const excluded of compound.not) {
      if (matchesCompound(node, excluded, sheet)) return false;
    }
    if (compound.notComplex) {
      for (const excluded of compound.notComplex) {
        if (matchesComplex(node, excluded, sheet)) return false;
      }
    }
  }
  // `:is()` and `:where()`: the node is one of each list of alternatives.
  if (compound.is) {
    for (const alternatives of compound.is) {
      if (!alternatives.some((option) => matchesCompound(node, option, sheet))) return false;
    }
    if (compound.isComplex) {
      for (const alternatives of compound.isComplex) {
        if (!alternatives.some((option) => matchesComplex(node, option, sheet))) return false;
      }
    }
  }
  if (compound.has) {
    for (const test of compound.has) {
      if (!hasBeneath(node, test, sheet)) return false;
    }
  }
  if (compound.parents) {
    const parent = node.parent;
    if (!parent) return false;
    for (const above of compound.parents) {
      if (!matchesCompound(parent, above, sheet)) return false;
    }
  }
  if (compound.ancestors) {
    for (const ancestor of compound.ancestors) {
      let found = false;
      // From the parent: a descendant combinator never matches the node against itself.
      for (let n = node.parent; n && !found; n = n.parent) {
        found = matchesCompound(n, ancestor, sheet);
      }
      if (!found) return false;
    }
  }
  if (compound.hostContext) {
    for (const context of compound.hostContext) {
      // The host itself counts, as it does on the web.
      let found = false;
      for (let n: StyleTarget | null = node; n && !found; n = n.parent) {
        found = matchesCompound(n, context, sheet);
      }
      if (!found) return false;
    }
  }
  return true;
}

/**
 * `:has()` answers, by the node asked and the test, while the engine commits: a rule like
 * `main:has(.missing) span` asks the same of `main` for each span in it, and each answer is a
 * walk of everything in `main`. Nothing an answer hangs on changes in a commit, and a change
 * between two drops them all: see `forgetHasAnswers`.
 */
let hasAnswers: Map<StyleTarget, Map<HasTest, boolean>> | null = null;

/**
 * What `:has()` found of a list while the engine commits, kept and dropped with `hasAnswers`:
 * without it, asking each of a thousand items `:has(~ .x)` looks through the list once each.
 */
let relations: Relations | null = null;

/** Keep `:has()` answers from here, or stop keeping them. */
export function keepHasAnswers(keep: boolean): void {
  hasAnswers = keep ? new Map() : null;
  relations = keep ? new Relations() : null;
}

/** Drop the `:has()` answers kept, for something beneath a node changed. */
export function forgetHasAnswers(): void {
  hasAnswers?.clear();
  if (relations) relations = new Relations();
}

/** Whether some element beneath `node`, or some child of it for `:has(> x)`, matches the test. */
function hasBeneath(node: StyleTarget, test: HasTest, sheet: StyleSheet | null): boolean {
  const known = hasAnswers?.get(node)?.get(test);
  if (known !== undefined) return known;
  const found =
    test.relative?.some((relative) => hasRelative(node, relative, sheet)) === true ||
    hasCompound(node, test, sheet);
  if (hasAnswers) {
    let answers = hasAnswers.get(node);
    if (!answers) hasAnswers.set(node, (answers = new Map()));
    answers.set(test, found);
  }
  return found;
}

function hasCompound(node: StyleTarget, test: HasTest, sheet: StyleSheet | null): boolean {
  if (!test.any.length) return false;
  for (const child of node.childList ?? []) {
    if (child.nodeKind !== undefined && child.nodeKind !== 'element') continue;
    if (test.any.some((option) => matchesCompound(child, option, sheet))) return true;
    if (!test.child && hasCompound(child, test, sheet)) return true;
  }
  return false;
}

/** Whether a node is the last element of a selector: matched leftwards, as a rule is. */
function matchesComplex(node: StyleTarget, selector: ComplexSelector, sheet: StyleSheet | null) {
  const last = selector.compounds.length - 1;
  return (
    matchesCompound(node, selector.compounds[last]!, sheet) &&
    matchPrefix(node, selector, last - 1, sheet)
  );
}

const SIBLING_COMBINATORS: ReadonlySet<Combinator> = new Set(['next-sibling', 'later-sibling']);

/**
 * Each element's place in its parent's list, found once for a `:has()` as it is asked: a list
 * of thousands asked `:has(.a + .b)` is not searched again for each element in it to find the
 * one before. Nothing changes while a selector is matched, so nothing is out of date.
 */
class Places {
  private readonly lists = new Map<StyleTarget, Map<StyleTarget, number>>();

  /** Where `node` is in its parent's list, counting what is not an element. */
  place(node: StyleTarget): number {
    const siblings = node.parent!.childList ?? [];
    let places = this.lists.get(node.parent!);
    if (!places) {
      places = new Map(siblings.map((child, at) => [child, at]));
      styleStats.placesIndexed += siblings.length;
      this.lists.set(node.parent!, places);
    }
    return places.get(node)!;
  }

  /** The element `step` places along from `node`: before it for -1, after it for 1. */
  element(node: StyleTarget, step: -1 | 1): StyleTarget | null {
    const siblings = node.parent?.childList;
    if (!siblings) return null;
    for (let at = this.place(node) + step; at >= 0 && at < siblings.length; at += step) {
      if (isElement(siblings[at]!)) return siblings[at]!;
    }
    return null;
  }
}

/** A `:has()` argument less its first step: `.a .b` of `~ .a .b`, asked of the `.a`. */
const TAILS = new WeakMap<RelativeSelector, RelativeSelector>();

function tailOf(relative: RelativeSelector): RelativeSelector {
  let tail = TAILS.get(relative);
  if (!tail) {
    tail = { compounds: relative.compounds.slice(1), combinators: relative.combinators.slice(1) };
    TAILS.set(relative, tail);
  }
  return tail;
}

/**
 * What a `:has()` argument that starts with `+` or `~` finds of a list: which elements after
 * the node asked it can start from, the rest of it asked of each. That is the same whichever
 * element before them asks, so a list is looked through once for all of them.
 */
class Relations {
  readonly places = new Places();
  /** By argument and list, the place of the last element `~` can start from, or -1. */
  private readonly lastStarts = new Map<RelativeSelector, Map<StyleTarget, number>>();

  /** Whether `relative`, which starts with `+` or `~`, is true of `anchor`. */
  after(anchor: StyleTarget, relative: RelativeSelector, sheet: StyleSheet | null): boolean {
    if (relative.combinators[0] === 'next-sibling') {
      const next = this.places.element(anchor, 1);
      return next !== null && this.startsAt(next, relative, sheet);
    }
    const list = anchor.parent;
    return list !== null && this.places.place(anchor) < this.lastStart(list, relative, sheet);
  }

  private lastStart(list: StyleTarget, relative: RelativeSelector, sheet: StyleSheet | null) {
    let byList = this.lastStarts.get(relative);
    if (!byList) this.lastStarts.set(relative, (byList = new Map()));
    let last = byList.get(list);
    if (last === undefined) {
      const siblings = list.childList ?? [];
      last = siblings.length - 1;
      while (
        last >= 0 &&
        !(isElement(siblings[last]!) && this.startsAt(siblings[last]!, relative, sheet))
      ) {
        last--;
      }
      byList.set(list, last);
    }
    return last;
  }

  /** Whether `node` is where the first compound of `relative` is, the rest of it asked of it. */
  private startsAt(node: StyleTarget, relative: RelativeSelector, sheet: StyleSheet | null) {
    if (!matchesCompound(node, relative.compounds[0]!, sheet)) return false;
    return relative.compounds.length === 1 || hasRelative(node, tailOf(relative), sheet);
  }
}

/**
 * Whether some element is the last of a `:has()` argument asked of `anchor`: one beneath it, or
 * after it where the argument starts with `+` or `~`, and beneath one of those where it goes on
 * to a child or a descendant.
 */
function hasRelative(
  anchor: StyleTarget,
  relative: RelativeSelector,
  sheet: StyleSheet | null,
): boolean {
  const known = relations ?? new Relations();
  if (SIBLING_COMBINATORS.has(relative.combinators[0]!))
    return known.after(anchor, relative, sheet);
  return someBeneath(anchor, (node) => relativeFits(node, relative, anchor, sheet, known.places));
}

/** Whether some element beneath `node` passes `test`. */
function someBeneath(node: StyleTarget, test: (node: StyleTarget) => boolean): boolean {
  for (const child of node.childList ?? []) {
    if (!isElement(child)) continue;
    if (test(child) || someBeneath(child, test)) return true;
  }
  return false;
}

/** Whether `node` is the last element of a `:has()` argument asked of `anchor`. */
function relativeFits(
  node: StyleTarget,
  relative: RelativeSelector,
  anchor: StyleTarget,
  sheet: StyleSheet | null,
  places: Places,
): boolean {
  const last = relative.compounds.length - 1;
  return (
    matchesCompound(node, relative.compounds[last]!, sheet) &&
    relativeLeft(node, last, { relative, anchor, sheet, places })
  );
}

/** What a `:has()` argument is matched with: see `relativeLeft`. */
interface Relating {
  readonly relative: RelativeSelector;
  readonly anchor: StyleTarget;
  readonly sheet: StyleSheet | null;
  readonly places: Places;
}

/**
 * Match what is left of `relative.compounds[at]`, which `matched` is: the compound before it,
 * or the anchor where it is the first, by the combinator between. A descendant or a later
 * sibling tries each candidate, as `matchAny` does.
 */
function relativeLeft(matched: StyleTarget, at: number, relating: Relating): boolean {
  const { relative, anchor, sheet, places } = relating;
  const compound = at > 0 ? relative.compounds[at - 1]! : null;
  const fits = (node: StyleTarget): boolean =>
    compound === null
      ? node === anchor
      : matchesCompound(node, compound, sheet) && relativeLeft(node, at - 1, relating);
  switch (relative.combinators[at]) {
    case 'child':
      return matched.parent !== null && fits(matched.parent);
    case 'next-sibling': {
      const before = places.element(matched, -1);
      return before !== null && fits(before);
    }
    case 'later-sibling':
      for (let before = places.element(matched, -1); before; before = places.element(before, -1)) {
        if (fits(before)) return true;
      }
      return false;
    default:
      for (let up = matched.parent; up; up = up.parent) {
        if (fits(up)) return true;
        // Nothing above the anchor is beneath it.
        if (up === anchor) return false;
      }
      return false;
  }
}

/**
 * Right-to-left matching, as every CSS engine does it: the rightmost compound is the cheapest
 * filter and rejects almost everything immediately.
 */
export function matches(
  node: StyleTarget,
  rule: StyleRule,
  sheet: StyleSheet | null = null,
): boolean {
  styleStats.ruleTests++;
  const last = rule.compounds.length - 1;
  const subject = rule.compounds[last]!;
  // From the sheet of the component this node hosts, only a :host rule reaches it. Its other
  // rules are for the elements inside that component, which is how emulated encapsulation scopes
  // them on the web; without this, a class the parent puts on the host picks up the child's rule
  // of the same name.
  if (
    sheet !== null &&
    sheet === node.hostSheet &&
    sheet !== node.templateSheet &&
    subject.host === undefined
  ) {
    return false;
  }
  if (!matchesCompound(node, subject, sheet)) return false;
  return matchPrefix(node, rule, last - 1, sheet);
}

/**
 * Match the part of a selector to the left of an already-matched compound.
 *
 * `index` is the compound still to match, counting leftwards, and `from` is where to start
 * looking. A descendant combinator tries every ancestor and, crucially, keeps trying when the
 * rest of the selector does not work out from there. Taking the first ancestor that fits and
 * committing to it misses `.a > .b .c` whenever the nearest `.b` fails the child combinator while
 * a further one satisfies it, which is what the browser differential suite caught.
 */
function matchPrefix(
  matched: StyleTarget,
  rule: ComplexSelector,
  index: number,
  sheet: StyleSheet | null,
): boolean {
  if (index < 0) return true;

  const compound = rule.compounds[index]!;
  // `combinators[index]` joins this compound to the one on its right.
  switch (rule.combinators[index]) {
    case 'child':
      return matchStep(matched.parent, rule, index, compound, sheet);
    case 'next-sibling':
      return matchStep(previousElement(matched), rule, index, compound, sheet);
    case 'later-sibling':
      return matchAny(previousElement(matched), previousElement, rule, index, compound, sheet);
    default:
      return matchAny(matched.parent, (node) => node.parent, rule, index, compound, sheet);
  }
}

/** A combinator with exactly one candidate: the parent, or the sibling immediately before. */
function matchStep(
  candidate: StyleTarget | null,
  rule: ComplexSelector,
  index: number,
  compound: Compound,
  sheet: StyleSheet | null,
): boolean {
  if (!candidate || !matchesCompound(candidate, compound, sheet)) return false;
  return matchPrefix(candidate, rule, index - 1, sheet);
}

/**
 * A combinator with many candidates: every ancestor, or every earlier sibling.
 *
 * Crucially it keeps trying when the rest of the selector does not work out from a candidate that
 * fits. Taking the first and committing to it misses `.a > .b .c` whenever the nearest `.b` fails
 * the child combinator while a further one satisfies it, which is what the browser differential
 * suite caught.
 */
function matchAny(
  first: StyleTarget | null,
  next: (node: StyleTarget) => StyleTarget | null,
  rule: ComplexSelector,
  index: number,
  compound: Compound,
  sheet: StyleSheet | null,
): boolean {
  for (let candidate = first; candidate; candidate = next(candidate)) {
    if (
      matchesCompound(candidate, compound, sheet) &&
      matchPrefix(candidate, rule, index - 1, sheet)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * An ancestor filter, as a browser has one. A selector of several parts is matched leftwards
 * from the node, up through its ancestors: a node a dozen boxes down is asked of a dozen
 * ancestors for each rule its last part fits, and almost every such rule names an ancestor it
 * has not got. So what a node's ancestors are, their classes, names and ids, is gathered once
 * as sixty-four bits, and a rule that names one of them whose bit is not there is passed over
 * without a walk. Two names can share a bit: that is a walk that finds nothing, as before.
 */
type Bits = readonly [number, number];

const BIT_OF = new Map<string, number>();
/** Past this many names the bits are worked out again: ids made per row would be kept for ever. */
const BITS_KEPT = 4096;

/** The bit a class, a name or an id has among the sixty-four. */
function bitOf(kind: string, name: string): number {
  const key = kind + name;
  let bit = BIT_OF.get(key);
  if (bit === undefined) {
    let hash = 0;
    for (let at = 0; at < key.length; at++) hash = (Math.imul(hash, 31) + key.charCodeAt(at)) | 0;
    bit = (hash ^ (hash >>> 16)) & 63;
    // A bit is its name's hash, so one forgotten is the same when it is asked for again.
    if (BIT_OF.size >= BITS_KEPT) BIT_OF.clear();
    BIT_OF.set(key, bit);
  }
  return bit;
}

const NAMED_ABOVE = new WeakMap<StyleRule, Bits | null>();

/**
 * The classes, names and ids a rule names of the node's ancestors: of each part joined to what
 * is on its right by a descendant or a child combinator. One joined by a sibling combinator is
 * no ancestor of the node, though the parts to its left that are ancestors of it are ancestors
 * of the node as well. Null where it names none, a rule of one part among them.
 */
function namedAbove(rule: StyleRule): Bits | null {
  let named = NAMED_ABOVE.get(rule);
  if (named !== undefined) return named;
  let [low, high] = [0, 0];
  const add = (bit: number) => {
    if (bit < 32) low |= 1 << bit;
    else high |= 1 << (bit - 32);
  };
  for (let at = 0; at < rule.compounds.length - 1; at++) {
    const joined = rule.combinators[at];
    if (joined === 'next-sibling' || joined === 'later-sibling') continue;
    const compound = rule.compounds[at]!;
    for (const className of compound.classes) add(bitOf('.', className));
    if (compound.type !== undefined) add(bitOf('<', compound.type));
    if (compound.id !== undefined) add(bitOf('#', compound.id));
  }
  named = low === 0 && high === 0 ? null : [low, high];
  NAMED_ABOVE.set(rule, named);
  return named;
}

/** The classes, names and ids of a node's ancestors, as bits. */
function bitsAbove(node: StyleTarget): Bits {
  let [low, high] = [0, 0];
  const add = (bit: number) => {
    if (bit < 32) low |= 1 << bit;
    else high |= 1 << (bit - 32);
  };
  for (let up = node.parent; up; up = up.parent) {
    if (up.classes) for (const className of up.classes) add(bitOf('.', className));
    if (up.tag !== undefined) add(bitOf('<', typeOf(up)));
    const id = up.props?.['nativeID'];
    if (typeof id === 'string') add(bitOf('#', id));
  }
  return [low, high];
}

/** Whether what is above a node lacks something a rule names there. */
const lacks = (above: Bits, named: Bits): boolean =>
  (named[0] & ~above[0]) !== 0 || (named[1] & ~above[1]) !== 0;

const TAKES_PARENTS = new WeakMap<StyleRule, boolean>();

/** Whether a rule has an `inherit` in it, which is settled from the parent's own style. */
function takesParents(rule: StyleRule): boolean {
  let takes = TAKES_PARENTS.get(rule);
  if (takes === undefined) {
    takes = rule.deferred?.some((declaration) => declaration.inherit) === true;
    TAKES_PARENTS.set(rule, takes);
  }
  return takes;
}

/** Whether the engine matches a sheet of its own on a node: `ELEMENT_STYLES` or `BROWSER_STYLES`. */
const hasOwnSheet = (node: StyleTarget): boolean =>
  node.styled === true || node.browserStyled === true;

/** Whether a node is one of the children CSS counts. Text and anchors are children, not elements. */
const isElement = (node: StyleTarget) =>
  // Asked of each sibling a rule counts: told from a generated box here, without a call.
  (node.nodeKind === undefined || node.nodeKind === 'element') &&
  !(boxesDrawn && node.tag.charCodeAt(0) === COLON) &&
  node.outsideCascade !== true;

/**
 * Whether an element's name is a generated box's, `::before` or `::after`: a child the engine
 * keeps for a rule that draws one, which no selector counts among the element's children.
 */
export const isGenerated = (name: string): boolean => name.startsWith('::');

/** A node's first `count` elements, or its last, skipping everything that is not one. */
export function elementsAtEnd<T extends StyleTarget>(
  siblings: readonly T[],
  count: number,
  fromEnd: boolean,
): T[] {
  const found: T[] = [];
  for (let step = 0; step < siblings.length && found.length < count; step++) {
    const sibling = siblings[fromEnd ? siblings.length - 1 - step : step]!;
    if (isElement(sibling)) found.push(sibling);
  }
  return found;
}

/**
 * Which way from a change in a child list a sheet's rules can match differently, past the
 * elements at its two ends. An element's place from the start hangs on the elements before it
 * and on none after, so a change moves the ones after it; its place from the end is the other
 * way about.
 */
export interface SiblingReach {
  /**
   * How many elements after a change it reaches. All of them, `Infinity`, where it counts from
   * the start (`:nth-child(odd)`) or asks about any element before (`~`). Where it asks only
   * about the element just before (`+`), as many as its longest run of them steps along: one for
   * `.a + .b`, two for `.a + .b + .c`. Zero where it asks none of these.
   */
  readonly after: number;
  /** It counts from the end (`:nth-last-child(2)`). */
  readonly before: boolean;
}

const REACH = new WeakMap<StyleSheet, SiblingReach>();

/**
 * How far a sheet asks about a child list beyond which element is first and which is last.
 * Where no sheet reaches either way, only the elements at the two ends can match differently.
 */
export function siblingReach(sheet: StyleSheet): SiblingReach {
  let known = REACH.get(sheet);
  if (known === undefined) {
    const reach = { after: 0, before: false };
    for (const rule of sheet.rules) {
      reach.after = Math.max(reach.after, stepsAlong(rule.combinators));
      for (const compound of rule.compounds) countSiblings(compound, reach, false);
    }
    known = reach;
    REACH.set(sheet, known);
  }
  return known;
}

/**
 * How many elements on from one a rule's combinators read: every later one for a `~`, and
 * otherwise its longest run of `+`. A run ends at a descendant or child combinator, which steps
 * out of the list.
 */
function stepsAlong(combinators: readonly Combinator[]): number {
  let longest = 0;
  let run = 0;
  for (const one of combinators) {
    if (one === 'later-sibling') return Infinity;
    run = one === 'next-sibling' ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return longest;
}

/**
 * Note in `reach` which end a compound, or one nested in it, counts its siblings from, further
 * than the first or last. A count inside a `:has()` is read as both: what it is asked of is
 * matched again by other means, and which way it reaches is not worked out.
 */
function countSiblings(
  compound: Compound,
  reach: { after: number; before: boolean },
  withinHas: boolean,
): void {
  // Which is first and which is last is the ends, and no count. Not of one name: the first of
  // its name is wherever the others of it are not.
  const counts = (compound.nth ?? []).filter((test) => test.a !== 0 || test.b !== 1 || test.ofType);
  if (counts.some((test) => withinHas || !test.fromEnd)) reach.after = Infinity;
  if (counts.some((test) => withinHas || test.fromEnd)) reach.before = true;
  // `:is(.a + .b)`: what the node matches hangs on the element before it, as a rule's does.
  for (const selector of nestedSelectors(compound)) {
    if (!withinHas) reach.after = Math.max(reach.after, stepsAlong(selector.combinators));
  }
  for (const inner of nestedCompounds(compound)) countSiblings(inner, reach, withinHas);
  for (const inner of hasCompounds(compound)) countSiblings(inner, reach, true);
}

/**
 * A compound whose element's place is read from another element, with the classes the rule asks
 * of what that element is in: its parent's where `child`, and otherwise of anything above it.
 */
export interface PlaceReader {
  readonly compound: Compound;
  readonly above?: readonly string[];
  readonly child?: boolean;
}

const PLACE_ELSEWHERE = new WeakMap<StyleSheet, readonly PlaceReader[]>();

/**
 * Each compound in a sheet whose element's place among its siblings is read from another
 * element: one with something under it in the rule, `.row:nth-child(odd) .label` and
 * `.a + .b .c`, or one an `:is()` or `:host-context()` looks for above the element styled.
 *
 * An element whose place changed is matched again, and where it matches the rules it did, it
 * and everything under it are left as they were: its own rules are all that its place can
 * change. Not an element one of these could be. What is under that one can match differently
 * though it matches the same, so it is styled again with everything under it.
 *
 * A place read by the element a rule styles, or by the elements before it that the rule steps
 * from (`.a:first-child + .b`), is that element's own: the rules it matches say.
 */
export function placeReadElsewhere(sheet: StyleSheet): readonly PlaceReader[] {
  let known = PLACE_ELSEWHERE.get(sheet);
  if (known === undefined) {
    const elsewhere: PlaceReader[] = [];
    for (const rule of sheet.rules) {
      // A run of compounds joined by `+` and `~` is one child list. Every run but the last is
      // above the element styled, and its last compound is the element the rest hangs under.
      let start = 0;
      rule.compounds.forEach((compound, at) => {
        placeReadAbove(compound, elsewhere, at < rule.compounds.length - 1);
        const joined = rule.combinators[at];
        if (joined === 'next-sibling' || joined === 'later-sibling') return;
        const run = rule.compounds.slice(start, at + 1);
        // What the run is in: the compound before it, which every element of it is under.
        const list = rule.compounds[start - 1];
        const child = rule.combinators[start - 1] === 'child';
        start = at + 1;
        const above = at < rule.compounds.length - 1;
        if (above && (run.length > 1 || run.some(readsPlace)))
          elsewhere.push({ compound, above: list?.classes, child });
      });
    }
    known = elsewhere;
    PLACE_ELSEWHERE.set(sheet, known);
  }
  return known;
}

const NAMED_BESIDE = new WeakMap<StyleSheet, ReadonlySet<string>>();

/**
 * The props a sheet's rules ask of an element before another in a child list, `[data-on] ~ .x`:
 * those whose change can restyle the elements after it. An id is asked as `nativeID`.
 */
export function namedBeside(sheet: StyleSheet): ReadonlySet<string> {
  let named = NAMED_BESIDE.get(sheet);
  if (named === undefined) {
    const found = new Set<string>();
    for (const rule of sheet.rules) besideIn(rule, rule, found);
    NAMED_BESIDE.set(sheet, (named = found));
  }
  return named;
}

/**
 * Add to `into` what each compound joined to a later one by `+` or `~` asks, in a selector and
 * in each one nested in it. A `:has()` argument starts at the element it is asked of, so one
 * with a sibling in it has every prop the rule names added.
 */
function besideIn(selector: unknown, rule: StyleRule, into: Set<string>): void {
  if (selector === null || typeof selector !== 'object') return;
  if (Array.isArray(selector)) return selector.forEach((inner) => besideIn(inner, rule, into));
  const { compounds, combinators } = selector as Partial<ComplexSelector>;
  if (Array.isArray(compounds) && Array.isArray(combinators)) {
    const relative = combinators.length === compounds.length;
    combinators.forEach((joined, at) => {
      if (joined !== 'next-sibling' && joined !== 'later-sibling') return;
      if (relative) propsNamed(rule, into);
      else propsNamed(compounds[at], into);
    });
  }
  for (const [key, inner] of Object.entries(selector)) {
    if (!DECLARED.has(key)) besideIn(inner, rule, into);
  }
}

/** Add every prop a part of a selector asks about to `into`: each attribute, and an id. */
function propsNamed(part: unknown, into: Set<string>): void {
  if (part === null || typeof part !== 'object') return;
  if (Array.isArray(part)) return part.forEach((inner) => propsNamed(inner, into));
  const { attributes, id } = part as Partial<Compound>;
  if (id !== undefined) into.add('nativeID');
  for (const test of attributes ?? []) into.add(test.name);
  for (const [key, inner] of Object.entries(part)) if (!DECLARED.has(key)) propsNamed(inner, into);
}

/** Whether a compound, or one nested in it at any depth, asks about a place in a child list. */
function readsPlace(compound: Compound): boolean {
  if (compound.nth?.length) return true;
  return [...nestedCompounds(compound), ...hasCompounds(compound)].some(readsPlace);
}

/**
 * Collect the compounds nested in one that are matched against an element above the one it is
 * matched against, and ask about that element's place: `:is(.group:first-child *)`. `above`
 * says the compound is itself matched against an element above the one styled.
 */
function placeReadAbove(compound: Compound, elsewhere: PlaceReader[], above: boolean): void {
  const over = [
    ...(compound.ancestors ?? []),
    ...(compound.parents ?? []),
    ...(compound.hostContext ?? []),
  ];
  for (const inner of over) if (readsPlace(inner)) elsewhere.push({ compound: inner });
  // `:is(.a + .b) .c` or `:not(:first-child .b)`: an element whose place changed can change what
  // one under it matches, which is told from no class here. Only such sheets pay. Of the element
  // styled, `.b:is(.a ~ *)` reads what is before the element alone, as a rule's own `~` does.
  const reads = above ? beside : readFromUnder;
  if (nestedSelectors(compound).some(reads)) elsewhere.push({ compound: { classes: [] } });
  for (const inner of over) placeReadAbove(inner, elsewhere, true);
  placeReadNested(compound, elsewhere, above);
}

/**
 * `placeReadAbove` of the compounds nested in one: those of its `:is()` and `:not()` are matched
 * against the element it is, and those of a longer selector in one before its last against others.
 */
function placeReadNested(compound: Compound, elsewhere: PlaceReader[], above: boolean): void {
  for (const inner of [...(compound.not ?? []), ...(compound.is ?? []).flat()]) {
    placeReadAbove(inner, elsewhere, above);
  }
  for (const selector of nestedSelectors(compound)) {
    const last = selector.compounds.length - 1;
    selector.compounds.forEach((inner, at) => placeReadAbove(inner, elsewhere, above || at < last));
  }
}

/** Whether what a selector matches hangs on where an element is among those beside it. */
const beside = (one: ComplexSelector): boolean =>
  one.combinators.some((each) => SIBLING_COMBINATORS.has(each)) ||
  (one.compounds.length > 1 && one.compounds.some(readsPlace));

/**
 * Whether a selector reads the place of an element above the one it ends at: a run of compounds
 * joined by `+` and `~` before a descendant or child combinator, `.a + .b .c`, or a compound
 * there that asks its place, `:first-child > .c`.
 */
function readFromUnder(one: ComplexSelector): boolean {
  let start = 0;
  for (let at = 0; at < one.combinators.length; at++) {
    if (SIBLING_COMBINATORS.has(one.combinators[at]!)) continue;
    const run = one.compounds.slice(start, at + 1);
    if (run.length > 1 || run.some(readsPlace)) return true;
    start = at + 1;
  }
  return false;
}

/** The selectors of more than a compound nested in one, in its `:is()` and its `:not()`. */
const nestedSelectors = (compound: Compound): ComplexSelector[] => [
  ...(compound.notComplex ?? []),
  ...(compound.isComplex ?? []).flat(),
];

/** The compounds nested in one, a `:has()`'s apart. */
const nestedCompounds = (compound: Compound): Compound[] => [
  ...(compound.not ?? []),
  ...(compound.is ?? []).flat(),
  ...(compound.ancestors ?? []),
  ...(compound.parents ?? []),
  ...(compound.hostContext ?? []),
  ...nestedSelectors(compound).flatMap((selector) => selector.compounds),
];

/** The compounds of a compound's `:has()` arguments. */
const hasCompounds = (compound: Compound): Compound[] =>
  (compound.has ?? []).flatMap((test) => [
    ...test.any,
    ...(test.relative ?? []).flatMap((relative) => relative.compounds),
  ]);

/** The element before this one, skipping everything that is not one. */
function previousElement(node: StyleTarget): StyleTarget | null {
  const siblings = node.parent?.childList;
  if (!siblings) return null;
  for (let i = siblings.indexOf(node) - 1; i >= 0; i--) {
    if (isElement(siblings[i]!)) return siblings[i]!;
  }
  return null;
}

/**
 * Whether a node's position satisfies `an + b`.
 *
 * ponytail: the general case counts the node's siblings, so a rule like `:nth-child(2n)` over a
 * long list is quadratic in it. The two that matter - first and last - are answered without
 * counting, and the rest wait for a list that is actually slow.
 */
function matchesNth(node: StyleTarget, test: NthTest): boolean {
  const siblings = node.parent?.childList;
  if (!siblings) return false;

  if (test.a === 0 && test.b === 1 && !test.ofType) {
    return (test.fromEnd ? lastElement(siblings) : firstElement(siblings)) === node;
  }

  const from = countPosition(node, siblings, test.fromEnd === true, test.ofType === true);
  if (from === 0) return false;
  // `an + b` for some whole number of steps, which is what CSS counts from.
  if (test.a === 0) return from === test.b;
  const steps = (from - test.b) / test.a;
  return Number.isInteger(steps) && steps >= 0;
}

/** Which element this is among its siblings, counting from one end or the other. Zero if absent. */
/**
 * Drop from the pending deferred set every property a later rule has now set outright.
 *
 * Per property rather than per declaration: one deferred declaration can cover four sides, and a
 * later `padding-left` should take only that side away from it.
 */
function overriddenBy(
  deferred: DeferredDeclaration[],
  declarations: Readonly<Record<string, unknown>>,
  important: boolean,
): DeferredDeclaration[] | null {
  const kept: DeferredDeclaration[] = [];
  for (const declaration of deferred) {
    // A plain declaration cannot take anything from an important one.
    if (declaration.important && !important) {
      kept.push(declaration);
      continue;
    }
    const props = declaration.props.filter((prop) => !(prop in declarations));
    if (props.length === declaration.props.length) kept.push(declaration);
    else if (props.length) kept.push({ ...declaration, props });
  }
  return kept.length ? kept : null;
}

/**
 * The logical property and the physical one for the same corner or edge, left to right. CSS
 * settles the two as one property, the later declaration winning. A native view has a prop for
 * each and takes one whatever their order: React Native the physical corner, Yoga the logical
 * edge. So a declaration of either takes the other out of the cascade.
 */
const SIDES_LTR: readonly (readonly [logical: string, physical: string])[] = [
  ['borderStartStartRadius', 'borderTopLeftRadius'],
  ['borderStartEndRadius', 'borderTopRightRadius'],
  ['borderEndStartRadius', 'borderBottomLeftRadius'],
  ['borderEndEndRadius', 'borderBottomRightRadius'],
  ...['margin', 'padding'].flatMap((box) => [
    [`${box}Start`, `${box}Left`] as const,
    [`${box}End`, `${box}Right`] as const,
  ]),
  ...['Width', 'Color'].flatMap((part) => [
    [`borderStart${part}`, `borderLeft${part}`] as const,
    [`borderEnd${part}`, `borderRight${part}`] as const,
  ]),
  ['start', 'left'],
  ['end', 'right'],
];

const mirrored = (physical: string): string =>
  physical.includes('Left') || physical === 'left'
    ? physical.replace('Left', 'Right').replace('left', 'right')
    : physical.replace('Right', 'Left').replace('right', 'left');

/** Each property's other form, both ways, in a layout of each direction. */
const twins = (pairs: readonly (readonly [string, string])[]): Readonly<Record<string, string>> =>
  Object.fromEntries(
    pairs.flatMap(([logical, physical]) => [
      [logical, physical],
      [physical, logical],
    ]),
  );

/** The first of `forms` that `read` has a value for. */
function firstRead(forms: readonly string[], read: (prop: string) => unknown): unknown {
  for (const form of forms) {
    const value = read(form);
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * A prop as a parent's inline style sets it: of its two forms, physical and logical, the later, as
 * the parent settles them; then the whole border the style sets, which a side of its own is over.
 */
function inlineSide(
  inline: Readonly<Record<string, unknown>>,
  written: readonly string[],
  prop: string,
  forms: readonly string[],
  orWhole: boolean,
): unknown {
  const set = forms.filter((form) => inline[form] !== undefined);
  const last = set.sort((a, b) => written.indexOf(a) - written.indexOf(b)).at(-1);
  if (last !== undefined) return inline[last];
  const whole = orWhole ? WHOLE_BORDER.exec(prop) : null;
  return whole ? inline[`border${whole[1]}`] : undefined;
}

/** A side's border prop, with the part `borderWidth`, `borderColor` or `borderStyle` sets for all. */
const WHOLE_BORDER = /^border(?:Top|Right|Bottom|Left|Start|End)(Width|Color|Style)$/;

const TWIN: Readonly<Record<'ltr' | 'rtl', Readonly<Record<string, string>>>> = {
  ltr: twins(SIDES_LTR),
  rtl: twins(SIDES_LTR.map(([logical, physical]) => [logical, mirrored(physical)] as const)),
};

/** The props of each edge of a box across and down, in each form Yoga or React Native reads. */
const across = (box: string): string[] =>
  ['Left', 'Right', 'Start', 'End', 'InlineStart', 'InlineEnd'].map((side) => `${box}${side}`);
const down = (box: string): string[] =>
  ['Top', 'Bottom', 'BlockStart', 'BlockEnd'].map((side) => `${box}${side}`);

/** A box's shorthand for every edge, across and down, keyed by the name an inline style uses. */
function boxShorthands(
  all: string,
  edges: { across: string[]; down: string[] },
  axes: { across: string[]; down: string[] },
): [string, string[]][] {
  return [
    [all, [...edges.across, ...edges.down, ...axes.across, ...axes.down]],
    // An axis's own name among them is skipped as one the element sets itself.
    ...axes.across.map((axis): [string, string[]] => [axis, [...edges.across, ...axes.across]]),
    ...axes.down.map((axis): [string, string[]] => [axis, [...edges.down, ...axes.down]]),
  ];
}

/** Every corner, physical and logical, by the name of its radius. */
const CORNERS = [
  ...['TopLeft', 'TopRight', 'BottomLeft', 'BottomRight', 'TopStart', 'TopEnd'],
  ...['BottomStart', 'BottomEnd', 'StartStart', 'StartEnd', 'EndStart', 'EndEnd'],
].map((corner) => `border${corner}Radius`);

/**
 * The props each shorthand an inline style can set covers, in every form a native view reads
 * them: physical, logical and the aliases Yoga takes. A stylesheet's shorthand is compiled to its
 * longhands, so only an element's own style commits one as it is written, and there CSS has it
 * win over a rule's longhand, where Yoga and React Native read the more specific edge or corner.
 */
const COVERS: ReadonlyMap<string, readonly string[]> = new Map([
  ...['margin', 'padding'].flatMap((box) =>
    boxShorthands(
      box,
      { across: across(box), down: down(box) },
      { across: [`${box}Horizontal`, `${box}Inline`], down: [`${box}Vertical`, `${box}Block`] },
    ),
  ),
  ...boxShorthands(
    'inset',
    {
      across: ['left', 'right', 'start', 'end', 'insetInlineStart', 'insetInlineEnd'],
      down: ['top', 'bottom', 'insetBlockStart', 'insetBlockEnd'],
    },
    { across: ['insetInline'], down: ['insetBlock'] },
  ),
  ['gap', ['rowGap', 'columnGap']],
  ['borderWidth', [...across('border'), ...down('border')].map((side) => `${side}Width`)],
  ['borderColor', [...across('border'), ...down('border'), 'borderBlock'].map((s) => `${s}Color`)],
  ['borderBlockColor', down('border').map((side) => `${side}Color`)],
  ['borderRadius', CORNERS],
  ['flex', ['flexGrow', 'flexShrink', 'flexBasis']],
]);

/**
 * The longhands Yoga reads `flex` as when none is set (`Node::resolveFlexGrow`,
 * `resolveFlexShrink`, `processFlexBasis`), so an inline `flex` means the same over a class's.
 * Null for a value that is no finite number, which covers nothing.
 */
function flexParts(n: unknown): Record<string, unknown> | null {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return { flexGrow: n > 0 ? n : 0, flexShrink: n < 0 ? -n : 0, flexBasis: n > 0 ? 0 : 'auto' };
}

/**
 * Whether a value is several CSS values, `4px 8px` or `4px / 8px`, split on whitespace outside
 * brackets. Native takes none of them for a side, so a side keeps its own.
 *
 * ponytail: a side keeps its own rather than taking its part of the value. The renderer's
 * `longhands` splits `padding`, `margin`, `inset` and `gap` into their parts; the others can join it.
 */
function severalValues(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  let flat = value;
  for (let inner = flat; (inner = flat.replace(/\([^()]*\)/g, '()')) !== flat;) flat = inner;
  return flat.split(CSS_SPACE).filter(Boolean).length > 1;
}

/**
 * What a shorthand's value gives each side it covers: undefined for the value itself, the parts
 * of a `flex`, or null for nothing, as for several values.
 */
function partsOf(shorthand: string, value: unknown): Record<string, unknown> | null | undefined {
  if (severalValues(value)) return null;
  return shorthand === 'flex' && value != null ? flexParts(value) : undefined;
}

/**
 * How late React Native applies a shorthand to an edge it shares with another
 * (`YogaLayoutableShadowNode`): the box's own name, then its axis, then the logical axis.
 */
function rankOf(shorthand: string): number {
  if (/(Inline|Block)$/.test(shorthand)) return 2;
  return /(Horizontal|Vertical|BlockColor)$/.test(shorthand) ? 1 : 0;
}

/** The shorthands covering each prop, the one React Native reads first ahead of the rest. */
const COVERED_BY: ReadonlyMap<string, readonly string[]> = (() => {
  const by = new Map<string, string[]>();
  for (const [shorthand, keys] of COVERS) {
    for (const key of keys) by.set(key, [...(by.get(key) ?? []), shorthand]);
  }
  for (const shorthands of by.values()) shorthands.sort((a, b) => rankOf(b) - rankOf(a));
  return by;
})();

/** Whether an element sets a shorthand itself, inline or bound from a token. */
const setsItself = (
  shorthand: string,
  inline: Readonly<Record<string, unknown>>,
  bound: ReadonlyMap<string, unknown> | undefined,
): boolean => inline[shorthand] != null || bound?.has(shorthand) === true;

/** Whether an element sets any shorthand that covers a prop, so that there is anything to do. */
function setsAnyShorthand(
  inline: Readonly<Record<string, unknown>>,
  bound: ReadonlyMap<string, unknown> | undefined,
): boolean {
  for (const key in inline) if (inline[key] != null && COVERS.has(key)) return true;
  if (bound) for (const key of bound.keys()) if (COVERS.has(key)) return true;
  return false;
}

const UNCOVERED = Symbol('uncovered');

/** What `key` takes from the first of its shorthands the element sets and that gives it one. */
function coveredValue(
  key: string,
  shorthands: readonly string[],
  style: Readonly<Record<string, unknown>>,
  inline: Readonly<Record<string, unknown>>,
  bound: ReadonlyMap<string, unknown> | undefined,
): unknown {
  for (const shorthand of shorthands) {
    if (!setsItself(shorthand, inline, bound)) continue;
    const parts = partsOf(shorthand, style[shorthand]);
    if (parts !== null) return parts ? parts[key] : style[shorthand];
  }
  return UNCOVERED;
}

/**
 * Gives each prop in `style` that a shorthand the element sets itself covers the shorthand's
 * value: one in its inline style, `inline`, or bound from a token, `bound`. The value rather than
 * nothing, so a transition of the side eases to it, as in a browser. Not a prop the element sets
 * as well, which Yoga reads over its shorthand as before, nor one a rule marked `!important`,
 * which beats the element's own declaration. Of two shorthands over one prop, the one React Native
 * reads: `paddingInline` over `paddingHorizontal`, whichever was written first.
 *
 * Per commit for every element with a style of its own, so it walks the props in `style`, a few,
 * rather than every side and corner a shorthand covers.
 */
export function underOwnShorthands(
  style: Record<string, unknown>,
  inline: Readonly<Record<string, unknown>>,
  bound: ReadonlyMap<string, unknown> | undefined,
  important: ReadonlySet<string> | undefined,
): void {
  if (!setsAnyShorthand(inline, bound)) return;
  for (const key in style) {
    const shorthands = COVERED_BY.get(key);
    if (!shorthands || key in inline || bound?.has(key) || important?.has(key)) continue;
    const next = coveredValue(key, shorthands, style, inline, bound);
    if (next === UNCOVERED) continue;
    if (next == null) delete style[key];
    else style[key] = next;
  }
}

/** The properties of a rule that have another form, plain and important, or null for neither. */
interface Sided {
  readonly plain: readonly string[];
  readonly important: readonly string[];
}

const sidedOf = new WeakMap<StyleRule, Sided | null>();

function sided(rule: StyleRule): Sided | null {
  let found = sidedOf.get(rule);
  if (found !== undefined) return found;
  const twin = TWIN.ltr;
  const plain = Object.keys(rule.declarations).filter((key) => key in twin);
  const important = rule.important ? Object.keys(rule.important).filter((key) => key in twin) : [];
  for (const declaration of rule.deferred ?? []) {
    for (const prop of declaration.props) {
      if (prop in twin) (declaration.important ? important : plain).push(prop);
    }
  }
  found = plain.length || important.length ? { plain, important } : null;
  sidedOf.set(rule, found);
  return found;
}

/** Of `keys`, in the order a rule wrote them, each whose other form comes after it. */
function writtenEarlier(keys: readonly string[], twin: Readonly<Record<string, string>>): string[] {
  return keys.filter((key, at) => keys.indexOf(twin[key]!) > at);
}

/** The other form of each of `keys`, as the record `overriddenBy` reads. */
function twinsOf(
  keys: readonly string[],
  twin: Readonly<Record<string, string>>,
): Record<string, true> {
  const out: Record<string, true> = {};
  for (const key of keys) out[twin[key]!] = true;
  return out;
}

/**
 * One cascade's settling of the corners and edges set in both forms: each rule's are taken out of
 * what the rules before it left, in the form the rule does not use.
 */
class OtherForms {
  /** Worked out for the first rule that sets a corner or an edge, which most elements have none of. */
  private twin: Readonly<Record<string, string>> | null = null;
  private overImportant: Record<string, true> | null = null;
  private readonly direction: () => 'ltr' | 'rtl';

  constructor(direction: () => 'ltr' | 'rtl') {
    this.direction = direction;
  }

  /** Before `rule` is applied: the other form of what it sets goes, as the same property would. */
  before(
    rule: StyleRule,
    normal: Record<string, unknown>,
    important: Record<string, unknown>,
    deferred: DeferredDeclaration[] | null,
  ): DeferredDeclaration[] | null {
    const sides = sided(rule);
    if (!sides) return deferred;
    const twin = (this.twin ??= TWIN[this.direction()]);
    const plain = twinsOf(sides.plain, twin);
    for (const key in plain) delete normal[key];
    let kept = deferred && overriddenBy(deferred, plain, false);
    if (!sides.important.length) return kept;
    const gone = twinsOf(sides.important, twin);
    for (const key in gone) delete important[key];
    kept &&= overriddenBy(kept, gone, true);
    Object.assign((this.overImportant ??= {}), gone);
    return kept;
  }

  /**
   * Once `rule` is applied, its deferred values among `deferred`: where it wrote both forms, the
   * one it wrote later stands, among its plain declarations and among its important ones. The
   * order is the rule's own, sent with it, since a value settled on device is in another list.
   */
  within(
    rule: StyleRule,
    normal: Record<string, unknown>,
    important: Record<string, unknown>,
    deferred: DeferredDeclaration[] | null,
  ): DeferredDeclaration[] | null {
    if (!rule.sides && !rule.importantSides) return deferred;
    const twin = (this.twin ??= TWIN[this.direction()]);
    let kept = deferred;
    const settle = (order: readonly string[], into: Record<string, unknown>, tier: boolean) => {
      const lost: Record<string, true> = {};
      for (const key of writtenEarlier(order, twin)) {
        delete into[key];
        lost[key] = true;
      }
      kept &&= overriddenBy(kept, lost, tier);
    };
    if (rule.sides) settle(rule.sides, normal, false);
    if (rule.importantSides) settle(rule.importantSides, important, true);
    return kept;
  }

  /** An important one stands over the other form wherever that was set, as over its own. */
  after(
    normal: Record<string, unknown>,
    deferred: DeferredDeclaration[] | null,
  ): DeferredDeclaration[] | null {
    if (!this.overImportant) return deferred;
    for (const key in this.overImportant) delete normal[key];
    return deferred && overriddenBy(deferred, this.overImportant, false);
  }
}

/**
 * The deferred values still standing once `rule` has been applied, plus its own.
 *
 * A plain declaration from this rule beats a `var()` from an earlier one. Deferred values are
 * resolved after the cascade has run, so without this a token would win whatever the cascade
 * said: `.row { background: var(--surface) }` would repaint over
 * `.row:nth-child(odd) { background: ... }`, which is a rule with a pseudo-class on top of the
 * same class and should win. An important one survives a plain declaration, and only an important
 * declaration takes it away.
 */
function carryDeferred(
  deferred: DeferredDeclaration[] | null,
  rule: StyleRule,
): DeferredDeclaration[] | null {
  let kept = deferred;
  if (kept && Object.keys(rule.declarations).length) {
    kept = overriddenBy(kept, rule.declarations, false);
  }
  if (kept && rule.important) kept = overriddenBy(kept, rule.important, true);
  if (rule.deferred) (kept ??= []).push(...rule.deferred);
  return kept;
}

/** The props a background is placed by, which a repeating gradient's tile writes for its image. */
const PLACING = [
  'experimental_backgroundSize',
  'experimental_backgroundPosition',
  'experimental_backgroundRepeat',
] as const;

const isImportantImage = (one: DeferredDeclaration): boolean =>
  one.important === true && one.props.includes(BACKGROUND_IMAGE);

/** One tier of a rule: its declarations, and the placing a tile wrote among them. */
const tierOf = (rule: StyleRule, important: boolean) =>
  important
    ? { tiled: rule.importantTiled, written: rule.important ?? EMPTY }
    : { tiled: rule.tiled, written: rule.declarations };

/** A node's style with the placing a tile gave it, where one did. */
const withTiled = (styled: Styled, tiled: Record<string, unknown> | null): Styled =>
  tiled ? { ...styled, tiled } : styled;

/** Whether a rule gives an image in one tier, written out or settled on device. */
function writesImage(rule: StyleRule, important: boolean): boolean {
  const written = important ? rule.important : rule.declarations;
  if (written && BACKGROUND_IMAGE in written) return true;
  return (
    rule.deferred?.some(
      (one) => (one.important === true) === important && one.props.includes(BACKGROUND_IMAGE),
    ) === true
  );
}

/**
 * What stands under a tile's placing that a declaration settles on device: a `background: var()`
 * before the tile, whose token places an image that beats the tile's.
 */
class UnderDeferred {
  readonly declaration: DeferredDeclaration;
  constructor(declaration: DeferredDeclaration) {
    this.declaration = declaration;
  }
}

/** Of `deferred`, the last of one tier that places `prop`, or under a tile, `underTile` does. */
function lastPlacing(
  deferred: readonly DeferredDeclaration[] | null | undefined,
  prop: string,
  important: boolean,
  key: 'props' | 'underTile',
): DeferredDeclaration | undefined {
  if (!deferred) return undefined;
  for (let at = deferred.length - 1; at >= 0; at--) {
    const one = deferred[at]!;
    if ((one.important === true) === important && one[key]?.includes(prop)) return one;
  }
  return undefined;
}

/**
 * One tier of a cascade's background placing that a repeating gradient's tile wrote (see
 * `StyleRule.tiled`), each prop with what stands under it. The placing belongs to the tile's
 * image: an ordinary image that wins over it is placed as a browser places it, by what a weaker
 * rule said or what the author wrote after the tile, so the tile's placing goes again. What
 * stands under it may be a declaration settled on device, which comes back when the tile goes.
 */
class TilePlacing {
  private readonly under = new Map<string, unknown>();

  /**
   * Before `rule` is applied to `into`, its tier of the style, with `deferred` the declarations
   * settled on device so far. The ones that come back, where an image beats a tile.
   */
  before(
    rule: StyleRule,
    important: boolean,
    into: Record<string, unknown>,
    deferred: readonly DeferredDeclaration[] | null,
  ): DeferredDeclaration[] | null {
    const { tiled, written } = tierOf(rule, important);
    // Most rules, and every rule until a tile's, have nothing to do here.
    if (!this.under.size && !tiled) return null;
    // An ordinary image: what it places itself is applied over this next.
    const back = !tiled && writesImage(rule, important) ? this.drop(into) : null;
    for (const prop of PLACING) {
      if (!(prop in written)) continue;
      const own = tiled?.[prop];
      if (own === undefined) this.under.delete(prop);
      else {
        this.under.set(prop, own ?? this.beneath(prop, into, rule, important, deferred));
      }
    }
    return back;
  }

  /**
   * What stands under a tile's placing of `prop`: what its own rule settles before it, or an
   * earlier rule does, then under an earlier tile's, what that covered.
   */
  private beneath(
    prop: string,
    into: Readonly<Record<string, unknown>>,
    rule: StyleRule,
    important: boolean,
    deferred: readonly DeferredDeclaration[] | null,
  ): unknown {
    const settled =
      lastPlacing(rule.deferred, prop, important, 'underTile') ??
      lastPlacing(deferred, prop, important, 'props');
    if (settled) return new UnderDeferred({ ...settled, props: [prop], underTile: undefined });
    return this.under.has(prop) ? this.under.get(prop) : into[prop];
  }

  /**
   * Once the cascade has run: an important image wins over a plain tile's, and takes none of it,
   * and an important size, position or repeat wins over the tile's, so nothing is put back for it.
   * The declarations that come back.
   */
  underImportant(
    important: Readonly<Record<string, unknown>>,
    deferred: readonly DeferredDeclaration[] | null,
    into: Record<string, unknown>,
  ): DeferredDeclaration[] | null {
    const back =
      BACKGROUND_IMAGE in important || deferred?.some(isImportantImage) ? this.drop(into) : null;
    for (const prop of PLACING) if (prop in important) this.under.delete(prop);
    return back;
  }

  /** The tile's placing gone from `into`, what it covered back, and the declarations that come back. */
  drop(into: Record<string, unknown>): DeferredDeclaration[] | null {
    let back: DeferredDeclaration[] | null = null;
    for (const [prop, value] of this.under) {
      if (value instanceof UnderDeferred) (back ??= []).push(value.declaration);
      if (value === undefined || value instanceof UnderDeferred) delete into[prop];
      else into[prop] = value;
    }
    this.under.clear();
    return back;
  }

  /** The placing a tile wrote that stands, to what is under it, or null for none. */
  standing(): Record<string, unknown> | null {
    return this.under.size ? Object.fromEntries(this.under) : null;
  }
}

/** `deferred` with the declarations a tile gave way to after it, where any did. */
const withBack = (
  deferred: DeferredDeclaration[] | null,
  back: readonly DeferredDeclaration[] | null,
): DeferredDeclaration[] | null => (back ? [...(deferred ?? []), ...back] : deferred);

/**
 * Takes a tile's placing out of `style` where the element sets an image itself, inline or bound,
 * which wins over the tile's image (`StyleCache.tiled`): what is under it stands, as it would
 * under a rule's image. A size, position or repeat the element sets itself, as its `background`
 * shorthand does, stands over both.
 */
export function underOwnImage(
  style: Record<string, unknown>,
  inline: Readonly<Record<string, unknown>>,
  bound: ReadonlyMap<string, unknown> | undefined,
  tiled: Readonly<Record<string, unknown>> | undefined,
): void {
  if (!tiled) return;
  if (inline[BACKGROUND_IMAGE] === undefined && !bound?.has(BACKGROUND_IMAGE)) return;
  for (const prop in tiled) {
    if (inline[prop] !== undefined || bound?.has(prop)) continue;
    const value = tiled[prop];
    if (value === undefined) delete style[prop];
    else style[prop] = value;
  }
}

const NO_DECLARATIONS: Readonly<Record<string, unknown>> = Object.freeze({});

const pick = <T>(from: Readonly<Record<string, T>>, names: readonly string[]): Record<string, T> =>
  Object.fromEntries(names.map((name) => [name, from[name]!]));

const isImportant = (rule: StyleRule): boolean =>
  rule.important !== undefined ||
  rule.importantTokens !== undefined ||
  rule.deferred?.some((one) => one.important) === true;

/**
 * The matched rules in the order their declarations apply, weakest first.
 *
 * That is the order they matched in, unless a layered rule is important. Layers turn round for
 * `!important`: an important declaration in a layer beats one in a later layer, and both beat one
 * in no layer. So each such rule is split, its plain declarations where it matched, and its
 * important ones after every plain one, in the layers' order reversed.
 */
function byImportance(
  matched: readonly StyleRule[],
  places: WeakMap<StyleRule, LayerPlace>,
): readonly StyleRule[] {
  if (!matched.some((rule) => rule.layer !== undefined && isImportant(rule))) return matched;
  const plain = matched.map((rule) =>
    isImportant(rule)
      ? {
          ...rule,
          important: undefined,
          importantTokens: undefined,
          deferred: rule.deferred?.filter((one) => !one.important),
        }
      : rule,
  );
  const important = matched
    .filter(isImportant)
    // Stable, so rules of one layer keep the order their specificity gave them. Sorted before
    // they are copied, since a rule's place is kept by the rule itself.
    .sort((a, b) => layerOrder(places.get(b), places.get(a)))
    .map((rule) => ({
      ...rule,
      declarations: NO_DECLARATIONS,
      // Its important custom properties alone: the plain ones were applied where it matched.
      tokens: rule.importantTokens && pick(rule.tokens!, rule.importantTokens),
      deferred: rule.deferred?.filter((one) => one.important),
    }));
  return [...plain, ...important];
}

function countPosition(
  node: StyleTarget,
  siblings: readonly StyleTarget[],
  fromEnd: boolean,
  ofType: boolean,
): number {
  let position = 0;
  let seen = 0;
  for (const sibling of siblings) {
    if (!isElement(sibling) || (ofType && typeOf(sibling) !== typeOf(node))) continue;
    seen++;
    if (sibling === node) position = seen;
  }
  if (position === 0) return 0;
  return fromEnd ? seen - position + 1 : position;
}

function firstElement(siblings: readonly StyleTarget[]): StyleTarget | null {
  for (const sibling of siblings) if (isElement(sibling)) return sibling;
  return null;
}

function lastElement(siblings: readonly StyleTarget[]): StyleTarget | null {
  for (let i = siblings.length - 1; i >= 0; i--) {
    if (isElement(siblings[i]!)) return siblings[i]!;
  }
  return null;
}

/**
 * How much specificity a component's own rules gain over the application's global sheet.
 *
 * One class, which is precisely what Angular's emulated encapsulation already grants them by
 * rewriting a component rule to carry an `[_ngcontent-x]` attribute. Matching that keeps the
 * precedence people already have in their fingers rather than inventing a rule for native.
 */
const COMPONENT_SPECIFICITY_BUMP = 1_000;

/**
 * Where a layer is among every layer the app's sheets have named: at each depth, its place among
 * the layers nested in its parent, in the order they were first named.
 */
type LayerPlace = readonly number[];

/** The layers named so far at one depth, each with its place and the layers nested in it. */
interface LayerNames {
  readonly place: number;
  readonly nested: Map<string, LayerNames>;
}

/**
 * Two rules' layers, weakest first: a layer before each one named after it, a layer's nested
 * layers before its own rules, and every layered rule before a rule in no layer.
 */
function layerOrder(a: LayerPlace | undefined, b: LayerPlace | undefined): number {
  if (a === b) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  const shared = Math.min(a.length, b.length);
  for (let depth = 0; depth < shared; depth++) {
    if (a[depth] !== b[depth]) return a[depth]! - b[depth]!;
  }
  // One is nested in the other, whose own rules are the stronger.
  return b.length - a.length;
}

/**
 * The engine's own styles for HTML's text elements, as rules to match before any a stylesheet
 * holds, so every rule an author writes beats them whatever its specificity, as a browser's own
 * sheet is beaten. Offered only to a node marked `styled`, which few are.
 */
const ELEMENT_ENTRIES: readonly RuleEntry[] = ELEMENT_STYLES.rules.map((rule) => ({
  rule,
  sheet: ELEMENT_STYLES,
  weight: rule.specificity,
}));

/** A browser's own styles for HTML's blocks, matched as `ELEMENT_ENTRIES` are: see `BROWSER_STYLES`. */
const BROWSER_ENTRIES: readonly RuleEntry[] = BROWSER_STYLES.rules.map((rule) => ({
  rule,
  sheet: BROWSER_STYLES,
  weight: rule.specificity,
}));

/**
 * Whether a selector, or any selector inside it, asks about what is beside or beneath the element
 * it is matched against, or about its place in its parent's list: `+` or `~`, `:nth-child()` and
 * its family, `:empty`, or `:has()`. Two elements alike in themselves and in everything over them
 * can still match such a rule differently, so neither is given what the other matched unless the
 * rule cannot be for either: see `AroundReach`. Read as `collectClasses` reads a rule, through
 * every field, so a selector nested anywhere is seen.
 */
function asksAround(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(asksAround);
  const part = value as Partial<Compound> & { combinators?: readonly Combinator[] };
  if (part.nth !== undefined || part.empty !== undefined || part.has !== undefined) return true;
  if (part.combinators?.some((one) => SIBLING_COMBINATORS.has(one))) return true;
  return Object.values(value).some(asksAround);
}

/** What an element is tested for cheaply, by kind: a class, an id, a name, an attribute. */
interface Marks {
  readonly classes: Set<string>;
  readonly ids: Set<string>;
  readonly types: Set<string>;
  readonly attributes: Set<string>;
}

const noMarks = (): Marks => ({
  classes: new Set(),
  ids: new Set(),
  types: new Set(),
  attributes: new Set(),
});

const marksEmpty = (marks: Marks): boolean =>
  marks.classes.size + marks.ids.size + marks.types.size + marks.attributes.size === 0;

/**
 * Which elements the rules of a sheet that ask around (`asksAround`) can be for, by a mark each
 * such rule asks its element to have, or its parent, or an element over it: `.space-y-4 > * ~ *`
 * is for nothing but a child of a `.space-y-4`, and `.row:nth-child(2n)` for nothing but a `.row`.
 * An element without a mark of `self`, under a parent without one of `parent`, with no mark of
 * `above` on itself or over it, is matched by none of those rules, so it can be given what an
 * element alike matched: see `StyleResolver.matchedShared`.
 */
interface AroundReach {
  /** Some such rule asks no mark of its element or of any over it: it can be for any element. */
  readonly any: boolean;
  /** A mark of each rule the element itself must have. */
  readonly self: Marks;
  /** A mark of each rule the element's parent must have. */
  readonly parent: Marks;
  /** A mark of each rule the element, or one over it, must have. */
  readonly above: Marks;
}

type Reaching = { -readonly [K in keyof AroundReach]: AroundReach[K] };

const reaching = (): Reaching => ({
  any: false,
  self: noMarks(),
  parent: noMarks(),
  above: noMarks(),
});

/**
 * One thing an element must have to match a compound, among those `hasMark` tests: its first
 * class, its id, an attribute it must have whatever its value, its name, or one of those of the
 * compound of an `:is()` with no other argument. `:not()` asks nothing an element must have.
 */
function markOf(compound: Compound, into: Marks): boolean {
  if (compound.classes.length) return !!into.classes.add(compound.classes[0]!);
  if (compound.id !== undefined) return !!into.ids.add(compound.id);
  // A control's state is asked of its states before its props, and `class` of its class list.
  const test = compound.attributes?.find((one) => !one.state && one.name !== 'class');
  if (test) return !!into.attributes.add(test.name);
  if (compound.type !== undefined && compound.type !== '*') return !!into.types.add(compound.type);
  for (const alternatives of compound.is ?? []) {
    if (alternatives.length === 1 && markOf(alternatives[0]!, into)) return true;
  }
  return false;
}

/**
 * Note in `into` a mark that a rule asks of its element, `self`, or failing that of its parent,
 * `parent`, or of an element over it, `above`. A compound joined to the one after it by a child
 * or a descendant combinator is over that one's element, and so is what a compound asks for over
 * its own (`parents`, `ancestors`); a compound before `+` or `~` is beside it, at the same height,
 * and is over the element only in what it asks for over itself. Only child combinators and
 * siblings between the element and a compound one over it make that compound its parent's. A
 * rule with no such mark is for any element.
 */
function noteReach(rule: StyleRule, into: Reaching): void {
  if (!reachOf(rule, false, 0, into)) into.any = true;
}

/**
 * Note a mark of a selector whose last compound is `height` elements over a rule's own, or beside
 * the one that is (`beside`), as `noteReach` does for a rule's: whether one was found.
 */
function reachOf(
  selector: ComplexSelector,
  beside: boolean,
  height: number,
  into: Reaching,
): boolean {
  const { compounds, combinators } = selector;
  for (let at = compounds.length - 1; at >= 0; at--) {
    const joined = at < compounds.length - 1 ? combinators[at]! : null;
    const besideHere = joined === null ? beside : SIBLING_COMBINATORS.has(joined);
    // A descendant combinator leaves how far over it only at least: `Infinity` from there on.
    if (joined !== null && !besideHere) height = joined === 'child' ? height + 1 : Infinity;
    if (markAt(compounds[at]!, besideHere, height, into)) return true;
  }
  return false;
}

/**
 * Note a mark of a compound `height` elements over a rule's own, `Infinity` for one at least
 * that far, or beside the one that is (`beside`): see `noteReach`. Whether one was found. An
 * `:is()` of one longer selector, `:where(.space-y-4 > :not(:last-child))` as Tailwind writes
 * one, is read as the rest of the rule is, from the compound it is in.
 */
function markAt(compound: Compound, beside: boolean, height: number, into: Reaching): boolean {
  const at = (up: number): Marks => (up === 0 ? into.self : up === 1 ? into.parent : into.above);
  if (!beside && markOf(compound, at(height))) return true;
  if (compound.parents?.some((one) => markOf(one, at(height + 1)))) return true;
  if (compound.ancestors?.some((one) => markOf(one, into.above))) return true;
  return (
    compound.isComplex?.some(
      (alternatives) =>
        alternatives.length === 1 && reachOf(alternatives[0]!, beside, height, into),
    ) === true
  );
}

/** What the rules of a sheet that ask around reach, or null for a sheet with none. Read once. */
const AROUND = new WeakMap<StyleSheet, AroundReach | null>();

function aroundReach(sheet: StyleSheet | null): AroundReach | null {
  if (sheet === null) return null;
  let reach = AROUND.get(sheet);
  if (reach === undefined) {
    const found = reaching();
    let asks = false;
    for (const rule of sheet.rules) {
      if (
        rule.combinators.some((one) => SIBLING_COMBINATORS.has(one)) ||
        asksAround(rule.compounds)
      ) {
        asks = true;
        noteReach(rule, found);
      }
    }
    // A sheet that says it asks, with no rule seen to: every element is matched on its own.
    if (!asks && (sheet.structural === true || sheet.has === true)) asks = found.any = true;
    reach = asks ? found : null;
    AROUND.set(sheet, reach);
  }
  return reach;
}

/** The reach of the rules that ask around in several sheets together, or null for none. */
function aroundReachOf(sheets: readonly (StyleSheet | null)[]): AroundReach | null {
  let all: Reaching | null = null;
  for (const sheet of sheets) {
    const reach = aroundReach(sheet);
    if (reach === null) continue;
    all ??= reaching();
    all.any ||= reach.any;
    for (const [to, from] of [
      [all.self, reach.self],
      [all.parent, reach.parent],
      [all.above, reach.above],
    ] as const) {
      for (const kind of ['classes', 'ids', 'types', 'attributes'] as const)
        for (const name of from[kind]) to[kind].add(name);
    }
  }
  return all;
}

/** Whether an element has one of `marks` itself, as `matchesCompound` reads each. */
function hasMark(node: StyleTarget, marks: Marks): boolean {
  if (marks.classes.size && node.classes) {
    for (const name of node.classes) if (marks.classes.has(name)) return true;
  }
  if (marks.ids.size && marks.ids.has(node.props['nativeID'] as string)) return true;
  if (marks.types.size && marks.types.has(node.typeName ?? node.tag)) return true;
  for (const name of marks.attributes) if (attributePresent(node, name)) return true;
  return false;
}

/** Whether an attribute is there for a test of it with no value, as `matchesAttribute` says. */
function attributePresent(node: StyleTarget, name: string): boolean {
  const value = attributeOf(node, name);
  return value !== undefined && value !== null && value !== false;
}

/** What matching reads of an element and everything over it, as one key: see `matchedShared`. */
interface ShareKey {
  /** The key of each element under one with this key, by what matching reads of it alone. */
  readonly under: Map<string, ShareKey>;
  /** What an element with this key matches, once one has been matched. */
  rules?: readonly StyleRule[];
}

/** What the elements matched in one commit matched, by `ShareKey`: see `matchedShared`. */
interface MatchShare {
  /** What the keys were made under. Any of them moving starts the share again. */
  readonly generation: number;
  readonly named: number;
  readonly deep: number;
  readonly layered: boolean;
  readonly boxes: boolean;
  /**
   * What the rules that ask around in the sheets every element is matched against can be for,
   * or null for none: an element one of them can be for is matched on its own.
   */
  readonly around: AroundReach | null;
  /** The attributes any selector reads, by name, in the order a key reads them. */
  readonly names: readonly string[];
  /** The key above a node with no parent. */
  readonly root: ShareKey;
  /** Each node's key in this commit, or null for one that shares nothing. */
  readonly keys: Map<StyleTarget, ShareKey | null>;
  /** Whether a node or one over it has one of some marks, by the marks: see `AroundReach`. */
  readonly marked: Map<Marks, Map<StyleTarget, boolean>>;
}

/** Whether `StyleResolver.shareMatches` shares anything: off only in a test, to compare with. */
let sharing = true;

/** Share what alike elements match, or match each on its own: for a test that compares the two. */
export function setMatchSharing(on: boolean): void {
  sharing = on;
}

/**
 * What the engine's own styles for HTML's elements read of an element: the attributes they name,
 * and whether one asks around it. Read once, on the first commit that shares.
 */
let entries: { readonly names: readonly string[]; readonly around: boolean } | null = null;

function entryStyles(): { readonly names: readonly string[]; readonly around: boolean } {
  const sheets = [ELEMENT_STYLES, BROWSER_STYLES] as readonly StyleSheet[];
  return (entries ??= {
    names: sheets.flatMap((sheet) => [...classReach(sheet).named]),
    around: sheets.some((sheet) => aroundReach(sheet) !== null),
  });
}

/** A string as a part of a key: its length first, so no two lists of parts read alike. */
const keyPart = (text: string): string => text.length + ':' + text;

/** An attribute's value as a part of a key, or null for one no key can tell apart cheaply. */
function valuePart(value: unknown): string | null {
  switch (typeof value) {
    case 'undefined':
      return '-';
    case 'string':
      return 's' + keyPart(value);
    case 'number':
    case 'boolean':
      return typeof value + String(value) + ';';
    default:
      return value === null ? 'n' : null;
  }
}

/**
 * The interaction states of an element matching reads, and whether the engine's own styles are
 * matched on it, as bits of one number. Not `anonymous` or `outsideCascade`: a node that is
 * either is never matched, and no selector asks either of an element over the one matched.
 */
function flagsOf(node: StyleTarget): number {
  return (
    (node.focused ? 1 : 0) |
    (node.active ? 2 : 0) |
    (node.hovered ? 4 : 0) |
    (node.focusWithin ? 8 : 0) |
    (node.focusVisible ? 16 : 0) |
    (node.styled ? 32 : 0) |
    (node.browserStyled ? 64 : 0)
  );
}

/** One rule in a cascade: the sheet it came from, which `:host` needs, and its weight here. */
interface RuleEntry {
  readonly rule: StyleRule;
  readonly sheet: StyleSheet;
  readonly weight: number;
}

/**
 * The bucket a rule is filed under: the most selective simple selector in its rightmost compound,
 * which is what a browser calls the key selector.
 *
 * Matching counts leftwards from that compound, so if it cannot match a node then nothing to its
 * left needs looking at. Anything that could match a node whose name, id and classes say nothing -
 * an attribute test, `:host`, `:is()`, a bare pseudo-class, `*` - goes in the universal bucket and
 * is offered to everything, because the alternative is a rule that silently stops applying.
 */
export function ruleKey(rule: StyleRule): string {
  return ruleKeys(rule)[0]!;
}

/**
 * Every bucket a rule is filed under. One, but for a rule whose rightmost compound is only an
 * `:is()` of compounds that each have a key: it is filed under each of theirs, since a node it
 * matches has one of them.
 *
 * Two kinds of rule say nothing of the node's own name and still say whose child it is: one for
 * a generated box, `.card::before`, which is `.card > ::before` here, and one for any child,
 * `.row > *`. Each is filed under the parent's class, and offered to the children of an element
 * that has it. Filed by the box's own name, every `::before` rule there is would be offered to
 * every such box.
 */
export function ruleKeys(rule: StyleRule): readonly string[] {
  const key = rule.compounds[rule.compounds.length - 1];
  if (!key) return EVERY_NODE;
  if (key.classes.length) return [`class:${key.classes[0]}`];
  if (key.id !== undefined) return [`id:${key.id}`];
  const held = parentClass(rule, key);
  if (key.type !== undefined && !(held !== undefined && isGenerated(key.type))) {
    return [`type:${key.type}`];
  }
  if (held !== undefined) return [`in:${held}`];
  return alternativeKeys(key) ?? attributeKey(key) ?? ancestorKeys(rule, key) ?? EVERY_NODE;
}

/**
 * The buckets of a rule for anything inside an element with a class, `.item:focus *`: under the
 * class, or each class the element may have instead. Offered to what has such an element
 * somewhere over it, where the universal bucket has every element walk to the root to find none.
 */
function ancestorKeys(rule: StyleRule, key: Compound): string[] | undefined {
  const joined = rule.combinators[rule.combinators.length - 1];
  const above =
    key.ancestors?.[0] ??
    (joined === 'descendant' ? rule.compounds[rule.compounds.length - 2] : undefined);
  if (!above) return undefined;
  if (above.classes.length) return [`under:${above.classes[0]}`];
  const any = above.is?.[0];
  if (!any?.length || any.some((one) => !one.classes.length)) return undefined;
  return any.map((one) => `under:${one.classes[0]}`);
}

/**
 * The bucket of a rule that names its element by an attribute and nothing else, `[ngpButton]`:
 * a prop the element has to have, which is how a headless library names every element it
 * styles. Not `class`, which is no prop of the element's to find the bucket by.
 */
function attributeKey(key: Compound): string[] | undefined {
  const named = key.attributes?.find((test) => test.name !== 'class');
  return named ? [`attr:${named.name}`] : undefined;
}

/** A class the node's parent has to have for the rule to match, where its selector says one. */
function parentClass(rule: StyleRule, key: Compound): string | undefined {
  const written = key.parents?.find((compound) => compound.classes.length > 0);
  if (written) return written.classes[0];
  if (rule.combinators[rule.combinators.length - 1] !== 'child') return undefined;
  return rule.compounds[rule.compounds.length - 2]?.classes[0];
}

/** The keys of each compound a bare `:is()` takes, or nothing where one of them has none. */
function alternativeKeys(key: Compound): string[] | undefined {
  const any = key.is?.[0];
  if (!any?.length) return undefined;
  const keys: string[] = [];
  for (const one of any) {
    if (one.classes.length) keys.push(`class:${one.classes[0]}`);
    else if (one.id !== undefined) keys.push(`id:${one.id}`);
    else if (one.type !== undefined) keys.push(`type:${one.type}`);
    else return undefined;
  }
  return keys;
}

const UNIVERSAL = '*';
const EVERY_NODE: readonly string[] = [UNIVERSAL];

/**
 * Where each kind of sheet is filed, as a multiple of the room one sheet's rules are given: the
 * global sheet first, then a host's own, its creator's, and each added sheet after those.
 */
const SHEET_ROOM = 1_000_000;
const HOSTS = 1;
const CREATED = 2;
const ADDED = 3;

/** A rule in an index, and where it comes among rules of the same weight: the order it was written in. */
interface IndexedEntry {
  readonly entry: RuleEntry;
  readonly at: number;
}

export interface RuleIndex {
  readonly buckets: Map<string, IndexedEntry[]>;
  readonly universal: IndexedEntry[];
  /** Whether any rule is filed under an attribute, which a node's props are then looked up for. */
  attributes?: boolean;
  /** Whether any is filed under the class of an element its own is inside. */
  under?: boolean;
}

/**
 * File rules by key selector, each at `from` and on: its place among every rule there is, which
 * settles the order of two of the same weight. Into an index there already where one is given,
 * so a sheet that arrives later is added to what is filed and nothing is filed again.
 */
export function indexRules(
  entries: readonly RuleEntry[],
  into: RuleIndex = { buckets: new Map(), universal: [] },
  from = 0,
): RuleIndex {
  styleStats.rulesFiled += entries.length;
  entries.forEach((entry, n) => {
    const indexed = { entry, at: from + n };
    for (const key of ruleKeys(entry.rule)) {
      if (key === UNIVERSAL) {
        into.universal.push(indexed);
        continue;
      }
      if (key.startsWith('attr:')) into.attributes = true;
      else if (key.startsWith('under:')) into.under = true;
      const bucket = into.buckets.get(key);
      if (bucket) bucket.push(indexed);
      else into.buckets.set(key, [indexed]);
    }
  });
  return into;
}

/** Rules in the order they were filed in, which is the order of a list sorted before it was. */
const byPlace = (a: IndexedEntry, b: IndexedEntry): number => a.at - b.at;

/** Add to `found` what one index holds in the buckets a node's name, id and classes reach. */
function reach(node: StyleTarget, index: RuleIndex, found: IndexedEntry[]): void {
  const take = (key: string): void => {
    const bucket = index.buckets.get(key);
    if (bucket) found.push(...bucket);
  };
  if (index.universal.length) found.push(...index.universal);
  take(`type:${node.typeName ?? node.tag}`);
  const id = node.props['nativeID'];
  if (typeof id === 'string') take(`id:${id}`);
  if (node.classes) for (const name of node.classes) take(`class:${name}`);
  // What is written for any child of an element with one of the parent's classes.
  const around = node.parent?.classes;
  if (around) for (const name of around) take(`in:${name}`);
  if (index.attributes) reachByAttribute(node, take);
  if (index.under) reachUnder(node, take);
}

/** The buckets of the classes of every element over a node. */
function reachUnder(node: StyleTarget, take: (key: string) => void): void {
  for (let above = node.parent; above; above = above.parent) {
    if (above.classes) for (const name of above.classes) take(`under:${name}`);
  }
}

/** The buckets of the attributes a node has: a prop of its own that is set. */
function reachByAttribute(node: StyleTarget, take: (key: string) => void): void {
  const kept = node.keptAttributes;
  for (const name in node.props) {
    const value = node.props[name];
    // As `matchesAttribute` has it: a prop that is false is an attribute that is not there.
    if (value !== undefined && value !== null && value !== false) take(`attr:${name}`);
    else if (kept?.[name] !== undefined) take(`attr:${name}`);
  }
  // One kept by no prop's name: a prop's is taken above.
  if (kept) for (const name in kept) if (!(name in node.props)) take(`attr:${name}`);
  if (node.controlStates) reachByState(node.controlStates, take);
}

/** The buckets of a control's state, `:checked`, filed by the attribute's name: see `AttributeTest.state`. */
function reachByState(states: ReadonlyMap<string, boolean>, take: (key: string) => void): void {
  for (const [name, on] of states) if (on) take(`attr:${name}`);
}

/**
 * The rules worth trying against a node, in cascade order: `order` says which of two comes
 * first, and with none it is the order they were filed in.
 *
 * From each index, only the buckets the node's name, id and classes reach, which is the entire
 * point of the index: the lists are short by construction, so sorting them is cheap.
 */
export function candidateRules(
  node: StyleTarget,
  indexes: RuleIndex | readonly RuleIndex[],
  order: (a: IndexedEntry, b: IndexedEntry) => number = byPlace,
): RuleEntry[] {
  const found: IndexedEntry[] = [];
  const all = Array.isArray(indexes) ? (indexes as readonly RuleIndex[]) : [indexes as RuleIndex];
  for (const index of all) reach(node, index, found);
  if (found.length < 2) return found.map((indexed) => indexed.entry);
  found.sort(order);
  // A rule filed under two keys the node has is offered once.
  const offered: RuleEntry[] = [];
  for (let i = 0; i < found.length; i++) {
    if (found[i] !== found[i - 1]) offered.push(found[i]!.entry);
  }
  return offered;
}

/**
 * The properties the rules matching a node declared `!important`, or nothing where none did:
 * each by its own name and by the other form of it, so `margin-left` stands over an inline
 * `marginStart` as it does over an inline `marginLeft`.
 */
function importantNames(
  result: CascadeResult,
  twin: () => Readonly<Record<string, string>>,
): ReadonlySet<string> | undefined {
  const deferred = result.deferred?.filter((one) => one.important) ?? [];
  if (!result.important && !deferred.length) return undefined;
  const names = [...Object.keys(result.important ?? {}), ...deferred.flatMap((one) => one.props)];
  const sided = names.filter((name) => name in TWIN.ltr);
  return new Set(sided.length ? [...names, ...sided.map((name) => twin()[name]!)] : names);
}

/** What the rules matching one node add up to. */
interface CascadeResult {
  readonly declarations: Record<string, unknown>;
  /** The important declarations alone, which a deferred value that is not important cannot beat. */
  readonly important: Record<string, unknown> | null;
  readonly tokens: Record<string, TokenValue> | null;
  /** The custom properties among `tokens` declared `!important`, which the element's own do not take. */
  readonly importantTokens: Record<string, TokenValue> | null;
  readonly deferred: DeferredDeclaration[] | null;
  /** The plain background placing a tile wrote, to what stands under it: see `TilePlacing`. */
  readonly tiled: Record<string, unknown> | null;
}

/** What `em` falls back to when nothing in scope has set a font size. The web's default. */
const DEFAULT_FONT_SIZE = 16;

/**
 * The rules a node matched, to style it from again: for a change above it, and not for one of
 * its own or beneath it, which can change what it matches.
 */
function rulesKept(cached: StyleCache, node: StyleTarget): readonly StyleRule[] | undefined {
  return node.ownDirty || node.hasDirty ? undefined : cached.rules;
}

/** Shared empty result. Never handed out anywhere that mutates it. */
const EMPTY: Record<string, unknown> = {};

/** Stands in for the parent of a root node, so the comparison needs no null case. */
const ROOT_CONTEXT: object = {};
/** The `scope` over a node with no parent. */
const ROOT_SCOPE: object = {};
/**
 * The `scope` of the one cache every node with nothing to style shares. It is no one node's, so
 * nothing styled under it, or holding it, is taken to match what it did.
 */
const SHARED_SCOPE: object = {};

/** Shared empty token map, for the overwhelmingly common case of a subtree defining none. */
const NO_TOKENS: Readonly<Record<string, TokenValue>> = {};

/**
 * Conditions generations are unique across every resolver in the process, not merely
 * increasing within one, because the memo they stamp lives on the compiled rule and a sheet is
 * shared by every engine that mounts the component.
 */
let generations = 0;

/** What a sheet's rules are written for: the last compound of each, by its class or its name. */
export interface Subjects {
  readonly classes: Set<string>;
  readonly types: Set<string>;
  /**
   * The classes of the boxes that rules for anything are written inside: `.dialog > :first-child`
   * is for any element, but only one that has an element with `dialog` over it.
   */
  readonly inside: Set<string>;
  /** A rule for anything anywhere: no class, no name, and no such box to be in. */
  any: boolean;
  /**
   * In what a class reaches: a rule is for the element that has the class, `.on`, which is then
   * matched again itself. Unset where the rules are only for elements under it.
   */
  own?: boolean;
  /**
   * In what a class reaches: a rule names it in `:has()`, `.field:has(.on)`, which the boxes
   * above the element that has it are then asked again.
   */
  beneath?: boolean;
  /**
   * In what a class reaches: a rule names it in `:has(> )` alone, `.field:has(> .on)`, which only
   * the box right above the element that has it is then asked again.
   */
  parentHas?: boolean;
}

interface Addition {
  readonly before: number;
  readonly after: number;
  readonly subjects: Subjects;
}

const subjects = new WeakMap<StyleSheet, Subjects>();

function subjectsOf(sheet: StyleSheet): Subjects {
  let found = subjects.get(sheet);
  if (found) return found;
  const classes = new Set<string>();
  const types = new Set<string>();
  const inside = new Set<string>();
  const all = { classes, types, inside, any: false };
  for (const rule of sheet.rules) noteSubject(all, rule);
  subjects.set(sheet, (found = all));
  return found;
}

/**
 * A box a rule asks `:has()` of that is not the node it styles, `.card:has(.x) .title`, by the
 * classes the rule asks of that box, with what the rule is for: the nodes under such a box to
 * match again when what is in it changes.
 */
export interface HasAbove {
  readonly classes: readonly string[];
  /** The element the box is, where the rule names one. */
  readonly type?: string;
  readonly subjects: Subjects;
  /**
   * The box is before the node, or before a box the node is in: `.card:has(.x) ~ .title`. What
   * comes after it is matched again as well as what is under it.
   */
  readonly beside?: true;
}

const HAS_ABOVE = new WeakMap<StyleSheet, readonly HasAbove[]>();

/** Whether a compound, or one it asks of the same node, uses `:has()`. */
const asksBeneath = (compound: Compound): boolean =>
  compound.has !== undefined ||
  [
    ...(compound.not ?? []),
    ...(compound.is ?? []).flat(),
    ...nestedSelectors(compound).map((selector) => selector.compounds.at(-1)!),
  ].some(asksBeneath);

/**
 * The boxes other than the styled node that a compound asks `:has()` of: the compound's own
 * node, where that is not the styled one, each box it is asked to be inside,
 * `.body:is(.card:has(.x) *) .title`, and each element an `:is()` or `:not()` of more than a
 * compound asks about, which can be before it as well as above it.
 */
function* boxesAsked(
  compound: Compound,
  styled: boolean,
  beside: boolean,
): Generator<{ box: Compound; beside: boolean }> {
  if (!styled && asksBeneath(compound)) yield { box: compound, beside };
  for (const key of ['ancestors', 'parents', 'hostContext'] as const) {
    for (const outer of compound[key] ?? []) yield* boxesAsked(outer, false, beside);
  }
  for (const selector of nestedSelectors(compound)) {
    const last = selector.compounds.length - 1;
    // The last is the compound's own node, which `asksBeneath` has asked of already.
    for (const [at, inner] of selector.compounds.entries()) {
      yield* boxesAsked(inner, at === last, at === last ? beside : true);
    }
  }
}

/** Each box a sheet's rules ask `:has()` of other than the node they style. */
export function hasAbove(sheet: StyleSheet): readonly HasAbove[] {
  let known = HAS_ABOVE.get(sheet);
  if (known === undefined) {
    const found: HasAbove[] = [];
    for (const rule of sheet.rules) {
      const last = rule.compounds.length - 1;
      for (const [at, compound] of rule.compounds.entries()) {
        const before = rule.combinators.slice(at).some((one) => SIBLING_COMBINATORS.has(one));
        for (const { box, beside } of boxesAsked(compound, at === last, before)) {
          const subjects = noSubjects();
          noteSubject(subjects, rule);
          found.push({
            classes: classesOf(box),
            ...(box.type !== undefined ? { type: box.type } : {}),
            subjects,
            ...(beside ? { beside: true } : {}),
          });
        }
      }
    }
    HAS_ABOVE.set(sheet, (known = found));
  }
  return known;
}

/** Whether `node` can be the box a `:has()` rule asks: it has the classes and is the element. */
export function couldAsk(reader: HasAbove, node: StyleTarget): boolean {
  if (reader.type !== undefined && reader.type !== typeOf(node)) return false;
  return reader.classes.every((name) => node.classes?.has(name));
}

/**
 * The classes a node needs to match a compound: its own, and those every argument of one of its
 * `:is()` or `:where()` lists names, `:where(.group)` as Tailwind's `group-has-*` writes it.
 */
function classesOf(compound: Compound): readonly string[] {
  if (!compound.is && !compound.isComplex) return compound.classes;
  const all = new Set(compound.classes);
  const lists = [
    ...(compound.is ?? []),
    ...(compound.isComplex ?? []).map((list) => list.map((selector) => selector.compounds.at(-1)!)),
  ];
  for (const list of lists) {
    const [first, ...rest] = list.map(classesOf);
    for (const name of first ?? []) if (rest.every((other) => other.includes(name))) all.add(name);
  }
  return [...all];
}

/** Each compound in one, and each nested in it at any depth, `:has()` arguments among them. */
function* everyCompound(compound: Compound): Generator<Compound> {
  yield compound;
  for (const inner of [...nestedCompounds(compound), ...hasCompounds(compound)]) {
    yield* everyCompound(inner);
  }
}

const HAS_BESIDE = new WeakMap<StyleSheet, boolean>();

/**
 * Whether a sheet asks `:has()` about what comes after a node, `:has(+ .x)` or `:has(~ .x .y)`:
 * then a change can change what the elements before it match, and those before what it is in.
 */
export function hasBeside(sheet: StyleSheet): boolean {
  let known = HAS_BESIDE.get(sheet);
  if (known === undefined) {
    const after = (test: HasTest) =>
      test.relative?.some((one) => SIBLING_COMBINATORS.has(one.combinators[0]!)) === true;
    known = sheet.rules.some((rule) =>
      rule.compounds.some((outer) => {
        for (const compound of everyCompound(outer)) if (compound.has?.some(after)) return true;
        return false;
      }),
    );
    HAS_BESIDE.set(sheet, known);
  }
  return known;
}

/** Note in `into` what a rule is for. */
function noteSubject(into: Subjects, rule: StyleRule): void {
  const subject = rule.compounds.at(-1);
  // One class of several is enough to ask: a node without it matches none of them.
  if (subject?.classes.length) into.classes.add(subject.classes[0]!);
  else if (boxAround(rule) !== undefined) into.inside.add(boxAround(rule)!);
  else if (subject?.type && subject.type !== '*') into.types.add(subject.type);
  else into.any = true;
}

/**
 * What a class changing on an element can restyle, by the rules that name the class:
 *
 * - `true`, the element and all under it and after it, each matched again: a rule names the
 *   class beside its element, or inside `:has()` or `:host-context()`;
 * - or the element itself, `own`, where a rule is for the element that has the class, and the
 *   elements under it that rules are for, where a rule names it as what its own element is
 *   inside, `.busy .row` or `.row:is(.busy *)`: those and no other are matched again.
 *
 * A class in no rule is in neither, and restyles nothing.
 */
type ClassReach = Map<string, true | Subjects>;

interface SheetReach {
  readonly classes: ClassReach;
  /** The tests of the `class` attribute itself, which a class in no rule can still answer. */
  readonly reads: readonly AttributeTest[];
  /** Every attribute a selector of the sheet asks about, by name. */
  readonly named: ReadonlySet<string>;
}

const reaches = new WeakMap<StyleSheet, SheetReach>();

/**
 * How far each class a sheet's selectors name reaches, and the tests of the `class` attribute
 * itself that are in them.
 *
 * The rules are walked whole for the classes in them, whatever a selector is made of: a part of
 * one added later counts as a class that reaches everything, without being named here.
 */
function classReach(sheet: StyleSheet): SheetReach {
  let found = reaches.get(sheet);
  if (found) return found;
  const classes: ClassReach = new Map();
  const reads: AttributeTest[] = [];
  const named = new Set<string>();
  for (const rule of sheet.rules) {
    const every = new Set<string>();
    collectClasses(rule, every, reads, named);
    const { own, inside, beneath, parentHas } = classPlaces(rule);
    for (const name of every) {
      const placed = own.has(name) || inside.has(name) || beneath.has(name) || parentHas.has(name);
      if (!placed) classes.set(name, true);
      if (own.has(name)) noteOwn(classes, name);
      if (inside.has(name)) noteInside(classes, name, rule);
      if (beneath.has(name)) noteBeneath(classes, name, 'beneath');
      if (parentHas.has(name)) noteBeneath(classes, name, 'parentHas');
    }
  }
  reaches.set(sheet, (found = { classes, reads, named }));
  return found;
}

/** Note a rule as one for the element that has a class. */
function noteOwn(found: ClassReach, name: string): void {
  const subjects = found.get(name);
  if (subjects === true) return;
  if (subjects) subjects.own = true;
  else found.set(name, { ...noSubjects(), own: true });
}

/** Note a rule as one that names a class in `:has()`, or in `:has(> )` alone. */
function noteBeneath(found: ClassReach, name: string, how: 'beneath' | 'parentHas'): void {
  const subjects = found.get(name);
  if (subjects === true) return;
  if (subjects) subjects[how] = true;
  else found.set(name, { ...noSubjects(), [how]: true });
}

/** Note a rule as one that names a class as what its element is inside. */
function noteInside(found: ClassReach, name: string, rule: StyleRule): void {
  let subjects = found.get(name);
  if (subjects === true) return;
  if (!subjects) found.set(name, (subjects = noSubjects()));
  const subject = rule.compounds.at(-1);
  if (subject?.classes.length) subjects.classes.add(subject.classes[0]!);
  else if (subject?.type && subject.type !== '*') subjects.types.add(subject.type);
  // A rule for anything in the box, `.busy > *`: anything under the node the class changed
  // on. Asking which box has the class finds none once the class has gone from it.
  else subjects.any = true;
}

const noSubjects = (): Subjects => ({
  classes: new Set(),
  types: new Set(),
  inside: new Set(),
  any: false,
});

/** Add to `into` what `from` is for. */
function addSubjects(into: Subjects, from: Subjects): void {
  for (const name of from.classes) into.classes.add(name);
  for (const name of from.types) into.types.add(name);
  for (const name of from.inside) into.inside.add(name);
  into.any ||= from.any;
  if (from.own) into.own = true;
  if (from.beneath) into.beneath = true;
  if (from.parentHas) into.parentHas = true;
}

/** What all of `each` are for, as one. */
export function joinSubjects(each: readonly Subjects[]): Subjects {
  const all = noSubjects();
  for (const one of each) addSubjects(all, one);
  return all;
}

/**
 * Where a rule names each class it names, for the classes it names in no other place than these:
 *
 * - `own`, on the element the rule is for: its own classes, and those in `:is()` and `:not()` of
 *   it, which are asked of that element;
 * - `inside`, as what that element is inside: the classes of a compound before the last, with
 *   nothing but `>` and a space between there and the element, and those of what `:is(.box *)`
 *   and `:is(.box > *)` put over it;
 * - `beneath`, inside `:has()`, wherever in the rule that is: what it asks of is under the box
 *   that answers it, or after it;
 * - `parentHas`, of what `:has(> )` asks of the box's children themselves, and nowhere else in
 *   `:has()`: the element is right under that box.
 *
 * A class named anywhere else in the rule is in none, whatever else names it: beside the element,
 * inside `:host-context()`, or in `:not()` of a box the element is in. A test of the class
 * attribute is placed as a class is, by `classTestKey`.
 */
function classPlaces(rule: StyleRule): {
  own: ReadonlySet<string>;
  inside: ReadonlySet<string>;
  beneath: ReadonlySet<string>;
  parentHas: ReadonlySet<string>;
} {
  const own = new Set<string>();
  const inside = new Set<string>();
  const beneath = new Set<string>();
  const parentHas = new Set<string>();
  const elsewhere = new Set<string>();
  const below = { beneath, parentHas, elsewhere };
  const last = rule.compounds.length - 1;
  let under = true;
  for (let index = last; index >= 0; index--) {
    const compound = rule.compounds[index]!;
    if (index === last) {
      placeClasses(compound, own, inside, below);
      continue;
    }
    const joined = rule.combinators[index];
    under &&= joined === 'child' || joined === 'descendant';
    // A box the element is under, by its classes and by those it is asked to have or not to,
    // `.box:not(.busy) .row`: each is asked of that box, as its own are.
    const over = under ? inside : elsewhere;
    placeClasses(compound, over, over, below);
  }
  for (const name of elsewhere) {
    own.delete(name);
    inside.delete(name);
    beneath.delete(name);
    parentHas.delete(name);
  }
  return { own, inside, beneath, parentHas };
}

/**
 * The classes of a compound asked of the element a rule is for, into `at`, and of the compounds
 * it puts over that element, into `inside`. What any other part of it names goes `elsewhere`:
 * a part read here by name is one this knows the reach of, and one added later is not.
 */
function placeClasses(
  compound: Compound,
  at: Set<string>,
  inside: Set<string>,
  below: Below,
): void {
  const {
    classes,
    is,
    not,
    ancestors,
    parents,
    attributes,
    has,
    type: _t,
    id: _i,
    root: _r,
    pseudo: _p,
    ...rest
  } = compound;
  for (const name of namesOf(classes, attributes)) at.add(name);
  for (const alternatives of is ?? []) {
    for (const option of alternatives) placeClasses(option, at, inside, below);
  }
  for (const excluded of not ?? []) placeClasses(excluded, at, inside, below);
  // What is over the element is over it whichever of these said so, and what is over that is too.
  for (const above of [...(ancestors ?? []), ...(parents ?? [])]) {
    placeClasses(above, inside, inside, below);
  }
  placeHas(has, below);
  collectClasses(rest, below.elsewhere, []);
}

/** Where `classPlaces` puts what `:has()` asks, and what it can place nowhere. */
interface Below {
  readonly beneath: Set<string>;
  readonly parentHas: Set<string>;
  readonly elsewhere: Set<string>;
}

/**
 * The classes `:has()` asks of what is under the box that answers it or after it, into
 * `beneath`, wherever in the rule it is written, or into `parentHas` for what `:has(> )` asks of
 * the box's children. One it can ask of what is above the box goes `elsewhere`: `:is()` in
 * `:has()` is not relative, so the `.night` of `:has(:is(.night .cell))` can be any element over
 * the cell.
 */
function placeHas(tests: readonly HasTest[] | undefined, below: Below): void {
  for (const test of tests ?? []) {
    const into = test.child ? below.parentHas : below.beneath;
    for (const compound of test.any) placeBeneath(compound, into, below);
    for (const one of test.relative ?? []) {
      for (const compound of one.compounds) placeBeneath(compound, below.beneath, below);
    }
  }
}

/** `placeHas` for one compound of a `:has()` argument, whose own classes go `into`. */
function placeBeneath(compound: Compound, into: Set<string>, below: Below): void {
  const {
    classes,
    attributes,
    is,
    not,
    has,
    type: _t,
    id: _i,
    root: _r,
    pseudo: _p,
    ...rest
  } = compound;
  for (const name of namesOf(classes, attributes)) into.add(name);
  for (const alternatives of is ?? []) {
    for (const option of alternatives) placeBeneath(option, into, below);
  }
  for (const excluded of not ?? []) placeBeneath(excluded, into, below);
  placeHas(has, below);
  collectClasses(rest, below.elsewhere, []);
}

/** A compound's classes, and its tests of the class attribute, which are asked as its classes are. */
function namesOf(
  classes: readonly string[],
  attributes: readonly AttributeTest[] | undefined,
): readonly string[] {
  const tests = attributes?.filter((test) => test.name === 'class');
  return tests?.length ? [...classes, ...tests.map(classTestKey)] : classes;
}

/**
 * A test of the class attribute, `[class^="p-"]`, by a name no class can have: it has a reach
 * as a class does, for what any class it answers can restyle.
 */
const classTestKey = (test: AttributeTest): string =>
  `\0${test.operator ?? ''}${test.insensitive ? 'i' : ''}\0${test.value ?? ''}`;

/** What a rule declares, which names no element. */
const DECLARED = new Set(['declarations', 'important', 'tokens']);

/**
 * Add each class under `value` to `into`, each test of the `class` attribute to `reads`, and the
 * name of every attribute asked about to `named`.
 */
function collectClasses(
  value: unknown,
  into: Set<string>,
  reads: AttributeTest[],
  named?: Set<string>,
): void {
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    return value.forEach((inner) => collectClasses(inner, into, reads, named));
  }
  const part = value as { classes?: unknown; attributes?: unknown };
  if (Array.isArray(part.classes)) for (const name of part.classes) into.add(String(name));
  if (Array.isArray(part.attributes)) {
    for (const test of part.attributes as AttributeTest[]) {
      named?.add(test.name);
      if (test.name !== 'class') continue;
      reads.push(test);
      into.add(classTestKey(test));
    }
  }
  for (const [key, inner] of Object.entries(value)) {
    if (!DECLARED.has(key)) collectClasses(inner, into, reads, named);
  }
}

/**
 * Whether a class coming or going could change what a test of the `class` attribute answers.
 * One class of the list where the test is for a whole class or for part of one; any class
 * where it is for how the list starts or ends, or for a part with a space in it.
 */
function answers(test: AttributeTest, name: string, attribute?: ClassChange): boolean {
  const value = test.value ?? '';
  const folded = test.insensitive ? name.toLowerCase() : name;
  if (test.operator === 'includes') return folded === value;
  if (test.operator === 'substring' && !/\s/.test(value)) return folded.includes(value);
  // `[class^="icon-"]` reads the attribute as a whole: told it, before and after, a change that
  // leaves its answer as it was answers nothing new.
  if (attribute) return classHolds(test, attribute.was) !== classHolds(test, attribute.now);
  return true;
}

/**
 * A node's `class` attribute, as `[class^="icon-"]` reads it, before a change to its classes and
 * after: undefined where it has none.
 */
export interface ClassChange {
  readonly was: string | undefined;
  readonly now: string | undefined;
}

/** Whether a test of the `class` attribute holds for it written as `value`. */
function classHolds(test: AttributeTest, value: string | undefined): boolean {
  if (value === undefined) return false;
  if (test.operator === undefined) return true;
  if (test.value === '' && !EMPTY_MATCHES.has(test.operator)) return false;
  return matchesValue(attributeText(value, test), test.operator, test.value!);
}

/**
 * A class of the nearest box a rule's subject has to be in: the compound before it, where that
 * is joined as what holds it and names a class. Nothing where it is a sibling, or has no class.
 */
function boxAround(rule: StyleRule): string | undefined {
  const joined = rule.combinators.at(-1);
  if (joined !== 'child' && joined !== 'descendant') return undefined;
  return rule.compounds.at(-2)?.classes[0];
}

/** Whether a rule among these could be for a node: never no where one is. */
function writtenFor(of: Subjects, node: StyleTarget): boolean {
  if (of.any || of.types.has(typeOf(node))) return true;
  for (const name of node.classes ?? []) if (of.classes.has(name)) return true;
  if (!of.inside.size) return false;
  for (let over = node.parent; over; over = over.parent) {
    for (const name of over.classes ?? []) if (of.inside.has(name)) return true;
  }
  return false;
}

/**
 * Whether a node has its answer for this commit already. Not one marked since it was given the
 * one cache every box with nothing to style shares, see `unstyled`: another of them resolved in
 * this commit has set that cache's epoch, and it is not this node's answer.
 */
function resolvedIn(epoch: number, cache: StyleCache | null, node: StyleTarget): boolean {
  return (
    cache !== null && cache.epoch === epoch && (!node.styleDirty || cache.context !== ROOT_CONTEXT)
  );
}

function emptyCacheFor(epoch: number, generation: number): StyleCache {
  return {
    epoch,
    generation,
    context: ROOT_CONTEXT,
    parentContext: ROOT_CONTEXT,
    scope: SHARED_SCOPE,
    parentScope: SHARED_SCOPE,
    style: EMPTY,
    inherited: EMPTY,
    tokens: NO_TOKENS,
  };
}

/**
 * A unitless line-height as a node hands it down. CSS inherits the number, not the points it comes
 * to where it is written, so a title under `.card { font-size: 10px; line-height: 2 }` with a
 * font size of 20 is 40 tall, not 20. It is only ever in an inherited map: `settleLineHeight`
 * turns it into points in every style a node renders with.
 */
interface LineHeightMultiple {
  readonly multiple: number;
}

function isMultiple(value: unknown): value is LineHeightMultiple {
  return typeof value === 'object' && value !== null && 'multiple' in value;
}

/** A line-height as points, for a node of font size `size`: what an em of it comes to. */
function lineHeightPoints(line: LineHeightMultiple, size: unknown): number {
  const points = line.multiple * (typeof size === 'number' ? size : DEFAULT_FONT_SIZE);
  return Math.round(points * 1000) / 1000;
}

/** A node's style with a unitless line-height it set or inherited worked out against its font size. */
function settleLineHeight(style: Record<string, unknown>): void {
  const line = style['lineHeight'];
  if (isMultiple(line)) style['lineHeight'] = lineHeightPoints(line, style['fontSize']);
}

/** The styles of nodes with no rules, by the map they inherit, for one that hands down a multiple. */
const unstyledStyles = new WeakMap<Record<string, unknown>, Record<string, unknown>>();

/**
 * The style of a node no rule matches: what it inherits, with a unitless line-height worked out
 * against its font size, which an inline style can set. The same object where there is none.
 */
function unstyledStyle(
  inherited: Record<string, unknown>,
  inline: Record<string, unknown> | null,
): Record<string, unknown> {
  const line = inherited['lineHeight'];
  if (!isMultiple(line)) return inherited;
  const size = inline?.['fontSize'];
  if (typeof size === 'number') return { ...inherited, lineHeight: lineHeightPoints(line, size) };
  let style = unstyledStyles.get(inherited);
  if (!style) {
    style = { ...inherited, lineHeight: lineHeightPoints(line, inherited['fontSize']) };
    unstyledStyles.set(inherited, style);
  }
  return style;
}

/**
 * What this node's children inherit: the parent's map, overlaid with any inheritable value the
 * node set itself. Copied on first write only, so a node that sets none hands the same object on
 * and a whole subtree can share it.
 */
function inheritFrom(
  parentInherited: Record<string, unknown>,
  own: Record<string, unknown>,
  node?: StyleTarget,
): Record<string, unknown> {
  const drawing = node?.namespace !== undefined;
  let inherited = drawing ? ownPaint(node!, parentInherited, own) : parentInherited;
  for (const key of Object.keys(own)) {
    if (!(INHERITED.has(key) || SHAPE_PAINT_INHERITED.has(key))) continue;
    // `pointer-events: inherit`, which only an inline style on an element no rule matches still
    // holds here: what the parent hands down stands.
    if (key === 'pointerEvents' && own[key] === 'inherit') continue;
    if (inherited === parentInherited) inherited = { ...parentInherited };
    if (key === 'pointerEvents' && !INHERITED_POINTER_EVENTS.has(own[key] as string)) {
      delete inherited[key];
    } else {
      inherited[key] = own[key];
    }
  }
  return inherited;
}

/** What a node no rule matches hands down: its inline style's, or a drawing's own paint. */
function handedOn(
  node: StyleTarget,
  parentInherited: Record<string, unknown>,
  inline: Record<string, unknown> | null,
  drawing: boolean,
): Record<string, unknown> {
  return inline || drawing ? inheritFrom(parentInherited, inline ?? {}, node) : parentInherited;
}

/**
 * What a shape of a drawing hands down of the paint it set itself, as an attribute its
 * `propList` names, over a paint it inherits: a `<g stroke="none">` under a stroked `<svg>`
 * strokes nothing inside it, as in a browser. A style of its own stands over either.
 */
function ownPaint(
  node: StyleTarget,
  parentInherited: Record<string, unknown>,
  own: Record<string, unknown>,
): Record<string, unknown> {
  const named = node.props['propList'];
  if (!Array.isArray(named)) return parentInherited;
  let inherited = parentInherited;
  for (const key of named as readonly string[]) {
    if (!SHAPE_PAINT_INHERITED.has(key) || key in own) continue;
    const value = node.props[key];
    // A paint named and not set is `none`, as react-native-svg reads a list naming it.
    const paint = value ?? (key === 'strokeWidth' ? undefined : 'none');
    if (paint === undefined || inherited[key] === paint) continue;
    if (inherited === parentInherited) inherited = { ...parentInherited };
    inherited[key] = paint;
  }
  return inherited;
}

/**
 * The inherited maps whose `textShadowColor` is `currentColor`. CSS inherits the keyword, not the
 * colour it came to, so a text with a colour of its own under a shadow of no colour draws the
 * shadow in its own colour. A map is shared as long as nothing inheritable changes under it, and a
 * node that sets one is handed a copy, which `shadowInTextColour` marks again.
 */
const shadowsInTextColour = new WeakSet<Record<string, unknown>>();

/**
 * Whether the deferred declaration that wins the text shadow's colour writes `currentColor`:
 * written out, or by the token or the fallback a `var()` comes to on this node. The last to settle
 * wins, as in `applyDeferred`, unless a plain one is under an important declaration.
 */
function shadowFromCurrentColour(
  deferred: readonly DeferredDeclaration[] | null,
  tokens: Readonly<Record<string, TokenValue>>,
  important: Readonly<Record<string, unknown>> | null,
): boolean {
  let winner: DeferredDeclaration | undefined;
  for (const declaration of settlingOrder(deferred ?? [])) {
    const outranked = !declaration.important && important && 'textShadowColor' in important;
    if (declaration.props.includes('textShadowColor') && !outranked) winner = declaration;
  }
  const colour = winner && colourMarker(winner.within);
  return (
    colour !== undefined && colourWithin(colour, tokens, () => 'currentcolor') === 'currentcolor'
  );
}

/**
 * Draw a text shadow in `currentColor` in the node's own text colour, where the node set it so or
 * inherits it so, and hand the keyword on: see `shadowsInTextColour`. `style` gets the colour;
 * what the node's children inherit is returned.
 */
function shadowInTextColour(
  style: Record<string, unknown>,
  inherited: Record<string, unknown>,
  parentInherited: Record<string, unknown>,
  own: Readonly<Record<string, unknown>>,
  setsCurrent: boolean,
): Record<string, unknown> {
  const follows =
    setsCurrent || (shadowsInTextColour.has(parentInherited) && !('textShadowColor' in own));
  if (!follows) return inherited;
  const colour = style['color'] ?? 'black';
  style['textShadowColor'] = colour;
  let handed = inherited;
  if (handed['textShadowColor'] !== colour) {
    if (handed === parentInherited) handed = { ...parentInherited };
    handed['textShadowColor'] = colour;
  }
  shadowsInTextColour.add(handed);
  return handed;
}

/**
 * `shadowInTextColour` for a node no rule can match, whose inherited colour its inline style
 * overrides. Its style can be the very map its parent hands down, so it gets a copy of its own.
 * One with no inline colour hands the keyword on, in a copy where its inline style made one.
 */
function inlineOverShadow(
  cache: StyleCache,
  inline: Readonly<Record<string, unknown>> | null,
  parentInherited: Record<string, unknown>,
): void {
  if (!inline || 'textShadowColor' in inline || !shadowsInTextColour.has(parentInherited)) return;
  if (inline['color'] === undefined) {
    shadowsInTextColour.add(cache.inherited);
    return;
  }
  cache.style = { ...cache.style, color: inline['color'] };
  cache.inherited = shadowInTextColour(cache.style, cache.inherited, {}, inline, true);
}

/**
 * A text decoration's colour, which travels with its line rather than inheriting on its own. A
 * decoration is drawn under the text inside the element that declares it, in that element's
 * decoration colour or its text colour, and a text's own decoration colour only colours a line it
 * declares itself. `style` is the node's, and gets the colour its line is drawn in; what its
 * children inherit is returned.
 */
function decorate(
  style: Record<string, unknown>,
  inherited: Record<string, unknown>,
  own: Record<string, unknown>,
): Record<string, unknown> {
  const declared = own['textDecorationLine'] !== undefined;
  // With no line declared here or above, nothing is drawn and the colour is left as computed.
  if (!declared && !drawsLine(inherited['textDecorationLine'])) return inherited;
  const colour = declared
    ? (own['textDecorationColor'] ?? style['color'])
    : inherited['textDecorationColor'];
  if (colour === undefined) delete style['textDecorationColor'];
  else style['textDecorationColor'] = colour;
  if (!declared || inherited['textDecorationColor'] === colour) return inherited;
  const { textDecorationColor: _parent, ...rest } = inherited;
  return colour === undefined ? rest : { ...rest, textDecorationColor: colour };
}

function drawsLine(line: unknown): boolean {
  return line !== undefined && line !== 'none';
}

/**
 * Whether an inline style sets a property children inherit, by a node of a library's drawing or by
 * any other. Allocates nothing, and calls nothing a key: it runs per set.
 */
export function setsInherited(style: unknown, drawing = false): boolean {
  if (!style || typeof style !== 'object') return false;
  if (Array.isArray(style)) return style.some((entry) => setsInherited(entry, drawing));
  for (const key in style) {
    if (
      (INHERITED.has(key) || (drawing && SHAPE_PAINT_INHERITED.has(key))) &&
      (style as Record<string, unknown>)[key] != null
    )
      return true;
  }
  return false;
}

/**
 * The inherited properties a node's inline style sets, or null for none. Inline style is the
 * strongest normal declaration on its element, so what it sets is inherited, and read by
 * `color: inherit` and `currentColor`, as a rule's would be.
 */
export function inlineInherited(style: unknown, drawing = false): Record<string, unknown> | null {
  let out: Record<string, unknown> | null = null;
  // Flattened first, as native applies it, so a later entry's null clears an earlier value.
  for (const [key, value] of Object.entries(flattenInline(style, {}))) {
    if (
      (INHERITED.has(key) || (drawing && SHAPE_PAINT_INHERITED.has(key))) &&
      value !== undefined &&
      value !== null
    )
      (out ??= {})[key] = value;
  }
  return out;
}

function flattenInline(style: unknown, into: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(style)) for (const entry of style) flattenInline(entry, into);
  else if (style && typeof style === 'object') Object.assign(into, style);
  return into;
}

/**
 * The runtime half of CSS for one engine: the global sheet, the conditions media queries are
 * evaluated against, and the memo that makes resolution cost nodes x rules rather than
 * nodes x rules x depth.
 *
 * One per engine rather than module state, so two surfaces in one process (or two engines in
 * one test) cannot overwrite each other's sheet or viewport.
 *
 * Inherited state is pushed **down** rather than walked up: a node takes what its parent already
 * resolved and overlays its own declarations. That is how real CSS engines do it, and it matters
 * for two separate reasons.
 *
 * Correctness first. Walking up meant matching every ancestor against the *starting node's*
 * sheet, but an ancestor almost always belongs to a different component, so a component's rules
 * reached nodes it did not own while a parent's real values never arrived. Reading `templateSheet` off
 * each node fixes both directions at once.
 *
 * Cost second. Walking up re-derived, for every node, everything its parent had already worked
 * out. Memoising by epoch makes it nodes x rules, and a node that sets no inheritable value hands
 * its parent's map straight on rather than copying it, so the common case allocates nothing.
 */
export class StyleResolver {
  private conditions: Conditions;
  /**
   * Bumped whenever the conditions move. Every cached result and every per-rule condition memo
   * is stamped with it, so a rotation or a theme switch invalidates the lot in one assignment
   * rather than walking the tree.
   */
  private generation = ++generations;
  private emptyCache = emptyCacheFor(-1, -1);
  /**
   * The rules a node is matched against, merged across the global sheet, the sheet of the
   * component it hosts and the sheet that created it, sorted once by weight and then filed by key
   * selector. Keyed by the creating sheet and then the hosted one, so a component's nodes share a
   * single index.
   */
  /** The global sheet and every sheet added to it, filed by key selector. See `rulesFor`. */
  private filed: RuleIndex | null = null;
  /** How many of the added sheets `filed` holds: one added since is filed at the next read. */
  private filedAdded = 0;
  /** A component's own sheet, indexed once for each place it can take: a host's, or its creator's. */
  private readonly ownIndexes = new WeakMap<StyleSheet, (RuleIndex | undefined)[]>();
  /**
   * Whether any sheet merged so far has a rule in a cascade layer. Until one does, rules are
   * ordered by weight alone and the cascade does not look for layers, which is nearly every app.
   * It stays set once a layered sheet has gone, which costs a look at each cascade and no more.
   */
  private layered = false;
  /**
   * Every layer the sheets seen so far have named, in the order each name was first seen, which
   * is the one order a document has for them. A name keeps its place when its sheet is replaced.
   */
  private readonly layerNames: LayerNames = { place: 0, nested: new Map() };
  /** Each layered rule's place among them, set when its sheet is first merged. */
  private readonly layerPlaces = new WeakMap<StyleRule, LayerPlace>();
  private readonly layeredSheets = new WeakSet<StyleSheet>();
  private unnamedLayers = 0;

  /**
   * The application-level sheet, if any: the one set of rules allowed to match a node whatever
   * component created it, which is what resets, utility classes and `:root` tokens all need.
   */
  private readonly globalSheet: StyleSheet | null;

  /**
   * Global sheets added once the engine is running, in the order they came: a
   * `ViewEncapsulation.None` component's, which a browser adds to the document unscoped when the
   * component first renders, after the application's own. See `addGlobalSheet`.
   */
  private readonly addedSheets: StyleSheet[] = [];

  /**
   * Custom properties the host supplies rather than the stylesheet: the safe-area insets, and
   * whatever else is a property of the device instead of the design.
   *
   * Seeded rather than forced. They stand in for the root's inherited tokens, so a `:root` rule
   * in the app's own sheet overrides them the way it would override anything it inherited, and an
   * app that wants to pin an inset for a tablet layout or a screenshot still can.
   */
  private tokensOnRoot: Readonly<Record<string, TokenValue>> = NO_TOKENS;

  /** What the host has supplied so far, so a second source can add to it rather than replace it. */
  get rootTokens(): Readonly<Record<string, TokenValue>> {
    return this.tokensOnRoot;
  }

  /**
   * Told of a `var()` that names a custom property nothing in scope defines and has no fallback,
   * which is dropped. Set only in development, where it is how the engine says so.
   */
  onUndefinedToken: ((name: string, props: readonly string[], on?: string) => void) | null = null;

  /**
   * Told of a `var()` that reads a safe-area inset nothing has supplied, fallback or not. Set only
   * in development, where the engine says what supplies them.
   */
  onUnsuppliedInset: ((name: string) => void) | null = null;

  /**
   * Told of a `display: var()` whose token holds no display native has, `grid` or `table`, which
   * leaves display unset. Set only in development, where it is how the engine says so: the
   * compiler refuses the same value written out, but a token is only known here.
   */
  onUnreadDisplay: ((name: string, value: string | undefined) => void) | null = null;

  /**
   * Told of a declaration dropped for working a colour out of a token that holds a platform
   * colour, which has no channels: a `color-mix()`, a relative colour, a gradient or a shadow.
   * Set only in development: the compiler says so of a sheet that holds both, but only here is it
   * known for a token one sheet sets and another reads.
   */
  onPlatformColour: ((name: string, props: readonly string[], on?: string) => void) | null = null;

  /**
   * What a node's transitions and animation give, this frame, the properties its children
   * inherit, or null for none. Set by the engine, which runs them. In a browser a child inherits
   * the value an ancestor is animated to, not the one it rests at, so `color` easing on a card
   * eases the text inside it as well.
   */
  animatedInheritables: ((node: StyleTarget) => Readonly<Record<string, unknown>> | null) | null =
    null;

  /** What each node animating an inherited property hands its children: see `animatedOver`. */
  private readonly handedOver = new Map<StyleTarget, HandedOver>();
  /**
   * Whether any node has a transition running or an animation playing, set by the engine for each
   * commit: while none has and no node hands anything down, a commit asks nothing about either.
   */
  anyAnimating = false;

  /** Whether any node hands its children what its animation gives them. */
  get handsOn(): boolean {
    return this.handedOver.size > 0;
  }

  constructor(globalSheet: StyleSheet | null, conditions: Conditions) {
    this.globalSheet = globalSheet;
    this.conditions = conditions;
  }

  /**
   * Match `sheet` against every node from now on, as a global sheet, after the application's;
   * false when it already is. Every cached result goes, as on a theme switch: rules that were not
   * there can now match anything. `:host` in it matches nothing, since no node hosts it.
   *
   * With `replacing`, a sheet added before, it takes that one's place, and so its order: a hot
   * swap of the component's CSS edits the sheet where it is.
   */
  addGlobalSheet(sheet: StyleSheet, replacing?: StyleSheet): boolean {
    if (sheet === this.globalSheet || this.addedSheets.includes(sheet)) return false;
    const at = replacing ? this.addedSheets.indexOf(replacing) : -1;
    if (at === -1) this.addedSheets.push(sheet);
    else {
      this.addedSheets[at] = sheet;
      this.forgetBeside(replacing!);
    }
    this.noteBeside(sheet);
    // One added at the end is filed after what is there. One in another's place files them all again.
    if (at !== -1) this.filed = null;
    const before = this.generation;
    this.generation = ++generations;
    // One that takes another's place can change what any node comes to. One that names layers
    // cannot: a layer has its place from the first sheet to name it, and a new name comes last.
    if (at !== -1) this.additions.length = 0;
    else this.additions.push({ before, after: this.generation, subjects: subjectsOf(sheet) });
    return true;
  }

  /**
   * The sheets added one after another with nothing else changed between them, each with the
   * generation it began and ended: a cache made before them still stands for a node none of
   * them could match. Emptied by anything else that moves the generation on.
   */
  private readonly additions: Addition[] = [];

  /** What the rules of several sheets are for, as one: see `isFor`. */
  subjectsOfAll(sheets: readonly StyleSheet[]): Subjects {
    return sheets.length === 1 ? subjectsOf(sheets[0]!) : joinSubjects(sheets.map(subjectsOf));
  }

  /** How far each class named by the sheets met so far reaches: see `classReach`. */
  private readonly reach: ClassReach = new Map();
  /** The tests of the `class` attribute itself in those sheets, which any class may answer. */
  private readonly classTests = new Map<string, AttributeTest>();
  private readonly noted = new WeakSet<StyleSheet>();
  /**
   * The sheets with a rule written with `::ng-deep`, which is for what is under the component
   * in the views of the components it holds. None in most apps, and nothing is asked then.
   */
  private readonly deepSheets = new Set<StyleSheet>();
  private readonly deepIndexes = new WeakMap<StyleSheet, RuleIndex>();
  /** Each component sheet's rules for a box of its host: see `hostBoxIndex`. */
  private readonly hostBoxIndexes = new WeakMap<StyleSheet, RuleIndex>();

  /**
   * Read the classes a sheet names, once, as soon as any node is given it. One `scoped` to a
   * component or a host asks of its elements for good, global or not.
   */
  noteSheet(sheet: StyleSheet | null | undefined, scoped = false): void {
    if (!sheet) return;
    if (scoped) this.scoped.add(sheet);
    this.noteBeside(sheet);
    if (this.noted.has(sheet)) return;
    this.noted.add(sheet);
    if (sheet.rules.some((rule) => rule.deep)) this.deepSheets.add(sheet);
    const { classes, reads, named } = classReach(sheet);
    for (const [name, how] of classes) this.noteReach(name, how);
    for (const test of reads) this.classTests.set(classTestKey(test), test);
    for (const name of named) this.named.add(name);
  }

  /** The props a selector of some sheet asks about: an id, and each attribute by its name. */
  private readonly named = new Set<string>(['nativeID']);

  /**
   * Whether a prop changing can change what any element matches: only where a selector of a
   * sheet that was ever loaded names it. A sheet loaded later has every element matched again.
   */
  reads(prop: string): boolean {
    return this.named.has(prop);
  }

  /**
   * By prop, how many sheets in play ask it of an element before another: see `namedBeside`. A
   * global sheet taken away, or replaced, asks no more.
   */
  private readonly besideNamed = new Map<string, number>();
  private readonly besideNoted = new WeakSet<StyleSheet>();
  /** The sheets a component or a host was given: see `noteSheet`. */
  private readonly scoped = new WeakSet<StyleSheet>();

  private noteBeside(sheet: StyleSheet): void {
    if (this.besideNoted.has(sheet)) return;
    this.besideNoted.add(sheet);
    for (const name of namedBeside(sheet)) {
      this.besideNamed.set(name, (this.besideNamed.get(name) ?? 0) + 1);
    }
  }

  private forgetBeside(sheet: StyleSheet): void {
    if (this.scoped.has(sheet) || !this.besideNoted.delete(sheet)) return;
    for (const name of namedBeside(sheet)) {
      const left = this.besideNamed.get(name)! - 1;
      if (left) this.besideNamed.set(name, left);
      else this.besideNamed.delete(name);
    }
  }

  /** Whether a prop changing can change what the elements after its element match. */
  readsBeside(prop: string): boolean {
    return this.besideNamed.has(prop);
  }

  private noteReach(name: string, how: true | Subjects): void {
    const had = this.reach.get(name);
    if (had === true) return;
    if (how === true) this.reach.set(name, true);
    else addSubjects(had ?? (this.reach.set(name, noSubjects()).get(name) as Subjects), how);
  }

  /** Whether a class's reach names any element under the one that has it. */
  reachesUnder(subjects: Subjects): boolean {
    return (
      subjects.any ||
      subjects.classes.size > 0 ||
      subjects.types.size > 0 ||
      subjects.inside.size > 0
    );
  }

  /**
   * What classes coming to an element or going from it can restyle: `true` for it and all
   * under it and after it, as any change to it does; the element itself, where `own`, and the
   * elements under it to match again, by what rules are for; or null, where no rule names any
   * of them and nothing is styled again.
   */
  reachOf(classes: Iterable<string>, attribute?: ClassChange): true | Subjects | null {
    let found: Subjects | null = null;
    for (const name of classes) {
      for (const how of this.reachesOf(name, attribute)) {
        if (how === true) return true;
        addSubjects((found ??= noSubjects()), how);
      }
    }
    return found;
  }

  /** How far a class reaches by its name, and by each test of the class attribute it answers. */
  private *reachesOf(name: string, attribute?: ClassChange): Generator<true | Subjects> {
    const how = this.reach.get(name);
    if (how) yield how;
    for (const [key, test] of this.classTests) {
      if (answers(test, name, attribute)) yield this.reach.get(key) ?? true;
    }
  }

  /** Whether a sheet tests the `class` attribute as a whole: see `ClassChange`. */
  get testsClassAttribute(): boolean {
    return this.classTests.size > 0;
  }

  /** Whether one of the rules `subjects` stands for could be for a node. */
  isFor(subjects: Subjects, node: StyleTarget): boolean {
    styleStats.subjectTests++;
    return writtenFor(subjects, node);
  }

  /**
   * Whether a cache is of this generation, or of one before sheets that could not match the
   * node were added, which leaves it as it was: it is then brought up to this one.
   */
  private current(cached: StyleCache, node: StyleTarget): boolean {
    if (cached.generation === this.generation) return true;
    // The one cache shared by every node with nothing to style is not one node's to move on.
    if (cached.context === ROOT_CONTEXT) return false;
    let at = cached.generation;
    for (const added of this.additions) {
      if (added.before !== at) continue;
      if (writtenFor(added.subjects, node)) return false;
      at = added.after;
    }
    if (at !== this.generation) return false;
    cached.generation = at;
    return true;
  }

  /** The sheets `addGlobalSheet` added and `removeGlobalSheet` has not taken away, in order. */
  get sheetsAdded(): readonly StyleSheet[] {
    return this.addedSheets;
  }

  /** Stop matching a sheet `addGlobalSheet` added; false when it is not one. */
  removeGlobalSheet(sheet: StyleSheet): boolean {
    const at = this.addedSheets.indexOf(sheet);
    if (at === -1) return false;
    this.addedSheets.splice(at, 1);
    this.forgetBeside(sheet);
    this.filed = null;
    this.additions.length = 0;
    this.generation = ++generations;
    return true;
  }

  setConditions(next: Conditions): void {
    this.conditions = next;
    this.additions.length = 0;
    this.generation = ++generations;
  }

  setRootTokens(next: Readonly<Record<string, TokenValue>>): void {
    this.tokensOnRoot = next;
    this.additions.length = 0;
    this.generation = ++generations;
  }

  /**
   * Resolve a node, memoised for the life of one epoch.
   *
   * `epoch` scopes the memo. The engine bumps it once per commit, so within a commit each node
   * resolves at most once however many descendants ask for its inherited values.
   */
  resolve(node: StyleTarget, epoch: number): StyleCache {
    const cached = node.styleCache;
    // Within one commit a node is asked for its inherited map once per descendant, so this is the
    // hot path and it must not walk anywhere.
    if (resolvedIn(epoch, cached, node)) return cached!;
    // Not its parent's either: what it would inherit is never read.
    if (node.outsideCascade) return this.outside(node, epoch);

    const parent = node.parent ? this.resolve(node.parent, epoch) : null;
    if (parent && (this.anyAnimating || this.handedOver.size > 0) && this.animatedInheritables) {
      this.animatedOver(node.parent!, parent, epoch);
    }
    const parentContext = parent ? parent.context : ROOT_CONTEXT;

    // Across commits: nothing about this node changed and nothing above it moved, so the last
    // answer still holds. Reusing the object, rather than recomputing an equal one, is what lets
    // a descendant tell "unchanged" from "changed" by reference alone.
    if (this.reusable(cached, node, parentContext)) {
      cached.epoch = epoch;
      return cached;
    }
    const kept = this.kept(node, parentContext, epoch);
    // The rules it was just found to match, where they are not the ones it did. Taken here
    // whether or not they are used, so that none is left for the next node resolved.
    const found = this.justMatched;
    this.justMatched = null;
    if (kept) return kept;

    return this.styledAgain(node, epoch, parent, found);
  }

  /** A node styled now, from the rules found for it or from those it kept: see `matchesStand`. */
  private styledAgain(
    node: StyleTarget,
    epoch: number,
    parent: StyleCache | null,
    found: readonly StyleRule[] | null,
  ): StyleCache {
    const cached = node.styleCache;
    const parentContext = parent ? parent.context : ROOT_CONTEXT;
    const parentInherited = parent ? this.inheritedOf(node.parent!, parent) : EMPTY;
    const parentScope = parent ? parent.scope : ROOT_SCOPE;
    const stands = this.matchesStand(cached, node, parentScope);
    // The scope it keeps, or none: it then has a new one, which its new `context` serves as.
    const scope = stands ? cached!.scope : null;

    // A box the engine made around loose text is in no template, so no rule matches it.
    if (node.anonymous || this.hasNoRules(node)) {
      return this.unstyled(node, epoch, parent, parentInherited, scope, parentScope);
    }

    styleStats.nodesResolved++;

    const rules = stands ? rulesKept(cached!, node) : undefined;
    const matched = found ?? rules ?? this.matchedShared(node);
    const parentTokens = parent ? parent.tokens : this.tokensOnRoot;
    this.heir(node, parent, matched);
    const styled = this.styled(node, matched, parentTokens, parentInherited);

    const cache = this.cached(epoch, parentContext, styled, matched, scope, parentScope);
    node.styleCache = cache;
    node.styleDirty = false;
    node.ownDirty = false;
    node.hasDirty = false;
    node.stateDirty = false;
    return cache;
  }

  /**
   * Whether what an element could match is as it was when it was last styled: nothing that can
   * change it was marked on the element, its parent's `scope` is the one it was styled under,
   * and no sheet that could match it has come since. It is being styled again all the same, for
   * a change of its own that alters nothing under it, or for what it inherits.
   *
   * A change beneath it is not one: what it answers `:has()` is asked again, and the elements a
   * rule asking that of it is for are marked on their own (`markUnderHas`), not all under it.
   */
  private matchesStand(cached: StyleCache | null, node: StyleTarget, parentScope: object): boolean {
    return (
      cached !== null &&
      !node.styleDirty &&
      !node.stateDirty &&
      cached.scope !== SHARED_SCOPE &&
      parentScope !== SHARED_SCOPE &&
      cached.parentScope === parentScope &&
      this.current(cached, node)
    );
  }

  /**
   * A cache of a node just styled, with a context of its own. It keeps the rules the node
   * matched, for the node to be compared with, once a sheet has a use for them: see `tracksHas`.
   */
  private cached(
    epoch: number,
    parentContext: object,
    styled: Styled,
    matched: readonly StyleRule[],
    scope: object | null,
    parentScope: object,
  ): StyleCache {
    const context = {};
    const cache: StyleCache = {
      epoch,
      generation: this.generation,
      context,
      parentContext,
      scope: scope ?? context,
      parentScope,
      rules: matched,
      ...styled,
    };
    if (this.tracksHas) cache.matched = matched;
    return cache;
  }

  /**
   * Set by the engine while a sheet in play uses `:has()` or styles a pressed element, and once
   * one asks about a place in a child list. Otherwise no cache keeps the rules it matched, so an
   * app that never asks pays nothing for it.
   */
  tracksHas = false;

  /**
   * The cache of a node whose subtree changed, and nothing else, when it matches the rules it
   * did: keeping the object is what leaves everything under it alone. Nothing when it has to be
   * resolved, as it does with no record of what it matched, made before any sheet asked.
   */
  private keptBeneath(node: StyleTarget, parentContext: object, epoch: number): StyleCache | null {
    const cached = node.styleCache;
    const stands =
      (node.hasDirty === true || node.stateDirty === true) &&
      cached?.matched !== undefined &&
      !node.styleDirty &&
      !node.ownDirty &&
      cached.parentContext === parentContext &&
      this.current(cached, node);
    if (!stands) return null;
    const now = this.matchedBy(node);
    const before = cached.matched!;
    if (now.length !== before.length || now.some((rule, i) => rule !== before[i])) {
      // It is styled again next, from the rules just found rather than from finding them twice.
      this.justMatched = now;
      return null;
    }
    node.hasDirty = false;
    node.stateDirty = false;
    cached.epoch = epoch;
    return cached;
  }

  /** The rules a node matches now, weakest first. */
  private matchedBy(node: StyleTarget): readonly StyleRule[] {
    const candidates = this.rulesFor(node);
    // A browser's own styles, then the engine's, then every stylesheet's, weakest first.
    const own = node.browserStyled ? BROWSER_ENTRIES.concat(candidates) : candidates;
    return this.matched(node, node.styled ? ELEMENT_ENTRIES.concat(own) : own);
  }

  /**
   * The rules a node matches now, taken from an element alike matched earlier in the commit
   * where there is one, as a browser's style sharing does: the rows of a list and what is in each
   * are matched once for each way they differ, not once each.
   *
   * Alike is what matching reads, of the node and of each element over it: its name, its sheets,
   * its classes in order, each attribute a selector names, a control's states, and its
   * interaction states (`signature`). Two nodes alike in all of that, under elements alike in
   * all of it to the top, are told apart by no rule but one that asks about what is beside or
   * beneath them, so a node any such rule could be for is matched on its own. Such a rule that
   * asks a class, an id, a name or an attribute of its element, its parent or one over it, is
   * for no node without it there (`AroundReach`): `.space-y-4 > * ~ *` stops nothing but the
   * children of a `.space-y-4`.
   *
   * Only while the engine commits (`shareMatches`), as little matching reads changes then, and
   * what does (the words of a paragraph laid out again) starts the share again (`forgetShared`).
   * The keys are worked out from the tree as it is for each commit: a key kept from one commit to
   * the next would be out of date for a change above the node that marked only nodes under it.
   */
  private matchedShared(node: StyleTarget): readonly StyleRule[] {
    const key = this.shareKey(node);
    if (key === null) return this.matchedBy(node);
    if (key.rules !== undefined) {
      styleStats.matchesShared++;
      return key.rules;
    }
    return (key.rules = this.matchedBy(node));
  }

  /** What is shared in the commit running, or null for none: see `matchedShared`. */
  private share: MatchShare | null = null;
  private readonly sheetIds = new WeakMap<StyleSheet, number>();
  private nextSheetId = 1;

  /**
   * Share what alike elements match from here, for the commit the engine is starting, or stop
   * at its end: see `matchedShared`.
   */
  shareMatches(on: boolean): void {
    this.share = on && sharing ? this.newShare() : null;
  }

  /**
   * Something matching reads changed while a commit runs: nothing matched before it is given to
   * an element after it.
   */
  forgetShared(): void {
    if (this.share !== null) this.share = this.newShare();
  }

  private newShare(): MatchShare {
    const shared = [this.globalSheet, ...this.addedSheets, ...this.deepSheets];
    const names = new Set([...this.named, ...entryStyles().names]);
    for (const sheet of shared)
      if (sheet) for (const name of classReach(sheet).named) names.add(name);
    return {
      generation: this.generation,
      named: this.named.size,
      deep: this.deepSheets.size,
      layered: this.layered,
      boxes: boxesDrawn,
      around: aroundReachOf(shared),
      names: [...names],
      root: { under: new Map() },
      keys: new Map(),
      marked: new Map(),
    };
  }

  /** A node's key in the commit's share, or null where it shares nothing. */
  private shareKey(node: StyleTarget): ShareKey | null {
    let share = this.share;
    if (share === null) return null;
    if (
      share.generation !== this.generation ||
      share.named !== this.named.size ||
      share.deep !== this.deepSheets.size ||
      share.layered !== this.layered ||
      share.boxes !== boxesDrawn
    ) {
      share = this.share = this.newShare();
    }
    if (!this.matchedAlone(node, share)) return null;
    return this.keyOf(node, share);
  }

  /**
   * Whether every rule a node is tried against asks only about it and what is over it: no rule
   * of the shared sheets or of its own that asks around it can be for it (`AroundReach`), and
   * nothing makes it a generated box, tried against the sheet of the element it is in. A sheet
   * the resolver was never told of is not taken to.
   */
  private matchedAlone(node: StyleTarget, share: MatchShare): boolean {
    if (boxesDrawn && node.tag.charCodeAt(0) === COLON) return false;
    if ((node.styled || node.browserStyled) && entryStyles().around) return false;
    if (share.around !== null && this.reached(node, share.around, share)) return false;
    return this.alone(node, node.templateSheet, share) && this.alone(node, node.hostSheet, share);
  }

  private alone(node: StyleTarget, sheet: StyleSheet | null, share: MatchShare): boolean {
    if (sheet === null) return true;
    if (!this.noted.has(sheet)) return false;
    const reach = aroundReach(sheet);
    return reach === null || !this.reached(node, reach, share);
  }

  /** Whether a rule that asks around, of those `reach` is of, can be for a node. */
  private reached(node: StyleTarget, reach: AroundReach, share: MatchShare): boolean {
    return (
      reach.any ||
      hasMark(node, reach.self) ||
      (node.parent !== null && hasMark(node.parent, reach.parent)) ||
      this.marked(node, reach.above, share)
    );
  }

  /** Whether a node, or one over it, has one of `marks`: kept for the commit's share. */
  private marked(node: StyleTarget, marks: Marks, share: MatchShare): boolean {
    if (marksEmpty(marks)) return false;
    let known = share.marked.get(marks);
    if (known === undefined) share.marked.set(marks, (known = new Map()));
    let found = known.get(node);
    if (found === undefined) {
      found =
        hasMark(node, marks) || (node.parent !== null && this.marked(node.parent, marks, share));
      known.set(node, found);
    }
    return found;
  }

  /** A node's key, from its parent's and what matching reads of it: see `ShareKey`. */
  private keyOf(node: StyleTarget, share: MatchShare): ShareKey | null {
    const known = share.keys.get(node);
    if (known !== undefined) return known;
    const above = node.parent === null ? share.root : this.keyOf(node.parent, share);
    const signature = above === null ? null : this.signature(node, share);
    let key: ShareKey | null = null;
    if (signature !== null) {
      key = above!.under.get(signature) ?? null;
      if (key === null) above!.under.set(signature, (key = { under: new Map() }));
    }
    share.keys.set(node, key);
    return key;
  }

  /**
   * What matching reads of a node itself, as text: everything `matchesCompound` and `rulesFor`
   * ask of the element they are given, other than what is beside or beneath it. Null where an
   * attribute holds a value no text can stand for, which `String` would read as `matchesAttribute`
   * does but which costs too much to be worth it.
   */
  private signature(node: StyleTarget, share: MatchShare): string | null {
    let text =
      keyPart(node.tag) +
      keyPart(node.typeName ?? '') +
      this.sheetId(node.templateSheet) +
      ',' +
      this.sheetId(node.hostSheet) +
      ',' +
      flagsOf(node) +
      ',';
    const classes = node.classes;
    if (classes !== null) {
      text += classes.size + ',';
      for (const name of classes) text += keyPart(name);
    }
    for (const name of share.names) {
      const part = valuePart(attributeOf(node, name));
      if (part === null) return null;
      text += part;
    }
    const states = node.controlStates;
    if (states !== undefined) {
      text += 'c' + states.size + ',';
      for (const [name, on] of states) text += keyPart(name) + (on ? '1' : '0');
    }
    return text;
  }

  /** A number for a sheet, the same for the life of the resolver; 0 for none. */
  private sheetId(sheet: StyleSheet | null): number {
    if (sheet === null) return 0;
    let id = this.sheetIds.get(sheet);
    if (id === undefined) this.sheetIds.set(sheet, (id = this.nextSheetId++));
    return id;
  }

  /**
   * The rules `keptBeneath` found the node being resolved to match, where they are other than
   * it matched before: it is styled from them next, rather than matched a second time.
   */
  private justMatched: readonly StyleRule[] | null = null;

  /** A cache that still stands for a node marked for its subtree or its state alone. */
  private kept(node: StyleTarget, parentContext: object, epoch: number): StyleCache | null {
    return (
      this.keptBeneath(node, parentContext, epoch) ?? this.keptUnmatched(node, parentContext, epoch)
    );
  }

  /**
   * The cache of a node whose pressed state changed and nothing else, where no rule can match
   * it at all: it has no style of its own to change, so it and all under it stay as they are.
   */
  private keptUnmatched(
    node: StyleTarget,
    parentContext: object,
    epoch: number,
  ): StyleCache | null {
    const cached = node.styleCache;
    const stands =
      node.stateDirty === true &&
      cached !== null &&
      !node.styleDirty &&
      !node.ownDirty &&
      !node.hasDirty &&
      cached.parentContext === parentContext &&
      this.current(cached, node) &&
      (node.anonymous === true || this.hasNoRules(node));
    if (!stands) return null;
    node.stateDirty = false;
    cached.epoch = epoch;
    return cached;
  }

  /**
   * Whether a node's last answer still stands under a parent that resolved to `parentContext`,
   * without resolving it. What lets a commit step over a clean child in one comparison.
   */
  holds(node: StyleTarget, parentContext: object): boolean {
    return this.reusable(node.styleCache, node, parentContext);
  }

  /**
   * Whether a node was last styled under a box holding the one cache shared by every box with
   * nothing to style. Such boxes hand the same `context` down, so the node cannot tell one from
   * another by it: moved under another box, it has to be told.
   */
  styledUnderShared(node: StyleTarget): boolean {
    return node.styleCache !== null && node.styleCache.parentContext === ROOT_CONTEXT;
  }

  /**
   * Whether a previous result still stands: nothing about the node changed, nothing above it
   * moved, and the conditions have not.
   */
  private reusable(
    cached: StyleCache | null,
    node: StyleTarget,
    parentContext: object,
  ): cached is StyleCache {
    return (
      cached !== null &&
      !node.styleDirty &&
      !node.ownDirty &&
      !node.hasDirty &&
      !node.stateDirty &&
      cached.parentContext === parentContext &&
      this.current(cached, node)
    );
  }

  /**
   * Nothing anywhere can match this node, and it sets no custom property of its own, so its style
   * is whatever it inherits.
   */
  private hasNoRules(node: StyleTarget): boolean {
    return (
      node.templateSheet === null &&
      node.hostSheet === null &&
      // A generated box matches the `:host::before` of the component its element hosts.
      !(boxesDrawn && node.tag.charCodeAt(0) === COLON && node.parent?.hostSheet) &&
      this.deepSheets.size === 0 &&
      this.globalSheet === null &&
      this.addedSheets.length === 0 &&
      !node.customProperties &&
      !node.boundStyle &&
      !hasOwnSheet(node)
    );
  }

  /**
   * A node with no rules anywhere: it renders with what it inherits and passes the same map on.
   *
   * It still mints a context, because a rule further down may match on one of *its* classes.
   * When there is nothing to inherit either, one shared cache object serves every such node, so
   * an application that writes no CSS allocates nothing per node. Not when there are tokens to
   * carry: the shared object holds none, and the surface root answering with it dropped every
   * token the device had seeded.
   */
  private unstyled(
    node: StyleTarget,
    epoch: number,
    parent: StyleCache | null,
    parentInherited: Record<string, unknown>,
    scope: object | null,
    parentScope: object,
  ): StyleCache {
    const tokens = parent ? parent.tokens : this.tokensOnRoot;
    const parentContext = parent ? parent.context : ROOT_CONTEXT;
    // What inline style sets is inherited too, with no rule to read it against.
    const drawing = node.namespace !== undefined;
    const inline = node.inlineInherits ? inlineInherited(node.props['style'], drawing) : null;
    const nothing =
      !inline &&
      parentInherited === EMPTY &&
      parentContext === ROOT_CONTEXT &&
      tokens === NO_TOKENS;
    if (nothing && !node.styleDirty && !node.ownDirty) return this.sharedEmpty(node, epoch);

    const context = {};
    const passthrough: StyleCache = {
      epoch,
      generation: this.generation,
      context,
      parentContext,
      scope: scope ?? context,
      parentScope,
      style: takesPaint(node)
        ? unstyledStyle(parentInherited, inline)
        : unpainted(unstyledStyle(parentInherited, inline), null),
      inherited: handedOn(node, parentInherited, inline, drawing),
      tokens,
    };
    inlineOverShadow(passthrough, inline, parentInherited);
    node.styleCache = passthrough;
    node.styleDirty = false;
    node.ownDirty = false;
    node.stateDirty = false;
    return passthrough;
  }

  /** The style of a node outside the cascade, which is the one every unstyled box shares. */
  private outside(node: StyleTarget, epoch: number): StyleCache {
    const cached = node.styleCache;
    if (this.reusable(cached, node, ROOT_CONTEXT)) {
      cached.epoch = epoch;
      return cached;
    }
    node.styleDirty = false;
    node.ownDirty = false;
    node.hasDirty = false;
    node.stateDirty = false;
    return this.sharedEmpty(node, epoch);
  }

  /** The one cache of every node with nothing to style and nothing to hand down, given to one more. */
  private sharedEmpty(node: StyleTarget, epoch: number): StyleCache {
    if (this.emptyCache.epoch !== epoch || this.emptyCache.generation !== this.generation) {
      this.emptyCache = emptyCacheFor(epoch, this.generation);
    }
    node.styleCache = this.emptyCache;
    return this.emptyCache;
  }

  /**
   * The rules worth trying against a node, in cascade order.
   *
   * Every sheet is filed once, by key selector: the app's global sheet and each sheet added to it
   * in one index, and a component's own in one of its own. What comes back is only the buckets
   * this node can reach. A global utility sheet is hundreds of rules and a screen is a thousand
   * nodes, and the difference is between a million match attempts and a few thousand. A library
   * adds a sheet for each of its components as the component first renders, dozens on one
   * screen, so one more is added to what is filed and nothing is filed again.
   *
   * Sheets are filed in the order a document holds them, which is the order of two rules of the
   * same weight, and where a layer gets its place: the app's global sheet, the host's own, the
   * creating component's, then each added sheet as it came. The component layers get a small
   * specificity bump, so the encapsulation attribute Angular adds on the web does not have to
   * be written.
   *
   * A sheet added with `addGlobalSheet` comes last, with no bump: a browser adds a None
   * component's CSS when the component first renders, after the styles of the components around
   * it, so it loses to their extra attribute and wins a tie with them.
   */
  private rulesFor(node: StyleTarget): readonly RuleEntry[] {
    if (this.globalSheet) this.placeLayers(this.globalSheet);
    const indexes: RuleIndex[] = [];
    if (node.hostSheet) indexes.push(this.ownIndex(node.hostSheet, HOSTS));
    // A generated box is tried against the rules of the component its element hosts too, where
    // `:host::before` is written: it is no host itself, so a bare `:host` rule still misses it.
    const host =
      boxesDrawn && node.tag.charCodeAt(0) === COLON ? node.parent?.hostSheet : undefined;
    if (host) indexes.push(this.hostBoxIndex(host));
    if (node.templateSheet) indexes.push(this.ownIndex(node.templateSheet, CREATED));
    if (this.deepSheets.size) this.reachedFromAbove(node, indexes);
    indexes.push(this.sharedIndex());
    return candidateRules(node, indexes, this.cascadeOrder);
  }

  /**
   * Add the `::ng-deep` rules of each component a node is in whose sheet is not the node's own:
   * a node is tried against its own component's rules already, those among them.
   */
  private reachedFromAbove(node: StyleTarget, indexes: RuleIndex[]): void {
    for (let up = node.parent; up; up = up.parent) {
      const sheet = up.hostSheet;
      if (!sheet || sheet === node.templateSheet || sheet === node.hostSheet) continue;
      if (this.deepSheets.has(sheet)) indexes.push(this.deepIndex(sheet));
    }
  }

  /**
   * A sheet's rules for a box of its host alone, `:host::before` and `:host(.x)::after`, filed as
   * a component's own are. Its other rules for a box are for the elements of its template, which
   * is how emulated encapsulation scopes them on the web: `.icon::before` in it never reaches the
   * box of a host its parent puts the class `icon` on.
   */
  private hostBoxIndex(sheet: StyleSheet): RuleIndex {
    let index = this.hostBoxIndexes.get(sheet);
    if (!index) {
      const boxes = this.entries(sheet, COMPONENT_SPECIFICITY_BUMP).filter(
        ({ rule }) => rule.compounds.at(-2)?.host !== undefined,
      );
      this.hostBoxIndexes.set(sheet, (index = indexRules(boxes, undefined, HOSTS * SHEET_ROOM)));
    }
    return index;
  }

  /** A sheet's `::ng-deep` rules alone, filed as a component's own are. */
  private deepIndex(sheet: StyleSheet): RuleIndex {
    let index = this.deepIndexes.get(sheet);
    if (!index) {
      const deep = this.entries(sheet, COMPONENT_SPECIFICITY_BUMP).filter(({ rule }) => rule.deep);
      this.deepIndexes.set(sheet, (index = indexRules(deep, undefined, HOSTS * SHEET_ROOM)));
    }
    return index;
  }

  /** Weakest first: by layer where any sheet has one, then by weight, then as they were filed. */
  private readonly cascadeOrder = (a: IndexedEntry, b: IndexedEntry): number => {
    const layers = this.layered
      ? layerOrder(this.layerPlaces.get(a.entry.rule), this.layerPlaces.get(b.entry.rule))
      : 0;
    return layers || a.entry.weight - b.entry.weight || a.at - b.at;
  };

  /** A component's sheet as the rules of a host or of a creator, which differ only in their place. */
  private ownIndex(sheet: StyleSheet, role: typeof HOSTS | typeof CREATED): RuleIndex {
    let roles = this.ownIndexes.get(sheet);
    if (!roles) this.ownIndexes.set(sheet, (roles = []));
    return (roles[role] ??= indexRules(
      this.entries(sheet, COMPONENT_SPECIFICITY_BUMP),
      undefined,
      role * SHEET_ROOM,
    ));
  }

  /** The app's global sheet and every sheet added to it, with any added since the last read. */
  private sharedIndex(): RuleIndex {
    if (!this.filed) {
      this.filed = { buckets: new Map(), universal: [] };
      this.filedAdded = 0;
      if (this.globalSheet) indexRules(this.entries(this.globalSheet, 0), this.filed, 0);
    }
    for (; this.filedAdded < this.addedSheets.length; this.filedAdded++) {
      const from = (ADDED + this.filedAdded) * SHEET_ROOM;
      indexRules(this.entries(this.addedSheets[this.filedAdded]!, 0), this.filed, from);
    }
    return this.filed;
  }

  /** A sheet's rules at their weight here, with its layers given their places. */
  private entries(sheet: StyleSheet, bump: number): RuleEntry[] {
    this.placeLayers(sheet);
    if (sheet.rules.some((rule) => rule.layer !== undefined)) this.layered = true;
    return sheet.rules.map((rule) => ({ rule, sheet, weight: rule.specificity + bump }));
  }

  /**
   * Gives each of a sheet's layers its place among every sheet's, the first time the sheet is
   * merged, and each of its layered rules that place. Sheets are merged in the order a document
   * holds them: the app's global sheet, then each component's as it first renders.
   */
  private placeLayers(sheet: StyleSheet): void {
    if (!sheet.layers || this.layeredSheets.has(sheet)) return;
    this.layeredSheets.add(sheet);
    // A block with no name is a layer of this sheet's alone.
    const unnamed = `\0${this.unnamedLayers++}`;
    const places = sheet.layers.map((path) => {
      const place: number[] = [];
      let names = this.layerNames;
      for (const part of path) {
        const name = part.startsWith('\0') ? unnamed + part : part;
        let nested = names.nested.get(name);
        if (!nested)
          names.nested.set(name, (nested = { place: names.nested.size, nested: new Map() }));
        place.push(nested.place);
        names = nested;
      }
      return place;
    });
    for (const rule of sheet.rules) {
      if (rule.layer !== undefined) this.layerPlaces.set(rule, places[rule.layer]!);
    }
  }

  /**
   * A node's style from the rules it matched, shared with every other node that matched the same
   * rules under the same inherited values and tokens: a list's rows, and what is inside each.
   *
   * Everything past matching depends on those alone, and it is most of the work where a sheet
   * leaves values to the device: settling each `var()`, mixing colours, filling a shadow's slots.
   * A node that sets custom properties of its own is worked out alone. What is shared is never
   * written to after, so sharing it is safe; each node still has a cache and a context of its own.
   */
  private styled(
    node: StyleTarget,
    matched: readonly StyleRule[],
    parentTokens: Readonly<Record<string, TokenValue>>,
    parentInherited: Record<string, unknown>,
  ): Styled {
    // Shared between nodes that match alike, unless the node sets something of its own.
    const drawing = node.namespace !== undefined;
    const inline = node.inlineInherits ? inlineInherited(node.props['style'], drawing) : null;
    // Nor one that takes a value from its parent's own style, which two parents differ in, nor
    // one that takes a drawing's paint, which another node with its rules does not.
    if (
      node.customProperties ||
      inline ||
      node.boundStyle ||
      takesPaint(node) ||
      matched.some(takesParents)
    ) {
      return this.style(node, matched, parentTokens, parentInherited, inline);
    }
    if (this.sharedGeneration !== this.generation) {
      this.shared.clear();
      this.sharedGeneration = this.generation;
    }
    const key = matched.map((rule) => this.ruleId(rule)).join(',');
    let byTokens = this.shared.get(key);
    if (!byTokens) this.shared.set(key, (byTokens = new WeakMap()));
    let byInherited = byTokens.get(parentTokens);
    if (!byInherited) byTokens.set(parentTokens, (byInherited = new WeakMap()));
    let styled = byInherited.get(parentInherited);
    if (!styled) {
      styled = this.style(node, matched, parentTokens, parentInherited);
      byInherited.set(parentInherited, styled);
    }
    return styled;
  }

  private readonly shared = new Map<
    string,
    WeakMap<object, WeakMap<Record<string, unknown>, Styled>>
  >();
  private sharedGeneration = 0;
  private readonly ruleIds = new WeakMap<StyleRule, number>();
  private nextRuleId = 0;

  private ruleId(rule: StyleRule): number {
    let id = this.ruleIds.get(rule);
    if (id === undefined) this.ruleIds.set(rule, (id = this.nextRuleId++));
    return id;
  }

  /** A node's style from the rules it matched, worked out. */
  private style(
    node: StyleTarget,
    matched: readonly StyleRule[],
    parentTokens: Readonly<Record<string, TokenValue>>,
    parentInherited: Record<string, unknown>,
    inline: Record<string, unknown> | null = null,
  ): Styled {
    // Inline style is the last normal declaration, under every important one.
    const bound = node.boundStyle;
    const result = this.cascade(
      inline || bound
        ? [
            ...matched,
            { declarations: inline ?? EMPTY, ...(bound && { deferred: bound }) } as StyleRule,
          ]
        : matched,
      parentInherited,
    );

    // Tokens are in scope for this node's own declarations as well as its descendants', so they
    // are merged before any `var()` here is resolved.
    const tokens = tokensInScope(
      parentTokens,
      result.tokens,
      node.customProperties,
      result.importantTokens,
    );

    const own = result.declarations;
    if (result.deferred) {
      this.applyDeferred(result.deferred, own, tokens, parentInherited, result.important);
    }
    settleBorders(own);
    settleUnsidedBorder(own);
    // `pointer-events: inherit` won the cascade: what the parent hands down stands.
    if (own['pointerEvents'] === 'inherit') delete own['pointerEvents'];
    const style = { ...parentInherited, ...own };
    if (!takesPaint(node)) unpainted(style, own);
    settleLineHeight(style);
    const inherited = shadowInTextColour(
      style,
      decorate(style, inheritFrom(parentInherited, own, node), own),
      parentInherited,
      own,
      own['textShadowColor'] !== undefined &&
        shadowFromCurrentColour(result.deferred, tokens, result.important),
    );
    const rtl = (style['direction'] ?? this.conditions.direction) === 'rtl';
    const important = importantNames(result, () => TWIN[rtl ? 'rtl' : 'ltr']);
    return withTiled(
      important ? { style, inherited, tokens, important } : { style, inherited, tokens },
      this.settledUnder(result.tiled, tokens, parentInherited),
    );
  }

  /** A tile's placing with what stands under it settled, where a declaration settles it. */
  private settledUnder(
    tiled: Record<string, unknown> | null,
    tokens: Readonly<Record<string, TokenValue>>,
    parentInherited: Record<string, unknown>,
  ): Record<string, unknown> | null {
    if (!tiled) return null;
    let settled: Record<string, unknown> | null = null;
    for (const prop in tiled) {
      const value = tiled[prop];
      if (!(value instanceof UnderDeferred)) continue;
      const own: Record<string, unknown> = {};
      this.applyDeferred([value.declaration], own, tokens, parentInherited, null);
      (settled ??= { ...tiled })[prop] = own[prop];
    }
    return settled ?? tiled;
  }

  /** The rules that apply to a node, weakest first. */
  private matched(node: StyleTarget, entries: readonly RuleEntry[]): StyleRule[] {
    const out: StyleRule[] = [];
    // What the node's ancestors are, gathered for the first rule that names one.
    let above: Bits | undefined;
    for (const { rule, sheet } of entries) {
      if (!this.conditionHolds(rule)) continue;
      const named = namedAbove(rule);
      if (named && lacks((above ??= bitsAbove(node)), named)) continue;
      if (matches(node, rule, sheet)) out.push(rule);
    }
    return out;
  }

  /** The declarations of the rules a node matched. The list is sorted, so later simply wins. */
  private cascade(
    matched: readonly StyleRule[],
    parentInherited: Record<string, unknown>,
  ): CascadeResult {
    const normal: Record<string, unknown> = {};
    const important: Record<string, unknown> = {};
    let hasImportant = false;
    let tokens: Record<string, TokenValue> | null = null;
    let importantTokens: Record<string, TokenValue> | null = null;
    let deferred: DeferredDeclaration[] | null = null;
    const forms = new OtherForms(() => this.directionOf(matched, parentInherited));
    const plainTiles = new TilePlacing();
    const importantTiles = new TilePlacing();

    for (const rule of this.layered ? byImportance(matched, this.layerPlaces) : matched) {
      deferred = forms.before(rule, normal, important, deferred);
      deferred = withBack(deferred, plainTiles.before(rule, false, normal, deferred));
      deferred = withBack(deferred, importantTiles.before(rule, true, important, deferred));
      Object.assign(normal, rule.declarations);
      if (rule.important) {
        Object.assign(important, rule.important);
        hasImportant = true;
      }
      if (rule.tokens) Object.assign((tokens ??= {}), rule.tokens);
      // An important custom property beats every plain one, whatever the rules' order.
      if (rule.importantTokens) {
        Object.assign((importantTokens ??= {}), pick(rule.tokens!, rule.importantTokens));
      }
      deferred = forms.within(rule, normal, important, carryDeferred(deferred, rule));
    }
    if (importantTokens) Object.assign(tokens!, importantTokens);
    deferred = forms.after(normal, deferred);
    deferred = withBack(deferred, plainTiles.underImportant(important, deferred, normal));

    return {
      declarations: hasImportant ? { ...normal, ...important } : normal,
      important: hasImportant ? important : null,
      tokens,
      importantTokens,
      deferred,
      tiled: plainTiles.standing(),
    };
  }

  /**
   * An inline style over the style the cascade settled, both already in `style`: a corner or an
   * edge the inline style sets takes the other form of it out, as a later rule would.
   */
  overOtherForms(inline: Readonly<Record<string, unknown>>, style: Record<string, unknown>): void {
    let twin: Readonly<Record<string, string>> | null = null;
    const written = Object.keys(inline);
    for (const [at, key] of written.entries()) {
      if (!(key in TWIN.ltr)) continue;
      twin ??= TWIN[this.readsRightToLeft(style) ? 'rtl' : 'ltr'];
      const other = twin[key]!;
      // Where the inline style sets both, the one it set later stands.
      if (written.indexOf(other) < at) delete style[other];
    }
  }

  /** Whether a settled style is of an element read right to left: by its own, or the app's. */
  readsRightToLeft(style: Readonly<Record<string, unknown>>): boolean {
    return (style['direction'] ?? this.conditions.direction) === 'rtl';
  }

  /**
   * The direction an element is laid out in: the last `direction` its own rules give it, the one
   * it inherits, or the app's. A logical corner is a different physical one in each.
   */
  private directionOf(
    matched: readonly StyleRule[],
    parentInherited: Record<string, unknown>,
  ): 'ltr' | 'rtl' {
    let plain: unknown;
    let important: unknown;
    for (const rule of matched) {
      plain = rule.declarations['direction'] ?? plain;
      important = rule.important?.['direction'] ?? important;
    }
    const direction =
      important ?? plain ?? parentInherited['direction'] ?? this.conditions.direction;
    return direction === 'rtl' ? 'rtl' : 'ltr';
  }

  /**
   * Whether a rule's media query holds, memoised per rule.
   *
   * Conditions are the same for every node, so this is answered once per rule per change rather
   * than once per rule per node.
   */
  private conditionHolds(rule: StyleRule): boolean {
    if (rule.condition === undefined) return true;
    if (rule.activeAt !== this.generation) {
      rule.activeAt = this.generation;
      rule.active = this.evaluate(rule.condition);
    }
    return rule.active!;
  }

  private evaluate(condition: MediaCondition): boolean {
    if ('all' in condition) return condition.all.every((part) => this.evaluate(part));
    if ('any' in condition) return condition.any.some((part) => this.evaluate(part));

    if (!('op' in condition)) return this.preference(condition.feature) === condition.value;

    const { width, height } = this.conditions;
    const actual = condition.feature === 'width' ? width : height;
    const { op, value } = condition;
    if (op === 'gt') return actual > value;
    if (op === 'gte') return actual >= value;
    if (op === 'lt') return actual < value;
    if (op === 'lte') return actual <= value;
    return actual === value;
  }

  /** What the device answers for a feature that is a keyword rather than a measurement. */
  private preference(feature: KeywordFeature) {
    const { width, height, colorScheme, reducedMotion, direction } = this.conditions;
    if (feature === 'direction') return direction ?? 'ltr';
    if (feature in POINTER_FEATURES) return pointerFeature(this.conditions, feature);
    if (feature === 'orientation') return width > height ? 'landscape' : 'portrait';
    if (feature === 'prefers-color-scheme') return colorScheme;
    return reducedMotion ? 'reduce' : 'no-preference';
  }

  /** A length relative to the viewport, in points. */
  private viewportLength(unit: 'vw' | 'vh' | 'vmin' | 'vmax', factor: number): number {
    const { width, height } = this.conditions;
    const basis = {
      vw: width,
      vh: height,
      vmin: Math.min(width, height),
      vmax: Math.max(width, height),
    };
    return (factor * basis[unit]) / 100;
  }

  /**
   * Bring what `node` hands its children up to date with its animation, for the commit `epoch`.
   * A change mints the node a new `context`, so each child is styled again from the new values:
   * nothing else about the node moved, and without it every child would keep its last answer.
   */
  private animatedOver(node: StyleTarget, cache: StyleCache, epoch: number): void {
    const last = this.handedOver.get(node);
    if (last?.epoch === epoch && last.from === cache.inherited) return;
    const values = this.animatedInheritables!(node);
    if (!values) {
      if (!last) return;
      this.handedOver.delete(node);
      cache.context = {};
      return;
    }
    if (last && last.from === cache.inherited && sameValues(last.values, values)) {
      last.epoch = epoch;
      return;
    }
    const map = { ...cache.inherited, ...values };
    this.handedOver.set(node, { epoch, from: cache.inherited, values, map });
    cache.context = {};
  }

  /**
   * Forget what a node no longer in the tree hands down: nothing resolves it again to say its
   * animation ended, and one left behind would keep every commit asking. A new `context` has what
   * is under it styled again, should it come back.
   */
  releaseHanded(inTree: (node: StyleTarget) => boolean): void {
    for (const node of this.handedOver.keys()) {
      if (inTree(node)) continue;
      this.handedOver.delete(node);
      if (node.styleCache) node.styleCache.context = {};
    }
  }

  /**
   * Bring what a node the engine is committing hands its children up to date, before they are
   * stepped over for a `context` that has not moved: see `animatedOver`.
   */
  handOver(node: StyleTarget, epoch: number): void {
    if (!this.anyAnimating && this.handedOver.size === 0) return;
    if (this.animatedInheritables && node.styleCache) {
      this.animatedOver(node, node.styleCache, epoch);
    }
  }

  /** What `node`, resolved to `cache`, hands its children: see `animatedOver`. */
  private inheritedOf(node: StyleTarget, cache: StyleCache): Record<string, unknown> {
    if (this.handedOver.size === 0) return cache.inherited;
    const handed = this.handedOver.get(node);
    return handed && handed.from === cache.inherited ? handed.map : cache.inherited;
  }

  /**
   * Whether what `node` hands its children is behind its animation: one that started or stopped
   * while the node was merged, after its children were styled this commit. Brought up to date,
   * so the engine commits again once and the children take it.
   */
  handsOnStale(node: StyleTarget): boolean {
    const cache = node.styleCache;
    if (!this.animatedInheritables || !cache) return false;
    const last = this.handedOver.get(node);
    const values = this.animatedInheritables(node);
    if (!values && !last) return false;
    if (values && last && last.from === cache.inherited && sameValues(last.values, values)) {
      return false;
    }
    // Under no commit's epoch, so the next commit takes the values as they are now.
    this.animatedOver(node, cache, -1);
    return true;
  }

  /**
   * Write the declarations that could not be settled at build time: a `var()` reference, or a
   * length relative to the viewport or to the font size in scope.
   *
   * A declaration with no token and no usable fallback is dropped rather than written as
   * undefined, which is what a browser does with a value it cannot resolve.
   */
  /**
   * What declarations that wait for a node's tokens come to on it, where no rule of the node's
   * carries them: a keyframe's, which is settled against the element that plays it.
   */
  settleFor(
    node: StyleTarget,
    deferred: readonly DeferredDeclaration[],
    epoch: number,
  ): Record<string, unknown> {
    const { tokens } = this.resolve(node, epoch);
    const above = node.parent
      ? this.inheritedOf(node.parent, this.resolve(node.parent, epoch))
      : EMPTY;
    const own: Record<string, unknown> = {};
    this.applyDeferred(deferred, own, tokens, above, null);
    return own;
  }

  private applyDeferred(
    deferred: readonly DeferredDeclaration[],
    own: Record<string, unknown>,
    tokens: Readonly<Record<string, TokenValue>>,
    parentInherited: Record<string, unknown>,
    important: Record<string, unknown> | null,
  ): void {
    for (const declaration of settlingOrder(deferred)) {
      if (declaration.inherit) {
        this.inherit(declaration, own, parentInherited, important);
        continue;
      }
      const settled = this.settled(declaration, own, parentInherited, tokens);
      if (settled === undefined) this.reportUnsettled(declaration, tokens, own, parentInherited);
      const outranked = (prop: string) =>
        !declaration.important && important !== null && prop in important;
      // Said only of a display that is written: an important one wins over the token's.
      const unread = settled === undefined && declaration.kind === 'display';
      if (unread && this.onUnreadDisplay && !outranked('display')) {
        this.reportDisplay(declaration, tokens);
      }
      const read = settled === undefined ? layersOf(declaration, tokens) : undefined;
      const layers = withCurrentColour(read, own, parentInherited);
      for (const prop of declaration.props) {
        if (!outranked(prop)) writeSettled(own, prop, declaration, settled, layers);
      }
    }
  }

  /** Note what the node being resolved takes an `inherit` from, and that its parent has an heir. */
  private heir(node: StyleTarget, parent: StyleCache | null, matched: readonly StyleRule[]): void {
    this.parentOf = parent;
    this.parentInline = node.parent?.props['style'];
    if (parent && matched.some(takesParents)) parent.heirs = true;
  }

  /** What the parent of the node being resolved came to: an `inherit` takes its values from it. */
  private parentOf: StyleCache | null = null;
  /** That parent's inline style, which is over what its rules gave it. */
  private parentInline: unknown;

  /** What the parent's inline style sets, under what its rules marked important, as on the parent. */
  private parentSet(): Readonly<Record<string, unknown>> {
    if (!this.parentInline) return EMPTY;
    const inline = flattenInline(this.parentInline, {});
    for (const prop of this.parentOf?.important ?? []) delete inline[prop];
    return inline;
  }

  /**
   * `inherit`: each prop as the parent has it, handed down or its own, and gone where the parent
   * has none, which is what a weaker rule's value for it gives way to.
   */
  private inherit(
    declaration: DeferredDeclaration,
    own: Record<string, unknown>,
    parentInherited: Record<string, unknown>,
    important: Record<string, unknown> | null,
  ): void {
    const inline = this.parentSet();
    const ruled = (prop: string) => parentInherited[prop] ?? this.parentOf?.style[prop];
    // A physical side the parent set as a logical one, `border-inline-start`, is that side in the
    // parent's direction, which is what CSS hands down: the parent's computed physical side. The
    // parent's inline style is over its rules, in either form.
    const twin = TWIN[this.readsRightToLeft(this.parentOf?.style ?? EMPTY) ? 'rtl' : 'ltr'];
    const written = Object.keys(inline);
    // An important side of the parent's rules is over its inline whole border, as on the parent.
    const guarded: ReadonlySet<string> = this.parentOf?.important ?? new Set();
    const taken = declaration.props.filter(
      (prop) => declaration.important || important === null || !(prop in important),
    );
    for (const prop of taken) {
      const forms = twin[prop] === undefined ? [prop] : [prop, twin[prop]];
      const value =
        inlineSide(inline, written, prop, forms, !guarded.has(prop)) ?? firstRead(forms, ruled);
      if (value === undefined) delete own[prop];
      else own[prop] = value;
    }
  }

  /**
   * A safe-area inset read where nothing has supplied it, which development is told of: the
   * declaration's own reference, or one inside it, as `calc()` of two tokens holds them.
   */
  private noteInset(name: string): void {
    if (name.startsWith('--safe-area-inset-')) this.onUnsuppliedInset!(name);
  }

  /**
   * The insets a reference reads: the names a `var()` tries in turn up to the first one set, and a
   * gradient stop's position. Whether its fallback is read, which it is only with none of them set.
   */
  private noteNamed(
    record: Record<string, unknown>,
    tokens: Readonly<Record<string, TokenValue>>,
  ): boolean {
    // A gradient stop's position is read only where the stop is painted: with a colour of its own,
    // or its colour token set to one. With neither it is left out, position and all.
    const position = record['positionReference'];
    const colour =
      typeof record['reference'] === 'string' ? tokens[record['reference']] : undefined;
    const painted =
      record['colour'] !== undefined || (colour !== undefined && colour.keyword !== 'none');
    if (typeof position === 'string' && painted && !(position in tokens)) this.noteInset(position);
    const tried = [
      record['reference'],
      ...((record['alternatives'] as unknown[] | undefined) ?? []),
    ];
    for (const name of tried) {
      if (typeof name !== 'string') continue;
      if (name in tokens) return false;
      this.noteInset(name);
    }
    return true;
  }

  private noteInsets(value: unknown, tokens: Readonly<Record<string, TokenValue>>): void {
    if (value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const part of value) this.noteInsets(part, tokens);
      return;
    }
    const record = value as Record<string, unknown>;
    const used = this.noteNamed(record, tokens);
    for (const [key, part] of Object.entries(record)) {
      if (used || (key !== 'fallback' && key !== 'fallbackToken')) this.noteInsets(part, tokens);
    }
  }

  /** One deferred declaration's value, from the tokens in scope and the node's own style. */
  private settled(
    declaration: DeferredDeclaration,
    own: Record<string, unknown>,
    parentInherited: Record<string, unknown>,
    tokens: Readonly<Record<string, TokenValue>>,
  ): unknown {
    if (this.onUnsuppliedInset) this.noteInsets(declaration, tokens);
    if (declaration.within !== undefined) {
      return this.settledWithin(declaration.within, declaration, own, parentInherited, tokens);
    }
    if (declaration.compute) return this.computed(declaration, own, parentInherited);
    if (declaration.line) return this.settledLine(declaration, own, parentInherited, tokens);
    const value = referenced(declaration, tokens);
    if (declaration.whenSet !== undefined)
      return value === undefined ? undefined : declaration.whenSet;
    // A token defined in `em` or a viewport unit cannot be settled where it is defined: a
    // browser substitutes it and works it out where it is used, so the same here.
    const pending = (value as { __defer?: DeferredDeclaration['compute'] } | null)?.__defer;
    if (pending) return this.computed({ ...declaration, compute: pending }, own, parentInherited);
    // A token can hold a structured value with markers of its own: a shadow token whose colour
    // is another token, as Tailwind's rings are.
    return typeof value === 'object' && value !== null
      ? this.settledWithin(value, declaration, own, parentInherited, tokens)
      : value;
  }

  /** A line's longhands from its tokens, with a width in `em` worked out against the font size. */
  private settledLine(
    declaration: DeferredDeclaration,
    own: Record<string, unknown>,
    parentInherited: Record<string, unknown>,
    tokens: Readonly<Record<string, TokenValue>>,
  ): Record<string, unknown> | undefined {
    const line = declaration.line!;
    const values = lineValues(line, tokens);
    if (!values) return undefined;
    if (line.colour !== undefined) {
      // A colour that cannot be worked out makes the whole line invalid, as an unset token does.
      const colour = this.settledWithin(line.colour, declaration, own, parentInherited, tokens);
      if (colour === undefined) return undefined;
      for (const prop of line.colors) values[prop] = colour;
    }
    // `currentcolor` is the colour in scope, which only the node knows.
    if (values[line.colors[0]!] === 'currentcolor') {
      const colour = own['color'] ?? parentInherited['color'] ?? 'black';
      for (const prop of line.colors) values[prop] = colour;
    }
    const width = values[line.widths[0]!] as { __defer?: DeferredDeclaration['compute'] };
    if (!width?.__defer) return values;
    // No less than zero, as CSS clamps a line's width: `calc(var(--w) - 2px)` with an em token.
    const points = this.computed({ ...declaration, compute: width.__defer }, own, parentInherited);
    for (const prop of line.widths) values[prop] = Math.max(points as number, 0);
    return values;
  }

  /** Why a declaration came to nothing, where something is told: in development. */
  private reportUnsettled(
    declaration: DeferredDeclaration,
    tokens: Readonly<Record<string, TokenValue>>,
    own: Record<string, unknown>,
    parentInherited: Record<string, unknown>,
  ): void {
    if (this.onUndefinedToken) this.reportUndefined(declaration, tokens);
    if (!this.onPlatformColour) return;
    this.reportPlatformColour(declaration, tokens);
    // A shadow in currentColor, where the colour in scope is a platform one: `color: CanvasText`.
    // The colour in scope, which for a declaration of color itself is the inherited one.
    const current = declaration.props.includes('color')
      ? parentInherited['color']
      : (own['color'] ?? parentInherited['color']);
    // Written in the declaration, or in the token it is all of: `box-shadow: var(--shadow)`.
    // Or in its fallback, where the token is unset: `box-shadow: var(--shadow, 0 0 2px)`.
    const token =
      declaration.reference === undefined
        ? undefined
        : (tokens[declaration.reference] ?? declaration.fallback);
    if (
      isPlatformColour(current) &&
      (holdsCurrentColour(declaration.within, tokens) || holdsCurrentColour(token, tokens))
    ) {
      this.onPlatformColour('currentColor', declaration.props, declaration.on);
    }
  }

  /** A reference with nothing defined for it and nothing to fall back to. */
  private reportUndefined(
    declaration: DeferredDeclaration,
    tokens: Readonly<Record<string, TokenValue>>,
  ): void {
    const name = declaration.reference;
    if (name === undefined || name in tokens) return;
    if (declaration.fallback !== undefined || declaration.fallbackToken) return;
    // A background's last layer falls back to a layer with no colour, `var(--x, center)`.
    if (declaration.fallbackLayer) return;
    if (declaration.alternatives?.some((alternative) => alternative in tokens)) return;
    this.onUndefinedToken!(name, declaration.props, declaration.on);
  }

  /** A colour worked out of a token holding a platform colour, which cannot be. */
  private reportPlatformColour(
    declaration: DeferredDeclaration,
    tokens: Readonly<Record<string, TokenValue>>,
  ): void {
    if (declaration.kind !== undefined && !COLOURED_KINDS.has(declaration.kind)) return;
    const name = platformColourRead(declaration, tokens, new Set());
    if (name) this.onPlatformColour!(name, declaration.props, declaration.on);
  }

  /** A display token set to a value native has no display for. */
  private reportDisplay(
    declaration: DeferredDeclaration,
    tokens: Readonly<Record<string, TokenValue>>,
  ): void {
    const names = [declaration.reference!, ...(declaration.alternatives ?? [])];
    const name = names.find((candidate) => tokens[candidate] !== undefined);
    if (name) this.onUnreadDisplay!(name, formOf(tokens[name], 'display') as string | undefined);
  }

  /**
   * A structured value with every deferred length and colour inside it settled, or undefined when
   * a colour in it cannot be: a shadow with no colour is not a shadow, as CSS reads it.
   */
  private settledWithin(
    value: unknown,
    declaration: DeferredDeclaration,
    own: Record<string, unknown>,
    parentInherited: Record<string, unknown>,
    tokens: Readonly<Record<string, TokenValue>>,
  ): unknown {
    const filled = this.filledIn(value, declaration, own, parentInherited, tokens, true);
    if (filled === UNSETTLED) return undefined;
    // As the compiler drops a shadow nobody can see: Tailwind composes five, four of them nothing.
    return declaration.props.includes('boxShadow') && Array.isArray(filled)
      ? filled.filter((shadow) => !invisible((shadow as { color?: unknown }).color))
      : filled;
  }

  /**
   * A structured value with every deferred length and colour inside it settled. A platform colour
   * is settled only as the `whole` value: inside a shadow or a filter native draws from channels.
   */
  private filledIn(
    value: unknown,
    declaration: DeferredDeclaration,
    own: Record<string, unknown>,
    parentInherited: Record<string, unknown>,
    tokens: Readonly<Record<string, TokenValue>>,
    whole = false,
  ): unknown {
    if (!needsFilling(value)) return value;
    const fill = (part: unknown) => this.filledIn(part, declaration, own, parentInherited, tokens);
    if (Array.isArray(value)) return this.filledList(value, fill, tokens);
    if (value instanceof EachSide) return filledSides(value, fill);
    const marked = this.markerSettled(value, declaration, own, parentInherited, tokens, whole);
    if (marked !== NOT_A_MARKER) return marked;
    const pending = (value as { __defer?: DeferredDeclaration['compute'] }).__defer;
    if (pending) return this.computed({ ...declaration, compute: pending }, own, parentInherited);
    const font = declaration.kind === 'font';
    const out: Record<string, unknown> = {};
    for (const [key, part] of Object.entries(value)) {
      const filled = font && key === 'lineHeight' ? part : fill(part);
      if (filled === UNSETTLED) return UNSETTLED;
      out[key] = filled;
    }
    return font ? this.fontLineHeight(out, declaration, own, parentInherited, tokens) : out;
  }

  /**
   * A font's line height in em, or in percent, settled against the size the font sets, where its
   * size in em is of the parent's: `font: 2em/150%` is 3em of the parent's. A size below zero is
   * zero, and a size a later rule sets instead is the one it is measured against.
   */
  private fontLineHeight(
    font: Record<string, unknown>,
    declaration: DeferredDeclaration,
    own: Record<string, unknown>,
    parentInherited: Record<string, unknown>,
    tokens: Readonly<Record<string, TokenValue>>,
  ): unknown {
    const size = clamped('fontSize', font['fontSize']);
    const sized = declaration.props.includes('fontSize') ? { ...font, fontSize: size } : font;
    if (!('lineHeight' in font)) return sized;
    const heightOnly = { ...declaration, props: ['lineHeight'] };
    const sizedOwn = declaration.props.includes('fontSize') ? { ...own, fontSize: size } : own;
    const height = this.filledIn(font['lineHeight'], heightOnly, sizedOwn, parentInherited, tokens);
    return height === UNSETTLED ? UNSETTLED : { ...sized, lineHeight: height };
  }

  /**
   * A token's marker in a structured value settled for this node, `UNSETTLED` where it cannot be,
   * and `NOT_A_MARKER` for a value that is none.
   */
  private markerSettled(
    value: object,
    declaration: DeferredDeclaration,
    own: Record<string, unknown>,
    parentInherited: Record<string, unknown>,
    tokens: Readonly<Record<string, TokenValue>>,
    whole: boolean,
  ): unknown {
    // `currentcolor` is the colour in scope, which only the node knows: Tailwind's ring default.
    // On `color` itself that is the inherited colour, as CSS reads it.
    const current = (): string => {
      const ownColour = declaration.props.includes('color') ? undefined : own['color'];
      return (ownColour ?? parentInherited['color'] ?? 'black') as string;
    };
    const marked = settledMarker(value, tokens, current);
    if (marked === NOT_A_MARKER) return marked;
    const settled = marked === 'currentcolor' ? current() : marked;
    if (isPlatformColour(settled) && !whole) return UNSETTLED;
    // A sum with an em or a viewport unit in it, worked out against this node: see `calculated`.
    const relative = (settled as { __defer?: DeferredDeclaration['compute'] } | null)?.__defer;
    if (!relative) return settled ?? UNSETTLED;
    return this.computed({ ...declaration, compute: relative }, own, parentInherited);
  }

  /**
   * A list's parts filled in, a whole shadow or filter token standing for however many entries it
   * holds: none, for an empty filter slot.
   */
  private filledList(
    value: readonly unknown[],
    fill: (part: unknown) => unknown,
    tokens: Readonly<Record<string, TokenValue>>,
  ): unknown {
    const parts: unknown[] = [];
    for (const part of value) {
      const slot = slotOf(part);
      if (!slot) {
        const filled = fill(part);
        if (filled === UNSETTLED) return UNSETTLED;
        parts.push(filled);
        continue;
      }
      const filled = fill(
        substitute(slot.marker, tokens, (token) => slotEntries(token, slot.kind)),
      );
      if (filled === UNSETTLED || !Array.isArray(filled)) return UNSETTLED;
      parts.push(...filled);
    }
    return parts;
  }

  /** A length relative to the viewport or to the font size in scope. */
  private computed(
    declaration: DeferredDeclaration,
    own: Record<string, unknown>,
    parentInherited: Record<string, unknown>,
  ): unknown {
    const { unit, factor, offset = 0, multiple } = declaration.compute!;
    if (unit !== 'em') return this.viewportLength(unit, factor) + offset;
    if (multiple && !offset) return { multiple: Math.max(factor, 0) } satisfies LineHeightMultiple;
    // The font size in scope. On `font-size` itself that is the inherited size rather than the
    // one being computed, which is what makes a nested `1.5em` compound as on the web.
    const base = declaration.props.includes('fontSize')
      ? parentInherited['fontSize']
      : (own['fontSize'] ?? parentInherited['fontSize']);
    // To a thousandth of a point: a factor rounded at build time, times a font size, is otherwise
    // 19.99998 where the web draws 20.
    const points = factor * (typeof base === 'number' ? base : DEFAULT_FONT_SIZE) + offset;
    return Math.round(points * 1000) / 1000;
  }
}

/**
 * The order a node's deferred declarations are settled in.
 *
 * Plain ones first and important ones after, so an important one wins whatever order they matched
 * in; and a plain one never writes over an important declaration. The font size before everything
 * else, because an em anywhere on the node is measured against it, whichever rule it came from:
 * '.x { padding: 1em } .y { font-size: 2em }'. Then the colour, because a `currentcolor` anywhere
 * on the node is the node's own colour: a ring's default, beside a `color: var(--c)`.
 */
function settlingOrder(deferred: readonly DeferredDeclaration[]): readonly DeferredDeclaration[] {
  const byImportance = deferred.some((one) => one.important)
    ? [...deferred.filter((one) => !one.important), ...deferred.filter((one) => one.important)]
    : deferred;
  const rank = (one: DeferredDeclaration) =>
    one.props.includes('fontSize') ? 0 : one.props.includes('color') ? 1 : 2;
  return byImportance.some((one) => rank(one) < 2)
    ? [0, 1, 2].flatMap((wanted) => byImportance.filter((one) => rank(one) === wanted))
    : byImportance;
}

/**
 * The aliases, hsl() colours and channel colours among a node's own definitions, resolved against everything in
 * scope on it. Done once, where they are defined, so a descendant only ever sees values. A name
 * that resolves to nothing - undefined, part of a cycle, or an hsl() missing a channel - is
 * dropped, as a browser treats it as unset.
 *
 * Aliases first: an hsl() channel that names a plain token reads it whichever order these run in,
 * but an alias that names an hsl() token needs the hsl() already turned into a colour.
 */
/**
 * The tokens in scope at a node: its parent's, overlaid with what its rules define, overlaid with
 * what it sets itself, which wins as inline style does.
 */
function tokensInScope(
  parentTokens: Readonly<Record<string, TokenValue>>,
  ruleTokens: Readonly<Record<string, TokenValue>> | null,
  custom: Readonly<Record<string, TokenValue>> | null | undefined,
  important: Readonly<Record<string, TokenValue>> | null = null,
): Readonly<Record<string, TokenValue>> {
  // What the element sets is over its rules' definitions, but for the ones marked important.
  const own = custom ? { ...ruleTokens, ...custom, ...important } : ruleTokens;
  if (!own || changesNothing(own, parentTokens)) return parentTokens;
  return resolveAliases(own, { ...parentTokens, ...own }, parentTokens);
}

/**
 * Whether a node's own definitions leave every token as its parent has it: each is the value the
 * parent has already, from the same rule, or a CSS-wide keyword that comes to what is in scope.
 * Tailwind writes `--tw-translate-x: 0`, `--tw-blur: initial` and forty more like them on every
 * element, so on nearly every node this is all there is, and the parent's map is handed on as it
 * is where a copy of it, a few hundred tokens, would be made.
 */
function changesNothing(
  own: Readonly<Record<string, TokenValue>>,
  parentTokens: Readonly<Record<string, TokenValue>>,
): boolean {
  for (const name in own) {
    const value = own[name]!;
    // The very value its parent has: the one rule gave it to both, as `*` gives every element.
    if (parentTokens[name] === value) continue;
    const word = value.keyword;
    if (word === undefined || !CSS_WIDE.has(word)) return false;
    // `inherit` and `unset` are the parent's value whatever it is; the rest are no value at all.
    if (word !== 'inherit' && word !== 'unset' && parentTokens[name] !== undefined) return false;
  }
  return true;
}

function resolveAliases(
  own: Readonly<Record<string, TokenValue>>,
  merged: Record<string, TokenValue>,
  parentTokens: Readonly<Record<string, TokenValue>>,
): Record<string, TokenValue> {
  const names = Object.keys(own);
  for (const name of names) {
    const word = own[name]!.keyword;
    if (word !== undefined && CSS_WIDE.has(word)) cssWide(merged, name, word, parentTokens);
  }
  const aliases = names.filter((name) => own[name]!.alias);
  followAliases(aliases, merged);
  // Left to work out: each token made of others and each alias that came to one, by a link or a
  // fallback, `var(--missing, calc(var(--gap) * 2))`, which is worked out here as well.
  const pending = new Set(names.filter((name) => isDerived(merged[name])));
  if (pending.size) settleDerived(own, merged, pending);
  return merged;
}

const CSS_WIDE: ReadonlySet<string> = new Set([
  'initial',
  'inherit',
  'unset',
  'revert',
  'revert-layer',
]);

/**
 * A token set to a CSS-wide keyword, as CSS has one: its parent's value for `inherit` and `unset`,
 * since a custom property inherits, and otherwise its initial value, which is to be unset. Tailwind
 * writes `--tw-blur: initial` for each filter slot a node has not filled.
 */
function cssWide(
  merged: Record<string, TokenValue>,
  name: string,
  word: string,
  parentTokens: Readonly<Record<string, TokenValue>>,
): void {
  const inherited = word === 'inherit' || word === 'unset' ? parentTokens[name] : undefined;
  if (inherited) merged[name] = inherited;
  else delete merged[name];
}

/** What a token not yet worked out reads as while another is: set, with no form of any kind. */
const PENDING: TokenValue = Object.freeze({});

/**
 * The tokens left to work out, each settled once none it reads is still to be, whatever order they
 * are defined in. One that reads another still to be waits, rather than taking a fallback: a
 * fallback is for a token that is unset or invalid. When every one left waits for another, those
 * in a cycle, counting only the references read, are invalid, and the rest go on without them,
 * taking their fallbacks, as CSS has it.
 */
function settleDerived(
  own: Readonly<Record<string, TokenValue>>,
  merged: Record<string, TokenValue>,
  pending: Set<string>,
): void {
  const waitingOn = new Map<string, ReadonlySet<string>>();
  let read = new Set<string>();
  const view = new Proxy(merged, {
    get: (tokens, name: string) => {
      if (!pending.has(name)) return tokens[name];
      read.add(name);
      return PENDING;
    },
  });
  while (pending.size) {
    let settled = false;
    for (const name of pending) {
      read = new Set();
      const token = own[name]!;
      const value = token.alias ? substitutedIn(token, view) : workedOut(token, view);
      if (read.size) {
        waitingOn.set(name, read);
        continue;
      }
      pending.delete(name);
      settle(merged, name, value);
      settled = true;
    }
    if (settled) continue;
    for (const name of inCycles(pending, waitingOn)) {
      pending.delete(name);
      delete merged[name];
    }
  }
}

/** An alias's target, or the first of its fallbacks that is set, with one made of others worked out. */
function substitutedIn(
  token: TokenValue,
  tokens: Readonly<Record<string, TokenValue>>,
): TokenValue | undefined {
  let link: TokenValue | undefined = token;
  while (link?.alias) {
    const target = tokens[link.alias];
    if (target !== undefined) return target;
    link = link.fallback;
  }
  return link && isDerived(link) ? workedOut(link, tokens) : link;
}

/**
 * A token that is set but makes no valid value. A use site finds it set, so takes no fallback, and
 * in no form, so its property is unset, as CSS substitutes such a token and then unsets it.
 */
const INVALID: TokenValue = Object.freeze({});

/**
 * A token made of others, worked out: invalid when it makes nothing valid, as `hsl()` of a
 * percentage hue does, and unset only when a `var()` in it has nothing to be substituted with.
 */
function workedOut(
  token: TokenValue,
  tokens: Readonly<Record<string, TokenValue>>,
): TokenValue | undefined {
  const value = derived(token, tokens);
  if (value) return value;
  if (!substitutable(token, tokens)) return undefined;
  // Made of a platform colour, which has no channels: invalid, and kept to say why.
  const from = platformColourRead(token, tokens, new Set());
  return from ? { platformColourIn: from } : INVALID;
}

/** Whether each `var()` in a token made of others names a token that is set, or has a fallback. */
function substitutable(token: TokenValue, tokens: Readonly<Record<string, TokenValue>>): boolean {
  if (token.font && Object.values(token.font).some(readsToken)) {
    return fontSubstitutable(token.font, tokens);
  }
  if (token.hsl) return hslSubstitutable(token.hsl, tokens);
  if (token.deferredColour) return colourSubstitutable(token.deferredColour, tokens);
  if (token.deferredLengths) {
    return token.deferredLengths.every(
      (part) => typeof part !== 'object' || substitutedIn(part, tokens) !== undefined,
    );
  }
  // Each marker is one reading of the same text, and a fallback one cannot read is dropped from it.
  return token.deferredCalc!.some((marker) => calcSubstitutable(marker.expression, tokens));
}

/** Whether each `var()` in a font token's size and family is set, or has a fallback. */
function fontSubstitutable(
  font: Readonly<Record<string, unknown>>,
  tokens: Readonly<Record<string, TokenValue>>,
): boolean {
  return Object.values(font).every((part) => {
    if (!readsToken(part)) return true;
    const { __calc: sum, __family: family } = part as {
      __calc?: CalcMarker;
      __family?: { reference: string; fallback?: string };
    };
    if (sum) return calcSubstitutable(sum.expression, tokens);
    return tokens[family!.reference] !== undefined || family!.fallback !== undefined;
  });
}

function hslSubstitutable(
  hsl: NonNullable<TokenValue['hsl']>,
  tokens: Readonly<Record<string, TokenValue>>,
): boolean {
  return [hsl.h, hsl.s, hsl.l, hsl.alpha].every(
    (channel) =>
      typeof channel !== 'object' ||
      tokens[channel.reference] !== undefined ||
      channel.fallback !== undefined,
  );
}

function calcSubstitutable(
  expression: CalcExpression,
  tokens: Readonly<Record<string, TokenValue>>,
): boolean {
  if (Array.isArray(expression)) {
    return expression.slice(1).every((side) => calcSubstitutable(side, tokens));
  }
  if (typeof expression !== 'object' || 'percentage' in expression) return true;
  const leaf = expression as Extract<CalcLeaf, { reference: string }>;
  if (tokens[leaf.reference] !== undefined) return true;
  return leaf.fallback !== undefined && calcSubstitutable(leaf.fallback, tokens);
}

function colourSubstitutable(
  expression: ColourExpression,
  tokens: Readonly<Record<string, TokenValue>>,
): boolean {
  if ('color' in expression) return true;
  if ('hsl' in expression) return hslSubstitutable(expression.hsl, tokens);
  if ('relative' in expression) return colourSubstitutable(expression.relative.from, tokens);
  if ('mix' in expression) {
    const { a, b } = expression.mix;
    return colourSubstitutable(a, tokens) && colourSubstitutable(b, tokens);
  }
  if ('channels' in expression) {
    const { channels, alpha } = expression;
    const set = (one: { reference: string; fallback?: unknown }) =>
      tokens[one.reference] !== undefined || one.fallback !== undefined;
    return set(channels) && (typeof alpha !== 'object' || set(alpha));
  }
  return referenceSubstitutable(expression, tokens);
}

/** A colour's `var()`: a token or alternative that is set, or a fallback that can be worked out. */
function referenceSubstitutable(
  expression: Extract<ColourExpression, { reference: string }>,
  tokens: Readonly<Record<string, TokenValue>>,
): boolean {
  const names = [expression.reference, ...(expression.alternatives ?? [])];
  if (names.some((name) => tokens[name] !== undefined)) return true;
  if (expression.fallback !== undefined) return true;
  const token = expression.fallbackToken;
  return token !== undefined && (!isDerived(token) || substitutable(token, tokens));
}

/**
 * A reference read from its token when that is set, in whatever form `read` finds, and its
 * fallback only when it is not.
 */
function substitute(
  marker: { readonly reference: string; readonly fallback?: unknown },
  tokens: Readonly<Record<string, TokenValue>>,
  read: (token: TokenValue) => unknown,
): unknown {
  const token = tokens[marker.reference];
  return token === undefined ? marker.fallback : read(token);
}

/** The first of the names that is set: the one a `var()` and its `var()` fallbacks substitute. */
function firstSet(
  names: readonly string[],
  tokens: Readonly<Record<string, TokenValue>>,
): TokenValue | undefined {
  for (const name of names) if (tokens[name] !== undefined) return tokens[name];
  return undefined;
}

/** The names among `names` that reach themselves by what each waits on. */
function inCycles(
  names: ReadonlySet<string>,
  waitingOn: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const reaches = (from: string, to: string, seen: Set<string>): boolean => {
    for (const next of waitingOn.get(from) ?? []) {
      if (next === to) return true;
      if (names.has(next) && !seen.has(next) && seen.add(next) && reaches(next, to, seen)) {
        return true;
      }
    }
    return false;
  };
  return [...names].filter((name) => reaches(name, name, new Set()));
}

/** Whether a token is made of others, and so worked out where it is defined. */
function isDerived(token: TokenValue | undefined): boolean {
  return Boolean(
    token?.hsl ||
    token?.deferredColour ||
    token?.deferredCalc ||
    token?.deferredLengths ||
    (token?.font && Object.values(token.font).some(readsToken)),
  );
}

/** Whether a part of a font token reads another token: a size of a sum, or a family. */
const readsToken = (part: unknown): boolean =>
  typeof part === 'object' && part !== null && ('__calc' in part || '__family' in part);

/** A token made of others, worked out from the tokens in scope. */
function derived(
  token: TokenValue,
  tokens: Readonly<Record<string, TokenValue>>,
): TokenValue | undefined {
  if (token.hsl) return colourToken(resolveHsl(token.hsl, tokens));
  if (token.deferredColour) return colourToken(resolveColour(token.deferredColour, tokens));
  if (token.font && Object.values(token.font).some(readsToken)) {
    const { font, ...rest } = token;
    const settled = settledFont(font, tokens);
    if (!settled) return undefined;
    const others = isDerived(rest) ? derived(rest, tokens) : rest;
    return { ...others, font: settled };
  }
  if (token.deferredLengths) return lengthsToken(token, tokens);
  return calcToken(token.deferredCalc!, tokens);
}

/**
 * A font token's size and family worked out from the tokens where it is defined, as a custom
 * property substitutes the `var()`s in it before it is inherited. An em in its size is still
 * measured where it is used. Undefined where a token it reads is unset, which unsets the custom
 * property, so a `var()` of it takes its fallback.
 */
function settledFont(
  font: Readonly<Record<string, unknown>>,
  tokens: Readonly<Record<string, TokenValue>>,
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const [prop, part] of Object.entries(font)) {
    out[prop] = readsToken(part) ? settledMarker(part as object, tokens) : part;
    if (out[prop] === undefined) return undefined;
  }
  return out;
}

/**
 * A token of several lengths with each part that is a `var()` followed. Where a part comes to
 * no length the token is what else it reads as, a shadow whose colour is a token being several
 * lengths and a `var()` too, or nothing where it reads as nothing else.
 */
function lengthsToken(
  token: TokenValue,
  tokens: Readonly<Record<string, TokenValue>>,
): TokenValue | undefined {
  const { deferredLengths, ...rest } = token;
  const lengths = deferredLengths!.map((part) =>
    typeof part === 'object' ? substitutedIn(part, tokens)?.length : part,
  );
  if (lengths.every((length) => length !== undefined)) {
    return { ...rest, lengths: lengths as (number | string)[] };
  }
  return Object.keys(rest).length ? rest : undefined;
}

/**
 * Each alias settled to what it names. `follow` writes back every one that resolves; one in a
 * cycle is removed only once all are followed, as removed any sooner, the next one round the
 * cycle would find it unset and take its own fallback.
 */
function followAliases(aliases: readonly string[], merged: Record<string, TokenValue>): void {
  const cyclic = aliases.filter((name) => typeof follow(name, merged, []) === 'number');
  for (const name of cyclic) delete merged[name];
}

/** A token set to what it resolved to, or removed when it resolved to nothing, as CSS unsets it. */
function settle(
  merged: Record<string, TokenValue>,
  name: string,
  value: TokenValue | undefined,
): void {
  if (value) merged[name] = value;
  else delete merged[name];
}

const colourToken = (color: string | PlatformColour | undefined): TokenValue | undefined =>
  color === undefined ? undefined : { color };

/** A `calc()` token's forms, from the tokens in scope: undefined when it makes neither. */
function calcToken(
  markers: readonly CalcMarker[],
  tokens: Readonly<Record<string, TokenValue>>,
): TokenValue | undefined {
  let token: TokenValue | undefined;
  for (const marker of markers) {
    const value = resolveCalc(marker, tokens);
    if (value === undefined) continue;
    if (marker.kind === 'length') token = { ...token, length: value };
    else if (typeof value === 'number') token = { ...token, number: value };
    // Arithmetic of a percentage, `calc(var(--half) * 2)`, is a percentage, as a token written
    // `100%` is, so an hsl() does not read it as a bare number of percent.
    const percentage = marker.kind === 'number' && calcType(marker.expression, tokens) === '%';
    if (percentage && typeof value === 'number' && token?.length === undefined) {
      token = { ...token, length: `${Math.round(value * 100000) / 1000}%` };
    }
  }
  return token && { ...token, fromMath: true };
}

/**
 * What a calc() of numbers and percentage tokens makes, as CSS types it: a number, `''`, a
 * percentage, `'%'`, or neither, as a percentage added to a number is, or one percentage
 * multiplied by another.
 */
function calcType(
  expression: CalcExpression,
  tokens: Readonly<Record<string, TokenValue>>,
): '' | '%' | undefined {
  if (typeof expression === 'number') return '';
  if (!Array.isArray(expression)) return leafType(expression as CalcLeaf, tokens);
  const [op, a, b] = expression as readonly [string, CalcExpression, CalcExpression];
  const left = calcType(a, tokens);
  const right = calcType(b, tokens);
  if (left === undefined || right === undefined) return undefined;
  if (op === '*') return left && right ? undefined : left || right;
  if (op === '/') return right ? undefined : left;
  return left === right ? left : undefined;
}

/** What one token in a calc() is, as `calcType` reads it: its fallback's type when it is unset. */
function leafType(
  leaf: CalcLeaf,
  tokens: Readonly<Record<string, TokenValue>>,
): '' | '%' | undefined {
  if ('percentage' in leaf) return '%';
  if ('relative' in leaf) return '';
  const token = tokens[leaf.reference];
  if (!token) return leaf.fallback === undefined ? undefined : calcType(leaf.fallback, tokens);
  return typeof token.length === 'string' && token.length.endsWith('%') ? '%' : '';
}

/** An `hsl()` token's channels, read from the tokens in scope, as the colour they make. */
function resolveHsl(
  hsl: NonNullable<TokenValue['hsl']>,
  tokens: Readonly<Record<string, TokenValue>>,
): string | undefined {
  const h = hslChannel(hsl.h, tokens, 'hue');
  const s = hslChannel(hsl.s, tokens, hsl.legacy ? 'legacy' : 'percentage');
  const l = hslChannel(hsl.l, tokens, hsl.legacy ? 'legacy' : 'percentage');
  const alpha = hsl.alpha === undefined ? 1 : hslChannel(hsl.alpha, tokens, 'alpha');
  if (h === undefined || s === undefined || l === undefined || alpha === undefined) {
    return undefined;
  }
  return hslToRgb(h, s, l, alpha);
}

/**
 * A channel's number, or undefined when its token is the wrong kind for the slot, as the token's
 * text substituted into the hsl() would read: a hue is a number or an angle, read in degrees, as
 * `0.5turn` is 180 and not 0.5, and never a percentage; a saturation or a lightness is a
 * percentage, or a bare number of percent, `--s: 100`, though not in the legacy comma syntax; an
 * alpha is a number or a percentage. The fallback is only for a token that is not set, as a set
 * one is substituted, whatever it holds.
 */
function hslChannel(
  channel: HslChannel,
  tokens: Readonly<Record<string, TokenValue>>,
  slot: 'hue' | 'percentage' | 'legacy' | 'alpha',
): number | undefined {
  if (typeof channel === 'number') return channel;
  const token = tokens[channel.reference];
  if (!token) return channel.fallback;
  const percentage = typeof token.length === 'string' && token.length.endsWith('%');
  if (slot === 'hue') return percentage ? undefined : (token.angle ?? token.number);
  if (token.angle !== undefined || token.number === undefined) return undefined;
  if (percentage || slot === 'alpha') return token.number;
  return slot === 'legacy' ? undefined : token.number / 100;
}

/**
 * `hsl(h, s, l)` converted to sRGB, printed the same way `fromChannels` prints an rgba() built
 * from tokens: a use site never has to know which of the two ever built a colour.
 *
 * `h` is degrees; `s` and `l` are fractions, which is what a percentage token already reads as
 * (see `formOf`), so nothing here rescales them.
 */
function hslToRgb(h: number, saturation: number, l: number, opacity: number): string {
  // Out of range as CSS Color 4 takes it: a saturation below 0 is 0, an alpha is clamped, and
  // anything else is converted as it is, each channel it makes then clamped into sRGB.
  const s = Math.max(0, saturation);
  const alpha = Math.min(1, Math.max(0, opacity));
  const hue = ((h % 360) + 360) % 360;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - chroma / 2;
  const [r1, g1, b1] =
    hue < 60
      ? [chroma, x, 0]
      : hue < 120
        ? [x, chroma, 0]
        : hue < 180
          ? [0, chroma, x]
          : hue < 240
            ? [0, x, chroma]
            : hue < 300
              ? [x, 0, chroma]
              : [chroma, 0, x];
  const [r, g, b] = [r1, g1, b1].map((c) => Math.round(Math.min(1, Math.max(0, c + m)) * 255));
  return alpha >= 1
    ? `rgb(${r}, ${g}, ${b})`
    : `rgba(${r}, ${g}, ${b}, ${Math.round(alpha * 1000) / 1000})`;
}

/**
 * A token with its `var()` substituted, through as many aliases and fallbacks as it takes.
 *
 * `path` is the aliases being followed on the way here. A number is a cycle, and the index in
 * `path` where it starts: every property from there on is in it and invalid at computed-value
 * time, so none of them takes its fallback, while one before it names an invalid property and
 * does. Anything else is final wherever the chain started, so it is written back to `tokens`, and
 * no alias is followed twice.
 */
function follow(
  name: string,
  tokens: Record<string, TokenValue>,
  path: string[],
): TokenValue | undefined | number {
  const value = tokens[name];
  if (!value?.alias) return value;
  const start = path.indexOf(name);
  if (start >= 0) return start;
  const depth = path.push(name) - 1;
  const result = substituted(value, tokens, path, depth);
  path.pop();
  if (typeof result !== 'number') settle(tokens, name, result);
  return result;
}

/** An alias's target, or its fallback, which may be another `var()`, when the target is unset. */
function substituted(
  value: TokenValue,
  tokens: Record<string, TokenValue>,
  path: string[],
  depth: number,
): TokenValue | undefined | number {
  const target = follow(value.alias!, tokens, path);
  if (typeof target === 'object' || (typeof target === 'number' && target <= depth)) return target;
  const { fallback } = value;
  return fallback?.alias ? substituted(fallback, tokens, path, depth) : fallback;
}

/** What a `var()` resolves to: a gradient's stops, or one value with its arithmetic applied. */
function referenced(
  declaration: DeferredDeclaration,
  tokens: Readonly<Record<string, TokenValue>>,
): unknown {
  if (declaration.gradient) return paintLayers(declaration.gradient, tokens);
  if (declaration.band) return settledBand(declaration.band, tokens);
  // The first token set is substituted, whatever it holds: one of the wrong kind leaves the
  // property unset rather than trying the next, or the fallback.
  const names = [declaration.reference!, ...(declaration.alternatives ?? [])];
  const token = firstSet(names, tokens);
  let value = token ? formFor(token, declaration) : fallbackOf(declaration, tokens);
  // `calc(var(--n) * 1px)`: the arithmetic gives a unitless token its unit, which is the usual
  // way to turn a count into a length. So it reads the bare number, and a length is no such thing.
  // A line height too: `calc(var(--n) * 1px)` is a length of the token's number, not a multiple.
  const lengthOf = declaration.kind === 'length' || declaration.kind === 'lineHeight';
  if (token && declaration.adjust?.number && lengthOf) {
    value = token.number;
  }
  if (declaration.kind === 'display') return displayOf(value);
  const base = CHANNEL_KINDS.has(declaration.kind!)
    ? fromChannels(value, declaration.alpha, tokens, declaration.space)
    : value;
  return usedAs(declaration, token, base);
}

/** A token's value as the declaration uses it: moved by its arithmetic, or unset where invalid. */
function usedAs(declaration: DeferredDeclaration, token: TokenValue | undefined, value: unknown) {
  if (declaration.adjust) return adjusted(value, declaration.adjust);
  // A fallback that is a math function is a `fallbackToken`, or is marked as one where it is a
  // unit the node decides, `calc(1em - 2em)`, which compiles to what `-1em` written out does.
  const math = token ? token.fromMath : declaration.fallbackToken || declaration.fallbackMath;
  return !math && invalidNegative(value, declaration.props) ? undefined : value;
}

/**
 * Whether a token or a fallback used whole, and written out, is a negative on props with nothing
 * below zero: invalid where it is used, so the declaration is unset, where a math function is
 * clamped.
 */
function invalidNegative(value: unknown, props: readonly string[]): boolean {
  // `opacity` takes any number and clamps it, so a negative is no less valid there.
  return (
    isNegative(value) && props.every((prop) => prop !== 'opacity' && NEVER_NEGATIVE.test(prop))
  );
}

/** Below zero: a number, a percentage, a length still to be worked out, or any of several. */
function isNegative(value: unknown): boolean {
  if (typeof value === 'number') return value < 0;
  if (value instanceof EachSide) return value.lengths.some(isNegative);
  const pending = (value as { __defer?: DeferredEm } | null)?.__defer;
  return pending ? pending.factor < 0 : isPercentage(value) && parseFloat(value) < 0;
}

const isPercentage = (value: unknown): value is string =>
  typeof value === 'string' && value.endsWith('%');

/**
 * What a display keyword is laid out as: flex, none, contents, or one of the block containers,
 * which the engine lays out as a flex column and commits as flex (`flow.ts`). An inline box is
 * flex, as the compiler reads one written out, an inline-flex box sits in a line, and `flow` is
 * a block.
 * Anything else, a grid or a table, is no display native has, so the property is unset.
 */
const DISPLAYS: ReadonlyMap<string, string> = new Map([
  ...['flex', 'inline'].map((word) => [word, 'flex'] as const),
  ...['block', 'flow-root', 'inline-block', 'inline-flex', 'none', 'contents'].map(
    (word) => [word, word] as const,
  ),
  ['grid', 'grid'],
  ['inline-grid', 'inline-grid'],
  ['flow', 'block'],
]);

/**
 * The two-keyword form, an outer display and an inner one in either order, as Chrome computes
 * it: `inline flex` is `inline-flex`, `block flow` is `block`, `inline flow-root` is
 * `inline-block`.
 */
const OUTER = new Set(['block', 'inline']);
const INNER = new Set(['flow', 'flow-root', 'flex', 'grid']);
const PAIRS: Readonly<Record<string, string>> = {
  'block flow': 'block',
  'block flow-root': 'flow-root',
  'inline flow-root': 'inline-block',
  'block grid': 'grid',
  'inline grid': 'inline-grid',
  'inline flex': 'inline-flex',
};

function displayOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const words = value.toLowerCase().split(CSS_SPACE);
  if (words.length === 1) return DISPLAYS.get(words[0]!);
  if (words.length !== 2) return undefined;
  const [outer, inner] = (OUTER.has(words[0]!) ? words : [words[1], words[0]]) as [string, string];
  if (!OUTER.has(outer) || !INNER.has(inner)) return undefined;
  return PAIRS[`${outer} ${inner}`] ?? 'flex';
}

/**
 * A set token's value in the form wanted. A token of `currentColor` is the colour in scope where
 * it is used, not where it is set, so it is the marker the node fills in.
 */
function tokenForm(token: TokenValue, kind: TokenKind): unknown {
  const value = formOf(token, kind);
  return value === undefined && kind === 'color' && isCurrentColour(token) ? CURRENT_COLOUR : value;
}

/** A corner's place among four as CSS writes them, before a side's: `borderTopLeftRadius`. */
const PLACES: readonly (readonly [RegExp, number])[] = [
  [/TopLeft|TopStart|StartStart/, 0],
  [/TopRight|TopEnd|StartEnd/, 1],
  [/BottomRight|BottomEnd|EndEnd/, 2],
  [/BottomLeft|BottomStart|EndStart/, 3],
  [/Top/, 0],
  [/Right|End/, 1],
  [/Bottom/, 2],
  [/Left|Start/, 3],
];

/** Where a side or a corner comes in a shorthand of four, whatever order its props are kept in. */
const placeOf = (prop: string): number => PLACES.find(([named]) => named.test(prop))?.[1] ?? 0;

/** A token of several lengths with each filled in, still one for each side to take its own. */
function filledSides(sides: EachSide, fill: (part: unknown) => unknown): unknown {
  const lengths = fill(sides.lengths);
  return lengths === UNSETTLED ? UNSETTLED : new EachSide(lengths as (number | string)[]);
}

/** The lengths of a token that holds several, for the props of a shorthand to take one each. */
class EachSide {
  readonly lengths: readonly (number | string)[];
  constructor(lengths: readonly (number | string)[]) {
    this.lengths = lengths;
  }

  /**
   * The length for one of a shorthand's four props, as CSS gives them: two are a pair repeated,
   * and of three the left takes the right's. Nothing for a property that is not such a
   * shorthand: a token of several lengths is no value for it, and it is unset.
   */
  at(props: readonly string[], prop: string): number | string | undefined {
    if (props.length !== 4) return undefined;
    const index = placeOf(prop);
    return this.lengths[index] ?? this.lengths[index - 2] ?? this.lengths[0];
  }
}

/**
 * A set token's value in the form a declaration wants, or its several lengths where it wants a
 * length and the token has no one: for a shorthand that takes one a side, see `writeSettled`.
 * Not with arithmetic on it, which is of one length.
 */
function formFor(token: TokenValue, declaration: DeferredDeclaration): unknown {
  const value = tokenForm(token, declaration.kind!);
  if (value !== undefined || !token.lengths || declaration.kind !== 'length') return value;
  return declaration.adjust ? undefined : new EachSide(token.lengths);
}

/** Arithmetic that came out below what `prop` takes, which is 0, or a percentage of 0. */
const clamped = (prop: string, value: unknown): unknown => {
  if (!NEVER_NEGATIVE.test(prop)) return value;
  if (typeof value === 'number') return Math.max(value, 0);
  return isPercentage(value) && value.startsWith('-') ? '0%' : value;
};

/** The keywords `-webkit-font-smoothing` takes. */
const FONT_SMOOTHING: ReadonlySet<string> = new Set([
  'auto',
  'none',
  'antialiased',
  'subpixel-antialiased',
]);

/**
 * A token's word where `prop` takes it, in any case, and nothing where it does not: invalid where
 * it is used, which unsets the property, so an inherited one is the parent's. A fallback of
 * `initial`, `var(--missing, initial)`, is the initial value, `auto`.
 */
function taken(prop: string, value: unknown): unknown {
  if (prop !== 'fontSmoothing' || value === undefined) return value;
  const word = typeof value === 'string' ? value.toLowerCase() : undefined;
  if (word === 'initial') return 'auto';
  return word !== undefined && FONT_SMOOTHING.has(word) ? word : undefined;
}

/** What a deferred declaration settled to, written to one of its props. */
function writeSettled(
  own: Record<string, unknown>,
  prop: string,
  declaration: DeferredDeclaration,
  settled: unknown,
  layers: BackgroundLayers | undefined,
): void {
  // `font: var()`: each longhand its own part of the token's font form, and none where it is unset.
  if (declaration.kind === 'font') {
    return write(own, prop, (settled as Record<string, unknown> | undefined)?.[prop], false);
  }
  const one = settled instanceof EachSide ? settled.at(declaration.props, prop) : settled;
  const value = taken(prop, clamped(prop, one)) ?? declaration.unset;
  if (declaration.layers) writeLayer(own, prop, value, layers, declaration.over);
  else write(own, prop, value, declaration.line !== undefined);
}

/**
 * One prop of a `background: var()`, whose token may hold the images as well as the colour. A
 * token that is a colour is a layer with no image, which clears an image another rule declared,
 * and one that fits no part of a background makes the shorthand invalid, which unsets the image
 * with the colour.
 * Layers written over the token are drawn above what it holds, whose images take the initial
 * place, as a native list shorter than the images starts again from its first, and a written layer
 * that paints nothing leaves no place ahead of them. Each prop is ranked in the cascade by itself,
 * so an image a later rule declares, or an important one, is not written over.
 */
function writeLayer(
  own: Record<string, unknown>,
  prop: string,
  value: unknown,
  layers: BackgroundLayers | undefined,
  over: DeferredDeclaration['over'],
): void {
  if (prop === 'backgroundColor') return write(own, prop, layers?.color ?? value, false);
  const images = layers?.images ?? (value === undefined ? undefined : []);
  const list = images && layerList(prop, images, over, layers?.placing);
  if (list) own[prop] = list;
  else delete own[prop];
}

/**
 * One prop's list for a token's images: what is written over them, then what each takes. With no
 * image of the token's, what is written, as the shorthand written out commits it, or where the
 * token's layer places an image another rule declares, and with neither, nothing: the prop is
 * unset, as a weaker rule's image is cleared.
 */
function layerList(
  prop: string,
  images: readonly object[],
  over: DeferredDeclaration['over'],
  placing: BackgroundLayers['placing'],
): readonly unknown[] | undefined {
  if (!images.length) {
    return (
      over?.[prop] ?? (prop === BACKGROUND_IMAGE ? undefined : placing?.map((each) => each[prop]))
    );
  }
  const held = prop === BACKGROUND_IMAGE ? images : images.map(() => BACKGROUND_PLACING[prop]);
  const written = over?.[BACKGROUND_IMAGE]?.length ? over[prop] : undefined;
  return [...(written ?? []), ...held];
}

const BACKGROUND_IMAGE = 'experimental_backgroundImage';

/**
 * The layers a `background: var()` or a `background-image: var()` reads from its token: see
 * `backgroundLayers`. Only these, which the compiler marks: `background-color: var()` is a colour
 * or nothing. A stylesheet's token holds them read at build (`background`); one set on an element
 * as text is read here. The token is the one the declaration settles on, the first that is set.
 */
function layersOf(
  declaration: DeferredDeclaration,
  tokens: Readonly<Record<string, TokenValue>>,
): BackgroundLayers | undefined {
  if (!declaration.layers) return undefined;
  const names = [declaration.reference!, ...(declaration.alternatives ?? [])];
  const fallback = declaration.fallbackLayer;
  const token = firstSet(names, tokens) ?? (fallback && substitutedIn(fallback, tokens));
  if (!token) return undefined;
  const layers = tokenLayers(token);
  // `background-image: var()` takes images alone: a colour makes it invalid, and no image is drawn.
  return declaration.layers === 'images' && layers?.color !== undefined ? { images: [] } : layers;
}

/** The layers of a background a token holds, read at build or, for one set as text, here. */
function tokenLayers(token: TokenValue): BackgroundLayers | undefined {
  if (token.background) return token.background;
  const text = token.keyword;
  if (text && /gradient\(/i.test(text)) return backgroundLayers(text);
  return imagelessTokenLayer(token);
}

/**
 * A token's layers with a `currentColor` under them as the colour in scope where the token is
 * used, as CSS substitutes a token before it reads it: the node's own colour, or the one it
 * inherits. The colour is settled before any other declaration of the node (`settlingOrder`).
 */
function withCurrentColour(
  layers: BackgroundLayers | undefined,
  own: Record<string, unknown>,
  parentInherited: Record<string, unknown>,
): BackgroundLayers | undefined {
  if (layers?.color?.toLowerCase() !== 'currentcolor') return layers;
  return { ...layers, color: (own['color'] ?? parentInherited['color'] ?? 'black') as string };
}

/**
 * A token set on an element as a layer with no image: a length, two lengths, or such words. The
 * lengths are a position, where an image another rule declares is drawn.
 */
function imagelessTokenLayer(token: TokenValue): BackgroundLayers | undefined {
  const lengths = token.length === undefined ? token.lengths : [token.length];
  if (lengths?.length === 1 || lengths?.length === 2) {
    const text = lengths.map((one) => (typeof one === 'number' ? `${one}px` : one)).join(' ');
    return imagelessLayer(text) ?? { images: [] };
  }
  return token.keyword === undefined ? undefined : imagelessLayer(token.keyword);
}

const BOUND_NUMBERS = new Set([
  'opacity',
  'flex',
  'flexGrow',
  'flexShrink',
  'zIndex',
  'aspectRatio',
  'elevation',
]);
const BOUND_LENGTH =
  /^(?:(?:min|max)?(?:width|height)|top|right|bottom|left|start|end|gap|fontSize|letterSpacing)$|(?:margin|padding|inset|Width|Radius|Gap|Basis)/i;

/** The properties whose token is read in a form of its own. */
const BOUND_KINDS: Readonly<Record<string, TokenKind>> = {
  display: 'display',
  transform: 'transform',
  boxShadow: 'shadow',
  filter: 'filter',
};

/** What a token is read as for a bound declaration of `prop`, as the compiler says for a rule. */
function boundKind(prop: string): TokenKind {
  // `fill` and `stroke` are a shape's paint, which is a colour.
  if (/color$/i.test(prop) || prop === 'fill' || prop === 'stroke') return 'color';
  if (prop === 'fontWeight') return 'weight';
  if (prop === 'fontFamily') return 'family';
  if (prop === 'lineHeight') return 'lineHeight';
  if (prop in BOUND_KINDS) return BOUND_KINDS[prop]!;
  if (BOUND_NUMBERS.has(prop)) return 'number';
  return BOUND_LENGTH.test(prop) ? 'length' : 'keyword';
}

/**
 * A bound declaration whose value is one `var()`, `var(--brand, red)`, as the deferred declaration
 * the compiler writes for the same value in a rule. `token` is the value as a token, which is an
 * alias when it is a `var()`; null for any other.
 *
 * A colour made of tokens, `color-mix(in srgb, var(--brand), white 20%)`, is worked out from the
 * tokens where it is used, as a fallback of the same shape is.
 *
 * ponytail: any other value has to be the whole `var()`, but for a length that is a sum of tokens
 * (see `bound-calc.ts`). One inside another longer value is what the compiler parses at build
 * time and nothing here does; write it in a custom property, `[style.--gap]`, and read that in
 * the stylesheet.
 */
export function boundDeclaration(
  prop: string,
  token: TokenValue | undefined,
  on?: string,
): DeferredDeclaration | null {
  const kind = boundKind(prop);
  if (!token?.alias) return derivedColour(prop, token, kind, on);
  const [reference, ...alternatives] = aliasesOf(token);
  for (; token?.alias; token = token.fallback);
  // `tokenForm`, so a fallback of `currentColor` is the colour of the element, as in a rule.
  const fallback = token && !isDerived(token) ? tokenForm(token, kind) : undefined;
  return {
    props: [prop],
    ...(on === undefined ? {} : { on }),
    kind,
    reference: reference!,
    ...(alternatives.length ? { alternatives } : {}),
    ...(fallback !== undefined ? { fallback } : {}),
    ...(token && isDerived(token) ? { fallbackToken: token } : {}),
  };
}

const measuredCompute = (
  { unit, factor }: { unit: RelativeUnit; factor: number },
  offset: number,
): DeferredDeclaration['compute'] => ({
  unit,
  factor: rounded(factor),
  ...(offset ? { offset: rounded(offset) } : {}),
});

/** A CSS number: `1.5`, `+1.5`, `.5`, `1e0`, `-2`. */
const CSS_NUMBER = String.raw`[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?`;

/** A length in `em` or a viewport unit, the whole value: `2em`, `-0.5em`, `50vw`. */
const RELATIVE_LENGTH = new RegExp(String.raw`^\s*(${CSS_NUMBER})(em|vw|vh|vmin|vmax)\s*$`, 'i');

/** A number with no unit, as a `line-height` is written: a multiple of the font size. */
const UNITLESS = new RegExp(String.raw`^\s*(${CSS_NUMBER})\s*$`, 'i');

/** A negative written out, of a number or a length: `-1.5`, `-1em`, `-2px`, `-10%`. */
const NEGATIVE = new RegExp(String.raw`^\s*-(?:\d|\.\d)`);

/**
 * Whether `text` is a negative written out where `prop` takes nothing below zero, which a browser
 * drops, where a math function is clamped. `opacity` takes one, and clamps it. `-0px` is 0.
 */
const isNegativeWritten = (prop: string, text: string): boolean =>
  prop !== 'opacity' && NEVER_NEGATIVE.test(prop) && NEGATIVE.test(text) && parseFloat(text) < 0;

/**
 * Why a browser drops `text` set on an element as `prop`, or undefined where it takes it: a
 * negative written out where the prop has nothing below zero, or a math function of no type the
 * prop takes.
 */
export function boundRefusal(prop: string, text: string): string | undefined {
  if (CSS_WIDE_TEXT.test(text) && !KEPT_WORD.has(prop) && !inheritsInline(prop, text)) {
    // `pointer-events: inherit`, which the engine settles itself (`nativePointerEvents`).
    if (prop === 'pointerEvents' && /inherit/i.test(text)) return undefined;
    return 'it is a CSS-wide keyword, which this cascade does not implement for it';
  }
  if (isNegativeWritten(prop, text)) return 'it is negative';
  if (prop === 'fontSmoothing' && !SMOOTHING_SET.test(text)) return 'it is none of its keywords';
  if (isRefusedMath(prop, text)) return 'its math comes to no type it takes';
  if (isRefusedRatio(prop, text)) return 'it is no ratio';
  return undefined;
}

/**
 * Where a CSS-wide keyword set on an element is left as it is: font smoothing, which reads its
 * own, and a font family, which the `font` shorthand hands on unquoted, so a family named
 * `"inherit"` cannot be told from the keyword. ponytail: `font-family: inherit` set on an element
 * is not the parent's family yet; mark the shorthand's family as quoted to tell the two apart.
 */
const KEPT_WORD: ReadonlySet<string> = new Set(['fontSmoothing', 'fontFamily']);

/** A CSS-wide keyword, the whole of a value set on an element. */
const CSS_WIDE_TEXT = /^[ \t\n\r\f]*(?:inherit|initial|unset|revert|revert-layer)[ \t\n\r\f]*$/i;

/**
 * The props `inherit` is the parent's value of, set on an element as in a stylesheet: the ones
 * the compiler's `INHERITS` takes it for, by the prop native reads.
 */
const INHERITS_INLINE: ReadonlySet<string> = new Set([
  'color',
  'backgroundColor',
  'opacity',
  ...['width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight'],
  ...['fontSize', 'fontStyle', 'fontWeight', 'lineHeight'],
  ...['letterSpacing', 'textAlign', 'textTransform'],
  ...['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].map((c) => `border${c}Radius`),
  ...['', 'Top', 'Right', 'Bottom', 'Left'].flatMap((side) =>
    ['Width', 'Color', 'Style'].map((part) => `border${side}${part}`),
  ),
]);

/**
 * Whether a CSS-wide keyword set on an element as `prop` is the parent's value: `inherit` for a
 * prop `INHERITS_INLINE` holds, and `unset` too for one CSS hands down by itself.
 */
export function inheritsInline(prop: string, text: string): boolean {
  // CSS's own whitespace, not `trim()`'s, which takes U+00A0 too.
  const word = text.replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g, '').toLowerCase();
  if (prop === 'fontSmoothing') return word === 'inherit' || word === 'unset';
  if (!INHERITS_INLINE.has(prop)) return false;
  return word === 'inherit' || (word === 'unset' && prop === 'color');
}

/** What `-webkit-font-smoothing` is set to on an element: a keyword, a CSS-wide one, or a token. */
const SMOOTHING_SET =
  /^[ \t\n\r\f]*(?:auto|none|antialiased|subpixel-antialiased|inherit|initial|unset)[ \t\n\r\f]*$|var\(/i;

/** A number CSS takes as a side of a ratio, the whole text: `16`, `1.5`, `1e2`. */
const RATIO_SIDE = new RegExp(String.raw`^\s*\+?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?\s*$`, 'i');

/**
 * Whether `text` is an `aspect-ratio` of sides CSS reads no ratio from: more than two, or a side
 * that is neither a number nor math of one. `0x10` and `Infinity` are numbers to JavaScript alone.
 * Not one with a token, settled later, or with `auto`, which CSS takes beside a ratio.
 */
function isRefusedRatio(prop: string, text: string): boolean {
  if (prop !== 'aspectRatio' || /var\(|auto/i.test(text)) return false;
  const sides = splitOutside(text, '/');
  if (sides.length === 1) return false;
  return (
    sides.length > 2 ||
    sides.some((side) => !RATIO_SIDE.test(side) && mathNumber(side.trim()) === undefined)
  );
}

type RelativeUnit = NonNullable<DeferredDeclaration['compute']>['unit'];

/**
 * A bound declaration of a length in `em` or a viewport unit, `[style.width]="'2em'"`, as the
 * deferred declaration the compiler writes for the same value in a rule: measured where it is
 * used, against the font size in scope. A viewport unit is measured against the viewport, and
 * again when it changes. A `line-height` with no unit is the number a rule hands down. Null for
 * any other value, and for a property that takes no length.
 */
export function boundRelativeLength(
  prop: string,
  text: string,
  on?: string,
): DeferredDeclaration | null {
  const kind = boundKind(prop);
  if (kind !== 'length' && kind !== 'lineHeight') return null;
  const math = mathValue(text);
  if (math) {
    const compute = mathCompute(prop, kind, math);
    return compute ? { props: [prop], ...(on === undefined ? {} : { on }), compute } : null;
  }
  const relative = RELATIVE_LENGTH.exec(text);
  if (relative) {
    const unit = relative[2]!.toLowerCase() as RelativeUnit;
    return {
      props: [prop],
      ...(on === undefined ? {} : { on }),
      compute: { unit, factor: Number(relative[1]) },
    };
  }
  // A line height with no unit is a number each text under it multiplies its own font size by,
  // not the points it comes to here: the compiler writes the same for it in a rule.
  const unitless = kind === 'lineHeight' ? UNITLESS.exec(text) : null;
  if (!unitless) return null;
  return {
    props: [prop],
    ...(on === undefined ? {} : { on }),
    compute: { unit: 'em', factor: Number(unitless[1]), multiple: true },
  };
}

/**
 * What a math function comes to where it takes the node to measure, as a rule compiles it: a
 * relative unit with its points added, a share of the font size where a percentage is one, or a
 * `line-height` with no unit.
 */
function mathCompute(
  prop: string,
  kind: TokenKind,
  math: MathValue,
): DeferredDeclaration['compute'] | undefined {
  if (math.type === 'number') {
    if (kind !== 'lineHeight') return undefined;
    return { unit: 'em', factor: rounded(math.value), multiple: true };
  }
  const ofFont = prop === 'fontSize' || kind === 'lineHeight';
  const measured =
    math.relative ??
    (ofFont && math.percent ? { unit: 'em' as const, factor: math.percent / 100 } : null);
  return measured ? measuredCompute(measured, math.value) : undefined;
}

/**
 * A math function in a bound declaration, as the value of a style when the node is not needed to
 * work it out: a number where `prop` takes one, a length in points, a percentage, or a percentage
 * and a length, which the engine finishes against its box. Undefined for a value `prop` does not
 * take, and for any other text.
 */
export function boundMath(prop: string, text: string): number | string | undefined {
  const math = mathValue(text);
  if (!math) return undefined;
  const kind = boundKind(prop);
  const takesNumber = kind === 'number' || kind === 'weight';
  if (takesNumber || math.type === 'number') return numberFrom(prop, kind, math);
  if (math.relative || math.type === 'angle') return undefined;
  if (kind !== 'length' && kind !== 'lineHeight' && kind !== 'keyword') return undefined;
  return lengthFrom(prop, math);
}

/** A number as `prop` takes it: no less than 0 where it has nothing below that. */
const inRange = (prop: string, value: number): number =>
  NEVER_NEGATIVE.test(prop) ? Math.max(value, 0) : value;

/** Points, a percentage, or the two, which the engine finishes and clamps against its box. */
function lengthFrom(prop: string, math: MathValue): number | string {
  const points = rounded(math.value);
  if (!math.percent) return inRange(prop, points);
  const share = rounded(math.percent);
  if (points) return `calc(${share}% + ${points}px)`;
  return `${inRange(prop, share)}%`;
}

/** Told first, as this is asked of every text in a style, a transform moved by a finger included. */
const HOLDS_MATH = /(?:calc|min|max|clamp)\(/i;

/** The kinds of prop a math function of another type is no value of, whatever the prop. */
const TYPED_KINDS: ReadonlySet<TokenKind> = new Set([
  'length',
  'lineHeight',
  'number',
  'weight',
  'color',
]);

/**
 * Whether a math function in a bound declaration is one CSS refuses: it has no type, or one `prop`
 * does not take. Not one that cannot be worked out here, `min(50%, 100px)`, or holds a `var()`.
 */
function isRefusedMath(prop: string, text: string): boolean {
  if (!HOLDS_MATH.test(text) || /var\(/i.test(text)) return false;
  if (prop === 'transform') return transformMathRefused(text);
  if (!MATH_FUNCTION.test(text)) return false;
  if (mathRefused(text)) return true;
  if (!mathValue(text) || !TYPED_KINDS.has(boundKind(prop))) return false;
  return boundMath(prop, text) === undefined && boundRelativeLength(prop, text) === null;
}

/** A math function where `prop` takes a number, which `opacity` may write as a percentage. */
function numberFrom(prop: string, kind: TokenKind, math: MathValue): number | string | undefined {
  const share = prop === 'opacity' && math.type === 'percentage';
  if (math.type !== 'number' && !share) return undefined;
  const value = inRange(prop, rounded(share ? math.percent / 100 : math.value));
  if (kind === 'weight') return String(value);
  if (kind !== 'number') return undefined;
  return prop === 'zIndex'
    ? Math.min(Math.max(Math.round(value), Z_INDEX_MIN), Z_INDEX_MAX)
    : value;
}

/** The range of a z-index, a 32-bit integer in Chrome and in React Native. */
const Z_INDEX_MIN = -(2 ** 31);
const Z_INDEX_MAX = 2 ** 31 - 1;

/** A bound colour made of tokens, worked out where it is used; null for any other value. */
function derivedColour(
  prop: string,
  token: TokenValue | undefined,
  kind: TokenKind,
  on: string | undefined,
): DeferredDeclaration | null {
  if (!token || kind !== 'color' || !isDerived(token)) return null;
  return { props: [prop], ...(on === undefined ? {} : { on }), kind, fallbackToken: token };
}

/** The names a `var()` tries in turn: its own, then each `var()` nested as its fallback. */
function aliasesOf(token: TokenValue | undefined): string[] {
  const names: string[] = [];
  for (; token?.alias; token = token.fallback) names.push(token.alias);
  return names;
}

/** The fallback written, or one made of other tokens, worked out from the tokens where it is used. */
function fallbackOf(
  declaration: DeferredDeclaration,
  tokens: Readonly<Record<string, TokenValue>>,
): unknown {
  const token = declaration.fallbackToken;
  return declaration.fallback ?? (token && formOf(derived(token, tokens), declaration.kind!));
}

/**
 * One longhand of a deferred declaration written to the node's own style. Unset when the value is
 * nothing, as CSS has a declaration invalid once its tokens are known: it still wins the cascade,
 * so what a weaker rule set goes, and the property inherits or starts over. A line's value is one
 * per longhand, and leaves the ones it was written with alone.
 */
function write(own: Record<string, unknown>, prop: string, value: unknown, perProp: boolean): void {
  if (value === undefined) delete own[prop];
  else if (!perProp) own[prop] = value;
  else if (prop in (value as Record<string, unknown>)) {
    own[prop] = (value as Record<string, unknown>)[prop];
  }
}

/** The styles a line's token can be, as the compiler reads a written one. */
const LINE_STYLES: ReadonlySet<string> = new Set([
  'solid',
  'dashed',
  'dotted',
  'double',
  'groove',
  'ridge',
  'inset',
  'none',
  'hidden',
]);
const LINE_WIDTHS: Readonly<Record<string, number>> = { thin: 1, medium: 3, thick: 5 };

/** What a line's token substitutes to: a token, or nothing at all, `var(--x,)` or `--x: ;`. */
const NOTHING = Symbol('nothing');

/**
 * A line's longhands, each token given the one role its form says and the written parts did not
 * take. Undefined when a token is unset with nothing to fall back to, fits no role left, or would
 * take a role twice: CSS makes the whole shorthand invalid then.
 */
function lineValues(
  line: LineTemplate,
  tokens: Readonly<Record<string, TokenValue>>,
): Record<string, unknown> | undefined {
  const open = new Set(line.roles);
  const values: Record<string, unknown> = {};
  for (const reference of line.references) {
    const token = lineToken(reference, tokens);
    if (token === undefined) return undefined;
    if (token === NOTHING) continue;
    const found = reference.adjust
      ? computedWidth(token, open, reference.adjust)
      : lineRole(token, open);
    if (!found) return undefined;
    open.delete(found.role);
    fillRole(line, values, found.role, found.value);
  }
  // A part no token filled takes its initial value, as one left out of a written line does.
  for (const role of open) fillRole(line, values, role, LINE_INITIAL[role]);
  return values;
}

/** A token of `currentColor`, in any case. */
const isCurrentColour = (token: TokenValue | undefined): boolean =>
  token?.keyword?.toLowerCase() === 'currentcolor';

/** The marker the compiler writes for `currentColor`, which the node fills in. */
const CURRENT_COLOUR = { __colour: { color: 'currentcolor' } };

/** What a line's width, style and colour are when it leaves them out. */
const LINE_INITIAL = {
  width: LINE_WIDTHS['medium'],
  style: 'none',
  color: 'currentcolor',
} as const;

function fillRole(
  line: LineTemplate,
  values: Record<string, unknown>,
  role: LineTemplate['roles'][number],
  value: unknown,
): void {
  const styles = [line.style!, ...(line.marks ?? [])];
  const props = { width: line.widths, color: line.colors, style: styles }[role];
  for (const prop of props) values[prop] = value;
}

function lineToken(
  reference: LineTemplate['references'][number],
  tokens: Readonly<Record<string, TokenValue>>,
): TokenValue | typeof NOTHING | undefined {
  const set = firstSet([reference.reference, ...(reference.alternatives ?? [])], tokens);
  if (set) return set.keyword?.trim() === '' ? NOTHING : set;
  if (reference.empty) return NOTHING;
  const { fallback } = reference;
  return fallback && isDerived(fallback) ? derived(fallback, tokens) : fallback;
}

/** The role a token's form says it has, among those still open. */
function lineRole(
  token: TokenValue,
  open: ReadonlySet<LineTemplate['roles'][number]>,
): { role: LineTemplate['roles'][number]; value: unknown } | undefined {
  const word = token.keyword;
  const width = word && word in LINE_WIDTHS ? LINE_WIDTHS[word] : token.length;
  if (open.has('width') && (typeof width === 'number' || isDeferredLength(width))) {
    return { role: 'width', value: width };
  }
  if (open.has('style') && word && LINE_STYLES.has(word)) return { role: 'style', value: word };
  const color = isCurrentColour(token) ? 'currentcolor' : formOf(token, 'color');
  return open.has('color') && color !== undefined ? { role: 'color', value: color } : undefined;
}

/** A `calc()` of a token, which is a width, and no less than zero, as CSS clamps one. */
function computedWidth(
  token: TokenValue,
  open: ReadonlySet<LineTemplate['roles'][number]>,
  adjust: NonNullable<DeferredDeclaration['adjust']>,
): { role: 'width'; value: unknown } | undefined {
  // A bare number only when the calc() gives it its unit: `calc(var(--n) * 1px)`.
  const length = adjust.number ? token.number : token.length;
  if (!open.has('width') || (typeof length !== 'number' && !isDeferredLength(length))) {
    return undefined;
  }
  const value = adjusted(length, adjust);
  return { role: 'width', value: typeof value === 'number' ? Math.max(value, 0) : value };
}

const isDeferredLength = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && '__defer' in value;

const CHANNEL_KINDS: ReadonlySet<TokenKind> = new Set(['channels', 'hslChannels']);

/** `hsl()` reads a channels token as hue, saturation and lightness; `rgb()` as sRGB. */
type ChannelSpace = 'rgb' | 'hsl';

/**
 * `13, 110, 253` as the colour it is, at the alpha the token beside it says, if one does: the
 * channels form for `rgb()`, the hslChannels form for `hsl()`.
 */
function fromChannels(
  value: unknown,
  alpha: DeferredDeclaration['alpha'],
  tokens: Readonly<Record<string, TokenValue>>,
  space?: ChannelSpace,
): string | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined;
  // An alpha naming a token nothing set, with no fallback, is no colour: CSS drops it.
  const opacity = alpha ? substitute(alpha, tokens, (token) => token.number) : 1;
  if (typeof opacity !== 'number') return undefined;
  if (space === 'hsl') return hslToRgb(value[0], value[1], value[2], opacity);
  const [r, g, b] = value as number[];
  return opacity >= 1
    ? `rgb(${r}, ${g}, ${b})`
    : `rgba(${r}, ${g}, ${b}, ${Math.round(opacity * 1000) / 1000})`;
}

/** An edge of a band: a percentage, or a token with the percentage beside it where one is. */
type BandEdge = string | { readonly reference: string; readonly fallback?: string };

/**
 * A band's clip with its edges settled, as `clipBand` is written: none where an edge is a token
 * that is no percentage of the box, or unset with nothing beside it, as CSS then has no clip.
 */
function settledBand(
  band: readonly BandEdge[],
  tokens: Readonly<Record<string, TokenValue>>,
): string | undefined {
  const [from, to] = band.map((edge) =>
    percentOf(typeof edge === 'string' ? edge : substitute(edge, tokens, (token) => token.length)),
  );
  if (from === undefined || to === undefined) return undefined;
  return `polygon(${from}% 0%, ${to}% 0%, ${to}% 100%, ${from}% 100%)`;
}

/** A length as a percentage, 0 and one below it included, or undefined for any other. */
function percentOf(length: unknown): string | undefined {
  if (length === 0) return '0';
  const share = typeof length === 'string' ? /^(-?\d*\.?\d+)%$/.exec(length) : null;
  return share ? String(Number(share[1])) : undefined;
}

/** One template, or a layered background of several: every layer painted, or, as CSS would, none. */
function paintLayers(
  gradient: GradientTemplate | readonly GradientTemplate[],
  tokens: Readonly<Record<string, TokenValue>>,
): unknown {
  if (!Array.isArray(gradient)) return paintGradient(gradient as GradientTemplate, tokens);
  const painted: unknown[] = [];
  for (const layer of gradient as readonly GradientTemplate[]) {
    const one = paintGradient(layer, tokens) as unknown[] | undefined;
    if (!one) return undefined;
    painted.push(...one);
  }
  return painted;
}

/**
 * A gradient template with its stops filled in from the cascade.
 *
 * A stop whose colour is not defined anywhere is dropped rather than painted transparent: that is
 * what makes an optional middle colour optional, and it is what a browser does with the same
 * stylesheet. Fewer than two colours is not a gradient, and paints nothing at all.
 */
function paintGradient(
  template: GradientTemplate,
  tokens: Readonly<Record<string, TokenValue>>,
): unknown {
  const colorStops = paintedStops(template, tokens);
  if (!colorStops || colorStops.length < 2) return undefined;
  const position = template.position && placed(template.position, tokens);
  if (position === null) return undefined;
  return [{ ...template, colorStops, ...(position ? { position } : {}) }];
}

/**
 * A template's stops with their tokens read, leaving out any whose colour is not set. Undefined
 * when a stop's colour or position token is set but no such thing, which makes the gradient
 * invalid, as CSS substitutes a set token rather than falling back.
 */
function paintedStops(
  template: GradientTemplate,
  tokens: Readonly<Record<string, TokenValue>>,
): { color: string; position: string | number | null }[] | undefined {
  const colorStops = [];
  for (const stop of template.colorStops) {
    const token = stop.colour ? undefined : tokens[stop.reference!];
    const color = stop.colour ? resolveColour(stop.colour, tokens) : token?.color;
    // A platform colour is no stop: a gradient is drawn from channels, which it has none of.
    if (isPlatformColour(color)) return undefined;
    // `none` is how the Tailwind flattening writes `via-none`: the stop left out, not invalid.
    if (color === undefined && token && token.keyword !== 'none') return undefined;
    if (color === undefined) continue;
    const position = stopPosition(stop, tokens);
    if (position === INVALID_POSITION) return undefined;
    // Written even when there is none: Fabric looks the key up before it looks at the value, and
    // silently skips a stop that has not got one.
    colorStops.push({ color, position: (position as string | number | undefined) ?? null });
  }
  return colorStops;
}

const INVALID_POSITION = Symbol('invalid position');

/** A stop's position: its token's when that is set, the one written otherwise. */
function stopPosition(
  stop: GradientTemplate['colorStops'][number],
  tokens: Readonly<Record<string, TokenValue>>,
): unknown {
  if (!stop.positionReference) return stop.position;
  const token = tokens[stop.positionReference];
  if (!token) return stop.position;
  return token.length ?? INVALID_POSITION;
}

/**
 * A radial gradient's centre with any token in it read, or null when a token it needs is not set
 * and has nothing written beside it: CSS would not paint the gradient then, and neither does this.
 */
function placed(
  position: NonNullable<GradientTemplate['position']>,
  tokens: Readonly<Record<string, TokenValue>>,
): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  for (const [edge, offset] of Object.entries(position)) {
    if (offset === null || typeof offset !== 'object') {
      out[edge] = offset;
      continue;
    }
    const marker = offset as { reference: string; fallback?: string | number };
    const value = substitute(marker, tokens, (token) => token.length);
    if (value === undefined || typeof value === 'object') return null;
    out[edge] = value;
  }
  return out;
}

/**
 * A colour expression with its tokens looked up and any mix in it worked out. Undefined when a
 * token it needs is not defined anywhere and has nothing to fall back to.
 *
 * `current` is the node's colour, for a `currentColor` inside a mix or a relative colour. One that
 * is the whole expression is answered as `currentcolor`, for the caller to fill in.
 */
function resolveColour(
  expression: ColourExpression,
  tokens: Readonly<Record<string, TokenValue>>,
  current?: CurrentColour,
): string | PlatformColour | undefined {
  if ('color' in expression) return expression.color;
  if ('channels' in expression) return channelsColour(expression, tokens);
  if ('hsl' in expression) return resolveHsl(expression.hsl, tokens);
  if ('reference' in expression) return tokenColour(expression, tokens);
  if ('relative' in expression) {
    const { space, from, channels, alpha } = expression.relative;
    const origin = innerColour(from, tokens, current);
    return origin === undefined ? undefined : relativeColour(space, origin, channels, alpha);
  }
  const sides = mixSides(expression.mix, tokens, current);
  return sides && mixColours(expression.mix.space, ...sides, expression.mix.hue);
}

/** The colour of the node a value is settled for, worked out only when something asks. */
type CurrentColour = () => string | PlatformColour;

/** A colour inside another: `currentColor` there, written or in a token, is the node's colour. */
function innerColour(
  expression: ColourExpression,
  tokens: Readonly<Record<string, TokenValue>>,
  current: CurrentColour | undefined,
): string | undefined {
  return withChannels(colourWithin(expression, tokens, current));
}

/**
 * A colour something works another out of, which a platform colour cannot be: it has no channels.
 * Undefined for one, so what it was in is not settled either, as for a token that is not set.
 */
const withChannels = (colour: string | PlatformColour | undefined): string | undefined =>
  isPlatformColour(colour) ? undefined : colour;

function colourWithin(
  expression: ColourExpression,
  tokens: Readonly<Record<string, TokenValue>>,
  current: CurrentColour | undefined,
): string | PlatformColour | undefined {
  if (!current) return resolveColour(expression, tokens);
  if ('reference' in expression) {
    const names = [expression.reference, ...(expression.alternatives ?? [])];
    if (isCurrentColour(firstSet(names, tokens))) return current();
  }
  const colour = resolveColour(expression, tokens, current);
  return typeof colour === 'string' && colour.toLowerCase() === 'currentcolor' ? current() : colour;
}

type Mix = Extract<ColourExpression, { mix: unknown }>['mix'];

/** A mix's two sides, a mix inside it unrounded, as CSS rounds only the colour at the end. */
function mixSides(
  mix: Mix,
  tokens: Readonly<Record<string, TokenValue>>,
  current?: CurrentColour,
): [MixSide, MixSide] | undefined {
  const colour = (side: ColourExpression) =>
    'mix' in side ? unroundedMix(side.mix, tokens, current) : innerColour(side, tokens, current);
  const first = colour(mix.a);
  const second = colour(mix.b);
  const shares = [mix.aPercentage, mix.bPercentage].map((share) => shareOf(share, tokens));
  // A share that is a token nothing sets: no mix, as CSS has no colour for one.
  if (first === undefined || second === undefined || shares.includes(null)) return undefined;
  return [
    { colour: first, percentage: shares[0] ?? undefined },
    { colour: second, percentage: shares[1] ?? undefined },
  ];
}

function unroundedMix(
  mix: Mix,
  tokens: Readonly<Record<string, TokenValue>>,
  current?: CurrentColour,
): Rgba | undefined {
  const sides = mixSides(mix, tokens, current);
  return sides && mixChannels(mix.space, ...sides, mix.hue);
}

/** A share as the percentage it comes to: undefined for none written, null for a token unset. */
function shareOf(
  share: MixShare | undefined,
  tokens: Readonly<Record<string, TokenValue>>,
): number | null | undefined {
  if (share === undefined || typeof share === 'number') return share;
  const factor = tokens[share.reference]?.number ?? share.fallback;
  return factor === undefined ? null : factor * share.scale;
}

/** A length in a structured value that is a token, with the arithmetic around it. */
interface LengthMarker {
  readonly reference: string;
  readonly adjust?: DeferredDeclaration['adjust'];
  readonly fallback?: number;
}

/**
 * Arithmetic with tokens in it, as the compiler leaves it: numbers, token references and
 * `[op, a, b]`, in points, degrees or plain numbers as the slot it fills counts. A percentage
 * written where a number is wanted is its fraction, kept apart from a bare number so that what
 * the arithmetic makes is still a percentage (see `calcType`).
 */
type CalcExpression =
  | number
  | { readonly percentage: number }
  /** A length in em or a viewport unit written in the sum, worked out where it is used. */
  | { readonly relative: { readonly unit: string; readonly factor: number } }
  | { readonly reference: string; readonly fallback?: CalcExpression }
  | readonly ['+' | '-' | '*' | '/' | 'max' | 'min', CalcExpression, CalcExpression];

/** A calc() tree's leaf that is not a bare number. */
type CalcLeaf = Exclude<CalcExpression, number | readonly unknown[]>;

interface CalcMarker {
  readonly expression: CalcExpression;
  readonly kind: 'length' | 'angle' | 'time' | 'number';
}

/** A calc marker worked out, as its slot takes it; undefined when a token in it is not set. */
function resolveCalc(
  marker: CalcMarker,
  tokens: Readonly<Record<string, TokenValue>>,
): number | string | { __defer: DeferredEm } | undefined {
  const percentage = wholePercentage(marker, tokens);
  if (percentage !== undefined) return percentage;
  if (bareNumberAsLength(marker, tokens) || notAnAngle(marker, tokens)) return undefined;
  // A percentage and a number added together, `calc(var(--n) + 10%)`, are neither, and invalid.
  if (marker.kind === 'number' && calcType(marker.expression, tokens) === undefined)
    return undefined;
  const value = calculated(marker.expression, marker.kind, tokens);
  if (value === undefined || !Number.isFinite(value.points)) return undefined;
  const rounded = Math.round(value.points * 1000) / 1000;
  if (value.relative)
    return marker.kind === 'length' ? deferredSum(value.relative, rounded) : undefined;
  return marker.kind === 'angle' ? `${rounded}deg` : rounded;
}

/**
 * A sum with a token in em or a viewport unit in it, `offset` points added: worked out where it
 * is used, as a token holding the unit alone is.
 */
function deferredSum(
  relative: NonNullable<Summed['relative']>,
  offset: number,
): { __defer: DeferredEm } | string | undefined {
  if (!Number.isFinite(relative.factor)) return undefined;
  const factor = Math.round(relative.factor * 100000) / 100000;
  // A share of the box, which the box it is used by works out: `-50%`, or `calc(50% + 10px)`.
  if (relative.unit === '%') {
    if (!offset) return `${factor}%`;
    return `calc(${factor}% ${offset < 0 ? '-' : '+'} ${Math.abs(offset)}px)`;
  }
  return { __defer: { unit: relative.unit, factor, ...(offset ? { offset } : {}) } };
}

/**
 * Whether a length is one token holding a bare number other than 0: `--tw-translate-x: 3`, from
 * `translate-x-[3]`, which a browser drops. Inside arithmetic a bare number is a factor, and fine.
 */
function bareNumberAsLength(
  marker: CalcMarker,
  tokens: Readonly<Record<string, TokenValue>>,
): boolean {
  if (marker.kind !== 'length' || typeof marker.expression !== 'object') return false;
  if (Array.isArray(marker.expression)) return false;
  const token = tokens[(marker.expression as { reference: string }).reference];
  return (
    token !== undefined &&
    token.length === undefined &&
    token.number !== undefined &&
    token.number !== 0
  );
}

/**
 * Whether an angle is one token that holds no angle: `--tw-rotate: 3` or `37%`, from
 * `rotate-[3]`, which a browser drops, taking the whole transform with it. A bare 0 is an angle;
 * `0%` is not.
 */
function notAnAngle(marker: CalcMarker, tokens: Readonly<Record<string, TokenValue>>): boolean {
  if (marker.kind !== 'angle' || typeof marker.expression !== 'object') return false;
  if (Array.isArray(marker.expression)) return false;
  const token = tokens[(marker.expression as { reference: string }).reference];
  if (token === undefined || token.angle !== undefined) return false;
  // `0%` has a number 0 as well, and is still a percentage, which no angle is.
  return token.number !== 0 || typeof token.length === 'string';
}

/**
 * A length that is one token holding a percentage, `translate-x-1/2`'s 50%, passed on as it is:
 * a share of a box nobody has laid out yet can be used, but not added to or scaled here.
 */
function wholePercentage(
  marker: CalcMarker,
  tokens: Readonly<Record<string, TokenValue>>,
): string | undefined {
  if (marker.kind !== 'length' || typeof marker.expression !== 'object') return undefined;
  if (Array.isArray(marker.expression)) return undefined;
  const leaf = marker.expression as { reference: string };
  const value = formOf(tokens[leaf.reference], 'length');
  // And one holding a percentage with a length added, which the engine finishes: `calc(100% + -2px)`.
  const whole = typeof value === 'string' && (value.endsWith('%') || value.startsWith('calc('));
  return whole ? (value as string) : undefined;
}

/**
 * A part of a sum worked out: points, and an amount of one unit only the place it is used knows,
 * `em` or a viewport unit, where a token held one. `calc(56px - 1.4em)` is 56 points and -1.4em.
 */
interface Summed {
  readonly points: number;
  readonly relative?: { readonly unit: string; readonly factor: number };
  /** Points a token holds as a length, which is no factor: `2px` times an em is no length. */
  readonly length?: true;
}

/** A sum's parts of a unit only the use site knows, added: undefined for two different units. */
function addedRelative(
  a: Summed['relative'],
  b: Summed['relative'],
  sign: number,
): Summed['relative'] | null {
  if (!b) return a;
  if (!a) return { unit: b.unit, factor: b.factor * sign };
  return a.unit === b.unit ? { unit: a.unit, factor: a.factor + b.factor * sign } : null;
}

/** A sum scaled by a number. */
const scaledSum = (sum: Summed, by: number): Summed => ({
  ...sum,
  points: sum.points * by,
  ...(sum.relative ? { relative: { ...sum.relative, factor: sum.relative.factor * by } } : {}),
});

/**
 * A calc() tree worked out from the tokens. A token in `em` or a viewport unit stays that unit,
 * added to or scaled with the rest, as a browser keeps it until the sum is used. Two such units,
 * or one multiplied by another or by a token's length, or compared in `min()` or `max()`, are not
 * worked out here.
 */
function calculated(
  expression: CalcExpression,
  kind: CalcMarker['kind'],
  tokens: Readonly<Record<string, TokenValue>>,
): Summed | undefined {
  if (typeof expression === 'number') return { points: expression };
  if (!Array.isArray(expression)) return leafValue(expression as CalcLeaf, kind, tokens);
  const [op, a, b] = expression as readonly [string, CalcExpression, CalcExpression];
  const left = calculated(a, kind, tokens);
  const right = calculated(b, kind, tokens);
  if (left === undefined || right === undefined) return undefined;
  if (op === '+' || op === '-') return added(left, right, op === '+' ? 1 : -1);
  if (op === '*') return multiplied(left, right);
  return op === '/' ? divided(left, right) : compared(op, left, right);
}

/**
 * One part divided by another: a unit of the use site only by a plain number, `calc(1em / 2)`,
 * and never by a length, `calc(1em / 2px)`. A length divided by a length is a number.
 */
function divided(left: Summed, right: Summed): Summed | undefined {
  if (right.relative || (left.relative && right.length)) return undefined;
  if (left.relative) return scaledSum(left, 1 / right.points);
  if (right.length) return { points: left.points / right.points };
  return { ...left, points: left.points / right.points };
}

/** `max()` or `min()` of two parts, which a unit only the use site knows cannot be compared in. */
function compared(op: string, left: Summed, right: Summed): Summed | undefined {
  if (left.relative || right.relative) return undefined;
  const pick = op === 'max' ? Math.max : Math.min;
  return { points: pick(left.points, right.points) };
}

/** Two parts of a sum added, or the second taken from the first: one unit of the use site at most. */
function added(left: Summed, right: Summed, sign: number): Summed | undefined {
  const relative = addedRelative(left.relative, right.relative, sign);
  if (relative === null) return undefined;
  const length = left.length || right.length ? { length: true as const } : {};
  return {
    points: left.points + right.points * sign,
    ...(relative ? { relative } : {}),
    ...length,
  };
}

/** Two parts multiplied: a unit of the use site only by a plain number. */
function multiplied(left: Summed, right: Summed): Summed | undefined {
  if (left.relative && right.relative) return undefined;
  if ((left.relative && right.length) || (right.relative && left.length)) return undefined;
  const scaled = left.relative ? scaledSum(left, right.points) : scaledSum(right, left.points);
  return left.length || right.length ? { ...scaled, length: true } : scaled;
}

/** A written percentage, or a token, as `calculated` reads it: its fallback when it is unset. */
function leafValue(
  leaf: CalcLeaf,
  kind: CalcMarker['kind'],
  tokens: Readonly<Record<string, TokenValue>>,
): Summed | undefined {
  if ('percentage' in leaf) return { points: leaf.percentage };
  if ('relative' in leaf) return { points: 0, relative: leaf.relative };
  const token = tokens[leaf.reference];
  if (token) return tokenNumber(token, kind);
  return leaf.fallback === undefined ? undefined : calculated(leaf.fallback, kind, tokens);
}

/** Where each kind of slot reads a token from, before its bare number. */
const FORM_OF_KIND: Record<
  Exclude<CalcMarker['kind'], 'number'>,
  (token: TokenValue) => unknown
> = {
  length: (token) => token.length,
  angle: (token) => token.angle,
  time: (token) => token.time,
};

/**
 * A token's number in a slot of this kind: a length, which no em multiplies, or a bare 0, which is
 * a number as well as a length and multiplies as the number.
 */
const pointsOrFactor = (own: number, token: TokenValue, kind: CalcMarker['kind']): Summed =>
  kind === 'length' && token.number === undefined ? { points: own, length: true } : { points: own };

/**
 * A token as a number in a slot of this kind: its length in points or its angle in degrees, or
 * a bare number, which multiplies (`calc(var(--n) * 1px)`). A length that is not points, a
 * percentage, is not one, and is not read as the bare number it also is.
 */
function tokenNumber(token: TokenValue | undefined, kind: CalcMarker['kind']): Summed | undefined {
  if (!token) return undefined;
  const own = kind === 'number' ? undefined : FORM_OF_KIND[kind](token);
  if (typeof own === 'number') return pointsOrFactor(own, token, kind);
  // A length in em or a viewport unit, kept as that unit: see `calculated`.
  const pending =
    kind === 'length' ? (own as { __defer?: DeferredEm } | undefined)?.__defer : undefined;
  if (pending) {
    return {
      points: pending.offset ?? 0,
      relative: { unit: pending.unit, factor: pending.factor },
    };
  }
  if (own !== undefined) return undefined;
  // An angle is a number of degrees to a hue, and neither a length nor a factor: `30deg` as a
  // translate moved a box thirty points, and as a scale made it thirty times the size, where a
  // browser drops the declaration.
  if (token.angle !== undefined) return undefined;
  return token.number === undefined ? undefined : { points: token.number };
}

/** A whole shadow, filter or transform token in a list, and the entries to use when it is unset. */
interface ShadowsMarker {
  readonly reference: string;
  readonly fallback?: readonly unknown[];
}

/** What a token set in a slot stands for: its entries, or none for one set to nothing, `--tw-blur: ;`. */
function slotEntries(token: TokenValue, kind: TokenKind): unknown {
  return formOf(token, kind) ?? (token.keyword?.trim() === '' ? [] : undefined);
}

/** The slot a list entry can be instead of an entry: one per list property that has them. */
const SLOT_KINDS = {
  __shadows: 'shadow',
  __filters: 'filter',
  __transforms: 'transform',
  __variants: 'fontVariant',
} as const satisfies Record<string, TokenKind>;

const SLOT_ENTRIES = Object.entries(SLOT_KINDS);

/** The slot a list entry is, and the form of token that fills it; undefined for an entry. */
function slotOf(part: unknown): { marker: ShadowsMarker; kind: TokenKind } | undefined {
  if (part === null || typeof part !== 'object') return undefined;
  for (const [key, kind] of SLOT_ENTRIES) {
    const marker = (part as Record<string, ShadowsMarker | undefined>)[key];
    if (marker) return { marker, kind };
  }
  return undefined;
}

function resolveLength(
  marker: LengthMarker,
  tokens: Readonly<Record<string, TokenValue>>,
): number | undefined {
  // A number when the arithmetic gives it its unit, as `referenced` reads one.
  const form = marker.adjust?.number ? 'number' : 'length';
  const value = substitute(marker, tokens, (token) => formOf(token, form));
  if (typeof value !== 'number') return undefined;
  return marker.adjust ? (adjusted(value, marker.adjust) as number) : value;
}

/** A colour at no opacity at all. */
function invisible(colour: unknown): boolean {
  if (colour === 'transparent') return true;
  const parts = typeof colour === 'string' ? RGB.exec(colour) : null;
  return parts?.[4] !== undefined && Number(parts[4]) === 0;
}

/**
 * Whether a compiled value has something in it to settle: a marker, slot or deferred length at
 * any depth. One with none is used as it is. Asked of values from the sheet, which never change,
 * so the answer is kept: Tailwind's reset fills three of a shadow's five slots with one on every
 * node.
 */
function needsFilling(value: unknown): value is object {
  if (value === null || typeof value !== 'object') return false;
  let answer = NEEDS_FILLING.get(value);
  if (answer === undefined) {
    answer = Object.entries(value).some(
      ([key, part]) => key.startsWith('__') || needsFilling(part),
    );
    NEEDS_FILLING.set(value, answer);
  }
  return answer;
}
const NEEDS_FILLING = new WeakMap<object, boolean>();

/** What `settledMarker` says of a part that is not a token's marker at all. */
const NOT_A_MARKER = Symbol('not a marker');

/** A colour, length or calc marker settled from the tokens, or undefined when one cannot be. */
function settledMarker(
  value: object,
  tokens: Readonly<Record<string, TokenValue>>,
  current?: CurrentColour,
): unknown {
  const colour = colourMarker(value);
  // A token that holds `currentColor` is the node's colour too, where the node's is known.
  if (colour)
    return current ? colourWithin(colour, tokens, current) : resolveColour(colour, tokens);
  // Whether a shadow is inset, from a token that is the word or nothing: `ring-inset`.
  const inset = (value as { __inset?: { reference: string } }).__inset;
  if (inset) return formOf(tokens[inset.reference], 'keyword') === 'inset';
  const token = (value as { __length?: LengthMarker }).__length;
  if (token) return resolveLength(token, tokens);
  const sum = (value as { __calc?: CalcMarker }).__calc;
  if (sum) return resolveCalc(sum, tokens);
  const shadow = (value as { __dropShadow?: { reference: string } }).__dropShadow;
  if (shadow) return dropShadowOf(tokens[shadow.reference]?.shadow);
  // A font's family from a token, as `font: var()` reads Taiga UI's: its first name, or the
  // family written as its fallback where the token is unset.
  const family = (value as { __family?: { reference: string; fallback?: string } }).__family;
  if (family) {
    const token = tokens[family.reference];
    return token === undefined ? family.fallback : formOf(token, 'family');
  }
  return NOT_A_MARKER;
}

/**
 * A shadow token as the drop shadow a filter draws: `drop-shadow(var(--drop-shadow-xs))`. One
 * shadow, never inset and with no spread, which is all a drop shadow can be; nothing otherwise.
 */
function dropShadowOf(shadow: unknown): unknown {
  if (!Array.isArray(shadow) || shadow.length !== 1) return undefined;
  const [{ offsetX, offsetY, blurRadius, spreadDistance, color, inset }] = shadow as {
    offsetX: number;
    offsetY: number;
    blurRadius: number;
    spreadDistance: number;
    color: unknown;
    inset: boolean;
  }[];
  if (spreadDistance !== 0 || inset || typeof color !== 'string') return undefined;
  return { offsetX, offsetY, standardDeviation: blurRadius, color };
}

/** What a colour that cannot be settled makes of the whole value it is in. */
const UNSETTLED = Symbol('unsettled');

/** `rgba(var(--channels), <alpha>)`: the token's channels, at the alpha written or tokened. */
function channelsColour(
  expression: Extract<ColourExpression, { channels: unknown }>,
  tokens: Readonly<Record<string, TokenValue>>,
): string | undefined {
  const { space } = expression.channels;
  const kind = space === 'hsl' ? 'hslChannels' : 'channels';
  const value = substitute(expression.channels, tokens, (token) => formOf(token, kind));
  const { alpha } = expression;
  if (typeof alpha !== 'number') return fromChannels(value, alpha, tokens, space);
  const opaque = fromChannels(value, undefined, tokens, space);
  return opaque === undefined ? undefined : (faded(opaque, alpha) as string);
}

/** A token's colour, or the first of its alternatives that is defined, or its fallback. */
function tokenColour(
  expression: Extract<ColourExpression, { reference: string }>,
  tokens: Readonly<Record<string, TokenValue>>,
): string | PlatformColour | undefined {
  // The first token set is substituted, whatever it holds, as `referenced` reads one.
  const set = firstSet([expression.reference, ...(expression.alternatives ?? [])], tokens);
  if (expression.orInset) return insetOrColour(set);
  if (set) return formOf(set, 'color') as string | PlatformColour | undefined;
  const token = expression.fallbackToken;
  return (
    expression.fallback ??
    (token && (formOf(derived(token, tokens), 'color') as string | PlatformColour | undefined))
  );
}

/**
 * A shadow's colour from a token that is the colour or the word `inset`: currentcolor, which the
 * node fills in, when it is `inset` or unset, and nothing, so no shadow, when it is anything else.
 */
function insetOrColour(token: TokenValue | undefined): string | PlatformColour | undefined {
  if (!token || token.keyword === 'inset') return 'currentcolor';
  return formOf(token, 'color') as string | PlatformColour | undefined;
}

/** The kinds of token a colour is part of. */
const COLOURED_KINDS: ReadonlySet<TokenKind> = new Set(['color', 'shadow', 'filter']);

/**
 * The first token a declaration or a token reads, at any depth and through the tokens those read,
 * that holds a platform colour. Asked only of one that came to nothing, in development.
 */
function platformColourRead(
  value: unknown,
  tokens: Readonly<Record<string, TokenValue>>,
  seen: Set<string>,
): string | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const names = [record['reference'], record['alias'], ...[record['alternatives']].flat()];
  for (const name of names) {
    const found = typeof name === 'string' ? platformColourNamed(name, tokens, seen) : undefined;
    if (found) return found;
  }
  for (const part of Object.values(record)) {
    const found = platformColourRead(part, tokens, seen);
    if (found) return found;
  }
  return undefined;
}

/**
 * Whether a deferred value holds a colour that comes to `currentColor` with these tokens, which the
 * colour in scope settles: written out, or a shadow's inset token left unset.
 */
function holdsCurrentColour(value: unknown, tokens: Readonly<Record<string, TokenValue>>): boolean {
  if (value === null || typeof value !== 'object') return false;
  const colour = colourMarker(value);
  if (colour) {
    // Asked for the colour in scope anywhere inside, as settling asks: written, a token that is
    // currentColor, or a mix or a relative colour of it.
    let asked = false;
    colourWithin(colour, tokens, () => ((asked = true), 'black'));
    return asked;
  }
  // A shadow token in a list of shadows, `var(--s), 0 0 1px red`: what the token holds.
  // Or, where the token is unset, its fallback: `var(--s, 0 0 2px), 0 0 1px red`.
  const slot = (value as { __shadows?: { reference?: string; fallback?: unknown } }).__shadows;
  if (slot?.reference !== undefined) {
    return holdsCurrentColour(tokens[slot.reference] ?? slot.fallback, tokens);
  }
  return Object.values(value).some((part) => holdsCurrentColour(part, tokens));
}

/** `platformColourRead` of the token `name`, which is the one when it holds a platform colour. */
function platformColourNamed(
  name: string,
  tokens: Readonly<Record<string, TokenValue>>,
  seen: Set<string>,
): string | undefined {
  if (seen.has(name)) return undefined;
  seen.add(name);
  const token = tokens[name];
  if (isPlatformColour(token?.color)) return name;
  return token?.platformColourIn ?? platformColourRead(token, tokens, seen);
}

/** A marker the compiler leaves in a structured value for a colour only the device can settle. */
function colourMarker(value: unknown): ColourExpression | undefined {
  return (value as { __colour?: ColourExpression } | null)?.__colour;
}

/**
 * A token added to a percentage, `calc(100% - var(--handle))`: a length in points or a share of
 * the same box adds up to one value. A length of the box's own font does not, here, so the box is
 * given none rather than one that is not what the rule says.
 */
function withPercent(value: unknown, adjust: NonNullable<DeferredDeclaration['adjust']>): unknown {
  const percent = adjust.percent!;
  if (typeof value === 'string' && value.endsWith('%')) {
    const share = percent + Number.parseFloat(value) * (adjust.scale ?? 1);
    const offset = adjust.offset ?? 0;
    return offset === 0 ? `${share}%` : `calc(${share}% + ${offset}px)`;
  }
  // A length of its own font, deferred, is no number here.
  if (typeof value !== 'number') return undefined;
  const scaled = value * (adjust.scale ?? 1) + (adjust.offset ?? 0);
  // With nothing to add, the percentage alone, which needs no second pass.
  return scaled === 0 ? `${percent}%` : `calc(${percent}% + ${scaled}px)`;
}

/**
 * A resolved length, moved by the arithmetic that surrounded its `var()`.
 *
 * A non-numeric value is left alone rather than coerced: the token was a keyword or a percentage
 * the app meant, and turning it into NaN would be a silent layout rather than a visible one.
 */
function adjusted(value: unknown, adjust: NonNullable<DeferredDeclaration['adjust']>): unknown {
  // A platform colour has no alpha to fade: unset, where it was painted as it stood.
  if (adjust.alpha !== undefined)
    return isPlatformColour(value) ? undefined : faded(value, adjust.alpha);
  const em = (value as { __defer?: DeferredEm } | null)?.__defer;
  if (adjust.percent !== undefined) return withPercent(value, adjust);
  if (em && adjust.floor === undefined) return adjustedEm(em, adjust);
  if (typeof value !== 'number') return value;
  const scaled = value * (adjust.scale ?? 1) + (adjust.offset ?? 0);
  return adjust.floor === undefined ? scaled : Math.max(scaled, adjust.floor);
}

export interface DeferredEm {
  readonly unit: string;
  readonly factor: number;
  readonly offset?: number;
}

/** A length in em, worked out against the font size later, with the arithmetic moved inside it. */
function adjustedEm(
  em: DeferredEm,
  adjust: NonNullable<DeferredDeclaration['adjust']>,
): { __defer: DeferredEm } {
  const scale = adjust.scale ?? 1;
  // A line height's multiple, `calc(var(--l) + 1)`: what is added is more of the font size.
  const added = adjust.multiple ? (adjust.offset ?? 0) : 0;
  const offset = (em.offset ?? 0) * scale + (adjust.multiple ? 0 : (adjust.offset ?? 0));
  const factor = em.factor * scale + added;
  return { __defer: { ...em, factor, ...(offset ? { offset } : {}) } };
}

/** `rgb(r, g, b)` and `rgba(r, g, b, a)`, which is every colour the compiler emits. */
const RGB = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/;

/**
 * A colour at a fraction of its opacity.
 *
 * Multiplied rather than replaced, so a token that was already translucent stays relatively so -
 * `rgba(0, 0, 0, 0.5)` faded to 90% is 45% opaque, which is what a browser computes for the same
 * mix. A value that is not one of ours is returned untouched: it may be a platform colour, and a
 * colour nobody can parse is better painted as it stands than dropped.
 */
export function faded(value: unknown, fraction: number): unknown {
  if (typeof value !== 'string') return value;
  const parts = RGB.exec(value);
  if (!parts) return value;
  const alpha = (parts[4] === undefined ? 1 : Number(parts[4])) * fraction;
  return `rgba(${parts[1]}, ${parts[2]}, ${parts[3]}, ${Math.round(alpha * 1000) / 1000})`;
}

/**
 * Where a component's compiled sheet lives: a static on the component class, written by the
 * Metro transformer at build time.
 *
 * `RendererFactory2.createRenderer(host, type)` receives the component definition, and a
 * definition references its class, so a renderer can find its own sheet with no registry and no
 * generated id. That is also how encapsulation is scoped for free: a component's renderer only
 * ever matches that component's rules, so its elements cannot be styled by anyone else's CSS.
 */
export const NATIVE_STYLES = 'ɵnativeStyles';

export function styleSheetOf(type: unknown): StyleSheet | null {
  // A browser bundler defines no `__DEV__`, so `ngDevMode` stands in for it there, and
  // Angular reads it as undefined for development. Metro inlines
  // `__DEV__`, which folds the second operand away in a release build.
  if (
    (typeof __DEV__ !== 'undefined' && __DEV__) ||
    (typeof __DEV__ === 'undefined' && (typeof ngDevMode === 'undefined' || ngDevMode))
  )
    warnIfSheetArrivesLater(type);
  const sheet = (type as Record<string, unknown> | null)?.[NATIVE_STYLES];
  return (sheet as StyleSheet | undefined) ?? null;
}

declare const __DEV__: boolean | undefined;
declare const ngDevMode: unknown;

const askedBeforeSheet = new WeakSet<object>();

/**
 * `static sheet = styleSheetOf(Self)` is initialised before the compiler's own `ɵcmp` static, which
 * is what the build hangs the sheet on, so it reads `null`, or a styled base class's sheet, however
 * many styles the component declares. From inside the class that looks the same as a class with no
 * sheet of its own, which rightly reads `null` or draws with its base class's sheet, so the answer
 * waits until the class has finished: one that has its own sheet by then was read too early.
 */
function warnIfSheetArrivesLater(type: unknown): void {
  if (typeof type !== 'function' || Object.hasOwn(type, NATIVE_STYLES)) return;
  if (askedBeforeSheet.has(type)) return;
  askedBeforeSheet.add(type);
  queueMicrotask(() => {
    if (!Object.hasOwn(type, NATIVE_STYLES)) return;
    const name = type.name || 'a class';
    console.warn(
      `[angular-native] styleSheetOf(${name}) was read too early to see the sheet of ${name}, as ` +
        `in a static field of its own class, which runs before Angular defines the component ` +
        `and its compiled sheet is attached, and it read null or a base class's sheet. Read it ` +
        `after the class instead, in a module-scope const or a static getter.`,
    );
  });
}
