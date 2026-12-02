---
__default__: patch
---

A list whose rows have the same classes is styled faster when it first renders or is restyled as a whole: a list of 300 rows styled with common Tailwind utilities commits its first frame in about 33 ms instead of 45 ms in the Node benchmark. Elements that a selector such as `:nth-child()`, `:first-child`, `+`, `~`, `:has()` or `:empty` can match are styled as before, and the rest of the app still gets the speed-up: a Tailwind `space-y-*` or `divide-*` rule slows only the children of the element that has the class. A rule of that kind that names no class, id, element or attribute, such as `:nth-child(odd)` or `* + *`, turns the speed-up off for every element its stylesheet applies to.
