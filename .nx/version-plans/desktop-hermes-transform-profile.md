---
__default__: patch
---

On macOS and Linux, a bundle is compiled for Hermes, the engine the desktop host runs, as an iOS or Android bundle already is. Before, nothing named the engine for a desktop bundle, so Expo's Babel preset compiled it for an engine without named capture groups and numbered each regular expression's groups one literal at a time. A pattern a library puts together from several literals at run time then had a back-reference pointing at the wrong group: `marked` stopped reading bold, italic and strikethrough after inline code in a paragraph, so `<markdown>` drew `**bold**` with its asterisks.

Class fields, private methods and the other syntax Hermes runs as written are no longer compiled down in a desktop bundle either. A request that names an engine keeps it.
