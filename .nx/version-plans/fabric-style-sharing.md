---
__default__: patch
---

A list whose rows have the same classes is styled faster when it first renders or is restyled as a whole. In the Node benchmark, a list of 300 rows commits its first frame in about 36 ms instead of 47 ms when styled with common Tailwind utilities, and in about 54 ms instead of 67 ms with composed ones, and is restyled for dark mode in about 28 ms instead of 32 ms. Elements that a selector such as `:nth-child()`, `:first-child`, `+`, `~`, `:has()` or `:empty` can match are styled as before, and the rest of the app still gets the speed-up: a Tailwind `space-y-*` or `divide-*` rule slows only the children of the element that has the class. A rule of that kind that does not require a particular class, id, element name or attribute of the element it styles or of an element over it, such as `:nth-child(odd)`, `* + *` or `.a ~ *`, turns the speed-up off for every element its stylesheet applies to.
