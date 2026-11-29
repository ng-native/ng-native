#include "text-layout.h"

#import "monospaced-font.h"

#import <AppKit/AppKit.h>
#include <cctype>
#include <cmath>
#include <unordered_map>

using namespace facebook::react;

namespace ngn {

namespace {

std::shared_ptr<const FontLibrary> gFontLibrary;

CGFloat appKitWeight(FontWeight weight) {
  switch (static_cast<int>(weight)) {
    case 100: return NSFontWeightUltraLight;
    case 200: return NSFontWeightThin;
    case 300: return NSFontWeightLight;
    case 500: return NSFontWeightMedium;
    case 600: return NSFontWeightSemibold;
    case 700: return NSFontWeightBold;
    case 800: return NSFontWeightHeavy;
    case 900: return NSFontWeightBlack;
    default: return NSFontWeightRegular;
  }
}

CGColorRef cgColor(const SharedColor &color) {
  auto c = colorComponentsFromColor(color);
  return CGColorCreateSRGB(c.red, c.green, c.blue, c.alpha);
}

// The font size multiplier text scales by, capped by maxFontSizeMultiplier: the font size and a
// fixed line height both scale by it.
CGFloat scaleOf(const TextAttributes &a) {
  CGFloat multiplier = 1;
  if (a.allowFontScaling.value_or(true) && !std::isnan(a.fontSizeMultiplier)) {
    multiplier = a.fontSizeMultiplier;
    if (!std::isnan(a.maxFontSizeMultiplier) && a.maxFontSizeMultiplier >= 1) {
      multiplier = std::min<CGFloat>(multiplier, a.maxFontSizeMultiplier);
    }
  }
  return multiplier;
}

CTFontRef makeFont(const TextAttributes &a) {
  CGFloat size = (std::isnan(a.fontSize) ? 14 : a.fontSize) * scaleOf(a);
  CGFloat weight = appKitWeight(a.fontWeight.value_or(FontWeight::Regular));
  bool italic = a.fontStyle.has_value() && *a.fontStyle != FontStyle::Normal;
  NSFont *font = nil;
  const std::string &family = a.fontFamily;
  if (family.empty() || family == "System" || family == "system-ui" || family == "sans-serif") {
    font = [NSFont systemFontOfSize:size weight:weight];
  } else if (family == "monospace" || family == "ui-monospace") {
    font = appkit::monospacedSystemFont(size, weight);
  } else {
    // A name a font was loaded under stands for that font's family, as expo-font's alias does on
    // iOS, so the weight is picked among the faces loaded in it.
    auto loaded = gFontLibrary ? gFontLibrary->fontOf(family) : std::nullopt;
    NSString *name = [NSString stringWithUTF8String:(loaded ? loaded->family : family).c_str()];
    NSFontDescriptor *d = [NSFontDescriptor fontDescriptorWithFontAttributes:@{
      NSFontFamilyAttribute : name,
      NSFontTraitsAttribute : @{NSFontWeightTrait : @(weight)},
    }];
    font = [NSFont fontWithDescriptor:d size:size];
    if (font == nil && loaded) {
      font = [NSFont fontWithName:[NSString stringWithUTF8String:loaded->postScriptName.c_str()] size:size];
    }
    if (font == nil) {
      font = [NSFont fontWithName:name size:size];
    }
    if (font == nil) {
      font = [NSFont systemFontOfSize:size weight:weight];
    }
  }
  if (italic) {
    NSFontDescriptor *d = [font.fontDescriptor fontDescriptorWithSymbolicTraits:
                                                    font.fontDescriptor.symbolicTraits | NSFontDescriptorTraitItalic];
    NSFont *slanted = [NSFont fontWithDescriptor:d size:size];
    if (slanted != nil) {
      font = slanted;
    }
  }
  return (CTFontRef)CFBridgingRetain(font);
}

// A fragment's alignment as React Native iOS resolves it (RCTResolveTextAlignment): in a
// right-to-left layout, natural and start go right, end goes left, and left and right swap. Text
// with no alignment follows the layout's direction too, not its own script, as TextKit's natural
// alignment follows the app's direction on iOS: a Hebrew paragraph in a left-to-right layout is on
// the left.
CTTextAlignment ctAlignment(std::optional<TextAlignment> alignment, std::optional<LayoutDirection> layoutDirection) {
  bool rightToLeft = layoutDirection == LayoutDirection::RightToLeft;
  CTTextAlignment start = rightToLeft ? kCTTextAlignmentRight : kCTTextAlignmentLeft;
  CTTextAlignment end = rightToLeft ? kCTTextAlignmentLeft : kCTTextAlignmentRight;
  switch (alignment.value_or(TextAlignment::Natural)) {
    case TextAlignment::Center: return kCTTextAlignmentCenter;
    case TextAlignment::Justified: return kCTTextAlignmentJustified;
    case TextAlignment::Left: return start;
    case TextAlignment::Right:
    case TextAlignment::End: return end;
    default: return start;
  }
}

CTWritingDirection ctWritingDirection(std::optional<WritingDirection> direction) {
  switch (direction.value_or(WritingDirection::Natural)) {
    case WritingDirection::LeftToRight: return kCTWritingDirectionLeftToRight;
    case WritingDirection::RightToLeft: return kCTWritingDirectionRightToLeft;
    default: return kCTWritingDirectionNatural;
  }
}

bool paragraphEnd(UniChar c) {
  return c == '\n' || c == '\r' || c == 0x2029;
}

// Whether the run Core Text lays the character at `at` of `text` in runs right to left, in a
// paragraph whose base direction is `base`.
bool laidRightToLeft(NSString *text, NSUInteger at, CTWritingDirection base) {
  CTParagraphStyleSetting setting = {kCTParagraphStyleSpecifierBaseWritingDirection, sizeof(base), &base};
  CTParagraphStyleRef style = CTParagraphStyleCreate(&setting, 1);
  NSAttributedString *string =
      [[NSAttributedString alloc] initWithString:text attributes:@{(__bridge id)kCTParagraphStyleAttributeName : (__bridge id)style}];
  CFRelease(style);
  CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)string);
  bool rightToLeft = false;
  for (id run in (__bridge NSArray *)CTLineGetGlyphRuns(line)) {
    CFRange range = CTRunGetStringRange((__bridge CTRunRef)run);
    if (static_cast<NSUInteger>(range.location) <= at && at < static_cast<NSUInteger>(range.location + range.length)) {
      rightToLeft = (CTRunGetStatus((__bridge CTRunRef)run) & kCTRunStatusRightToLeft) != 0;
      break;
    }
  }
  CFRelease(line);
  return rightToLeft;
}

