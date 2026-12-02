import { Directive, Input, booleanAttribute } from '@angular/core';
import { nativePlatform } from '@ng-native/fabric';
import { TouchableBase } from './pressable.ts';
import { inputReaders, setInput, type InputReader } from './lean-input.ts';
import { optionalBoolean, optionalNumber } from './transforms.ts';
import type { AccessibilityRole } from './view-base.ts';

export type EllipsizeMode = 'head' | 'middle' | 'tail' | 'clip';
export type DynamicTypeRamp =
  | 'caption2'
  | 'caption1'
  | 'footnote'
  | 'subheadline'
  | 'callout'
  | 'body'
  | 'headline'
  | 'title3'
  | 'title2'
  | 'title1'
  | 'largeTitle';

/** `Text`'s inputs: see `lean-input.ts`. */
const TEXT = inputReaders({
  numberOfLines: undefined as number | undefined,
  ellipsizeMode: undefined as EllipsizeMode | undefined,
  selectable: undefined as boolean | undefined,
  selectionColor: undefined as string | undefined,
  allowFontScaling: undefined as boolean | undefined,
  maxFontSizeMultiplier: undefined as number | undefined,
  dynamicTypeRamp: undefined as DynamicTypeRamp | undefined,
  adjustsFontSizeToFit: undefined as boolean | undefined,
  minimumFontScale: undefined as number | undefined,
  lineBreakStrategyIOS: undefined as 'none' | 'standard' | 'hangul-word' | 'push-out' | undefined,
  textBreakStrategy: undefined as 'simple' | 'highQuality' | 'balanced' | undefined,
  dataDetectorType: undefined as 'phoneNumber' | 'link' | 'email' | 'none' | 'all' | undefined,
  hyphenationFrequency: undefined as 'normal' | 'none' | 'full' | undefined,
  pressable: false as boolean,
  suppressHighlighting: false as boolean,
});

/**
 * A run of text. Commits as `Paragraph`, or as a span (`VirtualText`) when nested in another
 * `<text>`, which the engine decides from the tree so a nested run inherits its parent's font
 * and sits on its baseline.
 *
 * Text inherits `color`, `fontSize` and the other text properties from CSS as it does on the
 * web; from an inline `[style]` on an ancestor view it does not, exactly as in RN.
 *
 * Presses: RN makes a text pressable when a press handler is present. Angular cannot see
 * whether `(press)` is bound, so set `pressable` to opt in; the handlers, delays and long press
 * are then the same as `<pressable>`'s. iOS highlights a pressed run unless
 * `suppressHighlighting` is set.
 */
@Directive({
  selector: 'text',
  exportAs: 'text',
})
export class Text extends TouchableBase {
  /**
   * `Text.js` splits by platform: on iOS every text is an accessibility element unless refused,
   * on Android only one that can be pressed. Nothing native can infer which, so the host's
   * `Platform.OS` decides, exactly as React Native's own wrapper does.
   */
  protected override accessibleByDefault(): boolean {
    return nativePlatform() === 'android' ? this.pressable() : true;
  }

  /**
   * `Text.js` announces `disabled` on every text, pressable or not, nested or not. Written from
   * `ngOnChanges` like the rest of the state, since `disabled` is an input of this directive: no
   * host binding, which `ControlBase` needs and a text cannot afford.
   */
  protected override disabledForAccessibility(): boolean | undefined {
    return this.disabled();
  }

  /**
   * `Text.js`: a pressable text is a `link` unless a role is set or it is disabled, as the
   * merged state says: `disabled` wins, and `aria-disabled`, `accessibilityState` or a
   * contributing directive stand in when it is unset. Nested or not. Its inputs are this
   * directive's, so `ngOnChanges` keeps it current without a host binding.
   */
  protected override roleByDefault(): AccessibilityRole | undefined {
    if (!this.pressable()) return undefined;
    return this.accessibilityStateProp()?.disabled === true ? undefined : 'link';
  }

