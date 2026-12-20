/**
 * 阶段 4：对“真正安装后的 EarlyReading.exe”做黑盒冒烟。
 *
 * 与 tests/e2e/harness.ts 的开发启动不同：
 * - 只启动安装目录里的可执行文件，不传应用目录、不加载仓库代码；
 * - 不设 EARLY_READING_TEST_USER_DATA，使用应用真实默认的用户数据目录；
 * - 给子进程的环境变量使用白名单，PATH 只有 Windows 系统目录，不带 Node。
 *
 * 用法：npm run verify:installed -- --exe "C:\...\EarlyReading.exe"
 * 报告：artifacts/stage4/installed-runtime-results.json
 */
import { _electron as electron } from 'playwright-core';
import type { ElectronApplication, Page } from 'playwright-core';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { TestSnapshot } from '../apps/desktop/src/global';

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const exeArg = args.indexOf('--exe');
if (exeArg < 0 || !args[exeArg + 1]) {
  throw new Error('请用 --exe 指向静默安装后的 EarlyReading.exe');
}
const executablePath = path.resolve(args[exeArg + 1]);
const appDir = path.dirname(executablePath);
const reportPath = path.join(root, 'artifacts', 'stage4', 'installed-runtime-results.json');
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Check {
  id: string;
  pass: boolean;
  detail: string;
}
interface RecordedLaunch {
  electronApp: ElectronApplication;
  page: Page;
  pageErrors: string[];
  consoleErrors: string[];
}
interface TreeEntry {
  size: number;
  mtimeMs: number;
  sha256: string;
}

const checks: Check[] = [];
const report: Record<string, unknown> = {
  generatedAt: new Date().toISOString(),
  executablePath,
  appDir,
  testEnv: {
    EARLY_READING_E2E: '1',
    EARLY_READING_TEST_USER_DATA: 'not set',
    childEnvironment: 'whitelist only; PATH restricted to Windows system directories',
  },
};
let activeApp: ElectronApplication | null = null;

