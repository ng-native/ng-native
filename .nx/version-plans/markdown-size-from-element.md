---
__default__: patch
---

A `font-size` or `line-height` set on a `<markdown>` element, by a class of the app's, now sizes the document's paragraphs, list markers, list items and table cells, as its `color` already did.

Before, those elements set 16px on a 23px line themselves, so the element's size never reached them. The default is unchanged, and a heading keeps the size of its level. An element whose default class `classes` replaces now takes the document's size where its own class sets none; before it had no size.
