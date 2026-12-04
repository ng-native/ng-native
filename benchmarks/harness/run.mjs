#!/usr/bin/env node
/**
 * Measure the benchmark apps, one at a time, and write the numbers to `results/`.
 *
 *   node harness/run.mjs --platform macos                    # every app with a macOS build
 *   node harness/run.mjs --platform ios --apps flutter,swiftui
 *   node harness/run.mjs --platform android --apps ng-native,react-native
 *   node harness/run.mjs --platform macos --build            # run each app's build command first
 *   node harness/run.mjs --platform macos --launches 7 --iterations 12
 *
 * Per app it measures:
 * - size: the `.app` on disk, and zipped (roughly what a user downloads)
 * - launchMs: process start to the first frame (POST /ready), median of `--launches` launches after
 *   one warm-up launch that is reported but not counted
 * - idleMb, idleCpu, idleWakeups: memory once settled, then CPU and wakeups over 10 s, summed over
 *   the whole process family (harness/proctree.c)
 * - every operation in WORKLOAD.md, `--iterations` times; the first two are warm-up
 * - memory on a fresh launch with 1,000 rows, with 10,000 rows, and after clearing them again,
 *   then once more, empty, after the operations
 *
 * Nothing else should be running: close other apps, plug in the Mac, leave it alone. Apps run one
 * at a time, the iOS apps on one simulator that nothing else uses, and the Android apps on one
 * device over adb (androidMemoryOf and androidIdleOf below say which readings differ there).
 */
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BenchServer } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const benchmarks = path.dirname(here);
const repo = path.dirname(benchmarks);

export const OPS = [
  'create1k',
  'replace1k',
  'update10th',
  'select',
  'swap',
  'remove',
  'create10k',
  'append1k',
  'clear',
];
const WARMUP_ITERATIONS = 2;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Every app with a bench.json: benchmarks/apps/* and the ng-native example. */
export function findApps() {
  const dirs = [
    ...readdirSync(path.join(benchmarks, 'apps')).map((name) =>
      path.join(benchmarks, 'apps', name),
    ),
    path.join(repo, 'examples', 'benchmark'),
  ];
  return dirs
    .filter((dir) => existsSync(path.join(dir, 'bench.json')))
    .flatMap((dir) => {
      const config = JSON.parse(readFileSync(path.join(dir, 'bench.json'), 'utf8'));
      return (Array.isArray(config) ? config : [config]).map((entry) => ({ ...entry, dir }));
    });
}

/** @param {number[]} values */
export function median(values) {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Apparent size of a directory tree, in bytes. Symbolic links count as links, not as what they
 * point at: a `.framework` links `Versions/Current` and its top-level entries back into itself, and
 * following them counts Electron's and Flutter's frameworks twice.
 *
 * @param {string} dir
 */
export function treeBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) total += treeBytes(full);
    else if (entry.isFile()) total += lstatSync(full).size;
  }
  return total;
}

/** Size of the `.app` zipped with ditto, as it would be downloaded. @param {string} app */
function zippedBytes(app) {
  const zip = path.join(tmpdir(), `bench-${process.pid}-${path.basename(app)}.zip`);
  try {
    execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip]);
    return statSync(zip).size;
  } finally {
    rmSync(zip, { force: true });
  }
}

const MB = 1024 * 1024;

function buildProctree() {
  const out = path.join(tmpdir(), `bench-proctree-${process.pid}`);
  const built = spawnSync('cc', ['-O1', '-o', out, path.join(here, 'proctree.c')], {
    stdio: 'inherit',
  });
  if (built.status !== 0) throw new Error('Could not compile harness/proctree.c with cc.');
  return out;
}

/** @param {string} proctree @param {number} pid */
function memoryOf(proctree, pid) {
  const text = execFileSync(proctree, ['mem', String(pid)], { encoding: 'utf8' });
  const total = /^total (\d+)$/m.exec(text);
  if (!total) throw new Error(`proctree mem ${pid} printed no total:\n${text}`);
  const processes = text
    .split('\n')
    .map((line) => /^(\d+) (\d+) (.*)$/.exec(line))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), mb: round(Number(m[2]) / MB), name: m[3] }));
  return { mb: round(Number(total[1]) / MB), processes };
}

