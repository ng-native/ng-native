---
__default__: patch
---

`ui-bottom-sheet` takes a `scrimColor` input, the colour of the scrim that dims the screen behind the sheet on Android, such as a stronger one in dark mode or behind a sheet opened from another.

It is Compose's `scrimColor`, converted as any colour is, and unset it leaves Material's default scrim. iOS takes no notice of it: SwiftUI has no scrim colour for a sheet. The sheet's own colour on Android is still `backgroundColor`, which `ui-bottom-sheet` already passes as Compose's `containerColor`.
