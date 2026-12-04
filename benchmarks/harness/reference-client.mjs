/**
 * The protocol in WORKLOAD.md as plain JavaScript, with no UI: the shape every app's client takes,
 * and what `protocol.test.mjs` drives the server with. An app replaces `render` with its own state
 * change and `frame` with its framework's wait.
 */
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

let nextId = 1;
export function build(n) {
  const rows = new Array(n);
  for (let i = 0; i < n; i++) {
    const id = nextId++;
    rows[i] = { id, label: `${ADJECTIVES[id % 25]} ${COLOURS[id % 11]} ${NOUNS[id % 13]}` };
  }
  return rows;
}

/** Setup and run of each operation, as pure steps from one state to the next. */
export const OPS = {
  create1k: {
    setup: () => ({ rows: [], selected: null }),
    run: (s) => ({ ...s, rows: build(1000) }),
  },
  replace1k: {
    setup: () => ({ rows: build(1000), selected: null }),
    run: (s) => ({ ...s, rows: build(1000) }),
  },
  update10th: {
    setup: () => ({ rows: build(1000), selected: null }),
    run: (s) => ({
      ...s,
      rows: s.rows.map((r, i) => (i % 10 === 0 ? { ...r, label: r.label + ' !!!' } : r)),
    }),
  },
  select: {
    setup: () => ({ rows: build(1000), selected: null }),
    run: (s) => ({ ...s, selected: s.rows[5].id }),
  },
  swap: {
    setup: () => ({ rows: build(1000), selected: null }),
    run: (s) => {
      const rows = s.rows.slice();
      [rows[1], rows[998]] = [rows[998], rows[1]];
      return { ...s, rows };
    },
  },
  remove: {
    setup: () => ({ rows: build(1000), selected: null }),
    run: (s) => ({ ...s, rows: s.rows.filter((_, i) => i !== 5) }),
  },
  create10k: {
    setup: () => ({ rows: [], selected: null }),
    run: (s) => ({ ...s, rows: build(10000) }),
  },
  append1k: {
    setup: () => ({ rows: build(1000), selected: null }),
    run: (s) => ({ ...s, rows: [...s.rows, ...build(1000)] }),
  },
  clear: { setup: () => ({ rows: build(1000), selected: null }), run: (s) => ({ ...s, rows: [] }) },
};

/**
 * @param {{ app: string, base?: string, render: (state: any) => void, frame: () => Promise<void>,
 *   now?: () => number, quit?: () => void }} options
 */
export async function runClient({
  app,
  base = 'http://127.0.0.1:51742',
  render,
  frame,
  now = () => performance.now(),
  quit = () => {},
}) {
  const post = (path, body) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app, ...body }),
    });
  let state = { rows: [], selected: null };
  const set = (next) => {
    state = next;
    render(state);
  };

  render(state);
  await frame();
  await post('/ready', { t: Date.now() });

  for (;;) {
    const command = await (await fetch(`${base}/cmd?app=${app}`)).json();
    try {
      if (command.cmd === 'run') {
        const op = OPS[command.op];
        if (!op) throw new Error(`unknown op ${command.op}`);
        set(op.setup(state));
        await frame();
        await new Promise((resolve) => setTimeout(resolve, 50));
        const start = now();
        set(op.run(state));
        await frame();
        await post('/result', { cmd: 'run', op: command.op, ms: now() - start });
      } else if (command.cmd === 'state') {
        set({ rows: command.rows ? build(command.rows) : [], selected: null });
        await frame();
        await post('/result', { cmd: 'state', rows: command.rows });
      } else if (command.cmd === 'quit') {
        await post('/result', { cmd: 'quit' });
        return quit();
      }
    } catch (error) {
      await post('/result', { error: String(error?.message ?? error) });
    }
  }
}
