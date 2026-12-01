---
__default__: patch
---

On Android, a text's `maxFontSizeMultiplier` now caps its line height as it caps its font size, so capped text at a large system text size is no longer drawn in a line box too tall for it.

React Native's Android text scales `lineHeight` by the whole system text size while it caps `fontSize`, so at a text size of 3.2 an 11 point text capped at 1.25 with a 15 point line height got a 48 point line box and drew its letters below a short box. The engine now commits a line height that Android scales to the capped size, for a line height set inline or by a class (in points or unitless), for one a nested text inherits, with the cap taken from the text or the nearest text around it, and following the cap or the system text size changing. iOS already capped the line height natively and is unchanged. A `text-input`'s line height is not changed.