// The strong direction a character gives a paragraph under Unicode's rule P2: 1 right to left
// (bidi class R or AL), -1 left to right (L), 0 none. macOS has no public API for a character's bidi
// class, so Core Text's own bidi resolution answers it. Alone in a left-to-right paragraph, only R
// and AL lay out right to left. In a right-to-left paragraph, a space between the character and a
// Latin letter lays out left to right only when the character is L: rule N1 takes the numbers (EN,
// AN) as right to left, and a neutral or a mark takes the paragraph's direction.
int probedDirection(UTF32Char code) {
  UTF32Char little = NSSwapHostIntToLittle(code);
  NSString *character = [[NSString alloc] initWithBytes:&little length:4 encoding:NSUTF32LittleEndianStringEncoding];
  if (character == nil) {
    return 0;
  }
  if (laidRightToLeft(character, 0, kCTWritingDirectionLeftToRight)) {
    return 1;
  }
  NSString *probe = [character stringByAppendingString:@" a"];
  return laidRightToLeft(probe, character.length, kCTWritingDirectionRightToLeft) ? 0 : -1;
}

int strongDirection(UTF32Char code) {
  // ASCII's only strong characters are its letters, all L.
  if (code < 0x80) {
    return isalpha(static_cast<int>(code)) ? -1 : 0;
  }
  // The marks have no glyph for a run to hold: RLM and ALM are R and AL, LRM is L.
  if (code == 0x200F || code == 0x061C) {
    return 1;
  }
  if (code == 0x200E) {
    return -1;
  }
  // The embedding and override controls (LRE, RLE, PDF, LRO, RLO) are not strong (rule P2), though
  // the probe reads some of them as left to right.
  if (code >= 0x202A && code <= 0x202E) {
    return 0;
  }
  // Each code point probed once a thread: layout runs on more than one.
  thread_local std::unordered_map<UTF32Char, int> known;
  auto found = known.find(code);
  if (found != known.end()) {
    return found->second;
  }
  int direction = probedDirection(code);
  known.emplace(code, direction);
  return direction;
}

