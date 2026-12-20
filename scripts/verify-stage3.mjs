import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const checks = [];
function check(name, ok, evidence) {
  checks.push({ name, ok: Boolean(ok), evidence });
}

const packsDir = path.join(root, 'resources', 'packs');
const packIds = readdirSync(packsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
const expectedPackIds = ['grade7-vol1', 'grade7-vol2', 'grade8-vol1', 'grade8-vol2', 'grade9-vol1'];
check(
  '资源目录包含五册（七上/七下/八上/八下/九上）',
  JSON.stringify(packIds) === JSON.stringify(expectedPackIds),
  packIds,
);

// ---- 九上（阶段 1 冻结数据）-------------------------------------------------
const packRoot = path.join(packsDir, 'grade9-vol1');
const manifest = JSON.parse(readFileSync(path.join(packRoot, 'pack.json'), 'utf8'));
const vocabBytes = readFileSync(path.join(packRoot, 'vocab.json'));
const vocab = JSON.parse(vocabBytes.toString('utf8'));
const stage1Bytes = readFileSync(path.join(root, 'artifacts', 'stage1', 'vocab.json'));

check('vocab.json 与阶段1冻结版逐字节相同', vocabBytes.equals(stage1Bytes), { sha256: sha256(vocabBytes), bytes: vocabBytes.length });
check(
  '词汇共263条、六单元、逐单元词数与清单一致',
  vocab.words.length === 263 &&
    manifest.units.length === 6 &&
    manifest.units.every((u) => vocab.words.filter((w) => w.unit === u.id).length === u.wordCount),
  manifest.units.map((u) => ({ unit: u.id, words: u.wordCount })),
);

// 阶段1已经过用户确认的候选映射：逻辑单元 -> 用户独立提供的原始音频文件。
const sourceForUnit = { 1: 'Unit_1.mp3', 2: 'Unit_3.mp3', 3: 'Unit_2.mp3', 4: 'Unit_4.mp3', 5: 'Unit_5.mp3', 6: 'Unit_6.mp3' };
const audioEvidence = [];
// 原始音频对照目录：优先仓库内 aideo/，若已移至工作区根目录则回退 ../aideo。
const originalAudioDir = existsSync(path.join(root, 'aideo')) ? path.join(root, 'aideo') : path.resolve(root, '..', 'aideo');
for (const unit of manifest.units) {
  const normalized = readFileSync(path.join(packRoot, unit.audio));
  const original = readFileSync(path.join(originalAudioDir, sourceForUnit[unit.id]));
  const normalizedHash = sha256(normalized);
  const originalHash = sha256(original);
  const item = {
    unit: unit.id,
    normalized: unit.audio,
    sourceForVerificationOnly: sourceForUnit[unit.id],
    bytes: normalized.length,
    sha256: normalizedHash,
  };
  audioEvidence.push(item);
  check(
    `Unit ${unit.id} 规范文件 = 原始 ${sourceForUnit[unit.id]}，字节数与清单相符`,
    normalizedHash === unit.sha256 && normalized.length === unit.bytes && originalHash === normalizedHash,
    item,
  );
}
const mp3Files = readdirSync(path.join(packRoot, 'audio')).filter((name) => name.toLowerCase().endsWith('.mp3')).sort();
check('九上资源目录只带六个规范命名的 MP3', JSON.stringify(mp3Files) === JSON.stringify(manifest.units.map((u) => path.basename(u.audio)).sort()), mp3Files);

// ---- 七上/七下/八上/八下（多册扩展）---------------------------------------
const newPackSummaries = [];
for (const id of expectedPackIds.filter((x) => x !== 'grade9-vol1')) {
  const dir = path.join(packsDir, id);
  const pack = JSON.parse(readFileSync(path.join(dir, 'pack.json'), 'utf8'));
  const data = JSON.parse(readFileSync(path.join(dir, 'vocab.json'), 'utf8'));
  const errors = [];
  if (pack.schema !== 1) errors.push('schema!=1');
  if (pack.id !== id) errors.push('id mismatch');
  if (pack.grade !== Number(id[5]) || !pack.volume) errors.push('grade/volume');
  if (!/^[a-z0-9-]+$/.test(pack.id)) errors.push('bad id');
  if (pack.vocab !== 'vocab.json') errors.push('vocab field');
  if (!Array.isArray(data.meta?.units) || data.meta.units.length !== pack.units.length) errors.push('meta.units length');
  for (const u of pack.units) {
    if (!/^audio\/unit\d{1,2}\.mp3$/.test(u.audio)) errors.push(`bad audio path U${u.id}: ${u.audio}`);
    if (path.basename(u.audio) !== `unit${u.id}.mp3`) errors.push(`audio name U${u.id}`);
    const file = path.join(dir, u.audio);
    if (!existsSync(file)) {
      errors.push(`missing audio U${u.id}`);
      continue;
    }
    const bytes = readFileSync(file);
    if (bytes.length !== u.bytes) errors.push(`bytes U${u.id}`);
    if (sha256(bytes) !== u.sha256) errors.push(`sha256 U${u.id}`);
    const unitWords = data.words.filter((w) => w.unit === u.id);
    if (unitWords.length !== u.wordCount) errors.push(`wordCount U${u.id}`);
    const metaUnit = data.meta.units.find((x) => x.id === u.id);
    if (!metaUnit || metaUnit.title !== u.title) errors.push(`title mismatch U${u.id}`);
  }
  const vocabIds = new Set(pack.units.map((u) => u.id));
  if (data.words.some((w) => !vocabIds.has(w.unit))) errors.push('unknown word unit');
  const badWord = data.words.find(
    (w) =>
      !w.word ||
      !Array.isArray(w.ipa) ||
      !Array.isArray(w.defs) ||
      !w.defs.length ||
      !w.defs.every((d) => d.pos && d.meaning) ||
      typeof w.start !== 'number' ||
      typeof w.end !== 'number' ||
      typeof w.end2 !== 'number' ||
      (w.natural !== 1 && w.natural !== 2) ||
      !(w.start < w.end) ||
      !(w.end2 > w.end) ||
      w.end2 > 10000,
  );
  if (badWord) errors.push('bad word ' + badWord.word);
  const seen = new Set();
  for (const w of data.words) {
    const key = `${w.unit}|${w.word.toLowerCase()}`;
    if (seen.has(key)) errors.push('duplicate ' + key);
    seen.add(key);
  }
  const audioFiles = readdirSync(path.join(dir, 'audio')).filter((n) => n.toLowerCase().endsWith('.mp3')).sort();
  const expectedAudio = pack.units.map((u) => path.basename(u.audio)).sort();
  if (JSON.stringify(audioFiles) !== JSON.stringify(expectedAudio)) errors.push('audio dir mismatch');
  const jsonText = readFileSync(path.join(dir, 'pack.json'), 'utf8') + readFileSync(path.join(dir, 'vocab.json'), 'utf8');
  if (/Download[\\/]|Unit_\d+\.mp3|Grade[78][\\/]|aideo[\\/]|DeepSeek|\/郁\//i.test(jsonText)) errors.push('source path leaked');
  check(
    `${id} 清单/词表/音频自洽（${data.words.length} 词，${pack.units.length} 单元，无原始路径泄漏）`,
    errors.length === 0,
    errors.length ? errors : {
      words: data.words.length,
      units: pack.units.map((u) => ({ id: u.id, title: u.title, words: u.wordCount, bytes: u.bytes })),
    },
  );
  newPackSummaries.push({
    id,
    grade: pack.grade,
    volume: pack.volume,
    words: data.words.length,
    units: pack.units.map((u) => ({ id: u.id, title: u.title, words: u.wordCount, audio: u.audio, bytes: u.bytes, sha256: u.sha256 })),
  });
}

// ---- 桌面壳：CSS / DOM 契约审计 ---------------------------------------------
const appHtml = readFileSync(path.join(root, 'apps', 'desktop', 'src', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const appCss = readFileSync(path.join(root, 'apps', 'desktop', 'src', 'style.css'), 'utf8').replace(/\r\n/g, '\n');
const requiredCss = [
  '.side-tabs', '.side-tab', '.star-item', '.gh-card', '.about-inner', '.sidebar-foot',
  '.search-results', '.fav-btn', '.solo-fav-btn', '.fs-fab', '.fs-fab.is-fs', '.fav-dot', '.word-list-item',
  '.modal-backdrop', '.modal', '.card', '.solo-card', '.book-group', '.unit-btn',
];
check(
  '界面样式覆盖新版侧边栏 / 生词表 / 关于 / 搜索 / 设置弹窗 / 星标 / 右下角全屏，并保留卡片与窄屏适配',
  requiredCss.every((token) => appCss.includes(token)) &&
    appCss.includes('@media(max-width:760px){') &&
    appCss.includes('.sidebar.collapsed') &&
    !appCss.includes('http://') &&
    !appCss.includes('https://') &&
    existsSync(path.join(root, 'apps', 'desktop', 'src', 'assets', 'github-avatar.jpg')),
  { chars: appCss.length, missing: requiredCss.filter((token) => !appCss.includes(token)) },
);

const controlIds = [
  'modePage', 'modeScroll', 'prevBtn', 'pageInfo', 'nextBtn', 'autoBtn', 'modeBtn', 'followBtn',
  'themeBtn', 'fsBtn', 'sidebarToggle', 'sideTabs', 'settingsBtn', 'settingsModal', 'settingsClose',
  'advanced', 'speedSel', 'perPageSel', 'fontMinus', 'fontPlus', 'resultCount',
  'bookList', 'starList', 'wordSearch', 'searchResults', 'githubLink', 'favDot', 'wordListModal',
  'wordListClose', 'wordListBody', 'stage', 'cards', 'empty', 'progressBar', 'toast',
];
const settingsModalAt = appHtml.indexOf('id="settingsModal"');
const advancedAt = appHtml.indexOf('id="advanced"');
const headerEndAt = appHtml.indexOf('</header>');
check(
  '界面 DOM 契约：三标签侧边栏 + 底部设置/搜索 + 弹窗设置 + 卡片星标 + 右下角全屏',
  appHtml.includes('<div class="workspace">') &&
    appHtml.includes('<aside class="sidebar" id="sidebar"') &&
    appHtml.includes('id="bookList"') &&
    appHtml.includes('data-tab="list"') &&
    appHtml.includes('data-tab="stars"') &&
    appHtml.includes('data-tab="about"') &&
    appHtml.includes('v1.0.0') &&
    appHtml.includes('>夜间模式<') &&
    appHtml.includes('assets/github-avatar.jpg') &&
    appHtml.includes('word-list-modal') &&
    appHtml.includes('id="settingsBtn"') &&
    appHtml.includes('id="wordSearch"') &&
    appHtml.includes('id="githubLink"') &&
    appHtml.includes('Shiina-Luka') &&
    appHtml.includes('id="fsBtn"') &&
    appHtml.indexOf('id="fsBtn"') > headerEndAt &&
    appHtml.includes('class="fs-fab"') &&
    !appHtml.includes('id="advBtn"') &&
    !appHtml.includes('unitBar') &&
    settingsModalAt > 0 && advancedAt > settingsModalAt &&
    controlIds.every((id) => appHtml.includes(`id="${id}"`)),
  {
    chars: appHtml.length,
    hasSettingsButton: appHtml.includes('id="settingsBtn"'),
    oldAdvBtnRemoved: !appHtml.includes('id="advBtn"'),
    fsButtonOutsideHeader: appHtml.indexOf('id="fsBtn"') > headerEndAt,
    settingsInsideModal: advancedAt > settingsModalAt,
    missingIds: controlIds.filter((id) => !appHtml.includes(`id="${id}"`)),
  },
);

const runtimeFiles = [];
function walk(target) {
  const stat = statSync(target);
  if (stat.isDirectory()) {
    for (const name of readdirSync(target)) walk(path.join(target, name));
  } else if (/\.(?:ts|js|mjs|cjs|html|css|json)$/.test(target)) {
    runtimeFiles.push(target);
  }
}
for (const target of [
  path.join(root, 'apps', 'desktop', 'electron'),
  path.join(root, 'apps', 'desktop', 'src'),
  path.join(root, 'apps', 'desktop', 'dist'),
  path.join(root, 'packages', 'core', 'src'),
  path.join(root, 'packages', 'audio', 'src'),
  path.join(root, 'resources', 'packs'),
]) walk(target);
for (const extra of ['package.json', path.join('apps', 'desktop', 'package.json'), path.join('scripts', 'build.mjs')]) {
  runtimeFiles.push(path.join(root, extra));
}
const absolutePathHits = [];
const devPathHits = [];
const embeddedAudioHits = [];
const remoteUiHits = [];
for (const file of runtimeFiles) {
  const rel = path.relative(root, file).replaceAll('\\', '/');
  const text = readFileSync(file, 'utf8');
  if (/\b[A-Za-z]:[\\/]/.test(text)) absolutePathHits.push(rel);
  if (/aideo|DeepSeek|\/郁\//i.test(text)) devPathHits.push(rel);
  if (file.endsWith('.html') || file.endsWith('.css') || /renderer\.js$|main\.cjs$|preload\.cjs$/.test(file)) {
    if (/UNIT_AUDIO|data:audio\/|[A-Za-z0-9+/]{500,}/.test(text)) embeddedAudioHits.push(rel);
  }
  if (file.includes(`${path.sep}dist${path.sep}renderer${path.sep}`) || rel.endsWith('apps/desktop/src/index.html') || rel.endsWith('apps/desktop/src/style.css')) {
    if (/https?:\/\//i.test(text) || /(?:src|href)\s*=\s*["']\/\//i.test(text)) remoteUiHits.push(rel);
  }
}
check('运行代码/配置/构建产物无 Windows 绝对路径', absolutePathHits.length === 0, { scanned: runtimeFiles.length, hits: absolutePathHits });
check('运行代码/配置/构建产物无原素材目录/开发机标识', devPathHits.length === 0, { hits: devPathHits });
check('运行页面/样式/构建产物无内嵌音频数据或超长 base64', embeddedAudioHits.length === 0, { hits: embeddedAudioHits });
check('界面文件与渲染构建产物不含远程 HTTP(S) 资源引用', remoteUiHits.length === 0, { hits: remoteUiHits });

const csp = appHtml.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1] ?? '';
check('CSP 禁止远程连接并仅允许本地脚本/样式', /script-src 'self'/.test(csp) && /connect-src 'none'/.test(csp) && /media-src 'self' early-reading:/.test(csp), csp);

const result = {
  generatedAt: new Date().toISOString(),
  allPassed: checks.every((c) => c.ok),
  summary: `${checks.filter((c) => c.ok).length}/${checks.length} checks passed`,
  checks,
  audioEvidence,
  newPacks: newPackSummaries,
};
const json = JSON.stringify(result, null, 2) + '\n';
if (process.argv.includes('--write')) {
  const out = path.join(root, 'artifacts', 'stage3', 'static-audit.json');
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, json, 'utf8');
}
console.log(result.summary);
for (const item of checks) console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}`);
if (!result.allPassed) process.exitCode = 1;
