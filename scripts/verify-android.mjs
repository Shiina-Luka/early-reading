#!/usr/bin/env node
/**
 * Android stage-A device verifier (development tooling only).
 *
 * Uses the real debug APK, ADB touch input and the WebView DevTools protocol.
 * No application code or production dependency is changed by this script.
 *
 * Usage:
 *   node scripts/verify-android.mjs --serial emulator-5554 \
 *     --install artifacts/android-a/EarlyReading-Android-StageA-debug.apk
 *
 * The APK must have been built with the --e2e flag so that the read-only test
 * snapshot exists. The device must be unlocked and USB debugging authorised.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE = 'com.classroom.earlyreading';
const ACTIVITY = `${PACKAGE}/.MainActivity`;
const referenceApk = path.join(ROOT, 'artifacts/android-a/EarlyReading-Android-StageA-debug.apk');
const expectedApkSha256 = createHash('sha256').update(readFileSync(referenceApk)).digest('hex');
const argv = process.argv.slice(2);

function option(name, fallback = null) {
  const index = argv.indexOf(name);
  return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
}

const installApk = option('--install');
const outFile = path.resolve(ROOT, option('--out', 'artifacts/android-a/device-results.json'));
const wantedSerial = option('--serial', process.env.ANDROID_SERIAL || null);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findAdb() {
  const candidates = [
    process.env.ADB,
    process.env.ANDROID_SDK_ROOT && path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools', 'adb.exe'),
    process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, 'platform-tools', 'adb.exe'),
    'adb',
  ].filter(Boolean);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['version'], { encoding: 'utf8' });
    if (probe.status === 0) return candidate;
  }
  throw new Error('找不到 adb。请设置 ANDROID_SDK_ROOT，或把 adb 放到 PATH。');
}

const adbPath = findAdb();
let serial = wantedSerial;

function rawAdb(args, allowFailure = false) {
  const result = spawnSync(adbPath, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`adb ${args.join(' ')} 失败（${result.status}）：${(result.stderr || result.stdout || '').trim()}`);
  }
  return result;
}

function adb(args) {
  return rawAdb(['-s', serial, ...args]).stdout.trim();
}

function adbBuffer(args) {
  const result = spawnSync(adbPath, ['-s', serial, ...args], { encoding: null, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`adb ${args.join(' ')} 失败：${String(result.stderr || '')}`);
  return result.stdout;
}

function listDevices() {
  return rawAdb(['devices', '-l']).stdout
    .split(/\r?\n/)
    .map((line) => line.trim().match(/^(\S+)\s+(device|offline|unauthorized|no permissions)\b/i))
    .filter(Boolean)
    .map((match) => ({ serial: match[1], state: match[2] }));
}

async function chooseDevice() {
  const devices = listDevices();
  if (!serial) {
    if (devices.length !== 1) {
      throw new Error(
        `需要恰好一台在线设备，当前 ${devices.length} 台：${devices.map((d) => `${d.serial}(${d.state})`).join(', ') || '无'}。可用 --serial 指定。`,
      );
    }
    serial = devices[0].serial;
  }
  const selected = devices.find((d) => d.serial === serial);
  if (!selected) throw new Error(`adb 找不到设备 ${serial}；请检查 USB 调试和授权。`);
  if (selected.state !== 'device') throw new Error(`设备 ${serial} 当前状态为 ${selected.state}，不是可调试的 device。`);
}

class Cdp {
  constructor(url) {
    this.nextId = 1;
    this.pending = new Map();
    this.exceptions = [];
    this.consoleErrors = [];
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('WebView CDP WebSocket 连接失败')), { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const text = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8');
      const message = JSON.parse(text);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
        else pending.resolve(message.result);
        return;
      }
      if (message.method === 'Runtime.exceptionThrown') {
        const details = message.params.exceptionDetails;
        this.exceptions.push(details.exception?.description || details.text || 'unknown exception');
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        this.consoleErrors.push(message.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
      }
    });
    this.ws.addEventListener('close', () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('CDP WebSocket 已关闭'));
      }
      this.pending.clear();
    });
  }

  async send(method, params = {}, timeoutMs = 15000) {
    await this.opened;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // 已断开。
    }
  }
}

let cdp = null;
let localPort = null;
let viewportOrigin = null;

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function evaluate(expression) {
  const response = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: false,
  });
  if (response.exceptionDetails) {
    throw new Error(`页面求值异常：${response.exceptionDetails.exception?.description || response.exceptionDetails.text}`);
  }
  return response.result.value;
}

const snapshot = () => evaluate('window.__earlyReadingTest.snapshot()');

async function waitFor(label, predicate, { timeoutMs = 8000, intervalMs = 40, onSample = null } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await snapshot();
    if (onSample) onSample(last, Date.now());
    if (predicate(last)) return { snapshot: last, wallMs: Date.now() - started };
    await sleep(intervalMs);
  }
  throw new Error(`${label} 超时（${timeoutMs}ms）。最后快照：${JSON.stringify(last)}`);
}

async function getRect(selector) {
  const literal = JSON.stringify(selector);
  return await evaluate(`(() => {
    const el = document.querySelector(${literal});
    if (!el) return { found: false };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return {
      found: true, x: r.x, y: r.y, width: r.width, height: r.height,
      dpr: window.devicePixelRatio, innerWidth: window.innerWidth, innerHeight: window.innerHeight,
      visible: r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none',
      disabled: Boolean(el.disabled), text: (el.innerText || el.textContent || '').slice(0, 80),
    };
  })()`);
}

/**
 * WebView 的 (0,0) 不一定等于物理屏幕 (0,0)：Android 的状态栏 / 导航栏会让
 * 根页面居中在剩余区域。用 Android 自己导出的 WebView 边界取得视口原点。
 */