// The paragraph whose direction was resolved last, so the lines it wraps into find it without
// another scan: each paragraph is scanned once however many lines it takes.
struct ParagraphDirection {
  CFIndex start = 0;
  CFIndex end = -1;
  bool rightToLeft = false;
};

// Whether the paragraph holding `at` runs right to left: by its base writing direction where one
// is set, otherwise by its first strong character outside an isolate (Unicode's rules P2 and P3).
bool rightToLeftAt(CFAttributedStringRef string, CFIndex at, ParagraphDirection &last) {
  auto style = (CTParagraphStyleRef)CFAttributedStringGetAttribute(string, at, kCTParagraphStyleAttributeName, nullptr);
  CTWritingDirection direction = kCTWritingDirectionNatural;
  if (style != nullptr) {
    CTParagraphStyleGetValueForSpecifier(style, kCTParagraphStyleSpecifierBaseWritingDirection, sizeof(direction), &direction);
  }
  if (direction != kCTWritingDirectionNatural) {
    return direction == kCTWritingDirectionRightToLeft;
  }
  if (at >= last.start && at < last.end) {
    return last.rightToLeft;
  }
  CFStringRef text = CFAttributedStringGetString(string);
  CFIndex length = CFStringGetLength(text);
  CFIndex start = at;
  while (start > 0 && !paragraphEnd(CFStringGetCharacterAtIndex(text, start - 1))) {
    start--;
  }
  int found = 0;
  // How deep in isolates (LRI, RLI or FSI to the matching PDI) the scan is: their content is skipped.
  int isolates = 0;
  CFIndex i = start;
  for (; i < length; i++) {
    UniChar c = CFStringGetCharacterAtIndex(text, i);
    if (paragraphEnd(c)) {
      break;
    }
    if (found != 0) {
      continue;
    }
    UTF32Char code = c;
    if (CFStringIsSurrogateHighCharacter(c) && i + 1 < length) {
      code = CFStringGetLongCharacterForSurrogatePair(c, CFStringGetCharacterAtIndex(text, ++i));
    }
    if (code >= 0x2066 && code <= 0x2068) {
      isolates++;
    } else if (code == 0x2069) {
      isolates = std::max(0, isolates - 1);
    } else if (isolates == 0) {
      found = strongDirection(code);
    }
  }
  last = {.start = start, .end = i + 1, .rightToLeft = found == 1};
  return last.rightToLeft;
}

std::string transformed(const std::string &text, std::optional<TextTransform> transform) {
  if (!transform || *transform == TextTransform::None) {
    return text;
  }
  NSString *s = [NSString stringWithUTF8String:text.c_str()];
  switch (*transform) {
    case TextTransform::Uppercase: s = s.uppercaseString; break;
    case TextTransform::Lowercase: s = s.lowercaseString; break;
    case TextTransform::Capitalize: s = s.capitalizedString; break;
    default: break;
  }
  return s.UTF8String;
}

} // namespace

TextLayout::TextLayout(TextLayout &&other) noexcept
    : string(other.string), lines(std::move(other.lines)), size(other.size) {
  other.string = nullptr;
  other.lines.clear();
}

TextLayout::~TextLayout() {
  for (auto &l : lines) {
    CFRelease(l.line);
  }
  if (string != nullptr) {
    CFRelease(string);
  }
}

void useFontLibrary(std::shared_ptr<const FontLibrary> library) {
  gFontLibrary = std::move(library);
}

// A line through a range of text, in kCTUnderlineStyle's numbers, which Core Text does not draw.
static const CFStringRef kStrikethroughStyle = CFSTR("NGNStrikethroughStyle");

