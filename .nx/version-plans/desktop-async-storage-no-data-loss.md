---
__default__: patch
---

On macOS and Linux, AsyncStorage no longer loses stored values when its storage file cannot be read, or when `mergeItem` meets JSON it cannot parse.

A storage file that was cut short, held something other than a database, or could not be opened was read as an empty database, and the next `setItem`, `mergeItem` or `removeItem` replaced it with only the keys it set, and reported success. Those calls now fail with nothing written, and the file is read again on the next call. An empty file is still an empty database.

`mergeItem` replaced the whole stored object with the merged one when either held a string with a lone surrogate, as `JSON.stringify` writes for a string cut in the middle of an emoji, or an integer of 2^63 or more. An integer that large now merges, as a number, as `JSON.parse` reads it. A value that cannot be parsed as JSON, stored or merged in, now fails the merge with nothing changed, as AsyncStorage does on iOS and Android, where before it was replaced.