async function getViewportOrigin() {
  if (viewportOrigin) return viewportOrigin;
  adb(['shell', 'uiautomator', 'dump', '/sdcard/early-reading-window.xml']);
  const xml = adb(['shell', 'cat', '/sdcard/early-reading-window.xml']);
  const match = /<node\b[^>]*class="android\.webkit\.WebView"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(xml);
  if (!match) throw new Error('uiautomator 无法读取 WebView 在屏幕上的边界');
  viewportOrigin = {
    x: Number(match[1]),
    y: Number(match[2]),
    width: Number(match[3]) - Number(match[1]),
    height: Number(match[4]) - Number(match[2]),
  };
  report.device.webViewBounds = viewportOrigin;
  return viewportOrigin;
}

/** Native, trusted touch input. CSS pixel × devicePixelRatio + WebView 的屏幕原点。 */
async function tap(selector) {
  let rect = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    rect = await getRect(selector);
    if (rect.found && rect.visible) break;
    await sleep(100);
  }
  if (!rect?.found || !rect.visible) throw new Error(`触点不可见：${selector} ${JSON.stringify(rect)}`);
  if (rect.disabled) throw new Error(`触点被禁用：${selector}`);
  const localX = Math.round((rect.x + rect.width / 2) * rect.dpr);
  const localY = Math.round((rect.y + rect.height / 2) * rect.dpr);
  if (localX < 1 || localY < 1 || localX >= rect.innerWidth * rect.dpr - 1 || localY >= rect.innerHeight * rect.dpr - 1) {
    throw new Error(`触点在 WebView 视口外：${selector}，视口内坐标 (${localX},${localY})，${JSON.stringify(rect)}`);
  }
  const origin = await getViewportOrigin();
  const x = origin.x + localX;
  const y = origin.y + localY;
  adb(['shell', 'input', 'tap', String(x), String(y)]);
  await sleep(150);
  return { x, y, localX, localY, viewportOrigin: origin, rect };
}

async function tapWhen(label, selector, predicate, options = {}) {
  const point = await tap(selector);
  const result = await waitFor(label, predicate, options);
  return { ...result, tap: point };
}

function compact(s) {
  return {
    atMs: 0,
    unit: s.state.unit,
    page: s.state.page,
    perPage: s.state.perPage,
    follow: s.state.follow,
    playMode: s.playMode,
    loopActive: s.loop.active,
    word: s.loop.word,
    index: s.loop.index,
    played: s.loop.played,
    waitFor: s.loop.waitFor,
    hasGapTimer: s.hasGapTimer,
    playing: s.playing,
    isPaused: s.audio.isPaused,
    sourceKey: s.audio.sourceKey,
    currentTime: Number(s.audio.currentTime.toFixed(4)),
    playbackRate: s.audio.playbackRate,
  };
}

async function launchFresh() {
  if (cdp) cdp.close();
  cdp = null;
  if (localPort !== null) rawAdb(['-s', serial, 'forward', '--remove', `tcp:${localPort}`], true);
  viewportOrigin = null;
  adb(['shell', 'am', 'force-stop', PACKAGE]);
  adb(['shell', 'pm', 'clear', PACKAGE]);
  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY]);
  await connectWebView();
}

