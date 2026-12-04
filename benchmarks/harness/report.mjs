#!/usr/bin/env node
/**
 * Turn results files into Markdown tables.
 *
 *   node harness/report.mjs results/macos-....json results/ios-....json > tables.md
 *
 * The tables go in RESULTS.md from `## macOS` down; the notes above them are written by hand.
 *
 * Several files for one platform merge by app id, the later file winning, so one app can be re-run
 * on its own without re-running the rest.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OPS } from './run.mjs';

const ORDER = ['swiftui', 'ng-native', 'react-native', 'flutter', 'tauri', 'electron'];
const NAMES = {
  swiftui: 'SwiftUI (native baseline)',
  'ng-native': 'ng-native',
  'react-native': 'React Native',
  flutter: 'Flutter',
  tauri: 'Tauri',
  electron: 'Electron',
};

/** @param {string[]} files */
export function load(files) {
  /** @type {Map<string, { machine: any, options: any, apps: Map<string, any> }>} */
  const platforms = new Map();
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8'));
    const entry = platforms.get(run.platform) ?? {
      machine: run.machine,
      options: run.options,
      apps: new Map(),
    };
    for (const result of run.results) {
      if (!result.error) entry.apps.set(result.id, { ...result, date: run.date });
    }
    platforms.set(run.platform, entry);
  }
  return platforms;
}

const fmt = (n, digits = 1) => (n === null || n === undefined ? '-' : Number(n).toFixed(digits));

/** The best value in a row in bold, so a table reads at a glance. Lower is better throughout. */
function row(label, values, digits = 1) {
  const numbers = values.filter((v) => typeof v === 'number');
  const best = numbers.length > 1 ? Math.min(...numbers) : null;
  // `best` is null with fewer than two numbers, and an empty cell is never the best.
  return `| ${label} | ${values.map((v) => (best !== null && v === best ? `**${fmt(v, digits)}**` : fmt(v, digits))).join(' | ')} |`;
}

/** @param {ReturnType<typeof load>} platforms */
export function markdown(platforms) {
  const out = [];
  for (const [platform, { machine, options, apps }] of platforms) {
    const ids = [...apps.keys()].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
    const list = ids.map((id) => apps.get(id));
    // The days the apps in the tables were measured, which differ when one app was re-run.
    const dates = [...new Set(list.map((r) => r.date.slice(0, 10)))].sort().join(' and ');
    const title =
      { macos: 'macOS', ios: 'iOS simulator', android: 'Android' }[platform] ?? platform;
    out.push(`## ${title}`, '');
    // On Android, the device the apps ran on; the Mac only drove it.
    const where =
      platform === 'android'
        ? `${machine.device} (${machine.soc}), Android ${machine.android}`
        : `${machine.cpu}, ${machine.memoryGb} GB, macOS ${machine.macos}`;
    out.push(
      `${where}. ${dates}. ` +
        `${options.launches} timed launches after a warm-up, ${options.iterations - 2} timed iterations of each operation after two warm-ups; medians. Lower is better; the best in each row is bold.`,
      '',
    );
    const head = `| | ${ids.map((id) => NAMES[id] ?? id).join(' | ')} |`;
    const rule = `| --- | ${ids.map(() => '---:').join(' | ')} |`;

    out.push('### Size, launch and idle', '', head, rule);
    out.push(
      row(
        'App size (MB)',
        list.map((r) => r.size.appMb),
      ),
    );
    out.push(
      row(
        'Download, zipped (MB)',
        list.map((r) => r.size.zippedMb),
      ),
    );
    out.push(
      row(
        'Launch to first frame (ms)',
        list.map((r) => r.launchMs),
        0,
      ),
    );
    out.push(
      row(
        'First launch after install (ms)',
        list.map((r) => r.coldLaunchMs),
        0,
      ),
    );
    out.push(
      row(
        'Idle memory (MB)',
        list.map((r) => r.idleMb),
      ),
    );
    out.push(
      row(
        'Processes',
        list.map((r) => r.idleProcesses?.length ?? null),
        0,
      ),
    );
    out.push(
      row(
        'Idle CPU (%)',
        list.map((r) => r.idleCpu),
        2,
      ),
    );
    out.push(
      row(
        'Idle wakeups (/s)',
        list.map((r) => r.idleWakeups),
      ),
    );
    out.push('');

    out.push('### Memory under load (MB)', '', head, rule);
    out.push(
      row(
        '1,000 rows',
        list.map((r) => r.memory.rows1k),
      ),
    );
    out.push(
      row(
        '10,000 rows',
        list.map((r) => r.memory.rows10k),
      ),
    );
    out.push(
      row(
        'Cleared again',
        list.map((r) => r.memory.afterClear),
      ),
    );
    out.push(
      row(
        'Empty again after the operations',
        list.map((r) => r.memory.afterOps ?? r.memory.rows0),
      ),
    );
    out.push('');

    out.push('### Operations (ms, median)', '', head, rule);
    for (const op of OPS)
      out.push(
        row(
          `\`${op}\``,
          list.map((r) => r.ops[op]?.median ?? null),
          2,
        ),
      );
    out.push('');

    // Only where the native baseline ran: Android has none yet.
    const base = apps.get('swiftui');
    if (base) {
      out.push('### Relative to the native baseline', '', head, rule);
      const ratio = (r, pick) => {
        const a = pick(r);
        const b = pick(base);
        return typeof a === 'number' && typeof b === 'number' && b > 0 ? a / b : null;
      };
      const geomean = (r) => {
        const ratios = OPS.map((op) => ratio(r, (x) => x.ops[op]?.median)).filter((x) => x);
        return ratios.length
          ? Math.exp(ratios.reduce((s, x) => s + Math.log(x), 0) / ratios.length)
          : null;
      };
      out.push(row('Operations, geometric mean (x)', list.map(geomean), 2));
      out.push(
        row(
          'Idle memory (x)',
          list.map((r) => ratio(r, (x) => x.idleMb)),
          2,
        ),
      );
      out.push(
        row(
          'Launch (x)',
          list.map((r) => ratio(r, (x) => x.launchMs)),
          2,
        ),
      );
      out.push(
        row(
          'App size (x)',
          list.map((r) => ratio(r, (x) => x.size.appMb)),
          1,
        ),
      );
      out.push('');
    }

    out.push('<details><summary>Idle memory by process</summary>', '');
    for (const r of list) {
      out.push(
        `- **${NAMES[r.id] ?? r.id}**: ${r.idleProcesses.map((p) => `${p.name} ${fmt(p.mb)}`).join(', ')}`,
      );
    }
    out.push('', '</details>', '');
  }
  return out.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write(markdown(load(process.argv.slice(2))));
}
