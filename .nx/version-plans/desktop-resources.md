---
__default__: patch
---

A macOS or Linux desktop app can ship files inside its package with the `@ng-native/desktop` plugin's `resources` option, and run a program among them.

Each resource is copied into the `.app` or the Linux package, and a dev run links to it. `{os}` and `{arch}` in its `from` take a build per target. In `capabilities.spawn`, a program or a literal argument that starts with `{resources}/` is a file among them, wherever the app is installed, and `Processes.resources` is their folder. On macOS `package` signs each Mach-O file among them before the app, keeping the entitlements it is signed with but `get-task-allow`. A Mac App Store build still spawns nothing.

An rpm no longer installs build id links, which two packages that ship the same program would both own.
