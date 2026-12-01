---
__default__: patch
---

The desktop template's README and `AGENTS.md` give Linux packaging commands with the options they need, and say what `app.json` needs first.

`--format deb` stopped for want of `--maintainer`. Every Linux package needs `expo.description`, and a `deb`, an `rpm` or a Flatpak needs `expo.ios.bundleIdentifier`.
