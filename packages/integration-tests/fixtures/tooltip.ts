import { Component, signal } from '@angular/core';
import { Pressable } from '../../components/src/pressable.ts';
import { View } from '../../components/src/view.ts';

@Component({
  selector: 'x-tooltip',
  imports: [Pressable, View],
  template: `
    <view testID="view" [tooltip]="words()"></view>
    <pressable testID="button" tooltip="Close"></pressable>
    <view testID="none"></view>
  `,
})
export class Tooltip {
  readonly words = signal<string | undefined>('Hide the sidebar');
}
