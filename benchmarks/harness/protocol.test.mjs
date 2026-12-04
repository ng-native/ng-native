// node --test benchmarks/harness/*.test.mjs: the server and the reference client agree on the protocol.
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { test } from 'node:test';
import { BenchServer } from './server.mjs';
import { build, OPS, runClient } from './reference-client.mjs';

// First: a later test's fetch can reuse a keep-alive socket an earlier test's server closed.
test('a stray app does not take the commands of the app under test', async () => {
  const server = await new BenchServer().start();
  server.reset('expected');
  try {
    const poll = await fetch('http://127.0.0.1:51742/cmd?app=stray', {
      headers: { connection: 'close' },
    });
    assert.equal(poll.status, 409);
    const ready = await fetch('http://127.0.0.1:51742/ready', {
      method: 'POST',
      headers: { connection: 'close' },
      body: JSON.stringify({ app: 'stray', t: 1 }),
    });
    assert.equal(ready.status, 409);
    await assert.rejects(server.ready(200), /never reported/);
  } finally {
    await server.stop();
  }
});

test('an app killed while it posts does not stop the harness', async () => {
  const server = await new BenchServer().start();
  server.reset('expected');
  try {
    await new Promise((resolve, reject) => {
      const socket = connect(51742, '127.0.0.1', () => {
        socket.write(
          'POST /result HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 100\r\n\r\n{"app":',
        );
        setTimeout(() => socket.destroy(), 50);
      });
      socket.on('close', resolve);
      socket.on('error', reject);
    });
    const ready = fetch('http://127.0.0.1:51742/ready', {
      method: 'POST',
      headers: { connection: 'close' },
      body: JSON.stringify({ app: 'expected', t: 1 }),
    });
    assert.equal((await server.ready(2000)).t, 1);
    assert.equal((await ready).status, 200);
  } finally {
    await server.stop();
  }
});

test('a client reports its first frame, runs operations and states, and quits', async () => {
  const server = await new BenchServer().start();
  server.reset('reference');
  try {
    let shown = 0;
    const done = runClient({
      app: 'reference',
      render: (state) => (shown = state.rows.length),
      frame: () => new Promise((resolve) => setTimeout(resolve, 1)),
    });
    const ready = await server.ready(5000);
    assert.equal(ready.app, 'reference');
    assert.ok(Math.abs(ready.t - Date.now()) < 5000);

    const run = await server.send({ cmd: 'run', op: 'create1k' });
    assert.equal(run.op, 'create1k');
    assert.equal(typeof run.ms, 'number');
    assert.equal(shown, 1000);

    await server.send({ cmd: 'state', rows: 10000 });
    assert.equal(shown, 10000);

    await assert.rejects(server.send({ cmd: 'run', op: 'nope' }), /unknown op nope/);

    await server.send({ cmd: 'quit' });
    await done;
  } finally {
    await server.stop();
  }
});

test('the operations change what WORKLOAD.md says they change', () => {
  const rows = build(1000);
  assert.match(rows[0].label, /^\w+ \w+ \w+$/);
  assert.ok(rows.every((row, i) => i === 0 || row.id === rows[i - 1].id + 1));

  const updated = OPS.update10th.run({ rows, selected: null });
  assert.equal(updated.rows.filter((row) => row.label.endsWith(' !!!')).length, 100);
  const swapped = OPS.swap.run({ rows, selected: null });
  assert.equal(swapped.rows[1], rows[998]);
  assert.equal(swapped.rows[998], rows[1]);
  assert.equal(OPS.remove.run({ rows, selected: null }).rows.length, 999);
  assert.equal(OPS.select.run({ rows, selected: null }).selected, rows[5].id);
  const replaced = OPS.replace1k.run({ rows, selected: null });
  assert.ok(replaced.rows.every((row) => !rows.some((old) => old.id === row.id)));
});
