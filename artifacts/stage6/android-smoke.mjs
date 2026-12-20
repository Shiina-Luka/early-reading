#!/usr/bin/env node
// 快速冒烟（仅开发期工具）：安装新 APK，通过 WebView DevTools 验证五册引导数据、
// 侧边栏隔断与跨册切歌，最后截屏。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PACKAGE = 'com.classroom.earlyreading';
const ACTIVITY = `${PACKAGE}/.MainActivity`;
const APK = path.join(ROOT, 'artifacts/android-c/EarlyReading-Android-0.2.0-beta.1-debug.apk');
const OUT = path.join(ROOT, 'artifacts/android-c/smoke-results.json');
const SHOT = path.join(ROOT, 'artifacts/android-c/smoke-grade7.png');
const ADB = 'D:/Android/sdk/platform-tools/adb.exe';
const SERIAL = 'emulator-5554';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function adb(args, opts = {}) {
  const r = spawnSync(ADB, ['-s', SERIAL, ...args], { encoding: opts.buffer ? null : 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0 && !opts.allowFail) throw new Error(`adb ${args.join(' ')}: ${(r.stderr || r.stdout || '').toString().trim()}`);
  return r.stdout;
}

class Cdp {
  constructor(url) {
    this.nextId = 1;
    this.pending = new Map();
    this.requests = [];
    this.responses = [];
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('CDP ws error')), { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8'));
      if (msg.method === 'Network.requestWillBeSent') this.requests.push(msg.params.request.url);
      if (msg.method === 'Network.responseReceived') this.responses.push({ url: msg.params.response.url, status: msg.params.response.status });
      if (!msg.id) return;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
      else p.resolve(msg.result);
    });
  }
  async send(method, params = {}, timeoutMs = 15000) {
    await this.opened;
    const id = this.nextId++;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout ${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function evaluate(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}

async function waitFor(label, fn, timeoutMs = 15000, intervalMs = 200) {
  const deadline = Date.now() + timeoutMs;
  let last, lastErr;
  while (Date.now() < deadline) {
    try { last = await fn(); lastErr = null; if (last) return last; } catch (e) { lastErr = e; }
    await sleep(intervalMs);
  }
  throw new Error(`${label} 超时：last=${JSON.stringify(last)} err=${lastErr?.message || ''}`);
}

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});

