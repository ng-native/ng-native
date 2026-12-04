import { provideZonelessChangeDetection } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { App } from './app';
import { runClient } from './bench-client';

interface TauriInternals {
  invoke(cmd: string): Promise<unknown>;
}

function quit(): void {
  const tauri = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (tauri) void tauri.invoke('quit');
  else window.close();
}

bootstrapApplication(App, { providers: [provideZonelessChangeDetection()] })
  .then((ref) => {
    const app = ref.components[0].instance as App;
    return runClient(app.appId, (state) => app.render(state), quit);
  })
  .catch((error: unknown) => console.error(error));
