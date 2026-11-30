---
__default__: patch
---

A `<modal [visible]="false">` made with a routed page no longer presents for a moment as the page opens.

A router outlet makes a page with `createComponent`, so the page's views are in the tree before its bindings have run. A commit landing in between read the modal's unset `visible` as showing, and the host presented it, empty, for that one commit: on macOS an empty window flashed up. A modal now starts hidden, and its `visible` binding's first value says whether it shows.