CFAttributedStringRef makeAttributedString(const AttributedString &attributedString) {
  CFMutableAttributedStringRef out = CFAttributedStringCreateMutable(kCFAllocatorDefault, 0);
  CFAttributedStringBeginEditing(out);
  for (const auto &fragment : attributedString.getFragments()) {
    if (fragment.isAttachment()) {
      continue;
    }
    const auto &a = fragment.textAttributes;
    std::string text = transformed(fragment.string, a.textTransform);
    CFStringRef cf = CFStringCreateWithCString(kCFAllocatorDefault, text.c_str(), kCFStringEncodingUTF8);
    if (cf == nullptr) {
      continue;
    }
    CFIndex start = CFAttributedStringGetLength(out);
    CFAttributedStringReplaceString(out, CFRangeMake(start, 0), cf);
    CFRange range = CFRangeMake(start, CFStringGetLength(cf));
    CFRelease(cf);
    // Text appended takes the attributes before it; each fragment starts from none.
    CFDictionaryRef none = CFDictionaryCreate(kCFAllocatorDefault, nullptr, nullptr, 0, &kCFTypeDictionaryKeyCallBacks,
                                              &kCFTypeDictionaryValueCallBacks);
    CFAttributedStringSetAttributes(out, range, none, true);
    CFRelease(none);

    CTFontRef font = makeFont(a);
    CFAttributedStringSetAttribute(out, range, kCTFontAttributeName, font);

    CGColorRef color = a.foregroundColor ? cgColor(a.foregroundColor) : CGColorCreateSRGB(0, 0, 0, 1);
    if (!std::isnan(a.opacity)) {
      CGColorRef faded = CGColorCreateCopyWithAlpha(color, CGColorGetAlpha(color) * a.opacity);
      CGColorRelease(color);
      color = faded;
    }
    CFAttributedStringSetAttribute(out, range, kCTForegroundColorAttributeName, color);
    CGColorRelease(color);

    if (!std::isnan(a.letterSpacing)) {
      CGFloat kern = a.letterSpacing;
      CFNumberRef n = CFNumberCreate(kCFAllocatorDefault, kCFNumberCGFloatType, &kern);
      CFAttributedStringSetAttribute(out, range, kCTKernAttributeName, n);
      CFRelease(n);
    }

    // Paragraph style: alignment, and lineHeight as a fixed line box (as React Native iOS does),
    // with the glyphs centred in it through a baseline offset applied at draw time.
    CTTextAlignment alignment = ctAlignment(a.alignment, a.layoutDirection);
    CTWritingDirection direction = ctWritingDirection(a.baseWritingDirection);
    CGFloat lineHeight = 0;
    if (!std::isnan(a.lineHeight) && a.lineHeight > 0) {
      lineHeight = a.lineHeight * scaleOf(a);
    }
    CTParagraphStyleSetting settings[] = {
        {kCTParagraphStyleSpecifierAlignment, sizeof(alignment), &alignment},
        {kCTParagraphStyleSpecifierBaseWritingDirection, sizeof(direction), &direction},
        {kCTParagraphStyleSpecifierMinimumLineHeight, sizeof(lineHeight), &lineHeight},
        {kCTParagraphStyleSpecifierMaximumLineHeight, sizeof(lineHeight), &lineHeight},
    };
    CTParagraphStyleRef style = CTParagraphStyleCreate(settings, lineHeight > 0 ? 4 : 2);
    CFAttributedStringSetAttribute(out, range, kCTParagraphStyleAttributeName, style);
    CFRelease(style);

    // Core Text draws an underline, in its style and colour; a line through is drawText's.
    auto line = a.textDecorationLineType.value_or(TextDecorationLineType::None);
    bool under = line == TextDecorationLineType::Underline || line == TextDecorationLineType::UnderlineStrikethrough;
    bool through = line == TextDecorationLineType::Strikethrough || line == TextDecorationLineType::UnderlineStrikethrough;
    if (under || through) {
      auto decoration = a.textDecorationStyle.value_or(TextDecorationStyle::Solid);
      int32_t style = decoration == TextDecorationStyle::Double ? kCTUnderlineStyleDouble : kCTUnderlineStyleSingle;
      if (decoration == TextDecorationStyle::Dotted) {
        style |= kCTUnderlinePatternDot;
      } else if (decoration == TextDecorationStyle::Dashed) {
        style |= kCTUnderlinePatternDash;
      }
      CFNumberRef n = CFNumberCreate(kCFAllocatorDefault, kCFNumberSInt32Type, &style);
      CFAttributedStringSetAttribute(out, range, under ? kCTUnderlineStyleAttributeName : kStrikethroughStyle, n);
      if (under && through) {
        CFAttributedStringSetAttribute(out, range, kStrikethroughStyle, n);
      }
      CFRelease(n);
      if (a.textDecorationColor) {
        // Faded with the text, as its foreground is.
        CGColorRef decorationColor = cgColor(a.textDecorationColor);
        if (!std::isnan(a.opacity)) {
          CGColorRef faded = CGColorCreateCopyWithAlpha(decorationColor, CGColorGetAlpha(decorationColor) * a.opacity);
          CGColorRelease(decorationColor);
          decorationColor = faded;
        }
        CFAttributedStringSetAttribute(out, range, kCTUnderlineColorAttributeName, decorationColor);
        CGColorRelease(decorationColor);
      }
    }
    CFRelease(font);
  }
  CFAttributedStringEndEditing(out);
  return out;
}

