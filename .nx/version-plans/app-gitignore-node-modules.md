---
__default__: patch
---

A new app from `@ng-native/schematics` or `@ng-native/nx` ignores its own `node_modules/`, where Vite and Vitest keep their caches.

In an Angular CLI workspace the root `.gitignore` covers only the root's `node_modules`, so running an app's tests left `projects/native/node_modules` untracked. An app generated earlier can add `node_modules/` to its own `.gitignore`.