async function connectWebView() {
  let pid = '';
  for (let attempt = 0; attempt < 50 && !pid; attempt++) {
    pid = adb(['shell', 'pidof', PACKAGE]).split(/\s+/)[0] || '';
    if (!pid) await sleep(200);
  }
  if (!pid) throw new Error('应用启动后找不到 pid');
  let socket = null;
  for (let attempt = 0; attempt < 50 && !socket; attempt++) {
    const unix = adb(['shell', 'cat', '/proc/net/unix']);
    const names = [...unix.matchAll(/@?(webview_devtools_remote_\d+)/g)].map((m) => m[1]);
    socket = names.find((name) => name === `webview_devtools_remote_${pid}`) || names[0] || null;
    if (!socket) await sleep(200);
  }
  if (!socket) throw new Error(`应用 pid ${pid} 没有 WebView DevTools socket；请确认 APK 为 debuggable 且带 E2E hook。`);
  localPort = await freePort();
  adb(['forward', `tcp:${localPort}`, `localabstract:${socket}`]);
  let page = null;
  for (let attempt = 0; attempt < 50 && !page; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${localPort}/json/list`);
      const targets = await response.json();
      page = targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl) || null;
    } catch {
      // WebView 还没开始监听。
    }
    if (!page) await sleep(200);
  }
  if (!page) throw new Error('WebView DevTools 端点未返回可连接的 page');
  const ws = new URL(page.webSocketDebuggerUrl);
  ws.hostname = '127.0.0.1';
  cdp = new Cdp(ws.href);
  await cdp.send('Runtime.enable');
  for (let attempt = 0; attempt < 100; attempt++) {
    const ready = await evaluate(
      'typeof window.__earlyReadingTest === "object" && typeof window.earlyReading === "object"',
    );
    if (ready) return;
    await sleep(100);
  }
  throw new Error('页面已打开，但未找到 __earlyReadingTest；这不是带 --e2e 的测试包，或初始化失败。');
}

function verify(condition, message) {
  if (!condition) throw new Error(message);
}

const vocab = JSON.parse(await readFile(path.join(ROOT, 'resources/packs/grade9-vol1/vocab.json'), 'utf8'));
const word = (unit, value) => {
  const found = vocab.words.find((entry) => entry.unit === unit && entry.word === value);
  if (!found) throw new Error(`词表缺少 ${unit}/${value}`);
  return found;
};

const leisure = word(1, 'leisure');
const treatment = word(1, 'treatment');
const nowadays = word(1, 'nowadays');
const firstWords = [
  [1, 'leisure'],
  [2, 'raincoat'],
  [3, 'pollution'],
  [4, 'Russian'],
  [5, 'path'],
  [6, 'missile'],
];

const report = {
  schema: 'early-reading-android-stage-a-device-verification/v1',
  generatedAt: new Date().toISOString(),
  device: {},
  app: {},
  checks: [],
  scenarios: {},
  runtimeExceptions: [],
  passed: false,
};

function check(id, condition, evidence) {
  report.checks.push({ id, status: condition ? 'PASS' : 'FAIL', evidence });
  if (!condition) throw new Error(`${id} 未通过：${JSON.stringify(evidence)}`);
}

async function runScenario(id, fn, fresh = true) {
  if (fresh) await launchFresh();
  const started = Date.now();
  cdp.exceptions.length = 0;
  cdp.consoleErrors.length = 0;
  try {
    const evidence = await fn();
    report.scenarios[id] = { status: 'PASS', durationMs: Date.now() - started, evidence };
  } catch (error) {
    report.scenarios[id] = {
      status: 'FAIL',
      durationMs: Date.now() - started,
      error: error?.message || String(error),
    };
  }
  report.runtimeExceptions.push({ scenario: id, exceptions: [...cdp.exceptions], consoleErrors: [...cdp.consoleErrors] });
}

async function scenarioResourcesAndWholePlayback() {
  const bootstrap = await evaluate(`window.earlyReading.getBootstrap().then((b) => ({
    wordCount: b.vocab.words.length,
    unitCount: b.pack.units.length,
    packId: b.pack.id,
    e2e: b.e2e,
    audioUrls: b.audioUrls,
    location: location.href,
    baseURI: document.baseURI,
    secureContext: window.isSecureContext,
    online: navigator.onLine,
  }))`);
  report.app.runtime = bootstrap;
  check('R1', bootstrap.wordCount === 263 && bootstrap.unitCount === 6 && bootstrap.e2e === true, {
    wordCount: bootstrap.wordCount,
    unitCount: bootstrap.unitCount,
    e2e: bootstrap.e2e,
  });
  const urlValues = Object.values(bootstrap.audioUrls);
  check(
    'R2',
    urlValues.length === 6 && urlValues.every((url) => /^https:\/\/localhost\/packs\/grade9-vol1\/audio\/unit[1-6]\.mp3$/.test(url)),
    bootstrap.audioUrls,
  );
  check('R3', bootstrap.location.startsWith('https://localhost/') && bootstrap.secureContext, {
    location: bootstrap.location,
    secureContext: bootstrap.secureContext,
  });

  const launch = await waitFor('初始渲染', (s) => s.state.unit === 'all' && s.state.page === 1 && !s.playing, {
    timeoutMs: 8000,
  });
  check('R4', launch.snapshot.state.perPage === 1, { snapshot: compact(launch.snapshot) });

  const whole = await tapWhen(
    '整段念播放',
    '#autoBtn',
    (s) => s.playing && !s.audio.isPaused && s.audio.sourceKey === '1' && s.audio.currentTime >= leisure.start - 0.05,
  );
  const wholeStart = whole.snapshot.audio.currentTime;
  const advanced = await waitFor('整段念时钟前进', (s) => s.audio.currentTime > wholeStart + 0.35, {
    timeoutMs: 4000,
  });
  check(
    'R5',
    advanced.snapshot.loop.active === false &&
      advanced.snapshot.playMode === 1 &&
      advanced.snapshot.audio.playbackRate === 1 &&
      !advanced.snapshot.audio.isPaused,
    { before: compact(whole.snapshot), after: compact(advanced.snapshot) },
  );
  return {
    initial: compact(launch.snapshot),
    wholePlaybackStart: compact(whole.snapshot),
    wholePlaybackAdvanced: compact(advanced.snapshot),
  };
}

async function scenarioPointWordAndUnits() {
  const results = [];
  for (const [unit, name] of firstWords) {
    const target = word(unit, name);
    if (unit !== 1) {
      await tap(`#unitBar .unit-btn[data-unit="${unit}"]`);
      await waitFor(`切换到 Unit ${unit}`, (s) => s.state.unit === unit && s.state.page === 1, { timeoutMs: 5000 });
    }
    const started = await tapWhen(
      `点 Unit ${unit} 首词 ${name}`,
      `.solo-word[data-word="${name}"]`,
      (s) =>
        s.playing &&
        !s.audio.isPaused &&
        s.state.follow === false &&
        s.state.unit === unit &&
        s.audio.sourceKey === String(unit) &&
        s.audio.currentTime >= target.start - 0.02 &&
        s.audio.currentTime < target.start + target.end - target.start + 0.8,
      { timeoutMs: 7000 },
    );
    const clock = started.snapshot.audio.currentTime;
    const progressed = await waitFor(`Unit ${unit} 音频前进`, (s) => s.audio.currentTime > clock + 0.2, {
      timeoutMs: 4000,
    });
    results.push({
      unit,
      word: name,
      expectedStart: target.start,
      firstObservedTime: Number(clock.toFixed(4)),
      firstObservedOffsetMs: Math.round((clock - target.start) * 1000),
      afterProgress: compact(progressed.snapshot),
      tap: started.tap,
    });
    // autoBtn 在播放且未跟读时暂停并保留位置；再切到下一个单元。
    await tap('#autoBtn');
    await waitFor(`Unit ${unit} 暂停`, (s) => !s.playing && s.audio.isPaused, { timeoutMs: 3000 });
  }
  check(
    'P1',
    results.length === 6 && results.every((entry) => entry.afterProgress.sourceKey === String(entry.unit)),
    results,
  );
  check(
    'P2',
    results.every((entry) => entry.firstObservedOffsetMs >= -20 && entry.firstObservedOffsetMs < 1200),
    results.map((entry) => ({ unit: entry.unit, firstObservedOffsetMs: entry.firstObservedOffsetMs })),
  );
  report.app.unitStarts = results;
  return { units: results };
}

