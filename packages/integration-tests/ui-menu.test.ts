/**
 * `ui-menu` on both platforms. SwiftUI's `Menu` opens itself from its label; Compose has no menu
 * that hangs off a button, so on Android the same template is a button that opens a Material
 * dropdown menu, an item for each button written in the menu.
 */
import assert from 'node:assert/strict';
import { afterEach, before, describe, it } from 'node:test';
import type { Type, WritableSignal } from '@angular/core';
import { registerPlatformComponents } from '@ng-native/fabric';
import { registerExpoUiViews } from '@ng-native/expo';
import { cleanup, fireEvent, render, screen, type FakeFabricNode } from '@ng-native/testing';
import { provideInteractionObserver, type InteractionEvent } from '@ng-native/components';
import { compileFixture } from './compile.ts';

interface Sort {
  sorted: string[];
  bySize: WritableSignal<boolean>;
}

let mod: Record<string, unknown>;
before(async () => {
  mod = await compileFixture('fixtures/ui-menu.ts');
});

afterEach(() => {
  cleanup();
  registerPlatformComponents('ios');
  registerExpoUiViews('ios');
});

const flatten = (nodes: readonly FakeFabricNode[]): FakeFabricNode[] =>
  nodes.flatMap((node) => [node, ...flatten(node.children)]);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const is = (node: FakeFabricNode, view: string) => node.viewName.endsWith(`_${view}`);

async function boot(platform: 'ios' | 'android', fixture: string) {
  registerPlatformComponents(platform);
  registerExpoUiViews(platform);
  const heard: InteractionEvent[] = [];
  const rendered = await render(mod[fixture] as Type<unknown>, {
    providers: [provideInteractionObserver((event) => heard.push(event))],
  });
  return { ...rendered, heard };
}

/** The menu's parts on Android: the trigger, the items slot and what it holds, as rows. */
function android(id: string) {
  // Looked up each time: a commit replaces the nodes.
  const menu = () => screen.getByTestId(id);
  const items = () => menu().children.find((node) => node.props['slotName'] === 'items');
  const trigger = () => menu().children.find((node) => is(node, 'Button'));
  const text = (node: FakeFabricNode) =>
    flatten([node]).find((child) => is(child, 'TextView'))?.props['text'];
  const rows = () =>
    (items()?.children ?? []).map((row) => {
      if (is(row, 'HorizontalDividerView')) return '---';
      const label = String(text(row));
      return row.props['enabled'] === false ? `(${label})` : label;
    });
  const item = (label: string) =>
    items()!.children.find((row) => is(row, 'DropdownMenuItemView') && text(row) === label)!;
  return { menu, items, trigger, rows, item, text };
}

