---
__default__: patch
---

On macOS and Linux, AsyncStorage no longer loses every stored value when its storage file cannot be read.

A storage file that was cut short, held something other than a database, or could not be opened was read as an empty database, and the next `setItem`, `mergeItem` or `removeItem` replaced it with only the keys it set, and reported success. Those calls now fail with nothing written, and the file is read again on the next call. An empty file is still an empty database.