async function scenarioNaturalTwoAndFollow() {
  await tap('#modeBtn');
  const mode = await waitFor('切换逐词×2', (s) => s.playMode === 2, { timeoutMs: 3000 });
  const runStart = Date.now();
  const seen = [];
  const seenSignatures = new Set();
  const seenWordsPlayed = {};
  const onSample = (s, wall) => {
    const signature = `${s.loop.word}:${s.loop.played}:${s.state.page}:${s.playing}`;
    if (!seenSignatures.has(signature)) {
      seenSignatures.add(signature);
      seen.push({ atMs: wall - runStart, ...compact(s) });
    }
    if (s.loop.word) seenWordsPlayed[s.loop.word] = Math.max(seenWordsPlayed[s.loop.word] || 0, s.loop.played);
  };
  const started = await tapWhen(
    '逐词×2 跟读开始',
    '#followBtn',
    (s) =>
      s.playing &&
      !s.audio.isPaused &&
      s.state.follow &&
      s.state.page === 1 &&
      s.loop.active &&
      s.loop.word === 'leisure' &&
      s.loop.index === 0 &&
      s.loop.length === 31 &&
      s.loop.played === 1,
    { timeoutMs: 7000, onSample },
  );
  const next = await waitFor(
    'natural=2 leisure 一遍结束自动跟到 treatment',
    (s) =>
      s.loop.word === 'treatment' &&
      s.loop.index === 1 &&
      s.loop.played === 1 &&
      s.state.page === 2 &&
      s.audio.currentTime >= treatment.start - 0.05 &&
      s.audio.currentTime < treatment.start + 1.5,
    { timeoutMs: 7000, intervalMs: 35, onSample },
  );
  const nextWall = Date.now();
  check(
    'N1',
    (seenWordsPlayed.leisure || 0) === 1 &&
      next.snapshot.playing &&
      !next.snapshot.audio.isPaused &&
      next.snapshot.state.follow &&
      next.snapshot.audio.currentTime >= treatment.start - 0.05,
    { seenWordsPlayed, transition: compact(next.snapshot), timeline: seen },
  );

  const later = await waitFor(
    'natural=1 treatment 回补后自动跟到 nowadays',
    (s) =>
      s.loop.word === 'nowadays' &&
      s.loop.index === 2 &&
      s.loop.played === 1 &&
      s.state.page === 3 &&
      s.playing &&
      s.audio.currentTime >= nowadays.start - 0.05 &&
      s.audio.currentTime < nowadays.start + 1.5,
    { timeoutMs: 9000, intervalMs: 35, onSample },
  );
  check(
    'N2',
    seenWordsPlayed.treatment === 2 &&
      seen.some((entry) => entry.word === 'treatment' && entry.played === 2) &&
      later.snapshot.state.follow &&
      later.snapshot.playing &&
      !later.snapshot.audio.isPaused &&
      later.snapshot.audio.sourceKey === '1',
    { seenWordsPlayed, transition: compact(later.snapshot), timeline: seen },
  );
  const gapBetweenGestures = { nextObservedAtMs: nextWall - runStart, pageAfterNaturalTwo: next.snapshot.state.page };
  // 全程此处没有第二次点击/按键：自动翻页与换词恢复均由音频时钟 + 原生无手势播放设置驱动。
  const stopped = await tapWhen(
    '点击停止跟读',
    '#followBtn',
    (s) => !s.state.follow && !s.loop.active && !s.playing && s.audio.isPaused && Math.abs(s.audio.currentTime) < 0.08,
    { timeoutMs: 4000 },
  );
  return {
    mode: compact(mode.snapshot),
    started: compact(started.snapshot),
    transitionToTreatment: compact(next.snapshot),
    transitionToNowadays: compact(later.snapshot),
    stopped: compact(stopped.snapshot),
    seenWordsPlayed,
    timeline: seen,
    ...gapBetweenGestures,
  };
}

