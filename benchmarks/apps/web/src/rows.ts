/** The data and operations in benchmarks/WORKLOAD.md, as in harness/reference-client.mjs. */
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

export interface Row {
  readonly id: number;
  readonly label: string;
}

export interface BenchState {
  readonly rows: readonly Row[];
  readonly selected: number | null;
}

let nextId = 1;

export function build(n: number): Row[] {
  const rows = new Array<Row>(n);
  for (let i = 0; i < n; i++) {
    const id = nextId++;
    rows[i] = { id, label: `${ADJECTIVES[id % 25]} ${COLOURS[id % 11]} ${NOUNS[id % 13]}` };
  }
  return rows;
}

interface Op {
  setup(state: BenchState): BenchState;
  run(state: BenchState): BenchState;
}

const fresh1k = (): BenchState => ({ rows: build(1000), selected: null });
const empty = (): BenchState => ({ rows: [], selected: null });

export const OPS: Record<string, Op> = {
  create1k: { setup: empty, run: (s) => ({ ...s, rows: build(1000) }) },
  replace1k: { setup: fresh1k, run: (s) => ({ ...s, rows: build(1000) }) },
  update10th: {
    setup: fresh1k,
    run: (s) => ({
      ...s,
      rows: s.rows.map((r, i) => (i % 10 === 0 ? { ...r, label: r.label + ' !!!' } : r)),
    }),
  },
  select: { setup: fresh1k, run: (s) => ({ ...s, selected: s.rows[5].id }) },
  swap: {
    setup: fresh1k,
    run: (s) => {
      const rows = s.rows.slice();
      [rows[1], rows[998]] = [rows[998], rows[1]];
      return { ...s, rows };
    },
  },
  remove: { setup: fresh1k, run: (s) => ({ ...s, rows: s.rows.filter((_, i) => i !== 5) }) },
  create10k: { setup: empty, run: (s) => ({ ...s, rows: build(10000) }) },
  append1k: { setup: fresh1k, run: (s) => ({ ...s, rows: [...s.rows, ...build(1000)] }) },
  clear: { setup: fresh1k, run: (s) => ({ ...s, rows: [] }) },
};
