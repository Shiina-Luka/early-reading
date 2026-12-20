import { _electron as electron } from 'playwright-core';
import type { ElectronApplication, Page } from 'playwright-core';
import { mkdir, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestSnapshot } from '../../apps/desktop/src/global';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface Harness {
  electronApp: ElectronApplication;
  page: Page;
  linkRoot: string;
  userData: string;
  pageErrors: string[];
}

/**
 * Playwright 启动 Electron 时走真实 executable，不经 node_modules/.bin shim。
 * 仓库和临时 profile 放在 ASCII junction 下，避免 Windows 命令行中文编码分歧；
 * 父进程的 ELECTRON_RUN_AS_NODE（DSH 自带）必须移除，否则 Electron 变成普通 Node。
 */
export async function launchHarness(): Promise<Harness> {
  const nonce = `${process.pid}-${Date.now()}`;
  const linkRoot = path.join(os.tmpdir(), `early-reading-e2e-${nonce}`);
  const userData = path.join(os.tmpdir(), `early-reading-e2e-profile-${nonce}`);
  await rm(linkRoot, { recursive: true, force: true });
  await rm(userData, { recursive: true, force: true });
  await symlink(repoRoot, linkRoot, 'junction');
  await mkdir(userData, { recursive: true });

  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  }
  env.EARLY_READING_E2E = '1';
  env.EARLY_READING_TEST_USER_DATA = userData;
  env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

  const electronApp = await electron.launch({
    executablePath: path.join(linkRoot, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [path.join(linkRoot, 'apps', 'desktop'), '--mute-audio'],
    cwd: linkRoot,
    env,
    timeout: 30000,
  });
  const page = await electronApp.firstWindow({ timeout: 30000 });
  await page.waitForFunction(() => window.__earlyReadingTest !== undefined, undefined, { timeout: 30000 });
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  return { electronApp, page, linkRoot, userData, pageErrors };
}

export async function closeHarness(harness: Harness): Promise<void> {
  try {
    await harness.electronApp.close();
  } finally {
    await rm(harness.userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    // Node 的 rm 对 junction 只删除重解析点，不遍历到真实仓库。
    await rm(harness.linkRoot, { recursive: true, force: true });
  }
}

export async function snapshot(page: Page): Promise<TestSnapshot> {
  return page.evaluate(() => window.__earlyReadingTest!.snapshot());
}

export async function seekAudio(page: Page, seconds: number): Promise<void> {
  await page.evaluate((value) => window.__earlyReadingTest!.seekAudio(value), seconds);
}

export async function waitForSnapshot(
  page: Page,
  predicate: (current: TestSnapshot) => boolean,
  label: string,
  timeoutMs = 7000,
): Promise<TestSnapshot> {
  const deadline = Date.now() + timeoutMs;
  let last: TestSnapshot | null = null;
  while (Date.now() < deadline) {
    last = await snapshot(page);
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`等待快照条件超时：${label}；最后状态=${JSON.stringify(last)}`);
}

export async function resetApp(harness: Harness): Promise<void> {
  const { page, electronApp } = harness;
  await page.evaluate(() => {
    localStorage.clear();
  });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__earlyReadingTest !== undefined, undefined, { timeout: 30000 });
  await electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    if (win.isFullScreen()) win.setFullScreen(false);
    win.setSize(1280, 900);
  });
  await page.waitForFunction(() => window.innerWidth > 1100, undefined, { timeout: 5000 });
}

export async function openAdvanced(page: Page): Promise<void> {
  const hidden = await page.locator('#settingsModal').evaluate((el) => (el as HTMLElement).hidden);
  if (hidden) await page.locator('#settingsBtn').click();
}

export async function closeAdvanced(page: Page): Promise<void> {
  const hidden = await page.locator('#settingsModal').evaluate((el) => (el as HTMLElement).hidden);
  if (!hidden) await page.locator('#settingsClose').click();
}

export async function isFullScreen(harness: Harness): Promise<boolean> {
  return harness.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isFullScreen() ?? false);
}