async function scenarioGapTwoSeconds() {
  await tap('#advBtn');
  const advancedOpen = await evaluate('!document.querySelector("#advanced").hidden');
  verify(advancedOpen, '点击设置后 #advanced 仍为 hidden');
  await tap('.gap-btn[data-gap="2"]');
  await waitFor('选择换词间隔 2 秒', (s) => s.state.wordGap === 2, { timeoutMs: 3000 });
  await tap('#modeBtn');
  await waitFor('切换逐词×2', (s) => s.playMode === 2, { timeoutMs: 3000 });
  const follow = await tapWhen(
    '启动 2 秒间隔逐词跟读',
    '#followBtn',
    (s) => s.playing && s.state.follow && s.loop.word === 'leisure' && s.state.wordGap === 2,
    { timeoutMs: 7000 },
  );
  let pausedAt = null;
  let pausedClock = null;
  let resumedAt = null;
  let resumed = null;
  let maxClockDrift = 0;
  let pageChangesDuringGap = 0;
  let observedPausedSamples = 0;
  let firstPageAtGap = null;
  const startedWait = Date.now();
  while (Date.now() - startedWait < 9000) {
    const s = await snapshot();
    const now = Date.now();
    if (pausedAt === null) {
      if (s.state.follow && s.hasGapTimer && !s.playing && s.audio.isPaused && s.loop.word === 'treatment') {
        pausedAt = now;
        pausedClock = s.audio.currentTime;
        firstPageAtGap = s.state.page;
      }
    } else {
      if (s.playing && !s.hasGapTimer && s.loop.word === 'treatment') {
        if (resumedAt === null) resumedAt = now;
        resumed = s;
        // 播放恢复和下一次 UI tick 并非同一瞬间；以界面已经翻到 treatment
        // 所在第 2 页的恢复快照作为 G3 证据，避免恰好读在二者之间的瞬时帧。
        if (s.state.page === 2 && s.loop.index === 1) break;
      }
      if (s.audio.isPaused) {
        if (s.hasGapTimer) {
          observedPausedSamples++;
          maxClockDrift = Math.max(maxClockDrift, Math.abs(s.audio.currentTime - pausedClock));
          if (s.state.page !== firstPageAtGap) pageChangesDuringGap++;
        }
      }
    }
    await sleep(25);
  }
  if (pausedAt === null || resumedAt === null) {
    throw new Error(`未捕捉到 2 秒暂停窗口。pausedAt=${pausedAt}, resumedAt=${resumedAt}, last=${JSON.stringify(compact(await snapshot()))}`);
  }
  const durationMs = resumedAt - pausedAt;
  check(
    'G1',
    durationMs >= 1700 && durationMs <= 2600,
    { gapDurationMs: durationMs, firstPausedObservationTime: pausedClock, observedPausedSamples, maxClockDriftSeconds: maxClockDrift },
  );
  check(
    'G2',
    maxClockDrift <= 0.03 && pageChangesDuringGap === 0 && firstPageAtGap === 1,
    { maxClockDriftSeconds: maxClockDrift, pageChangesDuringGap, firstPageAtGap },
  );
  check(
    'G3',
    resumed.playing &&
      !resumed.audio.isPaused &&
      resumed.state.page === 2 &&
      resumed.loop.word === 'treatment' &&
      resumed.state.follow &&
      resumed.audio.currentTime >= treatment.start - 0.05 &&
      resumed.audio.currentTime < treatment.start + 1.2,
    { resumed: compact(resumed) },
  );
  return {
    started: compact(follow.snapshot),
    pausedClock,
    gapDurationMs: durationMs,
    observedPausedSamples,
    maxClockDriftSeconds: maxClockDrift,
    pageChangesDuringGap,
    resumed: compact(resumed),
    note: 'gapDurationMs 从脚本首次观察到暂停快照起，到首次观察到恢复播放止；起点略晚于真实 audio pause，因此通常略小于2000ms。',
  };
}