/** @param {string} proctree @param {number} pid @param {number} secs */
function idleOf(proctree, pid, secs) {
  const text = execFileSync(proctree, ['idle', String(pid), String(secs)], { encoding: 'utf8' });
  const cpu = /^cpu ([\d.]+)$/m.exec(text);
  const wakeups = /^wakeups ([\d.]+)$/m.exec(text);
  if (!cpu || !wakeups) throw new Error(`proctree idle printed:\n${text}`);
  return { cpu: Number(cpu[1]), wakeups: Number(wakeups[1]) };
}

const round = (n) => Math.round(n * 100) / 100;

/**
 * Whether the Mac's screen is locked. Behind the lock screen nothing is composited: a web view
 * stops drawing frames altogether (Tauri never reports its first frame), and every other app's
 * frame timing changes, so a run with the screen locked measures nothing worth keeping.
 */
export function screenLocked() {
  const ioreg = spawnSync('ioreg', ['-n', 'Root', '-d1', '-a'], { encoding: 'utf8' });
  if (ioreg.status !== 0) throw new Error(`ioreg failed, so the lock screen cannot be checked`);
  return /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(ioreg.stdout);
}

/**
 * The simulator the iOS apps run on: `BENCH_SIMULATOR`, or the one booted simulator. With several
 * booted, `simctl`'s `booted` picks any of them, so the harness asks which instead.
 */
function simulator() {
  if (process.env.BENCH_SIMULATOR) return process.env.BENCH_SIMULATOR;
  const list = JSON.parse(
    execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'], { encoding: 'utf8' }),
  );
  const booted = Object.values(list.devices)
    .flat()
    .filter((device) => device.state === 'Booted');
  if (booted.length !== 1) {
    throw new Error(
      `${booted.length} simulators are booted: set BENCH_SIMULATOR to the udid of the one to use`,
    );
  }
  return booted[0].udid;
}

