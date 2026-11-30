---
title: What each OS has
summary: Each desktop API and macOS input, and what it does on every OS.
---

# What each OS has

The desktop APIs and macOS inputs, and what each does on every OS.

- **Available** - the API works on that OS, subject to any conditions in the details.
- **Unavailable** - the feature does not work on that OS. A service's `available()` can still be
  `true`, such as where the OS has the service but not that one call. Where `available()` is
  `false`, see the service's page for what its calls do.
- **Ignored** - the input has no effect.
- **Inert** - the element draws nothing.
- **Details** - open an underlined icon to read a requirement, limitation or fallback.

<!-- os-support -->

Each service's own page says the same for that service. The services from `@ng-native/expo` work
on macOS through the desktop host where their pages say so.
