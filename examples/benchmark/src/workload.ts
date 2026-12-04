/**
 * The workload in benchmarks/WORKLOAD.md, shared by both sides so neither can drift: the data, the
 * operations as pure steps from one state to the next, and the client that talks to the harness.
 * It is benchmarks/harness/reference-client.mjs in TypeScript. Each side supplies only `render`,
 * which hands a state to its framework, and the frame wait, which is the same for both.
 */
import { NativeModules, TurboModuleRegistry, type TurboModule } from 'react-native';

const ADJECTIVES = [
  'pretty',
  'large',
  'big',
  'small',
  'tall',
  'short',
  'long',
  'handsome',
  'plain',
  'quaint',
  'clean',
  'elegant',
  'easy',
  'angry',
  'crazy',
  'helpful',
  'mushy',
  'odd',
  'unsightly',
  'adorable',
  'important',
  'inexpensive',
  'cheap',
  'expensive',
  'fancy',
];
const COLOURS = [
  'red',
  'yellow',
  'blue',
  'green',
  'pink',
  'brown',
  'purple',
  'brown',
  'white',
  'black',
  'orange',
];
const NOUNS = [
  'table',
  'chair',
  'house',
  'bbq',
  'desk',
  'car',
  'pony',
  'cookie',
  'sandwich',
  'burger',
  'pizza',
  'mouse',
  'keyboard',
];

/** A row's background by `id % 3`, and a selected row's instead. */
export const TINTS = ['#1c1c1e', '#232326', '#2a2a33'] as const;
export const SELECTED = '#0a84ff';

export interface Row {
  readonly id: number;
  readonly label: string;
}

export interface State {
  readonly rows: readonly Row[];
  readonly selected: number | null;
}

/** One counter for the life of the app: a replaced row never reuses an old id. */
let nextId = 1;

export function build(count: number): Row[] {
  const rows = new Array<Row>(count);
  for (let i = 0; i < count; i++) {
    const id = nextId++;
    rows[i] = { id, label: `${ADJECTIVES[id % 25]} ${COLOURS[id % 11]} ${NOUNS[id % 13]}` };
  }
  return rows;
}

interface Op {
  setup(state: State): State;
  run(state: State): State;
}

const fresh = (): State => ({ rows: build(1000), selected: null });

export const OPS: Readonly<Record<string, Op>> = {
  create1k: {
    setup: () => ({ rows: [], selected: null }),
    run: (s) => ({ ...s, rows: build(1000) }),
  },
  replace1k: { setup: fresh, run: (s) => ({ ...s, rows: build(1000) }) },
  update10th: {
    setup: fresh,
    run: (s) => ({
      ...s,
      rows: s.rows.map((row, i) => (i % 10 === 0 ? { ...row, label: row.label + ' !!!' } : row)),
    }),
  },
  select: { setup: fresh, run: (s) => ({ ...s, selected: s.rows[5]!.id }) },
  swap: {
    setup: fresh,
    run: (s) => {
      const rows = s.rows.slice();
      [rows[1], rows[998]] = [rows[998]!, rows[1]!];
      return { ...s, rows };
    },
  },
  remove: { setup: fresh, run: (s) => ({ ...s, rows: s.rows.filter((_, i) => i !== 5) }) },
  create10k: {
    setup: () => ({ rows: [], selected: null }),
    run: (s) => ({ ...s, rows: build(10000) }),
  },
  append1k: { setup: fresh, run: (s) => ({ ...s, rows: [...s.rows, ...build(1000)] }) },
  clear: { setup: fresh, run: (s) => ({ ...s, rows: [] }) },
};

