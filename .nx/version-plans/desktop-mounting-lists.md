---
__default__: patch
---

The desktop host mounts long lists faster. On macOS, putting a view among many siblings no longer looks through all of them, and on macOS and Linux nothing else on each insert or remove scans every child of the parent or checks a view that is not an SVG's as if it were. On macOS, building and clearing 10,000 rows no longer leaves the main thread busy for tens of seconds after the app has moved on, holding those rows' memory meanwhile.

On macOS, children that a change moves within their parent stay where they are and are put in their new order in one step. React Native's differ moves a row by taking out and putting back every row between its old place and its new one, so swapping the second and the second-to-last rows of a list of 1,000 took about 170 ms and now takes about 20.

`AppState.getCurrentAppState` now answers from the main thread on macOS and Linux, as it does on iOS, so its answer comes after the views of earlier changes are mounted.
