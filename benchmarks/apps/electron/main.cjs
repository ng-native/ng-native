// The Electron shell: one 800 x 600 window loading the Angular web build from inside the app,
// over a custom `app://` scheme (Electron's recommendation over file://).
const { app, BrowserWindow, net, protocol } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const WEB = path.join(__dirname, 'web');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

/**
 * Serve the page cross-origin isolated: without it Chromium coarsens
 * performance.now() to 0.1 ms, and the workload asks for 0.01 ms.
 */
async function isolated(pending) {
  const response = await pending;
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  return new Response(response.body, { status: response.status, headers });
}

app.whenReady().then(() => {
  protocol.handle('app', (request) => {
    const pathname = decodeURIComponent(new URL(request.url).pathname);
    const file = path.normalize(path.join(WEB, pathname === '/' ? 'index.html' : pathname));
    if (!file.startsWith(WEB + path.sep)) return new Response('Not found', { status: 404 });
    return isolated(net.fetch(pathToFileURL(file).toString()));
  });

  const window = new BrowserWindow({
    width: 800,
    height: 600,
    resizable: false,
    title: 'Benchmark',
    backgroundColor: '#000000',
    webPreferences: {
      // The run must not stall when another window covers this one.
      backgroundThrottling: false,
    },
  });
  window.loadURL('app://bench/index.html?app=electron');
});

app.on('window-all-closed', () => app.quit());