/**
 * The first frame after the framework has committed a change, with the change mounted into native
 * views: `requestAnimationFrame`, then `setTimeout(0)` inside it, then a round trip through the
 * main thread, the rule WORKLOAD.md sets for ng-native and React Native alike.
 *
 * The round trip is what makes the time honest. Both commit on the JavaScript thread and mount on
 * the main thread afterwards, and a JavaScript frame callback does not wait for the mount: a
 * change that took seconds to mount read as done in milliseconds. The app's own `BenchMounted`
 * module (modules/bench-mounted) answers once the change is mounted and drawn: on iOS and macOS
 * from the main thread's run loop after Core Animation has committed the turn the mount ran in,
 * and on Android after the UI thread's next frame, whose callbacks mount and whose traversal
 * draws. A main-queue answer alone is not enough: when it is queued before the mount block starts,
 * both run in the same turn, before the layout, drawing and commit, and the time leaves them out.
 * Where the module is absent, `AppState.getCurrentAppState`, which answers from the main queue,
 * is the fallback.
 */
export function frame(): Promise<void> {
  return new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))).then(
    mounted,
  );
}

interface AppStateModule {
  getCurrentAppState(success: () => void, failure: () => void): void;
}

interface BenchMountedModule {
  mounted(): Promise<void>;
}

function mounted(): Promise<void> {
  const module =
    (globalThis as { expo?: { modules?: { BenchMounted?: BenchMountedModule } } }).expo?.modules
      ?.BenchMounted ?? TurboModuleRegistry.get<BenchMountedModule & TurboModule>('BenchMounted');
  if (module) return module.mounted();
  const appState = NativeModules['AppState'] as AppStateModule | undefined;
  if (!appState) return Promise.resolve();
  return new Promise((resolve) => appState.getCurrentAppState(resolve, resolve));
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The harness's server. A simulator shares the Mac's loopback, and on an Android device the harness
 * forwards the port to it (`adb reverse`), so this is right everywhere.
 */
const BASE = 'http://127.0.0.1:51742';

interface Command {
  cmd: 'run' | 'state' | 'quit';
  op?: string;
  rows?: number;
}

export interface ClientOptions {
  /** The app id: `ng-native` or `react-native`. */
  app: string;
  /** Hand `state` to the framework, as its idiomatic state change. */
  render(state: State): void;
  /** End the process, where the platform lets an app do that. */
  quit(): void;
}

/** The harness protocol: first frame, then commands until `quit`. */
export async function runClient({ app, render, quit }: ClientOptions): Promise<void> {
  const post = (path: string, body: object) =>
    fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app, ...body }),
    });
  let state: State = { rows: [], selected: null };
  const set = (next: State) => {
    state = next;
    render(state);
  };

  set(state);
  await frame();
  await post('/ready', { t: Date.now() });

  for (;;) {
    const command = await nextCommand(app);
    try {
      if (command.cmd === 'run') {
        const op = OPS[command.op ?? ''];
        if (!op) throw new Error(`unknown op ${command.op}`);
        set(op.setup(state));
        await frame();
        await delay(50);
        const start = performance.now();
        set(op.run(state));
        await frame();
        const ms = performance.now() - start;
        await post('/result', { cmd: 'run', op: command.op, ms });
      } else if (command.cmd === 'state') {
        set({ rows: command.rows ? build(command.rows) : [], selected: null });
        await frame();
        await post('/result', { cmd: 'state', rows: command.rows });
      } else if (command.cmd === 'quit') {
        await post('/result', { cmd: 'quit' });
        quit();
        return;
      }
    } catch (error) {
      await post('/result', { error: String((error as Error)?.message ?? error) });
    }
  }
}

/**
 * The next command. The server holds the request until it has one, which can take minutes, and
 * `fetch` has no timeout to set: iOS and macOS give up on it after 60 seconds. An
 * XMLHttpRequest's `timeout` reaches the native request, so the wait is ten minutes, the floor
 * WORKLOAD.md sets. A failed request is not retried: an app whose harness has gone stops asking,
 * rather than taking the commands of the next run on the same port.
 */
function nextCommand(app: string): Promise<Command> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('GET', `${BASE}/cmd?app=${app}`);
    request.timeout = 10 * 60_000;
    request.onload = () => {
      try {
        resolve(JSON.parse(request.responseText) as Command);
      } catch (error) {
        reject(error as Error);
      }
    };
    request.onerror = () => reject(new Error('GET /cmd failed'));
    request.ontimeout = () => reject(new Error('GET /cmd timed out'));
    request.send();
  });
}