TextLayout layoutText(
    const AttributedString &attributedString,
    const ParagraphAttributes &paragraphAttributes,
    CGFloat maxWidth) {
  TextLayout layout;
  layout.string = makeAttributedString(attributedString);
  CFIndex length = CFAttributedStringGetLength(layout.string);
  if (length == 0) {
    return layout;
  }
  // Only an infinite width is unbounded: 0 is a width too, which breaks at every character.
  bool bounded = std::isfinite(maxWidth);
  maxWidth = bounded ? std::max<CGFloat>(0, maxWidth) : CGFLOAT_MAX / 4;
  CTTypesetterRef typesetter = CTTypesetterCreateWithAttributedString(layout.string);
  int maxLines = paragraphAttributes.maximumNumberOfLines;
  CFIndex at = 0;
  CGFloat y = 0;
  CGFloat widest = 0;
  ParagraphDirection paragraph;
  while (at < length) {
    CFIndex count = CTTypesetterSuggestLineBreak(typesetter, at, maxWidth);
    if (count <= 0) {
      count = 1;
    }
    bool last = maxLines > 0 && (int)layout.lines.size() == maxLines - 1 && at + count < length;
    CTLineRef line = CTTypesetterCreateLine(typesetter, CFRangeMake(at, count));
    if (last && paragraphAttributes.ellipsizeMode != EllipsizeMode::Clip) {
      // The rest of the text on one line, truncated to fit.
      CTLineRef rest = CTTypesetterCreateLine(typesetter, CFRangeMake(at, length - at));
      CFDictionaryRef attrs = CFAttributedStringGetAttributes(layout.string, at, nullptr);
      CFAttributedStringRef dots = CFAttributedStringCreate(kCFAllocatorDefault, CFSTR("…"), attrs);
      CTLineRef token = CTLineCreateWithAttributedString(dots);
      CTLineTruncationType type = paragraphAttributes.ellipsizeMode == EllipsizeMode::Head ? kCTLineTruncationStart
          : paragraphAttributes.ellipsizeMode == EllipsizeMode::Middle                    ? kCTLineTruncationMiddle
                                                                                          : kCTLineTruncationEnd;
      CTLineRef truncated = CTLineCreateTruncatedLine(rest, maxWidth, type, token);
      CFRelease(token);
      CFRelease(dots);
      CFRelease(rest);
      if (truncated != nullptr) {
        CFRelease(line);
        line = truncated;
      }
    }
    // A justified paragraph's lines fill the width, all but its last; Core Text justifies only
    // through a framesetter, and these lines are made one by one.
    CFRange made = CTLineGetStringRange(line);
    CFStringRef text = CFAttributedStringGetString(layout.string);
    CFIndex end = made.location + made.length;
    bool paragraphLast = end >= length || paragraphEnd(CFStringGetCharacterAtIndex(text, end - 1));
    CTParagraphStyleRef lineStyle = (CTParagraphStyleRef)CFAttributedStringGetAttribute(
        layout.string, made.location, kCTParagraphStyleAttributeName, nullptr);
    CTTextAlignment lineAlignment = kCTTextAlignmentNatural;
    if (lineStyle != nullptr) {
      CTParagraphStyleGetValueForSpecifier(lineStyle, kCTParagraphStyleSpecifierAlignment, sizeof(lineAlignment), &lineAlignment);
    }
    if (lineAlignment == kCTTextAlignmentJustified && bounded && !last && !paragraphLast) {
      if (CTLineRef justified = CTLineCreateJustifiedLine(line, 1.0, maxWidth)) {
        CFRelease(line);
        line = justified;
      }
    }
    CGFloat ascent = 0, descent = 0, leading = 0;
    CGFloat width = CTLineGetTypographicBounds(line, &ascent, &descent, &leading);
    width -= CTLineGetTrailingWhitespaceWidth(line);
    // Fixed line height from the paragraph style, if any (min == max).
    CGFloat fixed = 0;
    CFRange r = CTLineGetStringRange(line);
    CTParagraphStyleRef style = (CTParagraphStyleRef)CFAttributedStringGetAttribute(
        layout.string, r.location, kCTParagraphStyleAttributeName, nullptr);
    if (style != nullptr) {
      CTParagraphStyleGetValueForSpecifier(style, kCTParagraphStyleSpecifierMinimumLineHeight, sizeof(fixed), &fixed);
    }
    CGFloat natural = std::ceil(ascent + descent + leading);
    CGFloat height = fixed > 0 ? fixed : natural;
    // Glyphs centred in a fixed line box, as React Native iOS centres them.
    CGFloat baseline = y + (height - (ascent + descent)) / 2 + ascent;
    if (fixed <= 0) {
      baseline = y + ascent;
    }
    layout.lines.push_back({line, CGPointMake(0, baseline), width, rightToLeftAt(layout.string, r.location, paragraph), y, height});
    widest = std::max(widest, width);
    y += height;
    at += count;
    if (maxLines > 0 && (int)layout.lines.size() >= maxLines) {
      break;
    }
  }
  CFRelease(typesetter);
  layout.size = CGSizeMake(std::min(widest, maxWidth), y);
  return layout;
}