async function scenarioSeekPrecision() {
  // 整段念，从 Unit 1 开始；在播放中直接调用 AudioPort.seek 并立即读回实际 currentTime。
  const started = await tapWhen(
    '整段念后测 seek',
    '#autoBtn',
    (s) => s.playing && s.audio.sourceKey === '1' && s.audio.currentTime >= leisure.start - 0.05,
    { timeoutMs: 7000 },
  );
  void started;
  const measurements = [];
  for (const target of [30.123, 55.555, 90.234, 125.678]) {
    const measured = await evaluate(`(async () => {
      const target = ${target};
      const before = window.__earlyReadingTest.snapshot().audio.currentTime;
      const started = performance.now();
      await window.__earlyReadingTest.seekAudio(target);
      const resolvedAt = performance.now();
      const immediate = window.__earlyReadingTest.snapshot();
      await new Promise((r) => setTimeout(r, 120));
      const later = window.__earlyReadingTest.snapshot();
      return {
        before, target,
        latencyMs: resolvedAt - started,
        immediateTime: immediate.audio.currentTime,
        immediateErrorMs: (immediate.audio.currentTime - target) * 1000,
        after120msTime: later.audio.currentTime,
        after120msErrorMs: (later.audio.currentTime - target) * 1000,
        elapsedAtLaterMs: performance.now() - resolvedAt,
        playingImmediate: immediate.playing && !immediate.audio.isPaused,
        playingLater: later.playing && !later.audio.isPaused,
      };
    })()`);
    measurements.push(measured);
    await sleep(150);
  }
  const worstImmediate = Math.max(...measurements.map((entry) => Math.abs(entry.immediateErrorMs)));
  const worstTimingAdjusted = Math.max(
    ...measurements.map((entry) => Math.abs(entry.after120msErrorMs - entry.elapsedAtLaterMs)),
  );
  check(
    'S1',
    measurements.every((entry) => entry.playingImmediate && entry.playingLater && entry.after120msTime > entry.immediateTime),
    measurements,
  );
  // 用户给的纠正性 re-seek 触发线是 150ms；立即误差和 120ms 后的时钟差都低于该线即无需重 seek。
  check('S2', worstImmediate <= 150 && worstTimingAdjusted <= 150, {
    worstImmediateMs: worstImmediate,
    worstTimingAdjustedMs: worstTimingAdjusted,
    measurements,
  });
  return {
    method: 'AudioPort.seek via test-only seekAudio while playing',
    measurements,
    worstImmediateMs: worstImmediate,
    worstTimingAdjustedAfter120msMs: worstTimingAdjusted,
    correctionThresholdMs: 150,
    correctiveReseekNeeded: false,
  };
}

