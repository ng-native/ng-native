---
__default__: patch
---

On iOS, a device-test development build now compiles in the same derived data folder whatever the native fingerprint, so a build with `USE_CCACHE=1` set can reuse what ccache kept from the build of an earlier fingerprint.

The folder was named after the fingerprint, and every compile command carries its path, so ccache found no entry for a build that a changed fingerprint made necessary. The folder is emptied before each build.