// Each run's line through, half its font's x-height above the baseline at `baseline`, the
// underline's thickness and in the underline's colour, or the text's: a double one is two lines,
// and a dotted or dashed one is stroked in that pattern.
static void drawStrikethroughs(CTLineRef line, CGContextRef context, CGPoint baseline) {
  CFArrayRef runs = CTLineGetGlyphRuns(line);
  for (CFIndex i = 0; i < CFArrayGetCount(runs); i++) {
    auto run = (CTRunRef)CFArrayGetValueAtIndex(runs, i);
    CFDictionaryRef attributes = CTRunGetAttributes(run);
    auto styleNumber = (CFNumberRef)CFDictionaryGetValue(attributes, kStrikethroughStyle);
    auto font = (CTFontRef)CFDictionaryGetValue(attributes, kCTFontAttributeName);
    if (styleNumber == nullptr || font == nullptr) {
      continue;
    }
    int32_t style = 0;
    CFNumberGetValue(styleNumber, kCFNumberSInt32Type, &style);
    auto color = (CGColorRef)CFDictionaryGetValue(attributes, kCTUnderlineColorAttributeName);
    if (color == nullptr) {
      color = (CGColorRef)CFDictionaryGetValue(attributes, kCTForegroundColorAttributeName);
    }
    // The run as drawn: its first glyph's position on the line and its advance, whatever direction
    // the run or the line goes.
    if (CTRunGetGlyphCount(run) == 0) {
      continue;
    }
    CGPoint first = CGPointZero;
    CTRunGetPositions(run, CFRangeMake(0, 1), &first);
    CGFloat left = first.x;
    CGFloat width = CTRunGetTypographicBounds(run, CFRangeMake(0, 0), nullptr, nullptr, nullptr);
    CGFloat thickness = std::max<CGFloat>(CTFontGetUnderlineThickness(font), 1);
    CGFloat middle = baseline.y - CTFontGetXHeight(font) / 2;
    bool twice = (style & 0xff) == kCTUnderlineStyleDouble;
    CGContextSaveGState(context);
    if (color != nullptr) {
      CGContextSetStrokeColorWithColor(context, color);
    }
    CGContextSetLineWidth(context, thickness);
    if (style & kCTUnderlinePatternDot) {
      CGFloat dots[] = {thickness, thickness * 2};
      CGContextSetLineDash(context, 0, dots, 2);
    } else if (style & kCTUnderlinePatternDash) {
      CGFloat dashes[] = {thickness * 4, thickness * 2};
      CGContextSetLineDash(context, 0, dashes, 2);
    }
    for (CGFloat y : twice ? std::vector<CGFloat>{middle - thickness, middle + thickness} : std::vector<CGFloat>{middle}) {
      CGContextMoveToPoint(context, baseline.x + left, y);
      CGContextAddLineToPoint(context, baseline.x + left + width, y);
    }
    CGContextStrokePath(context);
    CGContextRestoreGState(context);
  }
}

