# Findings

What the suite says about ng-native, what was changed because of it, and what is left. The numbers
are in [RESULTS.md](RESULTS.md); every change below was measured against the build without it,
the two run alternately in the same session so the machine's load falls on both.

## Where ng-native stands

- **At rest it is the leanest cross-platform option measured.** On macOS it launches fastest of
  all five apps (153 ms to the first frame), runs as one process, and idles at 32 MB, 0.02% CPU and
  under one wakeup a second: close to SwiftUI's figures, under half of Flutter's memory, against
  Tauri's and Electron's four or five processes and 81 to 92 MB. On iOS it launches and idles as
  React Native does.
- **Building many views at once is where it pays.** Creating 1,000 rows takes about 290 ms on
  macOS (SwiftUI 239, Flutter 70, the web views 13 to 28) and 377 ms on the iOS simulator (React
  Native 236). About half of it is JavaScript: Angular creating the views, and the CSS engine
  resolving and merging each element's style. The rest is the platform mounting native views,
  which SwiftUI and React Native pay too.
- **Small updates are cheap.** Selecting a row and updating every tenth take 10 and 21 ms on macOS,
  under SwiftUI's 12 and 22, and 34 and 55 ms on the iOS simulator, near React Native's 34 and 48
  and 1.7 to 2.4 times SwiftUI's.
- **Moving rows on iOS costs what React Native's does** (swap 544 ms against 548): React Native's
  differ sends a swap of two rows in 1,000 as a removal and reinsertion of every row between them,
  and UIKit mounts each. On macOS the desktop host now collapses that to one reorder (22 ms).
- **On Android it is level with React Native, slower to build and quicker to update.** On a Pixel
  9a, creating 1,000 rows takes 1.5 s against React Native's 1.2 s, while selecting a row, updating
  every tenth and removing one are each 7 to 20% quicker (99, 335 and 330 ms against 125, 376 and
  357). Memory is level: 1,012 MB with 10,000 rows against 987, and 509 MB once empty again after
  the operations against 595. Building rows and small updates take three to four times as long as
  on the iOS simulator (create 1,000 rows 1.5 s against 377 ms, select 99 against 34): the phone's
  CPU more than the platform, as the JavaScript thread is most of that time.

## What was changed, and what it gained

All in release builds, with the operation timed until the main thread has mounted it.

| Change                                                                                                                       | Where                                                                   | Measured                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Inputs made only when bound, not as ~80 signals on every element                                                             | `packages/components` (`lean-input.ts`)                                 | create1k −40% macOS, −30% iOS; 10,000 rows 1.8 → 0.85 GB                                                                                  |
| Press outputs, and `pressed`/`hovered`, made only when used                                                                  | `packages/components` (`lean-output.ts`, `pressable.ts`)                | create1k about −10%, then −3.5%                                                                                                           |
| `KEYBOARD_FOCUS` asked for once per app, menu tokens only where they can be                                                  | `packages/components`                                                   | create1k about −5% (iOS path)                                                                                                             |
| A view inserted among many siblings found without collecting them; sidebar and SVG checks no longer scan or cast every child | `packages/desktop/native`                                               | macOS: a 10,000-row clear no longer leaves seconds of mounting queued; with the row above, create1k −13%                                  |
| Moves within a parent applied as one reorder                                                                                 | `packages/desktop/native` (`mounting-manager.cpp`, `appkit-backend.mm`) | macOS swap 170 → 19 ms                                                                                                                    |
| A garbage collection once idle after many views were removed                                                                 | `packages/fabric` (`idle-collect.ts`)                                   | iOS memory after clearing 10,000 rows 468 → 268 MB                                                                                        |
| Packaged macOS apps launched with malloc's large-block cache off (`LSEnvironment`)                                           | `packages/desktop` (`package.mjs`)                                      | macOS memory after clearing 10,000 rows 336 → 155 MB, after the operations about 400 → 255; no time cost                                  |
| After the idle collection, more collections while Hermes's heap shrinks, each compacting a segment back to the system        | `packages/fabric` (`idle-collect.ts`)                                   | memory after clearing 10,000 rows 149 → 57 MB on macOS and 245 → 150 MB on iOS, after the operations 254 → 146 and 174 → 67; no time cost |
| One copy of RxJS in the bundle                                                                                               | `packages/metro`                                                        | bundle −170 KB                                                                                                                            |
| Style sharing: equivalent elements reuse the rules the first matched                                                         | `packages/fabric/src/css.ts`                                            | a list styled with Tailwind utilities −26% to commit, with component classes −5 to 6% (Node)                                              |
| Style sharing kept on beside sibling and position rules, off only for the elements such a rule can reach                     | `packages/fabric/src/css.ts`                                            | 1,000 Tailwind rows with `space-y-2` and `divide-y` in the sheet: 66 → 10 ms to commit (Node)                                             |

Before and after on the same machine (ng-native, base → now): create1k 583 → 292 ms on macOS
and 582 → 377 ms on iOS; create10k 15.8 → 3.1 s on macOS and 5.9 → 3.8 s on iOS; memory with
10,000 rows 1,823 → 777 MB on macOS and 1,932 → 925 MB on iOS; memory after clearing them on macOS
1,643 → 152 MB.

## What was tried and dropped

Each measured, alternately with the build without it, and dropped for no gain or a loss:

