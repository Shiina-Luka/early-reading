#!/usr/bin/env node
/**
 * Stage B final APK verifier (development tooling only; never bundled in the APK).
 *
 * Installs the final non-E2E build, checks that the application test hook is absent,
 * captures the real HTMLAudioElement from outside the app via WebView DevTools,
 * and drives the UI with native ADB touch input.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE = 'com.classroom.earlyreading';
const ACTIVITY = `${PACKAGE}/.MainActivity`;
const argv = process.argv.slice(2);
const option = (name, fallback = null) => {
  const i = argv.indexOf(name);
  return i >= 0 ? (argv[i + 1] ?? fallback) : fallback;
};
const apkPath = path.resolve(ROOT, option('--apk', 'artifacts/android-b/EarlyReading-Android-v1.0-debug.apk'));
const outFile = path.resolve(ROOT, option('--out', 'artifacts/android-b/device-results.json'));
const screenshotIndex = argv.indexOf('--screenshot');
const screenshotNext = screenshotIndex >= 0 ? argv[screenshotIndex + 1] : null;
const screenshotPath = screenshotNext && !screenshotNext.startsWith('--')
  ? path.resolve(ROOT, screenshotNext)
  : path.resolve(ROOT, 'artifacts/android-b/stageB-final.png');
const captureScreenshot = screenshotIndex >= 0;
const wantedSerial = option('--serial', process.env.ANDROID_SERIAL || null);
const shouldInstall = argv.includes('--install');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findAdb() {
  for (const p of [process.env.ADB, process.env.ANDROID_SDK_ROOT && path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools', 'adb.exe'), process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, 'platform-tools', 'adb.exe'), 'adb'].filter(Boolean)) {
    if (spawnSync(p, ['version'], { encoding: 'utf8' }).status === 0) return p;
  }
  throw new Error('找不到 adb');
}
const adbPath = findAdb();
let serial = wantedSerial;
function rawAdb(args, allowFailure = false) {
  const r = spawnSync(adbPath, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0 && !allowFailure) throw new Error(`adb ${args.join(' ')} 失败：${(r.stderr || r.stdout || '').trim()}`);
  return r;
}
function adb(args) { return rawAdb(['-s', serial, ...args]).stdout.trim(); }
function adbBuffer(args) {
  const r = spawnSync(adbPath, ['-s', serial, ...args], { encoding: null, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`adb buffer 失败：${String(r.stderr)}`);
  return r.stdout;
}
function chooseDevice() {
  const devices = rawAdb(['devices', '-l']).stdout.split(/\r?\n/).map((s) => s.trim().match(/^(\S+)\s+(device|offline|unauthorized|no permissions)\b/i)).filter(Boolean).map((m) => ({ serial: m[1], state: m[2] }));
  if (!serial) {
    if (devices.length !== 1) throw new Error(`需要一台在线设备，当前 ${devices.length}`);
    serial = devices[0].serial;
  }
  if (!devices.some((d) => d.serial === serial && d.state === 'device')) throw new Error(`设备 ${serial} 不在线`);
}

class Cdp {
  constructor(url) {
    this.nextId = 1;
    this.pending = new Map();
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('WebView CDP WebSocket 连接失败')), { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8'));
      if (!msg.id) return;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
      else p.resolve(msg.result);
    });
    this.ws.addEventListener('close', () => {
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('CDP 已关闭')); }
      this.pending.clear();
    });
  }
  async send(method, params = {}, timeoutMs = 15000) {
    await this.opened;
    const id = this.nextId++;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP 超时：${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

let cdp = null;
let localPort = null;
let viewportOrigin = null;
const checks = [];
const report = {
  schema: 1,
  kind: 'android-stage-b-final-runtime',
  generatedAt: new Date().toISOString(),
  apk: { path: path.relative(ROOT, apkPath).replaceAll('\\', '/'), bytes: readFileSync(apkPath).length, sha256: createHash('sha256').update(readFileSync(apkPath)).digest('hex') },
  device: {},
  checks,
  scenarios: {},
  runtimeExceptions: [],
  passed: false,
};
function check(id, condition, evidence) {
  checks.push({ id, status: condition ? 'PASS' : 'FAIL', evidence });
  if (!condition) throw new Error(`最终包检查 ${id} 未通过：${JSON.stringify(evidence).slice(0, 1000)}`);
}
function compact(v) {
  return {
    word: v.word, pageInfo: v.pageInfo, modeOn: v.modeOn, followOn: v.followOn,
    gapOn: v.gapOn, audio: v.audio, testHook: v.testHook, e2e: v.e2e,
  };
}
async function freePort() {
  return await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
async function evaluate(expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: false });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function waitValue(label, expression, predicate = (v) => Boolean(v), timeoutMs = 10000, intervalMs = 40) {
  const deadline = Date.now() + timeoutMs;
  let last = null, lastErr = null;
  while (Date.now() < deadline) {
    try { last = await evaluate(expression); lastErr = null; if (predicate(last)) return last; } catch (e) { lastErr = e; }
    await sleep(intervalMs);
  }
  throw new Error(`${label} 超时：last=${JSON.stringify(last)} err=${lastErr?.message || ''}`);
}

async function connectWebView() {
  let pid = '';
  for (let i = 0; i < 60 && !pid; i++) { pid = adb(['shell', 'pidof', PACKAGE]).split(/\s+/)[0] || ''; if (!pid) await sleep(200); }
  if (!pid) throw new Error('找不到应用 pid');
  let socket = null;
  for (let i = 0; i < 60 && !socket; i++) {
    const unix = adb(['shell', 'cat', '/proc/net/unix']);
    const names = [...unix.matchAll(/@?(webview_devtools_remote_\d+)/g)].map((m) => m[1]);
    socket = names.find((n) => n === `webview_devtools_remote_${pid}`) || names[0] || null;
    if (!socket) await sleep(200);
  }
  if (!socket) throw new Error('WebView DevTools socket 不存在；阶段 B 是 debug 构建，本应可调试');
  localPort = await freePort();
  adb(['forward', `tcp:${localPort}`, `localabstract:${socket}`]);
  let page = null;
  for (let i = 0; i < 60 && !page; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${localPort}/json/list`)).json();
      page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || null;
    } catch {}
    if (!page) await sleep(200);
  }
  if (!page) throw new Error('WebView DevTools 无 page target');
  const ws = new URL(page.webSocketDebuggerUrl); ws.hostname = '127.0.0.1';
  cdp = new Cdp(ws.href);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await waitValue('Electron/Android bridge 启动', 'document.readyState === "complete" && !!window.earlyReading && typeof window.__earlyReadingTest === "undefined"', (v) => v === true, 15000, 100);
  report.device.webViewDebugSocket = socket;
}

// External QA instrumentation only: wraps Audio before app boot, not part of APK.
const INSTRUMENT = `(() => {
  const NativeAudio = window.Audio;
  const qa = window.__qa = { audios: [], events: [] };
  function QaAudio(...args) {
    const a = new NativeAudio(...args);
    qa.audios.push(a);
    for (const type of ['play', 'playing', 'pause', 'ended', 'seeking', 'seeked', 'error']) {
      a.addEventListener(type, () => qa.events.push({ type, t: Math.round(performance.now()), currentTime: Number(a.currentTime.toFixed(4)), paused: a.paused, src: a.src }));
    }
    return a;
  }
  QaAudio.prototype = NativeAudio.prototype;
  Object.setPrototypeOf(QaAudio, NativeAudio);
  window.Audio = QaAudio;
})()`;
const READY_EXPR = `(() => {
  const qa = window.__qa;
  return document.readyState === 'complete' && !!window.earlyReading && !!qa && qa.audios.length >= 1 && !!document.querySelector('.solo-word');
})()`;
const VIEW_EXPR = `(() => {
  const qa = window.__qa;
  const a = qa && qa.audios && qa.audios[qa.audios.length - 1];
  const solo = document.querySelector('.solo-word');
  return {
    title: document.title,
    testHook: typeof window.__earlyReadingTest,
    e2e: window.__EARLY_READING_ANDROID_BOOTSTRAP__ && window.__EARLY_READING_ANDROID_BOOTSTRAP__.e2e,
    word: solo ? solo.getAttribute('data-word') : null,
    pageInfo: (document.querySelector('#pageInfo')?.innerText || '').trim(),
    resultCount: (document.querySelector('#resultCount')?.innerText || '').trim(),
    modeOn: document.querySelector('#modeBtn')?.classList.contains('on') || false,
    followOn: document.querySelector('#followBtn')?.classList.contains('on') || false,
    gapOn: document.querySelector('.gap-btn.on')?.getAttribute('data-gap') || null,
    advancedHidden: document.querySelector('#advanced')?.hidden ?? null,
    audioCount: qa ? qa.audios.length : -1,
    audio: a ? {
      src: a.src, currentTime: a.currentTime, paused: a.paused, ended: a.ended,
      readyState: a.readyState, playbackRate: a.playbackRate, errorCode: a.error ? a.error.code : null,
    } : null,
  };
})()`;
const view = () => evaluate(VIEW_EXPR);
async function waitView(label, predicate, timeoutMs = 8000, intervalMs = 40) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try { last = await view(); if (predicate(last)) return last; } catch {}
    await sleep(intervalMs);
  }
  throw new Error(`${label} 超时：last=${JSON.stringify(last)}`);
}
async function reloadClean() {
  await evaluate('localStorage.clear(); setTimeout(() => location.reload(), 20); true');
  await sleep(300);
  await waitValue('干净页面重载', READY_EXPR, (v) => v === true, 15000, 100);
  viewportOrigin = null;
  await sleep(300);
}
async function getRect(selector) {
  return await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { found: false };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return { found: true, x: r.x, y: r.y, width: r.width, height: r.height, dpr: window.devicePixelRatio, innerWidth: window.innerWidth, innerHeight: window.innerHeight, visible: r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none', disabled: Boolean(el.disabled), text: (el.innerText || '').slice(0, 80) };
  })()`);
}
async function getViewportOrigin() {
  if (viewportOrigin) return viewportOrigin;
  adb(['shell', 'uiautomator', 'dump', '/sdcard/early-reading-stageb-window.xml']);
  const xml = adb(['shell', 'cat', '/sdcard/early-reading-stageb-window.xml']);
  const m = /<node\b[^>]*class="android\.webkit\.WebView"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(xml);
  if (!m) throw new Error('无法读取 WebView 物理屏幕 bounds');
  viewportOrigin = { x: +m[1], y: +m[2], width: +m[3] - +m[1], height: +m[4] - +m[2] };
  report.device.webViewBounds = viewportOrigin;
  return viewportOrigin;
}
async function tap(selector) {
  let rect;
  for (let i = 0; i < 20; i++) { rect = await getRect(selector); if (rect.found && rect.visible) break; await sleep(100); }
  if (!rect?.found || !rect.visible) throw new Error(`触点不可见：${selector} ${JSON.stringify(rect)}`);
  const origin = await getViewportOrigin();
  const localX = Math.round((rect.x + rect.width / 2) * rect.dpr);
  const localY = Math.round((rect.y + rect.height / 2) * rect.dpr);
  const x = origin.x + localX, y = origin.y + localY;
  adb(['shell', 'input', 'tap', String(x), String(y)]);
  await sleep(150);
  return { x, y, localX, localY, text: rect.text };
}

const vocab = JSON.parse(readFileSync(path.join(ROOT, 'resources/packs/grade9-vol1/vocab.json'), 'utf8')).words;
const firstWords = [[1, 'leisure'], [2, 'raincoat'], [3, 'pollution'], [4, 'Russian'], [5, 'path'], [6, 'missile']];
const w = (unit, name) => vocab.find((x) => x.unit === unit && x.word === name);

async function main() {
  chooseDevice();
  report.device.serial = serial;
  report.device.android = adb(['shell', 'getprop', 'ro.build.version.release']);
  report.device.apiLevel = +adb(['shell', 'getprop', 'ro.build.version.sdk']);
  report.device.model = adb(['shell', 'getprop', 'ro.product.model']);
  report.device.abi = adb(['shell', 'getprop', 'ro.product.cpu.abi']);
  report.device.airplaneMode = adb(['shell', 'settings', 'get', 'global', 'airplane_mode_on']);
  report.device.webViewVersion = adb(['shell', 'dumpsys', 'webviewupdate']).split(/\r?\n/).find((l) => l.includes('Current WebView package'))?.trim() || null;
  if (shouldInstall) {
    rawAdb(['-s', serial, 'uninstall', PACKAGE], true);
    report.install = rawAdb(['-s', serial, 'install', apkPath]).stdout.trim();
    if (!/Success/.test(report.install)) throw new Error(`adb install 失败：${report.install}`);
  }
  // Ensure an actually fresh app process with private data removed.
  adb(['shell', 'am', 'force-stop', PACKAGE]);
  adb(['shell', 'pm', 'clear', PACKAGE]);
  adb(['logcat', '-c']);
  const started = adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY]);
  report.launch = started;
  report.device.installedApkPath = adb(['shell', 'pm', 'path', PACKAGE]).replace('package:', '').trim();
  const installedHash = createHash('sha256').update(adbBuffer(['exec-out', 'cat', report.device.installedApkPath])).digest('hex');
  report.device.installedApkSha256 = installedHash;
  check('B1', installedHash === report.apk.sha256, { sourceSha256: report.apk.sha256, installedSha256: installedHash, installedApkPath: report.device.installedApkPath });
  const perms = adb(['shell', 'dumpsys', 'package', PACKAGE]).split(/\r?\n/).filter((l) => /android\.permission\.(INTERNET|READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE)/.test(l));
  check('B2', perms.length === 0 && report.device.airplaneMode === '1', { forbiddenPermissions: perms, airplaneMode: report.device.airplaneMode });
  await connectWebView();
  const pre = await evaluate(`window.earlyReading.getBootstrap().then((b) => ({
    wordCount: b.vocab.words.length, unitCount: b.pack.units.length, packId: b.pack.id, e2e: b.e2e,
    audioUrls: b.audioUrls, href: location.href, secureContext: window.isSecureContext, online: navigator.onLine,
    testHook: typeof window.__earlyReadingTest,
  }))`);
  report.app = { bootstrap: pre };
  check('B3', pre.wordCount === 263 && pre.unitCount === 6 && pre.packId === 'grade9-vol1' && pre.e2e === false && pre.testHook === 'undefined', pre);
  const urlValues = Object.values(pre.audioUrls);
  check('B4', urlValues.length === 6 && urlValues.every((u) => /^https:\/\/localhost\/packs\/grade9-vol1\/audio\/unit[1-6]\.mp3$/.test(u)) && pre.href.startsWith('https://localhost/') && pre.secureContext, { urls: pre.audioUrls, href: pre.href, secureContext: pre.secureContext });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: INSTRUMENT });
  await cdp.send('Page.reload', { ignoreCache: true });
  await waitValue('外部音频观测器就绪', READY_EXPR, (v) => v === true, 15000, 100);
  await sleep(350);
  let v = await view();
  check('B5', v.testHook === 'undefined' && v.e2e === false && v.word === 'leisure' && /第\s*1\s*\/\s*263\s*词/.test(v.pageInfo) && v.audio?.paused === true && v.audio?.currentTime === 0 && v.audioCount === 1, { view: v });
  report.app.initial = compact(v);
  report.scenarios.boot = { pre, view: compact(v) };
  if (captureScreenshot) {
    await mkdir(path.dirname(screenshotPath), { recursive: true });
    await writeFile(screenshotPath, adbBuffer(['exec-out', 'screencap', '-p']));
  }

  // S1: whole reading via native touch; then six units point-play and clock advances.
  await tap('#autoBtn');
  v = await waitView('整段念开始', (x) => x.audio.src === pre.audioUrls['1'] && x.audio.paused === false && x.audio.currentTime >= w(1, 'leisure').start - 0.05, 7000);
  const wholeStart = v.audio.currentTime;
  v = await waitView('整段念时钟前进', (x) => x.audio.src === pre.audioUrls['1'] && x.audio.currentTime > wholeStart + 0.3, 4000);
  check('B6', v.audio.paused === false && v.audio.playbackRate === 1, { before: wholeStart, after: v.audio });
  const units = [];
  for (const [unit, name] of firstWords) {
    const target = w(unit, name);
    if (unit > 1) {
      await tap(`#unitBar .unit-btn[data-unit="${unit}"]`);
      await waitView(`切到 Unit ${unit}`, (x) => x.word === name, 5000);
    }
    await tap(`.solo-word[data-word="${name}"]`);
    v = await waitView(`点词播放 ${name}`, (x) => x.word === name && x.audio.src === pre.audioUrls[String(unit)] && x.audio.paused === false && x.audio.currentTime >= target.start - 0.05 && x.audio.currentTime < target.start + 1.5, 7000);
    const first = v.audio.currentTime;
    v = await waitView(`音频前进 ${name}`, (x) => x.audio.src === pre.audioUrls[String(unit)] && x.audio.currentTime > first + 0.18, 4000);
    units.push({ unit, word: name, targetStart: target.start, firstObservedTime: +first.toFixed(4), offsetMs: Math.round((first - target.start) * 1000), laterTime: +v.audio.currentTime.toFixed(4), src: v.audio.src, paused: v.audio.paused });
    await tap('#autoBtn');
    await waitView(`暂停 ${name}`, (x) => x.audio.paused === true, 3000);
  }
  check('B7', units.length === 6 && units.every((u) => u.src === pre.audioUrls[String(u.unit)] && u.paused === false && u.laterTime > u.firstObservedTime + 0.15 && u.offsetMs >= -20 && u.offsetMs < 1500), units);
  report.scenarios.whole_and_six_units = { wholeStartTime: wholeStart, wholeProgressedTo: v.audio?.currentTime, units };

  // S2: following in word-by-word mode without E2E hook; real Audio clock wraps for natural=1.
  await reloadClean();
  await tap('#modeBtn');
  v = await waitView('切入逐词×2', (x) => x.modeOn === true, 3000);
  await tap('#followBtn');
  let seq = [], rewindLeisure = false, rewindTreatment = false, prevTime = null, prevWord = null, pausedDuringFollow = false;
  let lastTreatmentHigh = null, rewindFrom = null, rewindTo = null, transitions = {};
  const followStart = Date.now();
  while (Date.now() - followStart < 15000) {
    v = await view();
    if (v.audio.src !== pre.audioUrls['1'] || v.followOn !== true) { await sleep(35); continue; }
    if (v.audio.paused) pausedDuringFollow = true;
    if (v.word !== prevWord) {
      if (!seq.includes(v.word)) seq.push(v.word);
      transitions[v.word] = Date.now() - followStart;
      prevTime = v.audio.currentTime;
      prevWord = v.word;
    } else if (prevTime !== null && v.word === 'leisure' && v.audio.currentTime < prevTime - 0.25) rewindLeisure = true;
    else if (prevTime !== null && v.word === 'treatment' && v.audio.currentTime < prevTime - 0.25) {
      rewindTreatment = true; rewindFrom = prevTime; rewindTo = v.audio.currentTime;
    }
    if (v.word === 'treatment') lastTreatmentHigh = Math.max(lastTreatmentHigh ?? 0, v.audio.currentTime);
    if (prevTime !== null) prevTime = v.audio.currentTime;
    if (v.word === 'nowadays' && v.audio.currentTime >= w(1, 'nowadays').start + 0.12) break;
    await sleep(35);
  }
  const naturalFinal = v;
  const naturalResult = { seq, rewindLeisure, rewindTreatment, rewindFrom, rewindTo, lastTreatmentHigh, pausedDuringFollow, transitionsMs: transitions, finalWord: naturalFinal.word, finalTime: naturalFinal.audio.currentTime, totalMs: Date.now() - followStart };
  check('B8', JSON.stringify(seq) === JSON.stringify(['leisure', 'treatment', 'nowadays']) && !rewindLeisure && rewindTreatment && !pausedDuringFollow && naturalFinal.audio.paused === false && naturalFinal.modeOn === true && naturalFinal.followOn === true, naturalResult);
  report.scenarios.follow_without_e2e_hook = naturalResult;

  // S3: 2 s gap=real paused audio clock; no extra touch between pause and automatic resume.
  await reloadClean();
  await tap('#advBtn');
  v = await waitView('展开高级设置', (x) => x.advancedHidden === false, 3000);
  await tap('.gap-btn[data-gap="2"]');
  v = await waitView('选择 2 秒间隔', (x) => x.gapOn === '2', 3000);
  await tap('#modeBtn');
  await waitView('逐词×2', (x) => x.modeOn === true, 3000);
  await tap('#followBtn');
  let pausedAt = null, pauseWall = null, pausedClock = null, pausedSamples = 0, maxDrift = 0, pauseWord = null, resumeWall = null, resumed = null;
  const gapStart = Date.now();
  while (Date.now() - gapStart < 9000) {
    v = await view();
    if (!pausedAt && v.audio.paused && v.word === 'leisure') {
      pausedAt = Date.now(); pauseWall = pausedAt; pausedClock = v.audio.currentTime; pauseWord = v.word; pausedSamples = 1;
    } else if (pausedAt && !resumed) {
      if (v.audio.paused) {
        pausedSamples++; maxDrift = Math.max(maxDrift, Math.abs(v.audio.currentTime - pausedClock));
        if (Date.now() - pauseWall > 5000) break;
      } else if (v.word === 'treatment' && v.audio.currentTime >= w(1, 'treatment').start - 0.05) {
        resumeWall = Date.now(); resumed = v; break;
      }
    }
    await sleep(35);
  }
  const gapResult = resumed ? { gapMsObserved: resumeWall - pauseWall, pausedClock, pausedSamples, maxClockDriftSec: maxDrift, pauseWord, resumedWord: resumed.word, resumedSrc: resumed.audio.src, resumedTime: resumed.audio.currentTime, resumedPaused: resumed.audio.paused, resumedModeOn: resumed.modeOn, resumedFollowOn: resumed.followOn, gapOn: resumed.gapOn } : { pausedAt, pauseWord, pausedSamples, maxDrift, timedOut: true };
  check('B9', !!resumed && gapResult.gapOn === '2' && gapResult.gapMsObserved >= 1700 && gapResult.gapMsObserved <= 2500 && pausedSamples >= 15 && maxDrift < 0.002 && resumed.word === 'treatment' && resumed.audio.src === pre.audioUrls['1'] && resumed.audio.paused === false && resumed.modeOn === true && resumed.followOn === true, gapResult);
  report.scenarios.gap_two_seconds_without_e2e_hook = gapResult;

  report.runtimeExceptions = adb(['logcat', '-d', '-v', 'brief']).split(/\r?\n/).filter((l) => /(FATAL EXCEPTION|E\/AndroidRuntime|Process: com\.classroom\.earlyreading|E\/Capacitor)/i.test(l)).slice(0, 30);
  report.passed = checks.every((c) => c.status === 'PASS');
  report.finishedAt = new Date().toISOString();
}

let exitCode = 0;
try {
  await main();
  console.log(`PASS ${checks.filter((c) => c.status === 'PASS').length}/${checks.length} final-APK checks`);
} catch (error) {
  exitCode = 1;
  report.error = String(error?.stack || error);
  report.runtimeExceptions.push(report.error);
  console.error(report.error);
} finally {
  report.passed = exitCode === 0 && checks.length > 0 && checks.every((c) => c.status === 'PASS');
  report.finishedAt = new Date().toISOString();
  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  if (cdp) cdp.close();
  if (localPort !== null) rawAdb(['-s', serial, 'forward', '--remove', `tcp:${localPort}`], true);
  if (exitCode === 0) console.log(`Wrote ${path.relative(ROOT, outFile)}`);
}
process.exit(exitCode);
