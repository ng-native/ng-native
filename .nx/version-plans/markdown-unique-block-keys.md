---
__default__: patch
---

A `<markdown>` document no longer gives two of its blocks the same key, so a streaming one no longer logs Angular's `NG0955` duplicate-key warning in a development build when a chunk ends a paragraph and starts the next.

Before, a block that changed could take the key of a block drawn already while another block took it too. A later edit that removed a block could then draw an image again in the view of another image and destroy the image's own view.
