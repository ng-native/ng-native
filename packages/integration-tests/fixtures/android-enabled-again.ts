import { Component, signal } from '@angular/core';
import { Pressable } from '../../components/src/pressable.ts';
import { Text } from '../../components/src/text.ts';
import { TextInput } from '../../components/src/text-input.ts';
import { View } from '../../components/src/view.ts';

/** A component of an app's own: its host commits a view, with none of the primitives' inputs. */
@Component({ selector: 'x-plain', template: '<ng-content />' })
export class Plain {}

/** A host whose view is disabled by `enabled`, as a switch's and a refresh control's are. */
@Component({ selector: 'x-not-enabled', template: '', host: { '[enabled]': 'false' } })
export class NotEnabled {}

/** A host whose view is disabled by `disabled`, as a switch's and a text's are. */
@Component({ selector: 'x-disabled', template: '', host: { '[disabled]': 'true' } })
export class Disabled {}

/** An element disabled in each way one can be, and enabled again by that going away. */
@Component({
  selector: 'x-android-enabled-again',
  imports: [Disabled, NotEnabled, Plain, Pressable, Text, TextInput, View],
  template: `
    <pressable testID="pressable" [disabled]="off()"><text>Go</text></pressable>
    <pressable testID="selected" [disabled]="off()" aria-selected="true"></pressable>
    <view testID="aria" [aria-disabled]="off() || undefined"></view>
    <view testID="state" [accessibilityState]="off() ? { disabled: true } : undefined"></view>
    <view
      testID="undefined"
      [accessibilityState]="{ disabled: off() || undefined, busy: true }"
    ></view>
    <x-plain testID="plain" [attr.aria-disabled]="off() ? 'true' : null"></x-plain>
    <text-input testID="field" [disabled]="off()" />
    <text-input testID="readonly" [disabled]="off()" readonly />
    <x-not-enabled testID="enabled" [attr.aria-disabled]="off() || null"></x-not-enabled>
    <x-disabled testID="disabled" [attr.aria-disabled]="off() || null"></x-disabled>
    <view testID="still" [accessibilityState]="{ disabled: true, busy: off() }"></view>
    <pressable testID="never"></pressable>
    <view testID="expanded" [aria-expanded]="off() || undefined"></view>
  `,
})
export class AndroidEnabledAgain {
  readonly off = signal(false);
}