// How far right of the box's left edge a line starts: its paragraph's alignment in a box this wide.
static CGFloat lineOffset(const TextLayout &layout, const TextLine &l, CGFloat boxWidth) {
  CFRange r = CTLineGetStringRange(l.line);
  CTTextAlignment alignment = kCTTextAlignmentNatural;
  CTParagraphStyleRef style = r.length > 0
      ? (CTParagraphStyleRef)CFAttributedStringGetAttribute(
            layout.string, r.location, kCTParagraphStyleAttributeName, nullptr)
      : nullptr;
  if (style != nullptr) {
    CTParagraphStyleGetValueForSpecifier(style, kCTParagraphStyleSpecifierAlignment, sizeof(alignment), &alignment);
  }
  CGFloat x = 0;
  if (alignment == kCTTextAlignmentCenter) {
    x = (boxWidth - l.width) / 2;
  } else if (alignment == kCTTextAlignmentRight) {
    x = boxWidth - l.width;
  } else if (alignment == kCTTextAlignmentJustified && l.rightToLeft) {
    // A justified paragraph's last line follows the paragraph's direction.
    x = boxWidth - l.width;
  }
  return x;
}

void applyFontSmoothing(CGContextRef context, FontSmoothing smoothing) {
  if (smoothing != FontSmoothing::Auto) {
    CGContextSetShouldSmoothFonts(context, false);
  }
  if (smoothing == FontSmoothing::None) {
    CGContextSetShouldAntialias(context, false);
  }
}

void drawText(const TextLayout &layout, CGContextRef context, CGPoint origin, CGFloat boxWidth, FontSmoothing smoothing) {
  CGContextSaveGState(context);
  applyFontSmoothing(context, smoothing);
  // The view is flipped; glyphs are drawn with an inverted text matrix rather than by flipping
  // the whole context, so line origins stay top-down.
  CGContextSetTextMatrix(context, CGAffineTransformMakeScale(1, -1));
  for (const auto &l : layout.lines) {
    CGFloat x = lineOffset(layout, l, boxWidth);
    CGContextSetTextPosition(context, origin.x + x, origin.y + l.origin.y);
    CTLineDraw(l.line, context);
    drawStrikethroughs(l.line, context, CGPointMake(origin.x + x, origin.y + l.origin.y));
  }
  CGContextRestoreGState(context);
}

facebook::react::Size CoreTextMeasurer::measure(
    const AttributedString &text,
    const ParagraphAttributes &paragraph,
    facebook::react::Float maxWidth) const {
  @autoreleasepool {
    auto layout = layoutText(text, paragraph, maxWidth);
    return {static_cast<facebook::react::Float>(layout.size.width), static_cast<facebook::react::Float>(layout.size.height)};
  }
}

LinesMeasurements CoreTextMeasurer::lines(
    const AttributedString &text,
    const ParagraphAttributes &paragraph,
    facebook::react::Float width) const {
  @autoreleasepool {
    // The slack drawing gives the width Yoga rounded (NGNView's drawRect:), so the lines match.
    auto layout = layoutText(text, paragraph, width + 0.5);
    CFStringRef string = layout.string ? CFAttributedStringGetString(layout.string) : nullptr;
    LinesMeasurements lines;
    for (const auto &l : layout.lines) {
      CGFloat ascent = 0, descent = 0, leading = 0;
      CTLineGetTypographicBounds(l.line, &ascent, &descent, &leading);
      CFRange range = CTLineGetStringRange(l.line);
      NSString *lineText = string ? (__bridge NSString *)string : @"";
      lineText = [lineText substringWithRange:NSMakeRange(range.location, range.length)];
      CGFloat capHeight = 0, xHeight = 0;
      CFArrayRef runs = CTLineGetGlyphRuns(l.line);
      if (CFArrayGetCount(runs) > 0) {
        auto font = (CTFontRef)CFDictionaryGetValue(
            CTRunGetAttributes((CTRunRef)CFArrayGetValueAtIndex(runs, 0)), kCTFontAttributeName);
        if (font != nullptr) {
          capHeight = CTFontGetCapHeight(font);
          xHeight = CTFontGetXHeight(font);
        }
      }
      lines.emplace_back(
          std::string(lineText.UTF8String),
          facebook::react::Rect{{static_cast<Float>(lineOffset(layout, l, width)), static_cast<Float>(l.top)}, {static_cast<Float>(l.width), static_cast<Float>(l.height)}},
          static_cast<Float>(descent),
          static_cast<Float>(capHeight),
          static_cast<Float>(l.origin.y - l.top),
          static_cast<Float>(xHeight));
    }
    return lines;
  }
}

} // namespace ngn