/** Whether any process in the group `pgid` is still running. @param {number} pgid */
function groupRunning(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/** @param {number} pgid @param {NodeJS.Signals} signal */
function signalGroup(pgid, signal) {
  try {
    process.kill(-pgid, signal);
  } catch {
    // The group has already gone.
  }
}

/**
 * The Android device the apps run on: `BENCH_ANDROID_SERIAL`, or the one device adb has attached.
 * With several, adb would refuse every command, so the harness asks which instead.
 */
function androidSerial() {
  if (process.env.BENCH_ANDROID_SERIAL) return process.env.BENCH_ANDROID_SERIAL;
  const devices = execFileSync('adb', ['devices'], { encoding: 'utf8' })
    .split('\n')
    .slice(1)
    .map((line) => /^(\S+)\s+device$/.exec(line.trim())?.[1])
    .filter(Boolean);
  if (devices.length !== 1) {
    throw new Error(
      `${devices.length} Android devices are attached: set BENCH_ANDROID_SERIAL to the serial of the one to use`,
    );
  }
  return /** @type {string} */ (devices[0]);
}

/** A command on the Android device, its output as text. @param {string[]} args */
function adb(...args) {
  return execFileSync('adb', ['-s', androidSerial(), ...args], { encoding: 'utf8' });
}

/**
 * Memory of an Android app: its proportional set size from `dumpsys meminfo`, Android's own
 * measure of an app's memory (private pages, and a share of each shared one). macOS and the
 * simulator report a process's physical footprint instead, so compare Android with Android.
 *
 * @param {number} pid @param {string} name
 */
function androidMemoryOf(pid, name) {
  const text = adb('shell', 'dumpsys', 'meminfo', String(pid));
  const pss = /TOTAL PSS:\s+(\d+)/.exec(text);
  if (!pss) throw new Error(`dumpsys meminfo ${pid} printed no TOTAL PSS:\n${text.slice(0, 2000)}`);
  const mb = round((Number(pss[1]) * 1024) / MB);
  return { mb, processes: [{ pid, mb, name }] };
}

/**
 * CPU of an Android app over `secs`: the ticks its threads ran (`utime` and `stime` in
 * `/proc/<pid>/stat`, 100 a second), as a percentage of one core. Android has no per-process count
 * of wakeups to read without root, so that column stays empty.
 *
 * @param {number} pid @param {number} secs
 */
async function androidIdleOf(pid, secs) {
  const ticks = () => {
    const stat = adb('shell', 'cat', `/proc/${pid}/stat`);
    // After the command name, which is in parentheses and may hold spaces: utime and stime are
    // the 12th and 13th fields.
    const fields = stat
      .slice(stat.lastIndexOf(')') + 2)
      .trim()
      .split(/\s+/);
    return Number(fields[11]) + Number(fields[12]);
  };
  const before = ticks();
  await wait(secs * 1000);
  return { cpu: round((ticks() - before) / secs), wakeups: null };
}

/**
 * Whether the Android device's screen is off or locked. An app behind the lock screen is stopped,
 * so it would never report its first frame.
 */
function androidLocked() {
  const power = adb('shell', 'dumpsys', 'power');
  const window = adb('shell', 'dumpsys', 'window');
  return !/mWakefulness=Awake/.test(power) || /isKeyguardShowing=true/.test(window);
}

/** Launchers: start the app, return its pid, and stop it. */
const platforms = {
  macos: {
    /** @param {any} app @param {string} proctree */
    async launch(app, proctree) {
      const bundle = path.resolve(app.dir, app.macos.app);
      const plist = path.join(bundle, 'Contents', 'Info.plist');
      const executable = execFileSync(
        '/usr/libexec/PlistBuddy',
        ['-c', 'Print :CFBundleExecutable', plist],
        {
          encoding: 'utf8',
        },
      ).trim();
      const binary = path.join(bundle, 'Contents', 'MacOS', executable);
      const launchedAt = Date.now();
      // App Nap off, through the argument domain of the app's defaults, which persists nothing: a
      // window macOS thinks is not seen (behind another, or behind the lock screen) has its timers
      // coalesced and its priority lowered after a few idle seconds, which slowed one app's
      // operations fourfold after the idle measurement. A user's app, frontmost, is never napping.
      //
      // Detached, so the app leads a process group of its own, and stopping it stops its helpers.
      const child = spawn(
        proctree,
        ['exec', binary, '-NSAppSleepDisabled', 'YES', ...(app.macos.args ?? [])],
        {
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...launchEnvironment(bundle), ...(app.macos.env ?? {}) },
        },
      );
      const closed = new Promise((resolve) => child.once('close', resolve));
      const started = new Promise((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
      await started;
      const pid = /** @type {number} */ (child.pid);
      // A harness ended by a signal (main turns SIGINT and SIGTERM into an exit) takes the app with
      // it: being detached, it would not get the terminal's SIGINT.
      const killOnExit = () => signalGroup(pid, 'SIGKILL');
      process.on('exit', killOnExit);
      let log = '';
      child.stdout.on('data', (chunk) => (log += chunk));
      child.stderr.on('data', (chunk) => (log += chunk));
      return {
        pid,
        launchedAt,
        log: () => log,
        async stop() {
          signalGroup(pid, 'SIGTERM');
          for (let waited = 0; groupRunning(pid) && waited < 5000; waited += 100) await wait(100);
          if (groupRunning(pid)) signalGroup(pid, 'SIGKILL');
          await Promise.race([closed, wait(5000)]);
          process.off('exit', killOnExit);
        },
      };
    },
    bundle: (app) => path.resolve(app.dir, app.macos.app),
  },
  ios: {
    async launch(app) {
      const device = simulator();
      spawnSync('xcrun', ['simctl', 'terminate', device, app.ios.bundleId]);
      const launchedAt = Date.now();
      const out = execFileSync('xcrun', ['simctl', 'launch', device, app.ios.bundleId], {
        encoding: 'utf8',
      });
      const pid = Number(/:\s*(\d+)/.exec(out)?.[1]);
      if (!pid) throw new Error(`simctl launch printed no pid: ${out}`);
      return {
        pid,
        launchedAt,
        log: () => '',
        async stop() {
          spawnSync('xcrun', ['simctl', 'terminate', device, app.ios.bundleId]);
        },
      };
    },
    install(app) {
      const device = simulator();
      execFileSync('xcrun', ['simctl', 'install', device, path.resolve(app.dir, app.ios.app)], {
        stdio: 'inherit',
      });
    },
    bundle: (app) => path.resolve(app.dir, app.ios.app),
  },
  android: {
    async launch(app) {
      const pkg = app.android.package;
      adb('reverse', 'tcp:51742', 'tcp:51742');
      adb('shell', 'am', 'force-stop', pkg);
      // The launch time from the device's clock, the one the app's `Date.now()` reads: the Mac's
      // differs by however far the two have drifted. `date` runs in the same shell as `am start`,
      // so the time includes starting the activity, as `simctl launch` does on iOS.
      const out = adb('shell', `date +%s%N; am start -n ${pkg}/.MainActivity`);
      const launchedAt = Number(BigInt(out.trim().split('\n')[0]) / 1_000_000n);
      let pid = 0;
      for (let waited = 0; !pid && waited < 10_000; waited += 100) {
        pid = Number(
          spawnSync('adb', ['-s', androidSerial(), 'shell', 'pidof', pkg], {
            encoding: 'utf8',
          }).stdout.trim(),
        );
        if (!pid) await wait(100);
      }
      if (!pid) throw new Error(`${pkg} has no process 10 s after am start:\n${out}`);
      return {
        pid,
        launchedAt,
        log: () => '',
        async stop() {
          adb('shell', 'am', 'force-stop', pkg);
        },
      };
    },
    install(app) {
      execFileSync(
        'adb',
        ['-s', androidSerial(), 'install', '-r', path.resolve(app.dir, app.android.apk)],
        { stdio: 'inherit' },
      );
    },
    bundle: (app) => path.resolve(app.dir, app.android.apk),
    // An APK is already the zip a user downloads.
    size: (bundle) => ({
      appMb: round(statSync(bundle).size / MB),
      zippedMb: round(statSync(bundle).size / MB),
    }),
    memory: (app, pid) => androidMemoryOf(pid, app.android.package),
    idle: (pid, secs) => androidIdleOf(pid, secs),
    // `kill -0` from adb's shell user is refused for an app's process, so ask for its pids instead.
    alive: (pid, app) =>
      spawnSync('adb', ['-s', androidSerial(), 'shell', 'pidof', app.android.package], {
        encoding: 'utf8',
      })
        .stdout.trim()
        .split(/\s+/)
        .includes(String(pid)),
    locked: androidLocked,
    machine: androidDevice,
  },
};

/** The Android device a run measured, for the report. */
function androidDevice() {
  const prop = (name) => adb('shell', 'getprop', name).trim();
  return {
    device: prop('ro.product.model'),
    soc: `${prop('ro.soc.manufacturer')} ${prop('ro.soc.model')}`.trim(),
    android: prop('ro.build.version.release'),
  };
}

/**
 * One app, start to finish.
 *
 * @param {any} app @param {'macos' | 'ios' | 'android'} platform @param {BenchServer} server
 * @param {string} proctree @param {{ launches: number, iterations: number, idleSecs: number }} options
 */
async function measureApp(app, platform, server, proctree, options) {
  const launcher = platforms[platform];
  const bundle = launcher.bundle(app);
  if (!existsSync(bundle))
    throw new Error(`${app.id}: no build at ${bundle}. Build it, or pass --build.`);
  launcher.install?.(app);
  const memory = (pid) => launcher.memory?.(app, pid) ?? memoryOf(proctree, pid);

  const result = {
    id: app.id,
    platform,
    size: launcher.size?.(bundle) ?? {
      appMb: round(treeBytes(bundle) / MB),
      zippedMb: round(zippedBytes(bundle) / MB),
    },
    launches: [],
    coldLaunchMs: null,
    launchMs: null,
    idleMb: null,
    idleProcesses: null,
    idleCpu: null,
    idleWakeups: null,
    ops: {},
    memory: {},
  };

  // Launches: the first is the warm-up (a fresh build compiles and caches on first launch), the
  // rest are timed, and the last also runs the operations.
  for (let launch = 0; launch <= options.launches; launch += 1) {
    server.reset(app.id);
    const running = await launcher.launch(app, proctree);
    try {
      const ready = await server.ready().catch((error) => {
        throw new Error(`${error.message}\n${running.log().slice(-2000)}`);
      });
      const launchMs = ready.t - running.launchedAt;
      result.launches.push(launchMs);
      process.stdout.write(`  launch ${launch}: ${launchMs} ms\n`);
      const last = launch === options.launches;
      if (!last) {
        await server.send({ cmd: 'quit' }, 10_000).catch(() => {});
        continue;
      }

      await wait(3000);
      const idle = memory(running.pid);
      result.idleMb = idle.mb;
      result.idleProcesses = idle.processes;
      const cpu = launcher.idle
        ? await launcher.idle(running.pid, options.idleSecs)
        : idleOf(proctree, running.pid, options.idleSecs);
      result.idleCpu = cpu.cpu;
      result.idleWakeups = cpu.wakeups;
      process.stdout.write(
        `  idle: ${idle.mb} MB in ${idle.processes.length} process(es), ${cpu.cpu}% CPU${cpu.wakeups === null ? '' : `, ${cpu.wakeups} wakeups/s`}\n`,
      );

      // Memory per row on a fresh app, before the operations fill the heap with their garbage.
      for (const [label, rows, settleMs] of [
        ['rows1k', 1000, 2000],
        ['rows10k', 10000, 2000],
        ['afterClear', 0, 3000],
      ]) {
        await server.send({ cmd: 'state', rows });
        await wait(settleMs);
        result.memory[label] = memory(running.pid).mb;
      }

      const samples = Object.fromEntries(OPS.map((op) => [op, []]));
      for (let i = 0; i < options.iterations; i += 1) {
        for (const op of OPS) {
          const { ms } = await server.send({ cmd: 'run', op });
          if (typeof ms !== 'number' || !Number.isFinite(ms))
            throw new Error(`${op}: no ms in the result`);
          if (i >= WARMUP_ITERATIONS) samples[op].push(ms);
        }
        process.stdout.write(`  iteration ${i + 1}/${options.iterations}\r`);
      }
      process.stdout.write('\n');
      for (const op of OPS) {
        result.ops[op] = {
          median: round(median(samples[op])),
          min: round(Math.min(...samples[op])),
          max: round(Math.max(...samples[op])),
          samples: samples[op].map(round),
        };
      }

      // After the operations: what the app holds once it has done some work and is back to an empty
      // list. A runtime that keeps its heap at its high-water mark shows it here.
      await server.send({ cmd: 'state', rows: 0 });
      await wait(3000);
      result.memory.afterOps = memory(running.pid).mb;
      // BENCH_VMMAP=1: where that memory is, by region type, for telling a runtime's heap from
      // native allocations. macOS only, and only the app's own process.
      if (process.env.BENCH_VMMAP && platform === 'macos') {
        result.vmmap = spawnSync('vmmap', ['--summary', String(running.pid)], {
          encoding: 'utf8',
        }).stdout;
      }
      await server.send({ cmd: 'quit' }, 10_000).catch(() => {});
    } catch (error) {
      // What the app last printed, and whether it is still running, say why it stopped answering.
      const alive =
        launcher.alive?.(running.pid, app) ??
        spawnSync('kill', ['-0', String(running.pid)]).status === 0;
      const log = running.log().slice(-3000);
      const detail = `${alive ? 'still running' : 'exited'}${log ? `, last output:\n${log}` : ''}`;
      throw new Error(`${error instanceof Error ? error.message : error} (the app ${detail})`);
    } finally {
      // BENCH_LOG=<file>: what the app printed on its last launch, for a run that needs explaining.
      if (process.env.BENCH_LOG && launch === options.launches) {
        writeFileSync(process.env.BENCH_LOG, running.log());
      }
      await running.stop();
      await wait(1000);
    }
  }
  result.coldLaunchMs = result.launches[0];
  result.launchMs = round(median(result.launches.slice(1)));
  return result;
}

/**
 * The environment an app gets when macOS opens it: the harness's, without the allocator settings
 * a developer's shell may carry (`MallocNanoZone`, `MallocStackLogging`), and with what the app's
 * `Info.plist` asks of a launch through Launch Services (`LSEnvironment`), which running its
 * executable directly would otherwise skip.
 *
 * @param {string} bundle
 */
function launchEnvironment(bundle) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('Malloc')),
  );
  const asked = spawnSync(
    'plutil',
    ['-extract', 'LSEnvironment', 'json', '-o', '-', path.join(bundle, 'Contents', 'Info.plist')],
    { encoding: 'utf8' },
  );
  if (asked.status === 0) Object.assign(env, JSON.parse(asked.stdout));
  return env;
}

