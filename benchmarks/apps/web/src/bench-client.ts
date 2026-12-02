import { BenchState, OPS, build } from './rows';

const BASE = 'http://127.0.0.1:51742';

interface Command {
  cmd: 'run' | 'state' | 'quit';
  op?: string;
  rows?: number;
}

/** The workload's "done": the frame after the change has been committed and painted. */
export function frame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The client side of the protocol in benchmarks/WORKLOAD.md, ported from
 * harness/reference-client.mjs. `render` hands a state to the Angular view.
 */
export async function runClient(
  app: string,
  render: (state: BenchState) => void,
  quit: () => void,
): Promise<void> {
  const post = (path: string, body: object) =>
    fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app, ...body }),
    });
  let state: BenchState = { rows: [], selected: null };
  const set = (next: BenchState) => {
    state = next;
    render(state);
  };

  await frame();
  await post('/ready', { t: Date.now() });

  for (;;) {
    let command: Command;
    try {
      command = await (await fetch(`${BASE}/cmd?app=${app}`)).json();
    } catch {
      // A dropped long poll: ask again. The server keeps the command until a poll collects it.
      await wait(100);
      continue;
    }
    try {
      if (command.cmd === 'run') {
        const op = OPS[command.op ?? ''];
        if (!op) throw new Error(`unknown op ${command.op}`);
        set(op.setup(state));
        await frame();
        await wait(50);
        const start = performance.now();
        set(op.run(state));
        await frame();
        await post('/result', { cmd: 'run', op: command.op, ms: performance.now() - start });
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