describe('a menu on Android', () => {
  it('draws the label as a button that opens a dropdown of the buttons', async () => {
    await boot('android', 'UiMenuSort');
    const { menu, trigger, rows, text } = android('sort');
    assert.ok(is(menu(), 'DropdownMenuView'), menu().viewName);
    assert.equal(text(trigger()!), 'Sort', 'the label, on the trigger');
    assert.deepEqual(rows(), ['Name', 'Date']);
    assert.equal(menu().props['expanded'], false, 'closed until pressed');

    await fireEvent(trigger()!, 'buttonPressed', {});
    assert.equal(menu().props['expanded'], true);
  });

  it('presses the button an item is drawn for, and closes', async () => {
    const { instance } = await boot('android', 'UiMenuSort');
    const { menu, trigger, item } = android('sort');
    await fireEvent(trigger()!, 'buttonPressed', {});
    await fireEvent(item('Date'), 'itemPressed', {});
    await settle();
    assert.deepEqual((instance as Sort).sorted, ['date']);
    assert.equal(menu().props['expanded'], false);
  });

  it('closes when the menu asks to be dismissed', async () => {
    await boot('android', 'UiMenuSort');
    const { menu, trigger } = android('sort');
    await fireEvent(trigger()!, 'buttonPressed', {});
    await fireEvent(menu(), 'dismissRequest', {});
    assert.equal(menu().props['expanded'], false);
  });

  it('adds and takes away an item as its button comes and goes', async () => {
    const { instance, fixture } = await boot('android', 'UiMenuSort');
    const { rows, item } = android('sort');
    (instance as Sort).bySize.set(true);
    fixture.detectChanges();
    await settle();
    assert.deepEqual(rows(), ['Name', 'Date', 'Size']);
    await fireEvent(item('Size'), 'itemPressed', {});
    await settle();
    assert.deepEqual((instance as Sort).sorted, ['size']);

    (instance as Sort).bySize.set(false);
    fixture.detectChanges();
    await settle();
    assert.deepEqual(rows(), ['Name', 'Date']);
  });

  it('sets sections apart by dividers under their titles, greys a disabled button, and ends on an item', async () => {
    await boot('android', 'UiMenuSections');
    const { rows } = android('file');
    assert.deepEqual(rows(), [
      'New',
      '---',
      '(Edit)',
      'Copy',
      '(Paste)',
      '---',
      'Export',
      '---',
      'Share',
      '---',
      'Delete',
    ]);
  });

  it('follows a section title as it changes', async () => {
    const { instance, fixture } = await boot('android', 'UiMenuSections');
    const { rows } = android('file');
    (instance as { title: WritableSignal<string> }).title.set('');
    fixture.detectChanges();
    await settle();
    assert.deepEqual(rows().slice(0, 4), ['New', '---', 'Copy', '(Paste)'], 'no title, no heading');
  });

  it('draws a label slot inside the trigger', async () => {
    await boot('android', 'UiMenuLabelSlot');
    const { trigger, rows } = android('more');
    assert.ok(
      flatten([trigger()!]).some((node) => node.props['nativeID'] === 'more-label'),
      'the slot, in the button',
    );
    assert.deepEqual(rows(), ['Archive']);
  });

  it('gives the trigger the accessibility label', async () => {
    await boot('android', 'UiMenuSort');
    const { trigger } = android('sort');
    assert.deepEqual(trigger()!.props['modifiers'], [
      { $type: 'semantics', contentDescription: 'Sort the list' },
    ]);
  });

  it('reports a press on an item as one click on its button, and none for the trigger', async () => {
    const { heard } = await boot('android', 'UiMenuSort');
    const { trigger, item } = android('sort');
    await fireEvent(trigger()!, 'buttonPressed', {});
    await settle();
    assert.equal(heard.length, 0, 'opening the menu is no click, as on iOS');
    await fireEvent(item('Name'), 'itemPressed', {});
    await settle();
    assert.deepEqual(
      heard.map((event) => [event.type, event.element, event.role, event.text]),
      [['click', 'ui-button', 'button', 'Name']],
    );
  });

  it('reports an item as iOS reports its button: where it is drawn, and the component around it', async () => {
    const report = ({ timestamp, nativeTag, ...rest }: InteractionEvent) => {
      assert.equal(typeof nativeTag, 'number', 'the tag of the view tapped');
      return rest;
    };

    const ios = await boot('ios', 'UiMenuInBar');
    await fireEvent(screen.getByTestId('by-name'), 'buttonPress', {});
    await settle();
    const onIos = ios.heard.map(report);
    cleanup();

    const { heard } = await boot('android', 'UiMenuInBar');
    const { trigger, item } = android('sort');
    await fireEvent(trigger()!, 'buttonPressed', {});
    await fireEvent(item('Name'), 'itemPressed', {});
    await settle();
    assert.equal(onIos[0]?.component, 'x-sort-bar');
    assert.deepEqual(heard.map(report), onIos);
  });
});

describe('a menu on iOS', () => {
  it('stays a SwiftUI menu, its buttons and label slot inside it', async () => {
    await boot('ios', 'UiMenuSort');
    const menu = screen.getByTestId('sort');
    assert.ok(is(menu, 'MenuView'), menu.viewName);
    assert.equal(menu.props['label'], 'Sort');
    assert.equal(menu.props['expanded'], undefined);
    assert.deepEqual(
      menu.children.map((node) => node.props['label']),
      ['Name', 'Date'],
    );

    cleanup();
    await boot('ios', 'UiMenuLabelSlot');
    const more = screen.getByTestId('more');
    assert.deepEqual(
      more.children.map((node) => [node.viewName.split('_').pop(), node.props['name']]),
      [
        ['SlotView', 'label'],
        ['Button', undefined],
      ],
    );
  });
});
