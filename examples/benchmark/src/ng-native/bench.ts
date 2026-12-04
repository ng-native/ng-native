import { Component, inject, signal } from '@angular/core';
import { SafeAreaProvider, SafeAreaView, ScrollView, Text, View } from '@ng-native/components';
import { AppWindows } from '@ng-native/device';
import { Platform } from 'react-native';
import { runClient, type Row, type State } from '../workload.ts';

/**
 * The benchmark screen, written the way an ng-native app is: two signals for the state, a keyed
 * `@for`, and the look in the component's CSS, with a row's tint and selection as classes.
 */
@Component({
  selector: 'bench-root',
  imports: [SafeAreaProvider, SafeAreaView, ScrollView, Text, View],
  template: `
    <safe-area-provider>
      <safe-area-view class="page">
        <text class="header">ng-native benchmark</text>
        <scroll-view class="list">
          @for (row of rows(); track row.id) {
            <view class="row tint-{{ row.id % 3 }}" [class.selected]="row.id === selected()">
              <text class="id">{{ row.id }}</text>
              <text class="label">{{ row.label }}</text>
            </view>
          }
        </scroll-view>
      </safe-area-view>
    </safe-area-provider>
  `,
  styles: `
    :host {
      flex: 1;
    }
    .page {
      flex: 1;
      padding: 12px;
      background-color: #000000;
    }
    .header {
      color: #ffffff;
      font-size: 13px;
      margin-bottom: 8px;
    }
    .list {
      flex: 1;
    }
    .row {
      flex-direction: row;
      padding: 6px 10px;
      border-radius: 8px;
      margin-bottom: 4px;
    }
    .tint-0 {
      background-color: #1c1c1e;
    }
    .tint-1 {
      background-color: #232326;
    }
    .tint-2 {
      background-color: #2a2a33;
    }
    .row.selected {
      background-color: #0a84ff;
    }
    .id {
      width: 60px;
      color: #8e8e93;
      font-size: 12px;
    }
    .label {
      color: #e5e5ea;
      font-size: 12px;
    }
  `,
})
export class Bench {
  private readonly windows = (Platform.OS as string) === 'macos' ? inject(AppWindows) : null;

  protected readonly rows = signal<readonly Row[]>([]);
  protected readonly selected = signal<number | null>(null);

  constructor() {
    void runClient({
      app: 'ng-native',
      render: (state) => this.show(state),
      quit: () => this.windows?.quit(),
    });
  }

  private show(state: State): void {
    this.rows.set(state.rows);
    this.selected.set(state.selected);
  }
}