function check(id: string, pass: boolean, detail: string): void {
  checks.push({ id, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id}: ${detail}`);
  if (!pass) throw new Error(`Check failed: ${id}: ${detail}`);
}

function finite(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

async function hashFile(file: string): Promise<string> {
  const data = await readFile(file);
  return createHash('sha256').update(data).digest('hex');
}

async function sha256Short(data: string | Buffer): Promise<string> {
  return createHash('sha256').update(data).digest('hex');
}

async function treeManifest(dir: string): Promise<Record<string, TreeEntry>> {
  const out: Record<string, TreeEntry> = {};
  async function walk(current: string, rel: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const relName = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(full, relName);
      else if (entry.isFile()) {
        const info = await stat(full);
        out[relName] = { size: info.size, mtimeMs: info.mtimeMs, sha256: await hashFile(full) };
      }
    }
  }
  await walk(dir, '');
  return out;
}

function compareManifests(a: Record<string, TreeEntry>, b: Record<string, TreeEntry>): string[] {
  const changes: string[] = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!a[key]) changes.push(`added:${key}`);
    else if (!b[key]) changes.push(`removed:${key}`);
    else if (a[key].sha256 !== b[key].sha256 || a[key].size !== b[key].size) changes.push(`modified:${key}`);
  }
  return changes;
}

function sanitizedEnvironment(): Record<string, string> {
  const allowed = new Set([
    'ALLUSERSPROFILE', 'APPDATA', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432',
    'COMPUTERNAME', 'COMSPEC', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'LOGONSERVER', 'NUMBER_OF_PROCESSORS',
    'OS', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'PROCESSOR_LEVEL', 'PROCESSOR_REVISION',
    'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'PUBLIC', 'SESSIONNAME', 'SYSTEMDRIVE',
    'SYSTEMROOT', 'TEMP', 'TMP', 'USERDOMAIN', 'USERDOMAIN_ROAMINGPROFILE', 'USERNAME', 'USERPROFILE', 'WINDIR',
  ]);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && allowed.has(key.toUpperCase())) env[key] = value;
  }
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'PATH') delete env[key];
  }
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows';
  env.Path = [`${systemRoot}\\System32`, systemRoot, `${systemRoot}\\System32\\Wbem`].join(';');
  env.EARLY_READING_E2E = '1';
  env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
  return env;
}

async function snapshot(page: Page): Promise<TestSnapshot> {
  return page.evaluate(() => window.__earlyReadingTest!.snapshot());
}

async function waitForSnapshot(
  page: Page,
  predicate: (s: TestSnapshot) => boolean,
  label: string,
  timeoutMs: number,
): Promise<TestSnapshot> {
  const deadline = Date.now() + timeoutMs;
  let last: TestSnapshot | null = null;
  while (Date.now() < deadline) {
    last = await snapshot(page);
    if (predicate(last)) return last;
    await sleep(25);
  }
  throw new Error(`等待快照条件超时：${label}; last=${JSON.stringify(last)}`);
}

async function launchInstalled(env: Record<string, string>): Promise<RecordedLaunch> {
  const electronApp = await electron.launch({
    executablePath,
    args: ['--mute-audio'],
    cwd: appDir,
    env,
    timeout: 60000,
  });
  activeApp = electronApp;
  const page = await electronApp.firstWindow({ timeout: 60000 });
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  await page.waitForFunction(() => window.__earlyReadingTest !== undefined, undefined, { timeout: 60000 });
  return { electronApp, page, pageErrors, consoleErrors };
}

async function closeActive(): Promise<void> {
  if (activeApp) {
    try {
      await activeApp.close();
    } catch {
      // 已退出的进程也可正常结束。
    }
    activeApp = null;
    await sleep(400);
  }
}

async function main(): Promise<void> {
  check('I-00', existsSync(executablePath), `安装后的可执行文件存在：${executablePath}`);
  check('I-01', path.basename(executablePath).toLowerCase() === 'earlyreading.exe', '启动的是安装产物 EarlyReading.exe，不是开发脚本');

  const env = sanitizedEnvironment();
  const whereNode = spawnSync('where.exe', ['node'], { env, encoding: 'utf8' });
  check('I-02', whereNode.status !== 0, `净化后的子进程 PATH 里找不到 node：${JSON.stringify((whereNode.stdout || whereNode.stderr || '').trim())}`);
  check('I-03', !Object.keys(env).some((k) => k.toUpperCase() === 'ELECTRON_RUN_AS_NODE' || k.toUpperCase() === 'EARLY_READING_TEST_USER_DATA'), '子进程不含 ELECTRON_RUN_AS_NODE / EARLY_READING_TEST_USER_DATA');
  report.environment = { path: env.Path, nodeLookupStatus: whereNode.status, envKeys: Object.keys(env).sort() };
  const expectedDefaultUserData = path.join(process.env.APPDATA || '', '@early-reading', 'desktop');
  report.expectedDefaultUserDataExistedBeforeLaunch = existsSync(expectedDefaultUserData);

  // 安装后首次启动：不以任何测试路径覆盖 userData。
  const beforeTree = await treeManifest(appDir);
  const first = await launchInstalled(env);
  const firstApp = first.electronApp;
  const page = first.page;
  const pageErrors = first.pageErrors;
  const consoleErrors = first.consoleErrors;
  const requests: Array<{ url: string; resourceType: string }> = [];
  const responses: Array<{ url: string; status: number }> = [];
  page.on('request', (r) => requests.push({ url: r.url(), resourceType: r.resourceType() }));
  page.on('response', (r) => responses.push({ url: r.url(), status: r.status() }));
  report.firstLaunchPageErrors = pageErrors;
  report.firstLaunchConsoleErrors = consoleErrors;
  if (pageErrors.length || consoleErrors.length) {
    console.log('页面错误：', JSON.stringify({ pageErrors, consoleErrors }));
  }
  report.main = await firstApp.evaluate(async ({ app }) => ({
    isPackaged: app.isPackaged,
    appName: app.getName(),
    appPath: app.getAppPath(),
    exePath: app.getPath('exe'),
    resourcesPath: process.resourcesPath,
    userDataPath: app.getPath('userData'),
    versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
  }));
  const mainInfo = report.main as { isPackaged: boolean; appName: string; appPath: string; resourcesPath: string; userDataPath: string; exePath: string };
  report.processId = firstApp.process().pid;
  report.firstWindow = { url: page.url(), title: await page.title(), userAgent: await page.evaluate(() => navigator.userAgent) };
  check('I-04', mainInfo.isPackaged, 'Electron 报告 app.isPackaged=true');
  check('I-05', path.resolve(mainInfo.exePath).toLowerCase() === path.resolve(executablePath).toLowerCase(), `运行的是安装路径中的 exe：${mainInfo.exePath}`);
  check('I-06', mainInfo.resourcesPath.toLowerCase() === path.join(appDir, 'resources').toLowerCase(), `resourcesPath 位于安装目录：${mainInfo.resourcesPath}`);
  check('I-07', path.resolve(mainInfo.appPath).toLowerCase().endsWith(path.join('resources', 'app.asar').toLowerCase()), `appPath 来自安装目录中的 app.asar：${mainInfo.appPath}`);
  check('I-08', !mainInfo.appPath.toLowerCase().includes('deepseek') && !mainInfo.appPath.toLowerCase().startsWith('d:\\'), '启动路径不引用开发目录/D 盘');
  check('I-09', path.relative(appDir, mainInfo.userDataPath).startsWith('..'), `userData 不在安装目录：${mainInfo.userDataPath}`);

  const boot = await page.evaluate(async () => {
    const b = await window.earlyReading.getBootstrap();
    const g9 = b.books.find((x) => x.pack.id === 'grade9-vol1')!;
    return {
      e2e: b.e2e,
      pack: g9.pack,
      audioUrls: g9.audioUrls,
      wordCount: g9.vocab.words.length,
      unitIds: [...new Set(g9.vocab.words.map((w) => w.unit))],
      metaBook: g9.vocab.meta?.book,
      books: b.books.map((x) => ({ id: x.pack.id, words: x.vocab.words.length })),
    };
  });
  report.bootstrap = boot;
  check('I-10', boot.wordCount === 263 && boot.unitIds.length === 6 && boot.unitIds.every((u, i) => u === i + 1), '安装包内的数据是完整 263 词、Unit 1–6');
  check('I-11', boot.pack.id === 'grade9-vol1' && boot.e2e === true, 'bootstrap.pack.id=grade9-vol1，且仅 E2E 环境变量开启调试快照');
  check('I-11b', boot.books.length === 5 && boot.books.map((x: { id: string }) => x.id).join(',') === 'grade7-vol1,grade7-vol2,grade8-vol1,grade8-vol2,grade9-vol1', '安装包内五册齐全且按年级/上下册排序');
  check('I-12', [1, 2, 3, 4, 5, 6].every((u) => boot.audioUrls[String(u)] === `early-reading://pack/grade9-vol1/audio/unit${u}.mp3`), '六个音频 URL 均为安装包内自定义协议，不指向磁盘绝对路径');
  check('I-13', !JSON.stringify(boot).includes('D:\\') && !JSON.stringify(boot).includes('D:/'), 'bootstrap 数据中无 D 盘路径');
  check('I-14', (await page.locator('#bookList .book-group[data-book="grade9-vol1"] .unit-btn[data-unit]:not([data-unit="all"])').count()) === 6 && (await page.locator('#cards .solo-word, #cards .word').count()) > 0, '安装版界面已渲染 6 个单元入口与词汇卡片（另有“全部单元”，初始每页 1 词为 solo-card）');
  check('I-15', (await page.locator('#autoBtn').innerText()) === '▶ 播放' && (await page.locator('#followBtn').innerText()) === '▶ 跟读', '初始播放/跟读按钮文案正常');

  // Chromium 网络栈切到 offline，并用 CSP 之外的运行时 fetch 探针确认。
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  const offlineProbe = await page.evaluate(async () => {
    let fetchError = '';
    try {
      await fetch('https://example.invalid/early-reading-offline-check');
    } catch (error) {
      fetchError = String(error);
    }
    return { navigatorOnLine: navigator.onLine, fetchError };
  });
  report.offline = { cdpOfflineEmulation: true, ...offlineProbe };
  check('I-16', offlineProbe.fetchError.length > 0, `Chromium CDP offline 已开启；外网探针失败：${offlineProbe.fetchError.slice(0, 110)}`);

  // 六个逻辑单元逐个真实点开：自动播第一个词 → 播放连续推进 1.3 秒 → 切到下一单元。
  const unitResults: Array<Record<string, unknown>> = [];
  for (let unit = 1; unit <= 6; unit++) {
    const now = await snapshot(page);
    if (now.state.follow || now.playing) {
      await page.keyboard.press('Escape');
      await waitForSnapshot(page, (s) => !s.state.follow && !s.playing, `停止单元 ${unit} 之前的状态`, 5000);
    }
    await page.locator(`#bookList .book-group[data-book="grade9-vol1"] .unit-btn[data-unit="${unit}"]`).click();
    await waitForSnapshot(page, (s) => s.state.unit === unit && s.state.page === 1, `选择单元 ${unit}`, 3000);
    const firstWord = await page.locator('#cards .solo-word, #cards .word').first().getAttribute('data-word');
    await page.locator('#followBtn').click();
    const started = await waitForSnapshot(
      page,
      (s) => s.state.follow && s.playing && !s.audio.isPaused && s.audio.sourceKey === `grade9-vol1:${unit}` && s.state.unit === unit,
      `单元 ${unit} 开始播放`,
      8000,
    );
    const t0 = started.audio.currentTime;
    await sleep(1300);
    let advanced = await snapshot(page);
    // 音频设备启动偶尔有延迟：若 1.3s 内尚未推进 0.6s，再给最多 4s 观察窗口。
    for (let extra = 0; extra < 16 && !(advanced.audio.currentTime > t0 + 0.6); extra++) {
      await sleep(250);
      advanced = await snapshot(page);
    }
    const playingAndAdvancing =
      advanced.state.follow &&
      advanced.playing &&
      !advanced.audio.isPaused &&
      advanced.audio.sourceKey === `grade9-vol1:${unit}` &&
      advanced.state.unit === unit &&
      advanced.audio.currentTime > t0 + 0.6;
    check(
      `U${unit}-play`,
      playingAndAdvancing,
      `Unit ${unit}（首词 ${firstWord}）sourceKey=${advanced.audio.sourceKey}，currentTime ${t0.toFixed(3)}s → ${advanced.audio.currentTime.toFixed(3)}s（+${(advanced.audio.currentTime - t0).toFixed(3)}s）`,
    );
    unitResults.push({ unit, firstWord, startSnapshot: started, after1300ms: advanced });
    await page.keyboard.press('Escape');
    await waitForSnapshot(page, (s) => !s.state.follow && !s.playing, `停止单元 ${unit}`, 5000);
  }
  report.units = unitResults;
  const seenAudioUrls = [...new Set(requests.map((r) => r.url).filter((u) => u.startsWith('early-reading://')))].sort();
  report.observedProtocolRequests = seenAudioUrls;
  report.observedAudioResponses = responses.filter((r) => r.url.startsWith('early-reading://'));
  check('U-all', [1, 2, 3, 4, 5, 6].every((u) => seenAudioUrls.includes(`early-reading://pack/grade9-vol1/audio/unit${u}.mp3`)), '真实播放期间观察到六个音频协议 URL 的请求');
  check('NET-01', requests.every((r) => !/^https?:/i.test(r.url)), '整个运行期间没有 http/https 请求');

  // 真实时间跟读翻词：Unit 1 第一词 leisure 的音频播到下一词 treatment 的 start，页面应自动跟随。
  await page.locator('#bookList .book-group[data-book="grade9-vol1"] .unit-btn[data-unit="1"]').click();
  await waitForSnapshot(page, (s) => s.state.unit === 1 && s.state.page === 1 && s.state.mode === 'page', '跟读翻词前回到 Unit 1 第 1 页', 3000);
  const followStartWall = Date.now();
  await page.locator('#followBtn').click();
  const followStarted = await waitForSnapshot(
    page,
    (s) => s.state.follow && s.playing && s.audio.sourceKey === 'grade9-vol1:1' && s.state.page === 1 && s.state.perPage === 1 && !s.loop.active,
    '真实时间跟读开始',
    6000,
  );
  const followFlipped = await waitForSnapshot(
    page,
    (s) => s.state.follow && s.state.page === 2 && s.audio.sourceKey === 'grade9-vol1:1' && s.playing,
    '真实时间自动从第 1 词翻到第 2 词',
    9000,
  );
  report.followFlip = {
    elapsedWallMs: Date.now() - followStartWall,
    from: followStarted,
    to: followFlipped,
    expectation: 'leisure start=12.6s → treatment start=17.24s，无 seek 注入，由实际时钟推进触发 onAudioTime',
  };
  check('F-01', followStarted.state.page === 1 && followFlipped.state.page === 2 && followFlipped.loop.active === false, '整段跟读模式按真实播放时间自动从第 1 页翻到第 2 页');
  await page.keyboard.press('Escape');
  await waitForSnapshot(page, (s) => !s.state.follow && !s.playing, '跟读翻词后停止', 5000);

  // 换词间隔真实等待：模式 2 启动 Unit 6，missile natural=2 的 stopAt=end2=11.77，
  // 跨过 stopAt+0.1 后进入换词间隔；在页面内记录 pause/play 方法的真实调用时间。
  await page.locator('#modeBtn').click();
  check('G-00', (await snapshot(page)).playMode === 2, '点击后进入逐词×2 模式');
  const advancedHidden = await page.locator('#settingsModal').evaluate((el) => (el as HTMLElement).hidden);
  if (advancedHidden) await page.locator('#settingsBtn').click();
  // 用原始脚本字符串注入，避免 tsx/esbuild 给命名函数加 __name 辅助函数而无法序列化。
  await page.evaluate([
    '(function () {',
    '  var w = window;',
    '  w.__mediaEvents = [];',
    '  var proto = HTMLMediaElement.prototype;',
    '  var origPlay = proto.play;',
    '  var origPause = proto.pause;',
    '  w.__origPlay = origPlay;',
    '  w.__origPause = origPause;',
    '  proto.play = function () {',
    '    w.__mediaEvents.push({ type: "play-call", t: performance.now(), at: this.currentTime, src: this.src });',
    '    return origPlay.apply(this, arguments);',
    '  };',
    '  proto.pause = function () {',
    '    w.__mediaEvents.push({ type: "pause-call", t: performance.now(), at: this.currentTime, src: this.src, alreadyPaused: this.paused });',
    '    return origPause.apply(this, arguments);',
    '  };',
    '})();',
  ].join('\n'));
  const gapResults: Array<Record<string, unknown>> = [];
  for (const gap of [0, 2, 3, 4]) {
    if (await page.locator('#settingsModal').evaluate((el) => (el as HTMLElement).hidden)) {
      await page.locator('#settingsBtn').click();
    }
    await page.locator(`.gap-btn[data-gap="${gap}"]`).click();
    await page.locator('#settingsClose').click();
    await page.locator('#bookList .book-group[data-book="grade9-vol1"] .unit-btn[data-unit="6"]').click();
    await waitForSnapshot(page, (s) => s.state.unit === 6 && s.state.page === 1 && !s.state.follow && s.state.wordGap === gap && s.playMode === 2, `配置 gap=${gap}`, 3000);
    await page.evaluate(() => {
      (window as unknown as { __mediaEvents: Array<Record<string, unknown>> }).__mediaEvents.length = 0;
    });
    const wallStart = Date.now();
    await page.locator('#followBtn').click();
    if (gap > 0) {
      try {
        await page.waitForFunction(
          () => {
            const events = (window as unknown as { __mediaEvents?: Array<{ type: string }> }).__mediaEvents || [];
            return events.filter((e) => e.type === 'play-call').length >= 2;
          },
          undefined,
          { timeout: 14000 },
        );
      } catch (error) {
        console.log('GAP-DIAG', JSON.stringify({
          gap,
          elapsedMs: Date.now() - wallStart,
          snapshot: await snapshot(page),
          events: await page.evaluate(() => (window as unknown as { __mediaEvents?: unknown[] }).__mediaEvents || []),
          toast: await page.locator('#toast').innerText(),
        }));
        throw error;
      }
    }
    const afterResume = await waitForSnapshot(
      page,
      (s) => s.loop.active && s.loop.index === 1 && s.state.page === 2 && !s.hasGapTimer && s.playing && !s.audio.isPaused,
      `gap=${gap} 后已恢复并翻到 iron`,
      5000,
    );
    const events = await page.evaluate(() => [...(window as unknown as { __mediaEvents: Array<Record<string, unknown>> }).__mediaEvents]);
    const p = events.find((e) => e.type === 'pause-call');
    const plays = events.filter((e) => e.type === 'play-call');
    let measured = 0;
    if (gap === 0) {
      // 原版 gap=0：换词时不 pause，WordLoop 直接返回 seekTo 到下一词，播放自然跨词连续进行。
      check(`G-${gap}-events`, !p && plays.length === 1, `gap=0 秒：观察到连续播放、无 pause（${events.map((e) => String(e.type)).join(', ')}）`);
      check(`G-${gap}-time`, afterResume.audio.currentTime >= 13.62 && afterResume.audio.currentTime < 14.5, `gap=0 秒：没有换词停顿或重新 play，当前时间 ${afterResume.audio.currentTime.toFixed(3)}s 已跨入 iron（start 13.62s）`);
    } else {
      check(`G-${gap}-events`, !!p && plays.length >= 2, `gap=${gap} 秒：观察到 play → pause → play（${events.map((e) => String(e.type)).join(', ')}）`);
      measured = Number(plays[1].t) - Number(p!.t);
      const within = measured >= gap * 1000 - 100 && measured <= gap * 1000 + 800;
      check(`G-${gap}-time`, within, `gap=${gap} 秒：pause 到恢复 play 的页面高精度时钟差 = ${measured.toFixed(1)} ms`);
    }
    check(`G-${gap}-resume`, afterResume.loop.word === 'iron' && afterResume.loop.index === 1 && afterResume.state.page === 2 && afterResume.audio.sourceKey === 'grade9-vol1:6', `gap=${gap} 秒后恢复到下一词 iron，loop.index=1、page=2、sourceKey=grade9-vol1:6、currentTime=${afterResume.audio.currentTime.toFixed(3)}`);
    gapResults.push({ gapSeconds: gap, measuredMs: measured, wallStartToResumeMs: Date.now() - wallStart, events, afterResume });
    report.gaps = gapResults;
    await page.keyboard.press('Escape');
    await waitForSnapshot(page, (s) => !s.state.follow && !s.playing && !s.hasGapTimer, `gap=${gap} 测试后停止`, 5000);
  }
  report.gaps = gapResults;
  check('PAGE-DOM', (await page.locator('#pageInfo').innerText()).startsWith('第 2 / 56'), '换词后 pageInfo 已同步显示“第 2 / 56”');

  // 通过真实界面修改各项偏好；随后关闭应用，检查真正写入的是 userData 而不是安装目录。
  if (await page.locator('#settingsModal').evaluate((el) => (el as HTMLElement).hidden)) {
    await page.locator('#settingsBtn').click();
  }
  await page.locator('#fontPlus').click();
  await page.locator('#perPageSel').selectOption('4');
  await page.locator('#speedSel').selectOption('3');
  await page.locator('.gap-btn[data-gap="2"]').click();
  await page.locator('#settingsClose').click();
  await page.locator('#themeBtn').click();
  await page.locator('#modeScroll').click();
  const modeNow = await snapshot(page);
  if (modeNow.playMode !== 2) await page.locator('#modeBtn').click();
  const prefsBeforeClose = await snapshot(page);
  const rawPrefs = await page.evaluate(() => localStorage.getItem('morningVocab'));
  const stored = JSON.parse(rawPrefs || '{}') as Record<string, unknown>;
  report.preferences = { beforeClose: prefsBeforeClose, rawPrefs, parsed: stored };
  check(
    'P-01',
    prefsBeforeClose.state.theme === 'dark' &&
      prefsBeforeClose.state.scale > 1 &&
      prefsBeforeClose.state.perPage === 4 &&
      prefsBeforeClose.state.mode === 'scroll' &&
      prefsBeforeClose.state.speedIdx === 3 &&
      prefsBeforeClose.state.wordGap === 2 &&
      prefsBeforeClose.playMode === 2,
    `界面修改后状态为 theme=dark, scale=${prefsBeforeClose.state.scale}, perPage=4, mode=scroll, speedIdx=3, wordGap=2, playMode=2`,
  );
  check('P-02', stored.theme === 'dark' && stored.scale === prefsBeforeClose.state.scale && stored.perPage === 4 && stored.mode === 'scroll' && stored.speedIdx === 3 && stored.playmode === 2 && stored.wordGap === 2, `localStorage['morningVocab']=${rawPrefs}`);
  check('P-03', prefsBeforeClose.state.follow === false && prefsBeforeClose.state.auto === false && prefsBeforeClose.playing === false, '保存前没有跟读/自动引擎状态混入偏好，应用处于空闲');

  await closeActive();
  await sleep(750);
  const userDataFiles: Array<{ relative: string; size: number }> = [];
  async function listFiles(dir: string, rel = ''): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const relName = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await listFiles(full, relName);
      else userDataFiles.push({ relative: relName, size: (await stat(full)).size });
    }
  }
  await listFiles(mainInfo.userDataPath);
  report.userDataFilesAfterFirstClose = userDataFiles;
  check('P-04', existsSync(mainInfo.userDataPath) && userDataFiles.some((f) => f.relative.toLowerCase().includes('local storage')), `关闭后用户数据真实落盘：${userDataFiles.length} 个文件，含 Local Storage（${mainInfo.userDataPath}）`);
  const marker = Buffer.from('morningVocab', 'utf8');
  const levelDbDir = path.join(mainInfo.userDataPath, 'Local Storage', 'leveldb');
  const prefStorageFiles: string[] = [];
  for (const entry of await readdir(levelDbDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const bytes = await readFile(path.join(levelDbDir, entry.name));
    if (bytes.includes(marker)) prefStorageFiles.push(entry.name);
  }
  report.prefStorageFilesContainingKey = prefStorageFiles;
  check('P-05', prefStorageFiles.length > 0, `userData 的 Local Storage/leveldb 中能读到 morningVocab 键：${prefStorageFiles.join(', ')}`);
  const treeAfterFirst = await treeManifest(appDir);
  const firstRunChanges = compareManifests(beforeTree, treeAfterFirst);
  report.installTreeChangesAfterFirstRun = firstRunChanges;
  check('P-06', firstRunChanges.length === 0, '完整运行、保存偏好、退出后，安装目录的文件/哈希无任何变化');

  // 第二次启动：仍是同一个安装 exe、同一真实 userData；确认偏好恢复且界面反映出来。
  const second = await launchInstalled(env);
  const secondPage = second.page;
  const restored = await snapshot(secondPage);
  const restoredDom = {
    dataTheme: await secondPage.locator('body').getAttribute('data-theme'),
    themeBtn: await secondPage.locator('#themeBtn').innerText(),
    modeBtn: await secondPage.locator('#modeBtn').innerText(),
    perPageValue: await secondPage.locator('#perPageSel').inputValue(),
    speedValue: await secondPage.locator('#speedSel').inputValue(),
    gapOn: await secondPage.locator('.gap-btn.on').getAttribute('data-gap'),
    scrollOn: await secondPage.locator('#modeScroll').getAttribute('class'),
    raw: await secondPage.evaluate(() => localStorage.getItem('morningVocab')),
  };
  report.restart = { snapshot: restored, dom: restoredDom };
  check(
    'P-07',
    restored.state.theme === 'dark' &&
      restored.state.scale === prefsBeforeClose.state.scale &&
      restored.state.perPage === 4 &&
      restored.state.mode === 'scroll' &&
      restored.state.speedIdx === 3 &&
      restored.state.wordGap === 2 &&
      restored.playMode === 2,
    '关闭并重新启动后，深色主题、字号、每页词数、连续模式、速度档、逐词×2、换词间隔全部从 userData 恢复',
  );
  check('P-08', restoredDom.dataTheme === 'dark' && restoredDom.themeBtn === '日间模式' && restoredDom.modeBtn === '逐词×2' && restoredDom.perPageValue === '4' && restoredDom.speedValue === '3' && restoredDom.gapOn === '2', `重启后的界面控件同步恢复：${JSON.stringify(restoredDom)}`);
  report.secondLaunchPageErrors = second.pageErrors;
  report.secondLaunchConsoleErrors = second.consoleErrors;
  await closeActive();
  await sleep(500);
  const treeAfterSecond = await treeManifest(appDir);
  const secondRunChanges = compareManifests(beforeTree, treeAfterSecond);
  report.installTreeChangesAfterSecondRun = secondRunChanges;
  check('P-09', secondRunChanges.length === 0, '第二次启动与退出仍未改动安装目录内任何文件');
  await mkdir(path.dirname(reportPath), { recursive: true });
  report.requests = requests;
  report.firstLaunchPageErrors = pageErrors;
  report.firstLaunchConsoleErrors = consoleErrors;
  report.checks = checks;
  report.allPassed = checks.every((c) => c.pass);
  report.completedAt = new Date().toISOString();
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`ALL PASS: ${checks.length} checks; report written: ${reportPath}`);
}

async function run(): Promise<void> {
  try {
    await main();
  } catch (error) {
    report.error = error instanceof Error ? error.stack || error.message : String(error);
    report.checks = checks;
    report.allPassed = false;
    await mkdir(path.dirname(reportPath), { recursive: true });
    await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.error(error);
    process.exitCode = 1;
  } finally {
    await closeActive();
  }
}

void run();
