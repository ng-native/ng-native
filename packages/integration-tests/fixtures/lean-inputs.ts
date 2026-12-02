import { Component, computed, signal, viewChild } from '@angular/core';
import { Pressable } from '../../components/src/pressable.ts';
import { Text } from '../../components/src/text.ts';
import { View } from '../../components/src/view.ts';

/** A row as a list builds it, and the reads of the primitives' inputs an app makes. */
@Component({
  selector: 'x-lean-inputs',
  imports: [Pressable, Text, View],
  template: `
    <view #plain><text #first>row</text></view>
    <pressable #control [disabled]="disabled()" [aria-label]="label()"><text>go</text></pressable>
    <text #counted [numberOfLines]="lines()">{{ lines() }}</text>
    @if (shown()) {
      <text #tappable pressable>tap</text>
    }
  `,
})
export class LeanInputs {
  readonly disabled = signal<boolean | undefined>(undefined);
  readonly label = signal<string | undefined>(undefined);
  readonly lines = signal(1);
  readonly shown = signal(true);
  readonly plain = viewChild.required('plain', { read: View });
  readonly text = viewChild.required('first', { read: Text });
  readonly button = viewChild.required('control', { read: Pressable });
  readonly linesText = viewChild.required('counted', { read: Text });
  readonly tappable = viewChild('tappable', { read: Text });
  /** A `computed` over an input, as `PressMenu` has over `disabled`. */
  readonly buttonDisabled = computed(() => this.button().disabled() === true);
}
