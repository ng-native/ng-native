import { Component, signal } from '@angular/core';
import { BenchState, Row } from './rows';

@Component({
  selector: 'app-root',
  template: `
    <div class="page">
      <span class="header">{{ appId }} benchmark</span>
      <div class="list">
        @for (row of rows(); track row.id) {
          <div class="row tint{{ row.id % 3 }}" [class.selected]="row.id === selected()">
            <span class="id">{{ row.id }}</span>
            <span class="label">{{ row.label }}</span>
          </div>
        }
      </div>
    </div>
  `,
})
export class App {
  readonly appId = appId();
  protected readonly rows = signal<readonly Row[]>([]);
  protected readonly selected = signal<number | null>(null);

  render(state: BenchState): void {
    this.rows.set(state.rows);
    this.selected.set(state.selected);
  }
}

/** `?app=electron` from the Electron shell; the Tauri shell is recognised by its injected IPC. */
export function appId(): string {
  const fromQuery = new URLSearchParams(location.search).get('app');
  if (fromQuery) return fromQuery;
  return '__TAURI_INTERNALS__' in window ? 'tauri' : 'web';
}
