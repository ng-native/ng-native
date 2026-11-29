---
__default__: patch
---

A view takes a `tooltip`: the words shown beside the pointer once it rests on the view, so an icon button can say what it is. `<view tooltip="Hide the sidebar">`, and the same on a `<pressable>` or any other element with the view's inputs.

On macOS it is the view's AppKit `toolTip` and on Linux GTK's tooltip text. The web host sets the element's `title`. iOS and Android have no tooltip and ignore it. A view with a tooltip is mounted as a view of its own on the desktop, as one with a cursor or a context menu is.
