/**
 * Style sharing: within one commit, an element matched like another before it is given the rules
 * that one matched, as a browser shares style between alike elements. A list's rows, and what is
 * in each, are matched once for each way they differ rather than once each.
 *
 * Each case here is run twice, sharing and not, and the two must commit the same tree after every
 * step: what an element matches must never leak to one that differs from it in anything a
 * selector reads, of it or of anything over it, nor to one a rule asks about what is beside or
 * beneath it. Where a case says sharing happens, it checks that it did, so the comparison is of
 * something shared.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  Engine,
  StyleResolver,
  type EngineNode,
  type StyleSheet,
  type StyleTarget,
} from '@ng-native/fabric';
import { compileCss, createFakeFabric, type FakeFabricNode } from '@ng-native/testing';
import { resetStyleStats, setMatchSharing, styleStats } from '../fabric/src/css.ts';

const BASE = { width: 400, height: 800, colorScheme: 'light' as const };

const sheet = (css: string) => compileCss(css, 'app.css') as StyleSheet;

/** A committed tree as plain data, for two runs to be compared. */
function snapshot(nodes: readonly FakeFabricNode[]): unknown[] {
  return nodes.map((node) => ({
    view: node.viewName,
    props: JSON.parse(
      JSON.stringify(node.props, (_, value) => (typeof value === 'function' ? '<fn>' : value)),
    ),
    children: snapshot(node.children),
  }));
}

interface Scene {
  readonly engine: Engine;
  /** A view with `classes`, appended to `parent`, from `from` where it is a component's. */
  add(parent: EngineNode, classes: string, from?: StyleSheet | null): EngineNode;
  /** Commit, and keep what was committed for the comparison. */
  commit(): void;
  /** Every element styled again in the next commit, from the rules: see `forceRestyle`. */
  restyle(conditions?: Partial<typeof BASE> & { direction?: 'ltr' | 'rtl' }): void;
}

/**
 * Run `steps` sharing and not, and compare what each commit of the two committed. Answers how
 * many elements were given rules another matched, sharing, and the run sharing.
 */
function compare(css: string | StyleSheet, steps: (scene: Scene) => void) {
  const run = (share: boolean) => {
    setMatchSharing(share);
    try {
      const fabric = createFakeFabric();
      const globalStyles = typeof css === 'string' ? sheet(css) : css;
      const engine = new Engine(fabric, 1, { globalStyles, conditions: BASE });
      const commits: unknown[] = [];
      resetStyleStats();
      steps({
        engine,
        add(parent, classes, from = null) {
          const node = engine.createElement('view', from);
          if (classes) engine.setClasses(node, classes);
          engine.appendChild(parent, node);
          return node;
        },
        commit() {
          engine.commit();
          commits.push(snapshot(fabric.committed));
        },
        restyle(conditions = {}) {
          engine.updateConditions({ ...BASE, ...conditions });
          commits.push(snapshot(fabric.committed));
        },
      });
      return { commits, shared: styleStats.matchesShared, tests: styleStats.ruleTests };
    } finally {
      setMatchSharing(true);
    }
  };
  const off = run(false);
  const on = run(true);
  assert.equal(off.shared, 0, 'nothing is shared with sharing off');
  assert.deepEqual(on.commits, off.commits);
  return { shared: on.shared, on, off };
}

/** `count` rows of `.row`, each with a `.cell`, under `parent`: the rows and the cells. */
function rows(scene: Scene, parent: EngineNode, count: number, classes = 'row') {
  const made: { row: EngineNode; cell: EngineNode }[] = [];
  for (let at = 0; at < count; at++) {
    const row = scene.add(parent, classes);
    made.push({ row, cell: scene.add(row, 'cell') });
  }
  return made;
}

const props = (node: EngineNode) => node.committed!.props;

