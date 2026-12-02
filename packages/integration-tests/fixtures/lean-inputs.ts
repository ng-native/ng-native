import { Component, type SimpleChanges, computed, signal, viewChild } from '@angular/core';
import { ControlBase, Pressable } from '../../components/src/pressable.ts';
import { Text } from '../../components/src/text.ts';
import { View } from '../../components/src/view.ts';

/** A control of an app's own, which reads what changed as a subclass may. */
@Component({ selector: 'lean-button', template: '<ng-content />' })
export class LeanButton extends ControlBase {
  readonly seen: Record<string, unknown>[] = [];
  override ngOnChanges(changes?: SimpleChanges): void {
    const values: Record<string, unknown> = {};
    for (const [name, change] of Object.entries(changes ?? {})) values[name] = change.currentValue;
    this.seen.push(values);
    super.ngOnChanges();
  }
}

/** A row as a list builds it, and the reads of the primitives' inputs an app makes. */
@Component({
  selector: 'x-lean-inputs',
  imports: [LeanButton, Pressable, Text, View],
  template: `
    <view #plain><text #first>row</text></view>
    <pressable #control [disabled]="disabled()" [aria-label]="label()"><text>go</text></pressable>
    <text #counted [numberOfLines]="lines()">{{ lines() }}</text>
    <lean-button disabled delayLongPress="800" aria-checked="mixed" />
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
  readonly ownButton = viewChild.required(LeanButton);
  /** A `computed` over an input, as `PressMenu` has over `disabled`. */
  readonly buttonDisabled = computed(() => this.button().disabled() === true);
}
