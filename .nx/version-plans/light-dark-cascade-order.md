---
__default__: patch
---

In the dark scheme, a later rule with a `light-dark()` in it now beats an earlier one of the same specificity, as in a browser.

Before, when two rules both used `light-dark()`, the earlier rule's dark colour beat a plain colour the later rule set for the same property in the dark scheme. A `.danger { color: red; background-color: light-dark(…) }` after a `.card { color: light-dark(black, white) }`, for example, left the text white in dark mode. This applied to global, component and host sheets alike.