describe('style sharing', () => {
  it('matches a list of alike rows once, not once a row', () => {
    const css = '.list { flex: 1 } .row { height: 10px } .row .cell { width: 5px }';
    let made: ReturnType<typeof rows> = [];
    const { shared, on, off } = compare(css, (s) => {
      made = rows(s, s.add(s.engine.root, 'list'), 100);
      s.commit();
    });
    // Every row but the first, and every cell but the first.
    assert.equal(shared, 198);
    assert.ok(on.tests * 10 < off.tests, `${on.tests} rule tests against ${off.tests}`);
    assert.equal(props(made[99]!.cell)['width'], 5);
    assert.equal(props(made[99]!.row)['height'], 10);
  });

  it('tells rows apart by their classes, their attributes and their order of classes', () => {
    const css =
      '.row { height: 10px } .row.on { height: 20px } .row[data-k="1"] { width: 1px }' +
      ' .row[data-k^="2"] { width: 2px } [class^="row"] { opacity: 0.5 }' +
      ' .row:not(.on) .cell { margin: 3px } #x .cell { padding: 4px }';
    const { shared } = compare(css, (s) => {
      const list = s.add(s.engine.root, 'list');
      const made = rows(s, list, 4);
      // Alike, and alike to the first: shared.
      rows(s, list, 3);
      s.engine.setClasses(made[1]!.row, 'row on');
      s.engine.setClasses(made[2]!.row, 'on row');
      s.engine.setProp(made[3]!.row, 'data-k', '1');
      const more = rows(s, list, 3);
      s.engine.setProp(more[0]!.row, 'data-k', '22');
      s.engine.setProp(more[1]!.row, 'data-k', 2);
      s.engine.setProp(more[2]!.row, 'nativeID', 'x');
      s.commit();
      assert.equal(props(made[0]!.row)['height'], 10);
      assert.equal(props(made[1]!.row)['height'], 20);
      assert.equal(props(made[2]!.row)['opacity'], undefined);
      assert.equal(props(made[3]!.row)['width'], 1);
      assert.equal(props(more[0]!.row)['width'], 2);
      assert.equal(props(more[1]!.row)['width'], 2);
      assert.equal(props(made[1]!.cell)['marginTop'], undefined);
      assert.equal(props(more[2]!.cell)['paddingTop'], 4);
    });
    assert.ok(shared > 0);
  });

  it('tells cousins apart by what their parents are', () => {
    const css =
      '.a .cell { width: 1px } .b .cell { width: 2px } .a > .row > .cell { height: 3px }' +
      ' .row:hover .cell { opacity: 0.5 }';
    const { shared } = compare(css, (s) => {
      const a = rows(s, s.add(s.engine.root, 'a'), 3);
      const b = rows(s, s.add(s.engine.root, 'b'), 3);
      const deeper = rows(s, s.add(s.add(s.engine.root, 'a'), 'x'), 2);
      s.commit();
      assert.equal(props(a[2]!.cell)['width'], 1);
      assert.equal(props(a[2]!.cell)['height'], 3);
      assert.equal(props(b[2]!.cell)['width'], 2);
      assert.equal(props(b[2]!.cell)['height'], undefined);
      assert.equal(props(deeper[1]!.cell)['height'], undefined);
    });
    assert.ok(shared > 0);
  });

  for (const [name, css] of [
    [':nth-child', '.row:nth-child(2) .cell { width: 2px } .row:nth-child(odd) { height: 3px }'],
    [':first-child', '.row:first-child .cell { width: 2px } .row:last-child { height: 3px }'],
    ['+', '.row + .row .cell { width: 2px } .row + .row { height: 3px }'],
    ['~', '.on ~ .row .cell { width: 2px } .on ~ .row { height: 3px }'],
    [':has', '.row:has(.x) { height: 3px } .row:has(> .x) .cell { width: 2px }'],
    [':empty', '.cell:empty { width: 2px } .row:not(:empty) { height: 3px }'],
    [':is(+)', '.row:is(.on + *) { height: 3px } :is(.on + .row) .cell { width: 2px }'],
  ] as const) {
    it(`matches each row on its own where a rule asks ${name}`, () => {
      const steps = (s: Scene) => {
        const made = rows(s, s.add(s.engine.root, 'list'), 5);
        s.engine.setClasses(made[1]!.row, 'row on');
        s.add(made[3]!.cell, 'x');
        s.commit();
        s.engine.removeChild(made[0]!.row.parent, made[0]!.row);
        s.commit();
        s.restyle();
      };
      // In the app's sheet, a component's, and a component's that does not say it asks.
      assert.equal(compare(css, steps).shared, 0);
      const own = sheet(css);
      const unsaid = { ...own, structural: undefined, has: undefined } as StyleSheet;
      for (const from of [own, unsaid]) {
        const result = compare('', (s) => {
          const add = s.add;
          s.add = (parent, classes) => add(parent, classes, from);
          steps(s);
        });
        assert.equal(result.shared, 0, `${from === own ? 'a' : 'an unsaid'} component sheet`);
      }
    });
  }

  it('shares outside the box a rule asking about siblings is for, as Tailwind spaces a list', () => {
    const css =
      '.space-y-4 > :not([hidden]) ~ :not([hidden]) { margin-top: 16px }' +
      ' .row { height: 10px } .row .cell { width: 5px }';
    let plain: ReturnType<typeof rows> = [];
    let spaced: ReturnType<typeof rows> = [];
    const { shared } = compare(css, (s) => {
      plain = rows(s, s.add(s.engine.root, 'list'), 20);
      spaced = rows(s, s.add(s.engine.root, 'space-y-4'), 4);
      s.engine.setProp(spaced[1]!.row, 'hidden', true);
      s.commit();
      s.engine.removeChild(spaced[0]!.row.parent!, spaced[0]!.row);
      s.restyle();
    });
    // The rows of the plain list and their cells, in both commits, and the cells of the spaced
    // rows, whose parents are no `.space-y-4`: two of three, then one of two, the hidden apart.
    assert.equal(shared, 2 * 38 + 2 + 1);
    assert.equal(props(plain[1]!.row)['marginTop'], undefined);
    assert.equal(props(spaced[1]!.row)['marginTop'], undefined);
    assert.equal(props(spaced[2]!.row)['marginTop'], undefined);
    assert.equal(props(spaced[3]!.row)['marginTop'], 16);
    // Written with a descendant combinator, it is for anything in the box, however deep.
    const deep = compare('.stack :not([hidden]) ~ :not([hidden]) { margin-top: 4px }', (s) => {
      for (const { row } of rows(s, s.add(s.engine.root, 'stack'), 3)) s.add(row, 'cell');
      s.commit();
    });
    assert.equal(deep.shared, 0);
  });

  it('shares outside the box a rule written inside :where() is for, as Tailwind 4 spaces a list', () => {
    const css =
      ':where(.space-y-4 > :not(:last-child)) { margin-bottom: 16px }' +
      ' :where(.divide-y > :not(:last-child)) { border-bottom-width: 1px }' +
      ' .row { height: 10px } .row .cell { width: 5px }';
    let plain: ReturnType<typeof rows> = [];
    let spaced: ReturnType<typeof rows> = [];
    const { shared } = compare(css, (s) => {
      plain = rows(s, s.add(s.engine.root, 'list'), 20);
      spaced = rows(s, s.add(s.engine.root, 'space-y-4 divide-y'), 4);
      s.commit();
      s.engine.removeChild(spaced[3]!.row.parent!, spaced[3]!.row);
      s.restyle();
    });
    // The rows of the plain list and their cells, in both commits, and the cells of the spaced
    // rows, whose parents are no `.space-y-4`: three of four, then two of three.
    assert.equal(shared, 2 * 38 + 3 + 2);
    assert.equal(props(plain[0]!.row)['marginBottom'], undefined);
    assert.equal(props(spaced[0]!.row)['marginBottom'], 16);
    assert.equal(props(spaced[1]!.row)['borderBottomWidth'], 1);
    assert.equal(props(spaced[2]!.row)['marginBottom'], undefined);
  });

  it('matches on its own a row a rule asking around is for by an attribute it has', () => {
    const css = '[data-k]:nth-child(odd) { width: 2px } .row { height: 10px }';
    let made: ReturnType<typeof rows> = [];
    const { shared } = compare(css, (s) => {
      made = rows(s, s.add(s.engine.root, 'list'), 6);
      // Alike, one at an odd place and one at an even: each matched on its own.
      s.engine.setProp(made[2]!.row, 'data-k', '1');
      s.engine.setProp(made[3]!.row, 'data-k', '1');
      s.engine.setProp(made[4]!.row, 'data-k', 0);
      // `false` is no attribute: shared with the rows that have none.
      s.engine.setProp(made[5]!.row, 'data-k', false);
      s.commit();
    });
    // The second row without the attribute, and the cells of each pair of alike rows but the
    // first: a row with it is matched on its own, and one with another value has another key.
    assert.equal(shared, 1 + 2);
    assert.equal(props(made[3]!.row)['width'], undefined);
    assert.equal(props(made[2]!.row)['width'], 2);
    assert.equal(props(made[4]!.row)['width'], 2);
    assert.equal(props(made[0]!.row)['width'], undefined);
  });

  it('tells rows apart by a control state, and by a list each holds as an attribute', () => {
    const states = compileCss('.row:checked .cell { width: 2px }', 'app.css', {
      generated: true,
    }) as StyleSheet;
    const { shared } = compare(states, (s) => {
      const made = rows(s, s.add(s.engine.root, 'list'), 4);
      s.engine.setControlState(made[1]!.row, 'checked', true);
      s.engine.setControlState(made[2]!.row, 'checked', false);
      s.commit();
      assert.equal(props(made[1]!.cell)['width'], 2);
      assert.equal(props(made[2]!.cell)['width'], undefined);
    });
    assert.ok(shared > 0);
    // A list reads as its items joined, as `String` gives it: `["1"]` is `1`, `["2"]` is not.
    const lists = compare('[data-k="1"] .cell { width: 2px } .row { height: 1px }', (s) => {
      const made = rows(s, s.add(s.engine.root, 'list'), 3);
      s.engine.setProp(made[0]!.row, 'data-k', ['1']);
      s.engine.setProp(made[1]!.row, 'data-k', ['2']);
      s.commit();
      assert.equal(props(made[0]!.cell)['width'], 2);
      assert.equal(props(made[1]!.cell)['width'], undefined);
    });
    // No key stands for a list, so neither row shares, nor anything under it.
    assert.equal(lists.shared, 0);
  });

  it('starts the share again for what moves while it is kept: conditions, sheets, names', () => {
    const target = (
      classes: string,
      parent: StyleTarget | null,
      props: Record<string, unknown> = {},
      templateSheet: StyleSheet | null = null,
    ): StyleTarget => ({
      tag: 'view',
      parent,
      classes: new Set(classes.split(' ')),
      props,
      templateSheet,
      hostSheet: null,
      styleCache: null,
      styleDirty: true,
    });
    const resolver = new StyleResolver(
      sheet('.row { height: 10px } @media (min-width: 500px) { .row { height: 20px } }'),
      BASE,
    );
    resolver.shareMatches(true);
    try {
      // The conditions move.
      assert.equal(resolver.resolve(target('row', null), 1).style['height'], 10);
      resolver.setConditions({ ...BASE, width: 600 });
      assert.equal(resolver.resolve(target('row', null), 2).style['height'], 20);
      // A sheet naming an attribute is met: the rows' keys were made without it.
      const named = sheet('[data-k="1"] .cell { width: 2px }');
      const first = target('row', null, { 'data-k': '1' });
      const second = target('row', null);
      resolver.resolve(target('cell', first), 3);
      resolver.resolve(target('cell', second), 3);
      resolver.noteSheet(named, true);
      assert.equal(resolver.resolve(target('cell', first, {}, named), 3).style['width'], 2);
      assert.equal(
        resolver.resolve(target('cell', second, {}, named), 3).style['width'],
        undefined,
      );
      // A sheet with `::ng-deep` is met: what is in its host is matched against it from then.
      const deep = sheet(':host ::ng-deep .cell { width: 3px }');
      const host = (): StyleTarget => ({ ...target('host', null), hostSheet: deep });
      assert.equal(resolver.resolve(target('cell', host()), 4).style['width'], undefined);
      resolver.noteSheet(deep, true);
      assert.equal(resolver.resolve(target('cell', host()), 4).style['width'], 3);
    } finally {
      resolver.shareMatches(false);
    }
  });

  it('starts the share again when something matching reads changes while it is kept', () => {
    const target = (classes: string, parent: StyleTarget | null): StyleTarget => ({
      tag: 'view',
      parent,
      classes: new Set(classes.split(' ')),
      props: {},
      templateSheet: null,
      hostSheet: null,
      styleCache: null,
      styleDirty: true,
    });
    const resolver = new StyleResolver(
      sheet('.a .cell { width: 1px } .b .cell { width: 2px } .wrap .cell { height: 3px }'),
      BASE,
    );
    resolver.shareMatches(true);
    try {
      const list = target('a', null) as StyleTarget & { classes: ReadonlySet<string> };
      assert.equal(resolver.resolve(target('cell', list), 1).style['width'], 1);
      // The list's class changes in the commit, as the engine tells the resolver of it.
      list.classes = new Set(['b']);
      resolver.forgetShared();
      assert.equal(resolver.resolve(target('cell', list), 1).style['width'], 2);
      // And the list moves into a box over it.
      (list as { parent: StyleTarget | null }).parent = target('wrap', null);
      resolver.forgetShared();
      assert.equal(resolver.resolve(target('cell', list), 1).style['height'], 3);
    } finally {
      resolver.shareMatches(false);
    }
  });

  it('shares outside the parent a rule written inside :is() asks for, as Tailwind writes *:', () => {
    const css = ':is(.list > *):nth-child(2) { width: 2px } .row { height: 10px }';
    let listed: ReturnType<typeof rows> = [];
    let other: ReturnType<typeof rows> = [];
    const { shared } = compare(css, (s) => {
      listed = rows(s, s.add(s.engine.root, 'list'), 3);
      other = rows(s, s.add(s.engine.root, 'other'), 3);
      s.commit();
    });
    // The cells of each list but its first, and the rows of `.other` but its first: the rows of
    // `.list` are each matched on their own.
    assert.equal(shared, 2 + 2 + 2);
    assert.equal(props(listed[1]!.row)['width'], 2);
    assert.equal(props(listed[0]!.row)['width'], undefined);
    assert.equal(props(other[1]!.row)['width'], undefined);
  });

  it('stripes rows by a class and :nth-child, and shares what the stripe is not for', () => {
    const css =
      '.row:nth-child(2n) { opacity: 0.5 } .striped > :nth-child(odd) > * { width: 2px }' +
      ' .row { height: 10px } .cell { padding: 1px }';
    let made: ReturnType<typeof rows> = [];
    let striped: ReturnType<typeof rows> = [];
    const { shared } = compare(css, (s) => {
      made = rows(s, s.add(s.engine.root, 'list'), 10);
      striped = rows(s, s.add(s.engine.root, 'striped'), 4, 'item');
      s.commit();
    });
    // The cells of `.list`: the rows are each matched on their own, and all of `.striped`.
    assert.equal(shared, 9);
    assert.equal(props(made[0]!.row)['opacity'], undefined);
    assert.equal(props(made[1]!.row)['opacity'], 0.5);
    assert.equal(props(made[1]!.cell)['paddingTop'], 1);
    assert.equal(props(striped[0]!.cell)['width'], 2);
    assert.equal(props(striped[1]!.cell)['width'], undefined);
  });

  it('shares beside a sibling rule whose element has a class, and not for one with none', () => {
    const named = '.a + .b { width: 2px } .p .a ~ .row .cell { height: 3px } .row { margin: 1px }';
    let made: ReturnType<typeof rows> = [];
    const { shared } = compare(named, (s) => {
      const list = s.add(s.add(s.engine.root, 'p'), 'list');
      s.add(list, 'a');
      s.add(list, 'b');
      s.add(list, 'b');
      made = rows(s, list, 6);
      s.add(list, 'a');
      rows(s, list, 2);
      s.commit();
      s.restyle();
    });
    // The rows: their cells, which `.p .a ~ .row .cell` is for, are matched on their own.
    assert.ok(shared >= 2 * 7, `${shared} shared`);
    assert.equal(props(made[5]!.cell)['height'], 3);
    assert.equal(props(made[5]!.row)['marginTop'], 1);
    // Rules for anything, `*` or a test of where it is and nothing else, stop it everywhere.
    for (const css of [
      ':nth-child(odd) { width: 2px }',
      '* + * { width: 2px }',
      '.a ~ * { width: 2px }',
      '.a + :nth-child(2) > .cell ~ * { width: 2px }',
      ':not(.a):first-child { width: 2px }',
      ':is(.a, .b):empty { width: 2px }',
      ':is(.b, .a + *) { width: 2px }',
      ':not(.row) ~ .row:not(.a) .cell { width: 2px }',
    ]) {
      const result = compare(css + ' .row { margin: 1px }', (s) => {
        rows(s, s.add(s.engine.root, 'list'), 6);
        s.commit();
      });
      assert.equal(result.shared, css.endsWith('.cell { width: 2px }') ? 5 : 0, css);
    }
  });

  it('shares in a component whose sheet asks about siblings, outside what that rule is for', () => {
    const own = sheet(
      '.row:nth-child(2) { height: 3px } .cell { width: 1px } :host(.wide):first-child { flex: 1 }',
    );
    const whole = sheet(':nth-child(2) { height: 3px } .cell { width: 1px }');
    const { shared } = compare('', (s) => {
      const list = s.add(s.engine.root, 'list');
      for (let at = 0; at < 5; at++) {
        const row = s.add(list, 'row', own);
        s.add(row, 'cell', own);
        const host = s.add(row, at === 0 ? 'wide' : '');
        s.engine.setHostSheet(host, own);
      }
      s.commit();
      s.restyle();
    });
    // Each commit: four cells, and three of the four hosts without `.wide`.
    assert.equal(shared, 2 * 7);
    const none = compare('', (s) => {
      for (let at = 0; at < 5; at++) s.add(s.add(s.engine.root, 'row', whole), 'cell', whole);
      s.commit();
    });
    assert.equal(none.shared, 0);
  });

  it('shares again once a sheet asking about siblings is taken away, and follows the next', () => {
    const rowsAsk = sheet('.row + .row { height: 3px }');
    const anyAsks = sheet('* + * { width: 2px }');
    const counts: number[] = [];
    compare('.row { margin: 1px } .cell { padding: 1px }', (s) => {
      const list = s.add(s.engine.root, 'list');
      rows(s, list, 6);
      const step = (change: () => void) => {
        const before = styleStats.matchesShared;
        change();
        s.restyle();
        counts.push(styleStats.matchesShared - before);
      };
      step(() => s.engine.addGlobalSheet(rowsAsk));
      step(() => s.engine.removeGlobalSheet(rowsAsk));
      step(() => s.engine.addGlobalSheet(anyAsks));
      step(() => s.engine.removeGlobalSheet(anyAsks));
      step(() => s.engine.addGlobalSheet(rowsAsk));
    });
    // The second run is the one sharing: the cells alone, then rows and cells, then nothing.
    assert.deepEqual(counts.slice(5), [5, 10, 0, 10, 5]);
  });

  it('matches each generated box on its own, as it is matched with the host it is in', () => {
    const boxes = compileCss(
      '.row::before { content: ""; width: 2px } .row { height: 3px }',
      'lib.css',
      {
        generated: true,
      },
    ) as StyleSheet;
    const own = compileCss(
      ':host::after { content: ""; height: 4px } .cell::after { content: "" }',
      'own.css',
      {
        generated: true,
      },
    ) as StyleSheet;
    const { shared } = compare(boxes, (s) => {
      const made = rows(s, s.add(s.engine.root, 'list'), 3);
      s.engine.setHostSheet(made[1]!.row, own);
      s.engine.setHostSheet(made[2]!.row, own);
      s.add(made[2]!.row, 'cell', own);
      s.commit();
      s.restyle();
    });
    assert.ok(shared > 0);
    // A host's sheet asking where the host is: its boxes, alike under alike hosts, are not.
    const placed = compileCss(
      ':host(:nth-child(2))::after { content: ""; height: 4px } :host::after { content: "" }',
      'placed.css',
      { generated: true },
    ) as StyleSheet;
    const hosts = compare(boxes, (s) => {
      const made = rows(s, s.add(s.engine.root, 'list'), 3);
      for (const { row } of made) s.engine.setHostSheet(row, placed);
      s.commit();
      s.restyle();
    });
    assert.ok(hosts.shared > 0);
  });

  it('gives a pressed, hovered or focused row its own rules, and its cells theirs', () => {
    const css =
      '.row { height: 10px } .row:active { height: 20px } .row:active .cell { width: 2px }' +
      ' .row:hover { opacity: 0.5 } .row:hover .cell { margin: 1px }' +
      ' .row:focus { padding: 3px } .row:focus-within .cell { padding: 4px }';
    const { shared } = compare(css, (s) => {
      const made = rows(s, s.add(s.engine.root, 'list'), 4);
      for (const { row } of made) {
        s.engine.setResponder(row, { onStartShouldSetResponder: () => true });
        s.engine.setProp(row, 'onPointerEnter', () => undefined);
        s.engine.setProp(row, 'focusable', true);
      }
      s.commit();
      s.engine.dispatchEvent(made[1]!.row, 'topTouchStart', {});
      s.commit();
      // Every row matched again, in one commit, with the press on one of them.
      s.restyle();
      assert.equal(props(made[1]!.row)['height'], 20);
      assert.equal(props(made[1]!.cell)['width'], 2);
      assert.equal(props(made[2]!.row)['height'], 10);
      assert.equal(props(made[2]!.cell)['width'], undefined);
      s.engine.dispatchEvent(made[1]!.row, 'topTouchEnd', {});
      s.engine.dispatchEvent(made[2]!.row, 'topPointerEnter', { pointerType: 'mouse' });
      s.engine.dispatchEvent(made[3]!.row, 'topFocus', {});
      s.commit();
      s.restyle();
      assert.equal(props(made[2]!.row)['opacity'], 0.5);
      assert.equal(props(made[3]!.row)['paddingTop'], 3);
      assert.equal(props(made[3]!.cell)['paddingTop'], 4);
      assert.equal(props(made[0]!.cell)['paddingTop'], undefined);
    });
    assert.ok(shared > 0);
  });

  it('gives a row with a focused field its own rules, not the rows without one', () => {
    const css =
      '.row:focus-within .label { padding: 4px } .label { height: 10px } .field { width: 5px }';
    let made: { row: EngineNode; field: EngineNode; label: EngineNode }[] = [];
    const { shared } = compare(css, (s) => {
      const list = s.add(s.engine.root, 'list');
      made = [];
      for (let at = 0; at < 4; at++) {
        const row = s.add(list, 'row');
        const field = s.add(row, 'field');
        s.engine.setProp(field, 'focusable', true);
        made.push({ row, field, label: s.add(row, 'label') });
      }
      s.commit();
      // The field focused, not the row: the row is only focus-within.
      s.engine.dispatchEvent(made[0]!.field, 'topFocus', {});
      s.commit();
      s.restyle();
    });
    assert.equal(props(made[0]!.label)['paddingTop'], 4);
    assert.equal(props(made[1]!.label)['paddingTop'], undefined);
    assert.equal(props(made[3]!.label)['paddingTop'], undefined);
    assert.ok(shared > 0);
  });

  it('tells elements apart by each interaction state, and by the engine styling them', () => {
    const css =
      '.x:focus { width: 1px } .x:active { height: 2px } .x:hover { opacity: 0.5 }' +
      ' .x:focus-within { margin: 3px } .x:focus-visible { padding: 4px }';
    // A flag each, on an element otherwise alike to one without it. A focused element is
    // focus-within as well, in the engine, so only a target made by hand tells the two apart.
    const flags = [
      ['focused', 'view'],
      ['active', 'view'],
      ['hovered', 'view'],
      ['focusWithin', 'view'],
      ['focusVisible', 'view'],
      ['styled', 'strong'],
      ['browserStyled', 'p'],
    ] as const;
    const target = (tag: string, flag?: string): StyleTarget => ({
      tag,
      parent: null,
      classes: new Set(['x']),
      props: {},
      templateSheet: null,
      hostSheet: null,
      styleCache: null,
      styleDirty: true,
      ...(flag ? { [flag]: true } : {}),
    });
    const run = (share: boolean) => {
      setMatchSharing(share);
      try {
        const styles: unknown[] = [];
        resetStyleStats();
        // With and without first: the one matched first must not hand the other its rules.
        for (const flaggedFirst of [true, false]) {
          for (const [flag, tag] of flags) {
            const resolver = new StyleResolver(sheet(css), BASE);
            resolver.shareMatches(true);
            try {
              const pair = flaggedFirst
                ? [target(tag, flag), target(tag)]
                : [target(tag), target(tag, flag)];
              const [first, second] = pair.map((one) => resolver.resolve(one, 1).style);
              styles.push(flaggedFirst ? [flag, first, second] : [flag, second, first]);
            } finally {
              resolver.shareMatches(false);
            }
          }
        }
        return styles;
      } finally {
        setMatchSharing(true);
      }
    };
    const off = run(false) as [string, unknown, unknown][];
    for (const [flag, flagged, plain] of off) {
      assert.notDeepEqual(flagged, plain, `${flag} changes what is matched`);
    }
    assert.deepEqual(run(true), off);
  });

  it('styles a row again for a class added or taken away later, beside rows that keep theirs', () => {
    const css = '.row { height: 10px } .row.on { height: 20px } .on .cell { width: 2px }';
    const { shared } = compare(css, (s) => {
      const made = rows(s, s.add(s.engine.root, 'list'), 4);
      s.commit();
      s.engine.setClasses(made[2]!.row, 'row on');
      s.commit();
      assert.equal(props(made[2]!.cell)['width'], 2);
      // Changed in the same commit as every row is matched again.
      s.engine.setClasses(made[2]!.row, 'row');
      s.engine.setClasses(made[0]!.row, 'row on');
      s.restyle();
      assert.equal(props(made[0]!.cell)['width'], 2);
      assert.equal(props(made[2]!.cell)['width'], undefined);
      s.engine.setProp(made[1]!.row, 'data-k', '1');
      s.engine.setClasses(made[1]!.cell, 'cell on');
      s.restyle();
    });
    assert.ok(shared > 0);
  });

  it('styles a row moved to another list, or taken out, by where it is now', () => {
    const css = '.a .cell { width: 1px } .b .cell { width: 2px } .row { height: 10px }';
    const { shared } = compare(css, (s) => {
      const a = s.add(s.engine.root, 'a');
      const b = s.add(s.engine.root, 'b');
      const inA = rows(s, a, 3);
      rows(s, b, 3);
      s.commit();
      s.engine.insertBefore(b, inA[1]!.row, null);
      s.engine.removeChild(a, inA[2]!.row);
      s.restyle();
      assert.equal(props(inA[1]!.cell)['width'], 2);
      assert.equal(props(inA[0]!.cell)['width'], 1);
      // Back again, with every element matched in the same commit.
      s.engine.insertBefore(a, inA[1]!.row, null);
      s.engine.appendChild(b, inA[2]!.row);
      s.restyle();
      assert.equal(props(inA[1]!.cell)['width'], 1);
      assert.equal(props(inA[2]!.cell)['width'], 2);
    });
    assert.ok(shared > 0);
  });

  it('matches rows against a sheet added later, a component sheet and a global one', () => {
    const later = sheet('.row .cell { width: 7px } [data-k="1"] .cell { height: 8px }');
    const own = sheet(
      ':host { height: 9px } .cell { margin: 2px } [data-k="2"] .cell { padding: 1px }',
    );
    const { shared } = compare('.row { height: 10px }', (s) => {
      const list = s.add(s.engine.root, 'list');
      const made = rows(s, list, 3);
      s.commit();
      s.engine.addGlobalSheet(later);
      s.engine.setProp(made[1]!.row, 'data-k', '1');
      s.commit();
      assert.equal(props(made[0]!.cell)['width'], 7);
      assert.equal(props(made[1]!.cell)['height'], 8);
      assert.equal(props(made[2]!.cell)['height'], undefined);
      // Rows of a component made after, two of its hosts among them.
      for (let at = 0; at < 3; at++) {
        const row = s.add(list, 'row');
        if (at > 0) s.engine.setHostSheet(row, own);
        if (at === 2) s.engine.setProp(row, 'data-k', '2');
        s.add(row, 'cell', at > 0 ? own : null);
      }
      s.commit();
      s.engine.removeGlobalSheet(later);
      s.restyle();
    });
    assert.ok(shared > 0);
  });

  it('matches rows again for a media query or the direction changing', () => {
    const css =
      '@media (min-width: 500px) { .row { height: 20px } .row .cell { width: 2px } }' +
      ' .row:dir(rtl) .cell { opacity: 0.5 } [dir="rtl"] .cell { margin-inline-start: 3px }' +
      ' .rtl { direction: rtl } .cell { padding-inline-start: 4px }';
    const { shared } = compare(css, (s) => {
      const made = rows(s, s.add(s.engine.root, 'list'), 3);
      const flipped = rows(s, s.add(s.engine.root, 'rtl'), 3);
      s.engine.setProp(made[2]!.row, 'dir', 'rtl');
      s.commit();
      assert.equal(props(made[2]!.cell)['marginStart'] ?? props(made[2]!.cell)['marginLeft'], 3);
      assert.equal(
        props(made[0]!.cell)['marginLeft'] ?? props(made[0]!.cell)['marginStart'],
        undefined,
      );
      s.restyle({ width: 600 });
      assert.equal(props(made[1]!.cell)['width'], 2);
      s.restyle({ width: 600, direction: 'rtl' });
      assert.equal(props(made[1]!.cell)['opacity'], 0.5);
      assert.equal(props(flipped[1]!.cell)['opacity'], 0.5);
      s.restyle({ width: 300 });
      assert.equal(props(made[1]!.cell)['width'], undefined);
    });
    assert.ok(shared > 0);
  });

  it('commits what matching each element on its own commits, for random trees and changes', () => {
    const css =
      '.a { height: 1px } .b { width: 2px } .a .b { margin: 3px } .a > .c { padding: 4px }' +
      ' .b:not(.c) .a { opacity: 0.5 } :is(.a, .c) > .b .c { border-width: 1px }' +
      ' [data-k="1"] { min-width: 5px } [data-k^="2"] .a { max-width: 6px } .c:active { top: 7px }' +
      ' .a:active .c { left: 8px } .b .c .a { right: 9px } .c[data-k] > * { bottom: 1px }' +
      ' @media (min-width: 500px) { .c .b { min-height: 2px } }';
    const own = sheet('.a .b { flex-grow: 1 } :host(.c) { flex-shrink: 2 } .b { gap: 3px }');
    const asks = sheet('.a + .b { z-index: 1 } .b:first-child .c { order: 2 }');
    const unsaid = {
      ...sheet('.b ~ .c { z-index: 2 } .a + * > .b { order: 3 }'),
      structural: undefined,
    };
    // Rules that ask around, each for elements with a mark: the rest is shared beside them.
    const around =
      css +
      ' .a + .b { z-index: 3 } .c > :nth-child(2n) { order: 4 } .b:has(.c) { top: 2px }' +
      ' [data-k] ~ .a .c { left: 3px } .a:empty { right: 1px } :is(.b) > :nth-child(3) { flex-basis: 1px }';
    const classes = ['', 'a', 'b', 'c', 'a b', 'b c', 'a c', 'c a'];
    const values = [undefined, '1', '2', '22', 2];
    for (const global of [css, around]) {
      let total = 0;
      for (let seed = 1; seed <= 60; seed++) {
        let state = seed;
        const random = (n: number) => {
          state = (state * 1103515245 + 12345) % 2147483648;
          return Math.floor((state / 2147483648) * n);
        };
        const pick = <T>(list: readonly T[]): T => list[random(list.length)]!;
        const { shared } = compare(global, (s) => {
          // The same tree and the same changes for each run.
          state = seed;
          const all: EngineNode[] = [];
          const grow = (parent: EngineNode, depth: number) => {
            for (let at = random(4) + 1; at > 0; at--) {
              const from = pick([null, null, null, own, asks, unsaid]);
              const node = s.add(parent, pick(classes), from);
              if (random(3) === 0) s.engine.setProp(node, 'data-k', pick(values));
              if (from === own && random(2) === 0) s.engine.setHostSheet(node, own);
              s.engine.setResponder(node, { onStartShouldSetResponder: () => true });
              all.push(node);
              if (depth < 3) grow(node, depth + 1);
            }
          };
          grow(s.add(s.engine.root, ''), 0);
          s.commit();
          for (let step = 0; step < 6; step++) {
            const node = pick(all);
            switch (random(5)) {
              case 0:
                s.engine.setClasses(node, pick(classes));
                break;
              case 1:
                s.engine.setProp(node, 'data-k', pick(values));
                break;
              case 2: {
                const to = pick(all);
                let up: EngineNode | null = to;
                while (up && up !== node) up = up.parent;
                if (!up && node.parent) s.engine.insertBefore(to, node, null);
                break;
              }
              case 3:
                s.engine.dispatchEvent(node, 'topTouchStart', {});
                break;
              default:
                if (node.parent) s.engine.removeChild(node.parent, node);
            }
            if (random(2) === 0) s.commit();
            else s.restyle({ width: pick([300, 600]) });
          }
        });
        total += shared;
      }
      assert.ok(total > 0, global === css ? 'plain' : 'asking around');
    }
  });
});