const report = { apk: { bytes: readFileSync(APK).length, sha256: createHash('sha256').update(readFileSync(APK)).digest('hex') }, checks: [], passed: false };
function check(id, ok, evidence) {
  report.checks.push({ id, ok: Boolean(ok), evidence });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${JSON.stringify(evidence).slice(0, 400)}`);
  if (!ok) throw new Error(`check failed: ${id}`);
}

async function main() {
  await waitFor('emulator boot', () => adb(['shell', 'getprop', 'sys.boot_completed']).trim() === '1', 180000, 1000);
  report.device = {
    model: adb(['shell', 'getprop', 'ro.product.model']).trim(),
    android: adb(['shell', 'getprop', 'ro.build.version.release']).trim(),
    webview: (adb(['shell', 'dumpsys', 'webviewupdate']).split(/\r?\n/).find((l) => l.includes('Current WebView package')) || '').trim(),
  };
  adb(['uninstall', PACKAGE], { allowFail: true });
  report.install = adb(['install', APK]).trim();
  check('A1', /Success/.test(report.install), report.install);
  adb(['shell', 'pm', 'clear', PACKAGE]);
  adb(['logcat', '-c']);
  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY]);
  const pid = await waitFor('app pid', () => adb(['shell', 'pidof', PACKAGE]).trim().split(/\s+/)[0] || null, 20000);
  const socket = await waitFor('webview devtools socket', () => {
    const unix = adb(['shell', 'cat', '/proc/net/unix']);
    const names = [...unix.matchAll(/@?(webview_devtools_remote_\d+)/g)].map((m) => m[1]);
    return names.find((n) => n === `webview_devtools_remote_${pid}`) || names[0] || null;
  }, 20000, 300);
  const port = await freePort();
  adb(['forward', `tcp:${port}`, `localabstract:${socket}`]);
  let page = null;
  await waitFor('devtools page', async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || null;
    return page;
  }, 15000, 300);
  const ws = new URL(page.webSocketDebuggerUrl);
  ws.hostname = '127.0.0.1';
  const cdp = new Cdp(ws.href);
  await cdp.send('Runtime.enable');
  await waitFor('bridge ready', () => evaluate(cdp, 'document.readyState === "complete" && !!window.earlyReading && !!document.querySelector(".book-group")'), 20000, 200);

  const boot = await evaluate(cdp, `window.earlyReading.getBootstrap().then((b) => ({
    e2e: b.e2e,
    testHook: typeof window.__earlyReadingTest,
    books: b.books.map((x) => ({ id: x.pack.id, grade: x.pack.grade, volume: x.pack.volume, words: x.vocab.words.length, units: x.pack.units.length, urls: x.audioUrls, firstWord: x.vocab.words[0].word }))
  }))`);
  report.bootstrap = boot;
  check('A2', boot.books.map((x) => x.id).join(',') === 'grade7-vol1,grade7-vol2,grade8-vol1,grade8-vol2,grade9-vol1', boot.books.map((x) => x.id));
  check('A3', boot.books.map((x) => x.words).join(',') === '603,423,525,399,263' && boot.books.every((x) => x.units === 6), boot.books.map((x) => `${x.id}:${x.words}/${x.units}`));
  check('A4', boot.books.every((x) => Object.keys(x.urls).length === 6 && Object.entries(x.urls).every(([u, url]) => url === `https://localhost/packs/${x.id}/audio/unit${u}.mp3`)), boot.books[0].urls);
  check('A5', boot.e2e === false && boot.testHook === 'undefined', { e2e: boot.e2e, testHook: boot.testHook });

  const dom = await evaluate(cdp, `(() => {
    const groups = [...document.querySelectorAll('#bookList .book-group')];
    return {
      title: document.title,
      brand: document.querySelector('#brandTitle')?.textContent,
      sub: document.querySelector('#brandSub')?.textContent,
      groups: groups.map((g) => ({
        id: g.getAttribute('data-book'),
        active: g.classList.contains('active'),
        open: g.classList.contains('open'),
        name: g.querySelector('.book-name')?.textContent,
        count: g.querySelector('.book-count')?.textContent,
        caret: g.querySelector('.book-caret')?.textContent,
        units: [...g.querySelectorAll('.unit-btn')].map((b) => b.getAttribute('data-unit')),
      })),
      firstWord: document.querySelector('#cards .solo-word, #cards .word')?.getAttribute('data-word'),
      pageInfo: document.querySelector('#pageInfo')?.innerText,
    };
  })()`);
  report.initialDom = dom;
  check('A6', dom.groups.length === 5 && dom.groups[4].id === 'grade9-vol1' && dom.groups[4].active && dom.groups[4].open && dom.groups[4].units.join(',') === 'all,1,2,3,4,5,6', dom.groups.map((g) => `${g.id}:${g.active ? 'A' : '-'}${g.open ? 'O' : '-'}`));
  check('A7', dom.firstWord === 'leisure' && /第\s*1\s*\/\s*263\s*词/.test(dom.pageInfo || ''), { firstWord: dom.firstWord, pageInfo: dom.pageInfo, title: dom.title, sub: dom.sub });

  // 展开七上并切到「全部单元」。
  await evaluate(cdp, `document.querySelector('.book-group[data-book="grade7-vol1"] .book-head').click(); true`);
  await waitFor('grade7 open', () => evaluate(cdp, `document.querySelector('.book-group[data-book="grade7-vol1"]').classList.contains('open')`), 4000);
  const g7units = await evaluate(cdp, `[...document.querySelectorAll('.book-group[data-book="grade7-vol1"] .unit-btn')].map((b) => b.getAttribute('data-unit') + ':' + b.textContent.trim().replace(/\\s+/g, ' '))`);
  report.grade7Units = g7units;
  check('A8', g7units.length === 7 && g7units[0].startsWith('all:') && g7units[0].includes('603'), g7units);
  await evaluate(cdp, `document.querySelector('.book-group[data-book="grade7-vol1"] .unit-btn[data-unit="all"]').click(); true`);
  await waitFor('grade7 all active', () => evaluate(cdp, `document.querySelector('.book-group[data-book="grade7-vol1"]').classList.contains('active') && document.querySelector('#cards .solo-word, #cards .word')?.getAttribute('data-word') === 'let'`), 6000);
  const g7dom = await evaluate(cdp, `({
    title: document.title,
    brand: document.querySelector('#brandTitle')?.textContent,
    sub: document.querySelector('#brandSub')?.textContent,
    pageInfo: document.querySelector('#pageInfo')?.innerText,
    result: document.querySelector('#resultCount')?.innerText,
    firstWord: document.querySelector('#cards .solo-word, #cards .word')?.getAttribute('data-word'),
    stored: localStorage.getItem('morningVocab'),
  })`);
  report.grade7Dom = g7dom;
  check('A9', /七年级上册/.test(g7dom.title || '') && /603/.test(g7dom.sub || '') && g7dom.firstWord === 'let' && /603/.test(g7dom.result || ''), g7dom);

  // 点词播放：应请求七上 Unit 1 音频。
  await cdp.send('Network.enable');
  cdp.requests.length = 0;
  cdp.responses.length = 0;
  await evaluate(cdp, `document.querySelector('#cards .solo-word, #cards .word').click(); true`);
  const played = await waitFor('grade7 audio request', () => {
    const url = cdp.requests.find((u) => u.includes('/packs/grade7-vol1/audio/unit1.mp3'));
    return url ? { url, responses: cdp.responses.filter((r) => r.url.includes('/packs/grade7-vol1/audio/unit1.mp3')) } : null;
  }, 8000, 200);
  report.played = played;
  check('A10', played.url.endsWith('/packs/grade7-vol1/audio/unit1.mp3') && played.responses.some((r) => r.status === 200 || r.status === 206), played);

  const shot = adb(['exec-out', 'screencap', '-p'], { buffer: true });
  writeFileSync(SHOT, shot);
  const errors = adb(['logcat', '-d', '-s', 'chromium:E', 'Capacitor/Console:E']).trim();
  report.logcatErrors = errors.slice(-2000);
  report.passed = true;
}

main()
  .catch((error) => { report.error = error?.message || String(error); console.error(error); })
  .finally(() => {
    writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(report.passed ? 'ANDROID SMOKE PASS' : 'ANDROID SMOKE FAIL');
    process.exit(report.passed ? 0 : 1);
  });
