import { app, BrowserWindow, ipcMain, Menu, protocol, session, shell } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { BookPayload, LibraryPayload, PackManifest, VocabData } from '@early-reading/core';

const SCHEME = 'early-reading';
const MIME_MP3 = 'audio/mpeg';
// 仅允许从“关于”面板打开这一个仓库地址（系统默认浏览器），不接受渲染层传入任意 URL。
const REPO_URL = 'https://github.com/Shiina-Luka/early-reading';

protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

if (process.env.EARLY_READING_E2E === '1' && process.env.EARLY_READING_TEST_USER_DATA) {
  app.setPath('userData', process.env.EARLY_READING_TEST_USER_DATA);
}

let mainWindow: BrowserWindow | null = null;
let bootstrapPromise: Promise<LibraryPayload> | null = null;

function packsRoot(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'packs');
  return path.resolve(app.getAppPath(), '..', '..', 'resources', 'packs');
}

const VOLUME_ORDER: Record<string, number> = { 上册: 0, 下册: 1 };

function sortKey(pack: PackManifest): [number, number, string] {
  return [pack.grade, VOLUME_ORDER[pack.volume] ?? 9, pack.id];
}

async function readPack(root: string, expectedId?: string): Promise<BookPayload> {
  const manifestRaw = await fs.readFile(path.join(root, 'pack.json'), 'utf8');
  const pack = JSON.parse(manifestRaw) as PackManifest;
  if (pack.schema !== 1 || !/^[a-z0-9-]+$/.test(pack.id)) throw new Error('Unexpected resource pack manifest');
  if (expectedId && pack.id !== expectedId) throw new Error('Pack id does not match folder: ' + expectedId);
  const vocabPath = path.resolve(root, pack.vocab);
  if (!vocabPath.startsWith(root + path.sep)) throw new Error('Invalid vocab path');
  const vocab = JSON.parse(await fs.readFile(vocabPath, 'utf8')) as VocabData;
  const audioUrls: Record<string, string> = {};
  for (const unit of pack.units) {
    audioUrls[String(unit.id)] = `${SCHEME}://pack/${pack.id}/${unit.audio}`;
  }
  return { vocab, pack, audioUrls };
}

async function loadLibrary(): Promise<LibraryPayload> {
  const root = packsRoot();
  const entries = await fs.readdir(root, { withFileTypes: true });
  const books: BookPayload[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    try {
      await fs.access(path.join(dir, 'pack.json'));
    } catch {
      continue;
    }
    books.push(await readPack(dir, entry.name));
  }
  if (!books.length) throw new Error('No resource packs found under ' + root);
  books.sort((a, b) => {
    const ka = sortKey(a.pack);
    const kb = sortKey(b.pack);
    return ka[0] - kb[0] || ka[1] - kb[1] || ka[2].localeCompare(kb[2]);
  });
  return {
    books,
    e2e: process.env.EARLY_READING_E2E === '1',
  };
}

function getBootstrap(): Promise<LibraryPayload> {
  if (!bootstrapPromise) bootstrapPromise = loadLibrary();
  return bootstrapPromise;
}

function normalAudioRelativePath(root: string, rel: string): string | null {
  if (!/^audio\/unit\d{1,2}\.mp3$/.test(rel)) return null;
  const resolved = path.resolve(root, rel);
  if (!resolved.startsWith(root + path.sep)) return null;
  return resolved;
}

async function handlePackRequest(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    if (url.hostname !== 'pack') {
      return new Response('Not found', { status: 404 });
    }
    // /<packId>/audio/unitN.mp3
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length !== 3) return new Response('Not found', { status: 404 });
    let packId: string;
    let rel: string;
    try {
      packId = decodeURIComponent(segments[0]);
      rel = decodeURIComponent(segments[1] + '/' + segments[2]);
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    if (!/^[a-z0-9-]+$/.test(packId)) return new Response('Forbidden', { status: 403 });
    const library = await getBootstrap();
    if (!library.books.some((book) => book.pack.id === packId)) {
      return new Response('Not found', { status: 404 });
    }
    const root = path.resolve(packsRoot(), packId);
    const file = normalAudioRelativePath(root, rel);
    if (!file) return new Response('Forbidden', { status: 403 });

    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = Uint8Array.from(await fs.readFile(file));
    } catch {
      return new Response('Not found', { status: 404 });
    }
    const size = bytes.byteLength;
    const commonHeaders: Record<string, string> = {
      'Content-Type': MIME_MP3,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    };
    if (request.method === 'HEAD') {
      return new Response(null, { status: 200, headers: { ...commonHeaders, 'Content-Length': String(size) } });
    }

    const rangeHeader = request.headers.get('range');
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match || (match[1] === '' && match[2] === '')) {
        return new Response('Range Not Satisfiable', {
          status: 416,
          headers: { ...commonHeaders, 'Content-Range': `bytes */${size}` },
        });
      }
      let start: number;
      let end: number;
      if (match[1] === '') {
        const suffix = Number(match[2]);
        start = Math.max(0, size - suffix);
        end = size - 1;
      } else {
        start = Number(match[1]);
        end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
        return new Response('Range Not Satisfiable', {
          status: 416,
          headers: { ...commonHeaders, 'Content-Range': `bytes */${size}` },
        });
      }
      const part = bytes.slice(start, end + 1);
      return new Response(part, {
        status: 206,
        headers: {
          ...commonHeaders,
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Content-Length': String(part.byteLength),
        },
      });
    }

    return new Response(bytes, {
      status: 200,
      headers: { ...commonHeaders, 'Content-Length': String(size) },
    });
  } catch (error) {
    console.error('Pack protocol failure', error);
    return new Response('Internal error', { status: 500 });
  }
}

function registerIpc(): void {
  ipcMain.handle('early-reading:get-bootstrap', () => getBootstrap());
  ipcMain.handle('early-reading:toggle-fullscreen', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return false;
    const target = !win.isFullScreen();
    win.setFullScreen(target);
    return target;
  });
  ipcMain.handle('early-reading:open-repo', async () => {
    try {
      await shell.openExternal(REPO_URL);
      return true;
    } catch {
      return false;
    }
  });
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    minWidth: 760,
    minHeight: 600,
    show: false,
    backgroundColor: '#eceae3',
    autoHideMenuBar: true,
    title: '英语早读跟读词汇',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  mainWindow = win;
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault();
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  void win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

async function start(): Promise<void> {
  await app.whenReady();
  Menu.setApplicationMenu(null);
  // 纯离线硬闸：应用运行期间拒绝一切 http/https 请求；file 与自定义音频协议不受影响。
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] },
    (_details, callback) => callback({ cancel: true }),
  );
  protocol.handle(SCHEME, handlePackRequest);
  registerIpc();
  createWindow();
}

void start().catch((error) => {
  console.error('Early Reading startup failed', error);
  app.exit(1);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
