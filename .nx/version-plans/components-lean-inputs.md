---
__default__: patch
---

`<view>`, `<text>` and the other primitives cost less to create and hold: their inputs, their press outputs and a touchable's `pressed` and `hovered` signals are made only when an element binds, listens to or reads them, instead of on every element. Creating 1,000 rows of a view and two texts takes about 40% less time on macOS and 30% less on the iOS simulator, and those rows take about half the memory.

Reading an input is still a call, `view.accessibilityLabel()`, and a `computed`, a template or an `effect` still follows it. The value it reads is no longer an Angular `InputSignal`, so passing one where a `Signal` is typed, such as to `toObservable`, no longer type-checks: call it inside a `computed` instead.