async function main(argv) {
  const option = (name, fallback) => {
    const at = argv.indexOf(name);
    return at >= 0 ? argv[at + 1] : fallback;
  };
  const platform = option('--platform', 'macos');
  if (!(platform in platforms))
    throw new Error(`--platform is macos, ios or android, not ${platform}`);
  const wanted = option('--apps')?.split(',');
  const count = (name, fallback, min) => {
    const value = Number(option(name, fallback));
    if (!Number.isInteger(value) || value < min) {
      throw new Error(`${name} is a whole number from ${min}, not ${option(name, fallback)}`);
    }
    return value;
  };
  const options = {
    launches: count('--launches', 5, 1),
    // Each operation needs a timed iteration after the warm-ups.
    iterations: count('--iterations', 10, WARMUP_ITERATIONS + 1),
    idleSecs: count('--idle-secs', 10, 1),
  };
  const apps = findApps().filter((app) => app[platform] && (!wanted || wanted.includes(app.id)));
  if (wanted) {
    const missing = wanted.filter((id) => !apps.some((app) => app.id === id));
    if (missing.length) throw new Error(`No ${platform} build config for: ${missing.join(', ')}`);
  }
  if (!apps.length) throw new Error(`No app has a ${platform} entry in its bench.json.`);

  // The screen that has to stay unlocked: the device's on Android, the Mac's otherwise.
  const locked = platforms[platform].locked ?? screenLocked;
  const proctree = buildProctree();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(130));
  const server = await new BenchServer().start();
  // Keep the display awake and the screen unlocked for the whole run: a web view behind the lock
  // screen stops drawing frames, so an app would never report its first frame.
  const awake = spawn('caffeinate', ['-dimsu', '-w', String(process.pid)], { stdio: 'ignore' });
  awake.on('error', (error) => console.error(`caffeinate did not start: ${error.message}`));
  const results = [];
  let failed = false;
  try {
    for (const app of apps) {
      console.log(`\n${app.id} (${platform})`);
      if (locked() && !argv.includes('--allow-locked')) {
        failed = true;
        console.error('  FAILED: the screen is locked; unlock it and run again');
        results.push({ id: app.id, platform, error: 'the screen was locked' });
        continue;
      }
      if (argv.includes('--build') && app[platform].build) {
        const built = spawnSync(app[platform].build, {
          cwd: app.dir,
          shell: true,
          stdio: 'inherit',
        });
        if (built.status !== 0) {
          console.error(`  build failed`);
          failed = true;
          results.push({ id: app.id, platform, error: 'the build failed' });
          continue;
        }
      }
      try {
        const result = await measureApp(app, platform, server, proctree, options);
        if (locked() && !argv.includes('--allow-locked')) {
          throw new Error('the screen locked during the run');
        }
        results.push(result);
      } catch (error) {
        failed = true;
        console.error(`  FAILED: ${error instanceof Error ? error.message : error}`);
        results.push({
          id: app.id,
          platform,
          error: String(error instanceof Error ? error.message : error),
        });
      }
    }
  } finally {
    awake.kill();
    await server.stop();
    rmSync(proctree, { force: true });
  }

  const outDir = path.join(benchmarks, 'results');
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.join(outDir, `${platform}-${stamp}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      {
        platform,
        machine: { ...machine(), ...platforms[platform].machine?.() },
        date: new Date().toISOString(),
        options,
        results,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`\nWrote ${path.relative(process.cwd(), file)}`);
  if (failed) process.exitCode = 1;
}

function machine() {
  const sysctl = (key) => spawnSync('sysctl', ['-n', key], { encoding: 'utf8' }).stdout.trim();
  const sw = spawnSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).stdout.trim();
  return {
    cpu: sysctl('machdep.cpu.brand_string'),
    memoryGb: Number(sysctl('hw.memsize')) / 1024 ** 3,
    macos: sw,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
