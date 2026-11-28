import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { copyPayload } from '../native/scripts/winappsdk-payload.mjs';

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

describe('copyPayload', () => {
  it("puts WebView2's component and loader for the architecture beside the executable", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ngn-payload-'));
    try {
      const nuget = path.join(root, 'nuget');
      const out = path.join(root, 'out');
      const runtimes = path.join(nuget, 'microsoft.web.webview2', 'runtimes');
      write(
        path.join(runtimes, 'win-arm64', 'native_uap', 'Microsoft.Web.WebView2.Core.dll'),
        'core arm64',
      );
      write(path.join(runtimes, 'win-arm64', 'native', 'WebView2Loader.dll'), 'loader arm64');
      write(path.join(runtimes, 'win-x64', 'native', 'WebView2Loader.dll'), 'loader x64');

      copyPayload(nuget, 'arm64', out);

      assert.equal(
        fs.readFileSync(path.join(out, 'Microsoft.Web.WebView2.Core.dll'), 'utf8'),
        'core arm64',
      );
      assert.equal(fs.readFileSync(path.join(out, 'WebView2Loader.dll'), 'utf8'), 'loader arm64');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