  /** Truncate after this many lines, with `ellipsizeMode` deciding where the ellipsis goes. */
  @Input({ transform: optionalNumber })
  set numberOfLines(value: unknown) {
    setInput(this, 'numberOfLines', value);
  }
  get numberOfLines(): InputReader<number | undefined> {
    return TEXT.numberOfLines;
  }
  /**
   * Where truncated text is cut. `clip` is iOS only. Defaults to `tail`, as React Native's `Text`
   * does in JavaScript: native's own default is to clip, with no ellipsis. The default is the
   * engine's, below `text-overflow` in a stylesheet, which in turn is below this input.
   */
  @Input()
  set ellipsizeMode(value: EllipsizeMode | undefined) {
    setInput(this, 'ellipsizeMode', value);
  }
  get ellipsizeMode(): InputReader<EllipsizeMode | undefined> {
    return TEXT.ellipsizeMode;
  }
  /** Let the user select and copy the text. */
  @Input({ transform: optionalBoolean })
  set selectable(value: unknown) {
    setInput(this, 'selectable', value);
  }
  get selectable(): InputReader<boolean | undefined> {
    return TEXT.selectable;
  }
  /** The highlight colour of a selection. */
  @Input()
  set selectionColor(value: string | undefined) {
    setInput(this, 'selectionColor', value);
  }
  get selectionColor(): InputReader<string | undefined> {
    return TEXT.selectionColor;
  }
  /** Scale with the system Text Size setting. Defaults to true. */
  @Input({ transform: optionalBoolean })
  set allowFontScaling(value: unknown) {
    setInput(this, 'allowFontScaling', value);
  }
  get allowFontScaling(): InputReader<boolean | undefined> {
    return TEXT.allowFontScaling;
  }
  /** The most `allowFontScaling` may scale by; 0 means no limit. */
  @Input({ transform: optionalNumber })
  set maxFontSizeMultiplier(value: unknown) {
    setInput(this, 'maxFontSizeMultiplier', value);
  }
  get maxFontSizeMultiplier(): InputReader<number | undefined> {
    return TEXT.maxFontSizeMultiplier;
  }
  /** iOS: the Dynamic Type style this text follows. */
  @Input()
  set dynamicTypeRamp(value: DynamicTypeRamp | undefined) {
    setInput(this, 'dynamicTypeRamp', value);
  }
  get dynamicTypeRamp(): InputReader<DynamicTypeRamp | undefined> {
    return TEXT.dynamicTypeRamp;
  }
  /** iOS: shrink the font to fit `numberOfLines`. */
  @Input({ transform: optionalBoolean })
  set adjustsFontSizeToFit(value: unknown) {
    setInput(this, 'adjustsFontSizeToFit', value);
  }
  get adjustsFontSizeToFit(): InputReader<boolean | undefined> {
    return TEXT.adjustsFontSizeToFit;
  }
  /** iOS: the smallest scale `adjustsFontSizeToFit` may shrink to, from 0.01 to 1. */
  @Input({ transform: optionalNumber })
  set minimumFontScale(value: unknown) {
    setInput(this, 'minimumFontScale', value);
  }
  get minimumFontScale(): InputReader<number | undefined> {
    return TEXT.minimumFontScale;
  }
  /** iOS: the line-breaking strategy. */
  @Input()
  set lineBreakStrategyIOS(value: 'none' | 'standard' | 'hangul-word' | 'push-out' | undefined) {
    setInput(this, 'lineBreakStrategyIOS', value);
  }
  get lineBreakStrategyIOS(): InputReader<
    'none' | 'standard' | 'hangul-word' | 'push-out' | undefined
  > {
    return TEXT.lineBreakStrategyIOS;
  }
  /** Android: the line-breaking strategy. */
  @Input()
  set textBreakStrategy(value: 'simple' | 'highQuality' | 'balanced' | undefined) {
    setInput(this, 'textBreakStrategy', value);
  }
  get textBreakStrategy(): InputReader<'simple' | 'highQuality' | 'balanced' | undefined> {
    return TEXT.textBreakStrategy;
  }
  /** Android: turn phone numbers, links and addresses into tappable text. */
  @Input()
  set dataDetectorType(value: 'phoneNumber' | 'link' | 'email' | 'none' | 'all' | undefined) {
    setInput(this, 'dataDetectorType', value);
  }
  get dataDetectorType(): InputReader<
    'phoneNumber' | 'link' | 'email' | 'none' | 'all' | undefined
  > {
    return TEXT.dataDetectorType;
  }
  /** Android: how often to hyphenate. */
  @Input({ alias: 'android_hyphenationFrequency' })
  set hyphenationFrequency(value: 'normal' | 'none' | 'full' | undefined) {
    setInput(this, 'hyphenationFrequency', value);
  }
  get hyphenationFrequency(): InputReader<'normal' | 'none' | 'full' | undefined> {
    return TEXT.hyphenationFrequency;
  }
  /** Respond to presses. See the class note. */
  @Input({ transform: booleanAttribute })
  set pressable(value: unknown) {
    setInput(this, 'pressable', value);
  }
  get pressable(): InputReader<boolean> {
    return TEXT.pressable;
  }
  /** iOS: do not grey the text while it is pressed. */
  @Input({ transform: booleanAttribute })
  set suppressHighlighting(value: unknown) {
    setInput(this, 'suppressHighlighting', value);
  }
  get suppressHighlighting(): InputReader<boolean> {
    return TEXT.suppressHighlighting;
  }

  /**
   * Written when the press starts and ends rather than bound from the host: a host binding would
   * run for every text on screen on every pass, to follow a press that almost none of them get.
   */
  protected override pressedChanged(pressed: boolean): void {
    const highlight = pressed && !this.suppressHighlighting();
    this.engine.setProp(this.node, 'isHighlighted', highlight ? true : undefined);
  }

  /** The pass-through props, written when one of them changes. See `ViewBase.ngOnChanges`. */
  override ngOnChanges(): void {
    super.ngOnChanges();
    const write = (key: string, value: unknown) => this.engine.setProp(this.node, key, value);
    write('numberOfLines', this.numberOfLines());
    write('ellipsizeMode', this.ellipsizeMode());
    write('selectable', this.selectable());
    write('selectionColor', this.selectionColor());
    write('allowFontScaling', this.allowFontScaling());
    write('maxFontSizeMultiplier', this.maxFontSizeMultiplier());
    write('dynamicTypeRamp', this.dynamicTypeRamp());
    write('adjustsFontSizeToFit', this.adjustsFontSizeToFit());
    write('minimumFontScale', this.minimumFontScale());
    write('lineBreakStrategyIOS', this.lineBreakStrategyIOS());
    write('textBreakStrategy', this.textBreakStrategy());
    write('dataDetectorType', this.dataDetectorType());
    write('android_hyphenationFrequency', this.hyphenationFrequency());
    write('isPressable', this.pressable() || undefined);
    // `disabled` is consumed as an input, so this is what `[data-disabled]` and `disabled:` match,
    // as on a control. Written here rather than bound from the host; see `pressedChanged`.
    write('data-disabled', this.disabled() ? '' : undefined);
  }

  protected override claims(): boolean {
    return this.pressable() && !this.pressDisabled();
  }

  protected override pressDisabled(): boolean {
    return this.disabledByAnyState();
  }

  protected override measures(): boolean {
    return this.pressable();
  }
}
