/**
 * The primitives' inputs (`view-base.ts`, `pressable.ts`, `text.ts`) are lean inputs
 * (`components/src/lean-input.ts`): an element that binds none of them holds nothing for them, and
 * reading one is still a call, `pressable.disabled()`, that a `computed` follows as it followed the
 * signal input it replaced. The press outputs (`lean-output.ts`) are made only when listened to.
 */
import assert from 'node:assert/strict';
import { afterEach, before, describe, it } from 'node:test';
import { ErrorHandler, type OutputRef, type Type, type WritableSignal } from '@angular/core';
import { outputToObservable } from '@angular/core/rxjs-interop';
import { cleanup, render, type FakeFabricNode } from '@ng-native/testing';
import { compileFixture } from './compile.ts';

interface Host {
  readonly disabled: WritableSignal<boolean | undefined>;
  readonly label: WritableSignal<string | undefined>;
  readonly lines: WritableSignal<number>;
  readonly shown: WritableSignal<boolean>;
  plain(): object;
  text(): object & { numberOfLines(): number | undefined; pressable(): boolean };
  button(): { disabled(): boolean | undefined; ariaLabel(): string | undefined };
  linesText(): { numberOfLines(): number | undefined };
  tappable(): { press: OutputRef<unknown> & { emit(value: unknown): void } } | undefined;
  buttonDisabled(): boolean;
  ownButton(): { seen: Record<string, unknown>[]; disabled(): boolean | undefined };
}

const all = (nodes: readonly FakeFabricNode[]): FakeFabricNode[] =>
  nodes.flatMap((node) => [node, ...all(node.children)]);

describe('the primitives’ inputs', () => {
  let Fixture: Type<Host>;

  before(async () => {
    const mod = await compileFixture('fixtures/lean-inputs.ts');
    Fixture = mod['LeanInputs'] as Type<Host>;
  });

  afterEach(() => cleanup());

  it('cost an element that binds none of them no state of its own', async () => {
    const app = await render(Fixture);
    const host = app.instance as Host;
    // A signal input is an own property holding a function per instance; a lean input is an
    // accessor on the prototype, and its storage is only made by a first write.
    for (const element of [host.plain(), host.text()]) {
      const def = (element.constructor as { ɵdir?: { inputs: Record<string, unknown> } }).ɵdir;
      const names = Object.entries(def?.inputs ?? {}).map(([name, entry]) =>
        Array.isArray(entry) ? String(entry[0]) : typeof entry === 'string' ? entry : name,
      );
      assert.ok(names.length > 60, `the primitive declares its inputs (${names.length})`);
      const own = new Set(Object.getOwnPropertyNames(element));
      assert.deepEqual(
        names.filter((name) => own.has(name)),
        [],
        'no input is a property of its own',
      );
      assert.ok(
        !Object.getOwnPropertySymbols(element).some((key) => String(key).includes('inputValues')),
        'no input storage before a write',
      );
    }
    // Nor press outputs: a `<text>` nothing listens to makes none (`lean-output.ts`).
    const text = host.text() as Record<string, unknown>;
    for (const name of ['press', 'pressIn', 'pressOut', 'longPress']) {
      assert.ok(!Object.hasOwn(text, name), `no own ${name}`);
      assert.equal(text[`${name}Output`], null, `no ${name} output made`);
    }
  });

  it('read their defaults until bound, and what is bound after', async () => {
    const app = await render(Fixture);
    const host = app.instance as Host;
    assert.equal(host.text().numberOfLines(), undefined);
    assert.equal(host.text().pressable(), false);
    assert.equal(host.linesText().numberOfLines(), 1);

    host.lines.set(3);
    await app.detectChanges();
    assert.equal(host.linesText().numberOfLines(), 3);
    const paragraph = all(app.fabric.committed).find((node) => node.props['numberOfLines'] === 3);
    assert.ok(paragraph, 'the new value reached the node');
  });

  it('are followed by a computed, as a signal input is', async () => {
    const app = await render(Fixture);
    const host = app.instance as Host;
    assert.equal(host.buttonDisabled(), false);

    host.disabled.set(true);
    await app.detectChanges();
    assert.equal(host.buttonDisabled(), true);

    host.disabled.set(false);
    await app.detectChanges();
    assert.equal(host.buttonDisabled(), false);
  });

  it('keep an alias: [aria-label] reads as ariaLabel() and labels the node', async () => {
    const app = await render(Fixture);
    const host = app.instance as Host;
    host.label.set('Go');
    await app.detectChanges();
    assert.equal(host.button().ariaLabel(), 'Go');
    const labelled = all(app.fabric.committed).find(
      (node) => node.props['accessibilityLabel'] === 'Go',
    );
    assert.ok(labelled, 'the label reached the node');

    host.label.set(undefined);
    await app.detectChanges();
    assert.ok(
      !all(app.fabric.committed).some((node) => node.props['accessibilityLabel'] === 'Go'),
      'clearing the input clears the prop',
    );
  });

  it('end their outputs with the element, as output() does', async () => {
    const app = await render(Fixture);
    const host = app.instance as Host;
    const press = host.tappable()!.press;
    let completed = false;
    const heard: unknown[] = [];
    outputToObservable(press).subscribe({
      next: (value) => heard.push(value),
      complete: () => (completed = true),
    });
    press.subscribe((value) => heard.push(`plain ${String(value)}`));
    press.emit('first');
    assert.deepEqual(heard, ['first', 'plain first']);

    host.shown.set(false);
    await app.detectChanges();
    assert.equal(completed, true, 'outputToObservable completes when the element goes');
    press.emit('after');
    assert.deepEqual(
      heard,
      ['first', 'plain first'],
      'no listener hears an emit after the element goes',
    );
    assert.throws(() => press.subscribe(() => {}), /destroyed/, 'a subscribe after it throws');
  });

  it('send a listener’s error to the ErrorHandler, and skip one removed mid-emit', async () => {
    const errors: unknown[] = [];
    const app = await render(Fixture, {
      providers: [
        {
          provide: ErrorHandler,
          useValue: { handleError: (error: unknown) => errors.push(error) },
        },
      ],
    });
    const press = (app.instance as Host).tappable()!.press;
    const heard: string[] = [];
    let second: { unsubscribe(): void } | undefined = undefined;
    press.subscribe(() => {
      heard.push('first');
      second?.unsubscribe();
      throw new Error('boom');
    });
    second = press.subscribe(() => heard.push('second'));
    press.subscribe(() => heard.push('third'));
    press.emit(undefined);
    assert.deepEqual(heard, ['first', 'third']);
    assert.deepEqual(
      errors.map((error) => (error as Error).message),
      ['boom'],
    );
  });

  it('reach a subclass’s ngOnChanges transformed, as a signal input did', async () => {
    const app = await render(Fixture);
    const button = (app.instance as Host).ownButton();
    assert.deepEqual(button.seen, [{ disabled: true, delayLongPress: 800, ariaChecked: 'mixed' }]);
    assert.equal(button.disabled(), true);
  });
});
