'use strict';
const { app, BrowserWindow, protocol, session } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');

// Стандартная защищённая схема: ресурсы и WASM читаются только из пакета.
protocol.registerSchemesAsPrivileged([{ scheme: 'mechcraft', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const contentRoot = path.resolve(__dirname, '../web/dist');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png' };
const policy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-src 'none'";

function createWindow() {
  const win = new BrowserWindow({ width: 1400, height: 900, minWidth: 800, minHeight: 600, title: 'MechCraft CAD', webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => { if (url !== 'mechcraft://app/') event.preventDefault(); });
  win.loadURL('mechcraft://app/');
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    callback({ cancel: !url.startsWith('mechcraft://app/') && !url.startsWith('blob:mechcraft://app/') && !url.startsWith('data:') });
  });
  protocol.handle('mechcraft', async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== 'app' || url.username || url.password || url.port) return new Response('Not found', { status: 404 });
      const pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const target = path.resolve(contentRoot, '.' + pathname);
      if (!target.startsWith(contentRoot + path.sep)) return new Response('Not found', { status: 404 });
      const content = await fs.readFile(target);
      return new Response(content, { headers: { 'Content-Type': mime[path.extname(target)] || 'application/octet-stream', 'Content-Security-Policy': policy, 'X-Content-Type-Options': 'nosniff' } });
    } catch { return new Response('Not found', { status: 404 }); }
  });
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
