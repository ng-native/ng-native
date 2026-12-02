---
__default__: minor
---

`<view>`, `<text>` and the other primitives cost less to create and hold, because their inputs, their press outputs and a touchable's `pressed` and `hovered` signals are made only when an element binds, listens to or reads them, and the inputs of `ViewBase`, `TouchableBase` and `Text` are no longer Angular signals.

Creating 1,000 rows of a view and two texts takes about 40% less time on macOS and 30% less on the iOS simulator, and those rows take about half the memory.

Reading one of these inputs is still a call on its element, `view.accessibilityLabel()`, and a `computed`, a template or an `effect` still follows it. What breaks:

- The reader is no longer an `InputSignal`: `isSignal()` is false for it, and passing it where a `Signal` is typed, such as to `toObservable`, no longer type-checks. Wrap it instead: `toObservable(computed(() => view.accessibilityLabel()))`.
- The reader must be called on its element. One taken off it (`const read = view.accessibilityLabel; read()`, or `computed(view.accessibilityLabel)`) throws a `TypeError`.
- `press`, `pressIn`, `pressOut` and `longPress` are an `OutputRef`, no longer an `OutputEmitterRef`, so passing one where an `OutputEmitterRef` is typed, such as to `outputListened` from `@ng-native/device`, no longer type-checks. Subscribing, `outputToObservable` and template listeners work as before.
- A class extending `ViewBase`, `TouchableBase` or `ControlBase` cannot redeclare one of these inputs with `input()`.