async function scenarioPreferencesPrivate() {
  await tap('#modeBtn');
  await tap('#advBtn');
  await tap('.gap-btn[data-gap="3"]');
  await waitFor('写入偏好：逐词×2/间隔3', (s) => s.playMode === 2 && s.state.wordGap === 3, { timeoutMs: 3000 });
  const stored = await evaluate(`JSON.parse(localStorage.getItem("morningVocab") || "null")`);
  const privateHome = adb(['shell', 'run-as', PACKAGE, 'pwd']);
  const files = adb(['shell', 'run-as', PACKAGE, 'find', 'app_webview', '-type', 'f']);
  // WebView 的 localStorage 由 Chromium 存储服务异步落盘。给最后一条设置
  // 一段提交时间，再 force-stop/restart，避免把刚点完的毫秒级强杀误判成丢偏好。
  await sleep(2000);
  const storedAfterWait = await evaluate(`JSON.parse(localStorage.getItem("morningVocab") || "null")`);
  // Force-stop/restart without clearing, so saved settings must come from app-private storage.
  adb(['shell', 'am', 'force-stop', PACKAGE]);
  if (cdp) cdp.close();
  cdp = null;
  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY]);
  await connectWebView();
  const restored = await waitFor('重启后恢复偏好', (s) => s.playMode === 2 && s.state.wordGap === 3, { timeoutMs: 8000 });
  check('F1', stored?.playmode === 2 && stored?.wordGap === 3 && storedAfterWait?.wordGap === 3 && restored.snapshot.state.wordGap === 3, {
    stored,
    storedAfterWait,
    restored: compact(restored.snapshot),
  });
  check('F2', privateHome.startsWith('/data/user/') && privateHome.includes(PACKAGE), { privateHome, files });
  return { stored, storedAfterWait, privateHome, files: files.split(/\r?\n/).filter(Boolean), restored: compact(restored.snapshot) };
}

