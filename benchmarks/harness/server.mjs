/**
 * The harness side of the protocol in WORKLOAD.md: an HTTP server the app under test talks to.
 *
 * The app is the client throughout, which is what lets one harness drive a web view, a Dart VM, a
 * Swift process and Hermes alike: each only needs an HTTP client. The app announces its first
 * frame (`POST /ready`), then long-polls `GET /cmd` for the next command and answers each with
 * `POST /result`. The server holds a `GET /cmd` until the harness has something to send.
 */
import { createServer } from 'node:http';

export const PORT = Number(process.env.BENCH_PORT ?? 51742);

/** @typedef {{ app?: string, cmd?: string, op?: string, ms?: number, rows?: number, error?: string }} Result */

export class BenchServer {
  /** @type {import('node:http').Server} */
  #server;
  /** @type {import('node:http').ServerResponse | null} */
  #waitingPoll = null;
  /** @type {object[]} */
  #queued = [];
  /** @type {((value: { app: string, t: number }) => void) | null} */
  #onReady = null;
  /** @type {((value: Result) => void) | null} */
  #onResult = null;
  /** @type {{ app: string, t: number } | null} */
  #ready = null;
  /** The app under test. Anything else talking to the port (a stray launch) is turned away. */
  #expected = /** @type {string | null} */ (null);

  /**
   * Listen on the port, waiting while another harness run holds it: two runs at once would share
   * the CPU and skew each other's numbers, so the port doubles as the lock that serialises them.
   *
   * @param {number} waitMs how long to wait for the port before giving up
   */
  async start(waitMs = 30 * 60_000) {
    const deadline = Date.now() + waitMs;
    for (let announced = false; ;) {
      // An app killed while it posts aborts the request, which rejects the body read: that request
      // is dropped, and the run carries on.
      this.#server = createServer((req, res) => {
        this.#handle(req, res).catch(() => res.destroy());
      });
      // No keep-alive timeout on the long poll: an app may wait minutes between commands.
      this.#server.requestTimeout = 0;
      this.#server.headersTimeout = 0;
      this.#server.keepAliveTimeout = 600_000;
      try {
        await new Promise((resolve, reject) => {
          this.#server.once('error', reject);
          this.#server.listen(PORT, '127.0.0.1', () => resolve(undefined));
        });
        return this;
      } catch (error) {
        if (
          /** @type {NodeJS.ErrnoException} */ (error).code !== 'EADDRINUSE' ||
          Date.now() > deadline
        )
          throw error;
        if (!announced)
          console.error(`port ${PORT} is busy (another harness run?), waiting for it`);
        announced = true;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }

  stop() {
    this.#waitingPoll?.destroy();
    this.#server.closeAllConnections();
    return new Promise((resolve) => this.#server.close(() => resolve(undefined)));
  }

  /**
   * Forget the previous launch (its ready message and any command it never collected) and accept
   * messages only from `app` from now on.
   *
   * @param {string | null} [app]
   */
  reset(app = null) {
    this.#expected = app;
    this.#ready = null;
    this.#queued = [];
    this.#waitingPoll = null;
    this.#onReady = null;
    this.#onResult = null;
  }

  /** The first-frame message of the current launch. @param {number} timeoutMs */
  ready(timeoutMs = 60_000) {
    if (this.#ready) return Promise.resolve(this.#ready);
    return withTimeout(
      new Promise((resolve) => (this.#onReady = resolve)),
      timeoutMs,
      'the app never reported its first frame (POST /ready)',
    );
  }

  /**
   * Send one command and wait for its result. Fails on an `error` result, so a broken run never
   * reads as a number.
   *
   * @param {object} command
   * @param {number} timeoutMs
   * @returns {Promise<Result>}
   */
  async send(command, timeoutMs = 120_000) {
    const result = withTimeout(
      new Promise((resolve) => (this.#onResult = resolve)),
      timeoutMs,
      `no result for ${JSON.stringify(command)}`,
    );
    this.#queued.push(command);
    this.#flush();
    const value = /** @type {Result} */ (await result);
    if (value.error) throw new Error(`the app failed ${JSON.stringify(command)}: ${value.error}`);
    return value;
  }

  #flush() {
    if (!this.#waitingPoll || !this.#queued.length) return;
    const res = this.#waitingPoll;
    this.#waitingPoll = null;
    send(res, 200, this.#queued.shift());
  }

  /** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
  async #handle(req, res) {
    if (req.method === 'OPTIONS') return send(res, 204);
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const from = url.searchParams.get('app');
    if (req.method === 'GET' && url.pathname === '/cmd') {
      if (this.#expected && from !== this.#expected) {
        return send(res, 409, { error: `this run is measuring ${this.#expected}, not ${from}` });
      }
      this.#waitingPoll?.destroy();
      this.#waitingPoll = res;
      req.on('close', () => {
        if (this.#waitingPoll === res && !res.writableEnded) this.#waitingPoll = null;
      });
      return this.#flush();
    }
    if (req.method === 'POST' && (url.pathname === '/ready' || url.pathname === '/result')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      let value;
      try {
        value = JSON.parse(body || '{}');
      } catch {
        return send(res, 400, { error: 'body is not JSON' });
      }
      if (this.#expected && value.app !== this.#expected) {
        return send(res, 409, {
          error: `this run is measuring ${this.#expected}, not ${value.app}`,
        });
      }
      send(res, 200, { ok: true });
      if (url.pathname === '/ready') {
        this.#ready = value;
        this.#onReady?.(value);
      } else {
        this.#onResult?.(value);
      }
      return;
    }
    send(res, 404, { error: `no route ${req.method} ${url.pathname}` });
  }
}

/** @param {import('node:http').ServerResponse} res @param {number} status @param {unknown} [body] */
function send(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Private-Network': 'true',
  });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

/** @template T @param {Promise<T>} promise @param {number} ms @param {string} message */
function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms))),
  ]).finally(() => clearTimeout(timer));
}
