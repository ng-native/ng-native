---
__default__: patch
---

In `@ng-native/web-compat`, `setHTML` and the other safe HTML methods now remove a `javascript:` URL with control characters before it.

A browser's URL parser drops those characters, so such a URL still runs a script. Only whitespace was looked past before, and the link was kept.

Text and `<markdown>` no longer block the app for seconds over a very long run of spaces, or of line breaks in `<markdown>`'s raw HTML. Nor does a URL `@ng-native/web-compat` reads over a long run of control characters, where the runtime's `URL` is not the URL Standard's.

The CSS compiler no longer slows down exponentially over a run of comments in a rule, nor the ESLint plugin over one at the start of a file. A negative written out on a property that takes none, such as `width: -4px`, is now refused between comments as it is without them, where it could compile to 0. A file with code between a comment and its `'use dom'` is now linted as any other file, where it could be taken for a DOM component.