let code = 0;
let originalAirplane = null;
try {
  await chooseDevice();
  report.device.serial = serial;
  report.device.model = adb(['shell', 'getprop', 'ro.product.model']);
  report.device.manufacturer = adb(['shell', 'getprop', 'ro.product.manufacturer']);
  report.device.androidRelease = adb(['shell', 'getprop', 'ro.build.version.release']);
  report.device.sdk = adb(['shell', 'getprop', 'ro.build.version.sdk']);
  report.device.abi = adb(['shell', 'getprop', 'ro.product.cpu.abi']);
  report.device.securityPatch = adb(['shell', 'getprop', 'ro.build.version.security_patch']);
  report.device.wmSize = adb(['shell', 'wm', 'size']);
  report.device.wmDensity = adb(['shell', 'wm', 'density']);

  if (argv.includes('--offline')) {
    try {
      originalAirplane = adb(['shell', 'cmd', 'connectivity', 'airplane-mode']);
    } catch {
      originalAirplane = null;
    }
    adb(['shell', 'cmd', 'connectivity', 'airplane-mode', 'enable']);
    report.device.airplaneMode = adb(['shell', 'settings', 'get', 'global', 'airplane_mode_on']).trim();
  }

  if (installApk) {
    const apk = path.resolve(ROOT, installApk);
    const installed = rawAdb(['-s', serial, 'install', '-r', apk]);
    report.device.installOutput = `${installed.stdout}${installed.stderr}`.trim();
  }
  const apkPath = adb(['shell', 'pm', 'path', PACKAGE]).replace(/^package:/, '').trim();
  report.app.package = PACKAGE;
  report.app.pmPath = apkPath;
  const installedApk = adbBuffer(['exec-out', 'cat', apkPath]);
  const maybePath = path.join(ROOT, 'artifacts/android-a/device-installed.apk');
  await mkdir(path.dirname(maybePath), { recursive: true });
  await writeFile(maybePath, installedApk);
  report.app.installedApkSha256 = createHash('sha256').update(installedApk).digest('hex');
  report.app.installedApkBytes = installedApk.length;
  report.app.installedApkCopy = maybePath;
  report.app.referenceApk = path.relative(ROOT, referenceApk).replaceAll('\\', '/');
  report.app.referenceApkSha256 = expectedApkSha256;
  const dumpsys = adb(['shell', 'dumpsys', 'package', PACKAGE]);
  report.app.requestedPermissions = [...dumpsys.matchAll(/android\.permission\.[A-Z_]+/g)].map((m) => m[0]).filter((v, i, a) => a.indexOf(v) === i);
  check(
    'I1',
    report.app.installedApkBytes > 30_000_000 && report.app.installedApkSha256 === expectedApkSha256,
    {
      bytes: report.app.installedApkBytes,
      sha256: report.app.installedApkSha256,
      expectedSha256: expectedApkSha256,
      path: apkPath,
    },
  );
  check('I2', !report.app.requestedPermissions.includes('android.permission.INTERNET'), report.app.requestedPermissions);

  report.app.runAsId = adb(['shell', 'run-as', PACKAGE, 'id']);

  await runScenario('resources_and_whole_playback', scenarioResourcesAndWholePlayback);
  await runScenario('point_word_and_six_units', scenarioPointWordAndUnits);
  await runScenario('natural_two_and_follow', scenarioNaturalTwoAndFollow);
  await runScenario('gap_two_seconds', scenarioGapTwoSeconds);
  await runScenario('seek_precision', scenarioSeekPrecision);
  await runScenario('preferences_private', scenarioPreferencesPrivate);

  report.passed =
    report.checks.every((entry) => entry.status === 'PASS') &&
    Object.values(report.scenarios).every((entry) => entry.status === 'PASS') &&
    report.runtimeExceptions.every((entry) => !entry.exceptions.length && !entry.consoleErrors.length);
  if (!report.passed) code = 1;
} catch (error) {
  report.fatal = error?.stack || String(error);
  report.passed = false;
  code = 1;
} finally {
  if (argv.includes('--offline') && originalAirplane !== null) {
    try {
      const wanted = /enabled|true|1/i.test(originalAirplane) ? 'enable' : 'disable';
      rawAdb(['-s', serial, 'shell', 'cmd', 'connectivity', 'airplane-mode', wanted], true);
    } catch {
      // 恢复失败写入结果。
      report.airplaneRestoreFailed = true;
    }
  }
  if (cdp) cdp.close();
  if (serial && localPort !== null) rawAdb(['-s', serial, 'forward', '--remove', `tcp:${localPort}`], true);
  if (serial) {
    try {
      adb(['shell', 'am', 'force-stop', PACKAGE]);
    } catch {
      // 设备可能已断开。
    }
  }
  report.finishedAt = new Date().toISOString();
  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  const passed = report.checks.filter((entry) => entry.status === 'PASS').length;
  const failed = report.checks.filter((entry) => entry.status === 'FAIL').length;
  process.stdout.write(`${report.passed ? 'PASS' : 'FAIL'} ${passed}/${passed + failed} checks -> ${outFile}\n`);
  if (report.fatal) process.stderr.write(`${report.fatal}\n`);
  process.exitCode = code;
}