- **Bundle tree shaking** (Expo's experimental flag): 3.80 → 3.24 MB of bytecode, but launch
  unchanged (about 140 ms) and idle memory 1 MB lower. Hermes maps bytecode lazily. Splitting the
  components barrel would gain less.
- **Writing a primitive's default props once per kind of element**: no difference. The cost is the
  prop being there, which native needs.
- **Drawing text on Core Animation's background thread** (macOS): slower, create1k +14% and a
  removal three times as long.
- **Turning off frame-change notifications on Fabric views** (macOS): looked like a faster
  `remove` in one A/B, but three more alternating rounds showed none. `remove` on macOS lands at
  about 20 ms or about 69 ms depending on which frame the mount falls in, with or without it.
- **Angular's full compiler (`ngp`) instead of OXC**: no consistent difference in any operation.
- **A separate engine path for elements never committed**: the update bookkeeping it would skip is
  about 3% of creation.
- **Reusing built props in `mergeProps`**: 3 to 4% at most, keyed on many more inputs than style.
- **Sharing a merge between alike elements in one commit** (`mergedStyle` run once per resolved
  style, its own props, words and what it holds, then copied): Node create1k −17%, but the
  packaged macOS app only −3% on create1k, replace1k and create10k, within the spread of four
  alternating rounds, and +14 MB (+1.8%) at 10,000 rows. Most of create1k on a device is native
  mounting. Kept off for about 250 lines in the engine's busiest path, each new step in
  `mergedStyle` having to say whether it reads around the element. The work is on the
  `perf/css-precompute` branch, with a test committing each case with sharing on and off.
- **View recycling on macOS**: about 14 ms per 1,000 rows, against the risk of one view's state
  leaking into the next.
- **Splitting `<text>` into a plain text and a pressable one**: at most 6.5%, and making the press
  signals lazy took half of that without changing the API. `<text pressable (press)>` stays.
- **Handing freed `malloc` memory back after the idle collection** (macOS,
  `malloc_zone_pressure_relief` after `gc`, at once and a second later): it released 0 MB each
  time. It does not empty the large-block cache that held the memory; turning the cache off at
  launch does (above).
- **Tuning Hermes's collector** (macOS, the host making its runtime with its own `GCConfig`, three
  alternating rounds each, with the heap trimmed as above): an occupancy target of 0.75 instead of
  0.5 left memory after clearing and after the operations where it was and made create10k about 5%
  slower; 0.3 left up to 25 MB more after clearing. Either way the trimmed heap is about 8 MB.
  `ShouldReleaseUnused` is not read by Hermes's collector (Hades) in this version, the initial heap
  size and the young-generation options only change start-up, and the maximum is only a cap.

Checked and found nothing to fix: change detection runs once per operation; the release bundle has
`ngDevMode` off; the Linux host's insert walk is a linked list in C and its removal is cheap.

Style sharing and selectors that ask about siblings or position (`:nth-child`, `+`, `~`, `:has()`,
Tailwind's `space-*` or `divide-*`): each such rule is narrowed to a class, id, element name or
attribute its element, its parent or an element over it must have, and only elements with it are
matched on their own. What is left: the children such a rule does reach are still matched one by
one (a list that is itself `divide-y` commits as without sharing), and a rule naming nothing, such
as `:nth-child(odd)` or `* + *`, still turns sharing off for its sheet.

## Fixed in the benchmark itself

- **The frame wait.** ng-native and React Native commit on the JavaScript thread and mount on the
  main thread afterwards, and `requestAnimationFrame` does not wait for the mount: a change the main
  thread took seconds to mount read as done in milliseconds. Both now wait for a round trip through
  the main thread (`AppState.getCurrentAppState`, which the desktop host now answers from its main
  thread, as iOS does).
- **App Nap and the lock screen.** A window macOS thinks nobody sees has its timers throttled after
  a few idle seconds, and behind the lock screen a web view draws nothing: the harness turns App Nap
  off for every app and refuses to run with the screen locked.

## What is left

- **Android drawing, in React Native 0.88.** Every change to a view with many children makes
  Android record that view's drawing again, and React Native 0.88's `ReactViewGroup.drawChild` asks
  every sibling for a blend mode for each child it draws: about a million lookups for a list of
  1,000 rows, about two thirds of the recording. Replacing the view to skip it took `remove` from
  265 to 125 ms and `update10th` from 285 to 150 on the Pixel, but it replaces the view behind
  every element of every app, so it stays out of ng-native. React Native 0.89 fixes it
  (facebook/react-native#59016), which arrives with Expo SDK 59 and needs no change here.
- **Android creation (1.5 s against React Native's 1.2 s).** Most of it is the JavaScript thread,
  and 72% of that is Hermes running ng-native's and Angular's code, against 11% in React Native's
  commit and layout. It is the same work as iOS creation below, on a slower CPU.

- **iOS creation (377 ms against React Native's 236).** The remaining JavaScript is spread thin:
  Angular's view creation about a quarter, the CSS engine's reconcile, resolve and merge about
  three fifths, with no single piece over about 10%. Closing it means doing less per element in
  the engine, not another cache.
- **macOS mounting.** Drawing text and committing layers is about a quarter of the main thread's
  work when a list is built, and AppKit's own `removeFromSuperview` grows with the number of
  siblings. Both are AppKit's, and SwiftUI pays the first.
- **Memory after work.** What was left on macOS after clearing a list was mostly freed memory
  `malloc` kept: React Native's differ builds the mutations of a 10,000-row commit in one vector
  that doubles to 46 MB, and macOS's allocator cached each freed block. The packaged app now turns
  that cache off. Hermes's heap, which kept the 116 MB it grew to, is now trimmed to about 8 MB once
  idle. What remains is about 25 MB of `malloc` and, after the operations in most runs, with or
  without the trimming, 100 MB that `footprint` lists as owned but unmapped, in 6,435
  regions of 16 KB, with no view or layer of the cleared rows still alive: about what one row's
  text layer needs to draw, so likely layer backing stores the window server has not yet let go.
