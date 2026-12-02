# Benchmark web app

The workload in [WORKLOAD.md](../../WORKLOAD.md) as an Angular 22 web app with plain DOM (`div`,
`span`, one global stylesheet): zoneless, signals, `@for (...; track row.id)`, OnPush by default.
The Electron and Tauri apps both load this one build, so their comparison isolates the runtime.

```sh
cd benchmarks
pnpm install --frozen-lockfile
pnpm --filter bench-web build   # production build into apps/web/dist
```

The app id comes from `?app=<id>` in the URL (the Electron shell passes `?app=electron`), or is
`tauri` when Tauri's IPC global `__TAURI_INTERNALS__` is present. The protocol client in
`src/bench-client.ts` is `harness/reference-client.mjs` ported to TypeScript. `quit` closes the
window in Electron and invokes the Tauri shell's `quit` command in Tauri.

Deviation: a dropped `GET /cmd` long poll is retried instead of failing, since a web view's network
stack may time a held request out; the server keeps the command until a poll collects it.
