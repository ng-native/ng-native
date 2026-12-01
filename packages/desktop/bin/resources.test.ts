import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { desktopAppConfig } from './app-config.mjs';
import { system } from './host.mjs';
import {
  copyResources,
  isMachO,
  linkResources,
  resourceSources,
  signResources,
} from './resources.mjs';

const config = (resources: { from: string; to: string }[]) =>
  desktopAppConfig({ plugins: [['@ng-native/desktop', { resources }]] });

describe('resources', () => {
  let dir: string;
  const at = (...parts: string[]) => path.join(dir, ...parts);
  const write = (file: string, text = '', mode = 0o644) => {
    mkdirSync(path.dirname(at(file)), { recursive: true });
    writeFileSync(at(file), text);
    chmodSync(at(file), mode);
  };

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'ngn-resources-')));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('takes each target its own build, and names the one that is missing', () => {
    write('helpers/linux-arm64/tool', 'linux');
    write('helpers/macos-universal/tool', 'mac');
    const app = config([{ from: 'helpers/{os}-{arch}/tool', to: 'bin/tool' }]);
    assert.deepEqual(resourceSources(system, dir, app, { os: 'linux', arch: 'arm64' }), [
      { source: at('helpers/linux-arm64/tool'), to: 'bin/tool' },
    ]);
    assert.deepEqual(resourceSources(system, dir, app, { os: 'macos', arch: 'all' }), [
      { source: at('helpers/macos-universal/tool'), to: 'bin/tool' },
    ]);
    assert.throws(
      () => resourceSources(system, dir, app, { os: 'linux', arch: 'x64' }),
      /not there for linux x64: .*linux-x64\/tool does not exist/,
    );
  });

  it('copies files, folders and links inside them, keeping who may run them', () => {
    write('server/bin/tool', 'run me', 0o755);
    write('server/data.txt', 'data');
    symlinkSync('bin/tool', at('server/tool'));
    write('one.txt', 'one');
    symlinkSync(at('server'), at('linked'));
    const sources = resourceSources(
      system,
      dir,
      config([
        { from: 'linked', to: 'server' },
        { from: 'one.txt', to: 'texts/one.txt' },
      ]),
      { os: 'macos', arch: 'arm64' },
    );
    copyResources(system, sources, at('app'));
    assert.equal(readFileSync(at('app/resources/server/tool'), 'utf8'), 'run me');
    assert.equal(readFileSync(at('app/resources/texts/one.txt'), 'utf8'), 'one');
    assert.equal(statSync(at('app/resources/server/bin/tool')).mode & 0o111, 0o111);
    rmSync(at('server'), { recursive: true });
    assert.equal(readFileSync(at('app/resources/server/data.txt'), 'utf8'), 'data');
  });

  for (const link of ['../../outside.txt', '/etc/hosts']) {
    it(`refuses a link out of its resource to ${link}`, () => {
      write('outside.txt');
      mkdirSync(at('server/lib'), { recursive: true });
      symlinkSync(link, at('server/lib/link'));
      const sources = [{ source: at('server'), to: 'server' }];
      assert.throws(() => copyResources(system, sources, at('app')), /outside the resource/);
    });
  }

  it('refuses an absolute link into the package, which is somewhere else once installed', () => {
    write('server/data.txt');
    symlinkSync(at('app/resources/server/data.txt'), at('server/link'));
    const sources = [{ source: at('server'), to: 'server' }];
    assert.throws(() => copyResources(system, sources, at('app')), /outside the resource/);
  });

  it('links a dev run to the files, and drops a resource no longer declared', () => {
    write('a/file.txt', 'a');
    write('b.txt', 'b');
    const both = [
      { source: at('a'), to: 'a' },
      { source: at('b.txt'), to: 'texts/b.txt' },
    ];
    assert.equal(linkResources(system, both, at('dev')), at('dev'));
    writeFileSync(at('a/file.txt'), 'edited');
    assert.equal(readFileSync(at('dev/a/file.txt'), 'utf8'), 'edited');

    linkResources(system, both.slice(1), at('dev'));
    assert.equal(existsSync(at('dev/a')), false);
    assert.equal(linkResources(system, [], at('dev')), null);
    // Only the links went, not what they lead to.
    assert.equal(readFileSync(at('a/file.txt'), 'utf8'), 'edited');
  });

  it('tells a Mach-O from a script, a short file and a Java class', () => {
    const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));
    assert.equal(isMachO(bytes('cffaedfe0c000001')), true);
    assert.equal(isMachO(bytes('cafebabe00000002')), true);
    assert.equal(isMachO(bytes('cafebabe00000041')), false);
    assert.equal(isMachO(bytes('23212f62696e2f73')), false);
    assert.equal(isMachO(bytes('cffaedfe')), false);
  });

  it(
    'signs the programs, deepest first, with their entitlements but get-task-allow',
    { skip: process.platform !== 'darwin' && 'codesign is on macOS only' },
    () => {
      const resources = at('Resources');
      const entitled = at('Resources/resources/tool');
      const bare = at('Resources/resources/lib/deep/bare');
      write('Resources/resources/script.sh', '#!/bin/sh\n', 0o755);
      for (const file of [entitled, bare]) system.copy('/usr/bin/true', file);
      const key = (name: string) => `<key>com.apple.security.${name}</key><true/>`;
      write(
        'in.plist',
        `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${key('cs.allow-jit')}${key('get-task-allow')}</dict></plist>`,
      );
      const codesign = (...args: string[]) =>
        execFileSync('codesign', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      codesign('--force', '--sign', '-', '--entitlements', at('in.plist'), entitled);
      codesign('--remove-signature', bare);

      const signed: string[] = [];
      signResources(system, resources, at('staging'), (target, extra) => {
        signed.push(path.relative(resources, target));
        codesign('--force', '--options', 'runtime', ...extra, '--sign', '-', target);
      });

      assert.deepEqual(signed, ['resources/lib/deep/bare', 'resources/tool']);
      const granted = codesign('--display', '--entitlements', '-', '--xml', entitled);
      assert.match(granted, /cs\.allow-jit/);
      assert.doesNotMatch(granted, /get-task-allow/);
      assert.doesNotMatch(codesign('--display', '--entitlements', '-', '--xml', bare), /allow-jit/);
      codesign('--verify', '--strict', bare);
    },
  );
});
