import { _electron as electron } from 'playwright-core';
import { mkdir, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = process.cwd();
const nonce = `shot-${Date.now()}`;
const linkRoot = path.join(os.tmpdir(), `early-reading-${nonce}`);
const userData = path.join(os.tmpdir(), `early-reading-profile-${nonce}`);
await rm(linkRoot, { recursive: true, force: true });
await rm(userData, { recursive: true, force: true });
await symlink(root, linkRoot, 'junction');
await mkdir(userData, { recursive: true });
const env = {};
for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
env.EARLY_READING_E2E = '1';
env.EARLY_READING_TEST_USER_DATA = userData;
env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
const app = await electron.launch({
  executablePath: path.join(linkRoot, 'node_modules', 'electron', 'dist', 'electron.exe'),
  args: [path.join(linkRoot, 'apps', 'desktop'), '--mute-audio'],
  cwd: linkRoot,
  env,
  timeout: 30000,
});
const page = await app.firstWindow({ timeout: 30000 });
await page.waitForFunction(() => window.__earlyReadingTest !== undefined, undefined, { timeout: 30000 });
await page.waitForTimeout(600);
await page.screenshot({ path: 'artifacts/stage6/screens/01-default-grade9.png' });
await page.locator('#bookList .book-group[data-book="grade7-vol1"] .book-head').click();
await page.locator('#bookList .book-group[data-book="grade7-vol1"] .unit-btn[data-unit="2"]').click();
await page.waitForTimeout(600);
await page.screenshot({ path: 'artifacts/stage6/screens/02-grade7-unit2.png' });
await page.locator('#sidebarToggle').click();
await page.waitForTimeout(500);
await page.screenshot({ path: 'artifacts/stage6/screens/03-collapsed.png' });
await page.locator('#sidebarToggle').click();
await page.locator('#modeScroll').click();
await page.waitForTimeout(500);
await page.screenshot({ path: 'artifacts/stage6/screens/04-grade7-scroll.png' });
await app.close();
await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
await rm(linkRoot, { recursive: true, force: true });
console.log('shots done');
