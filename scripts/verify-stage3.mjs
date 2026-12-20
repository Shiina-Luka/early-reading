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
for (const unit of manifest.units) {
  const normalized = readFileSync(path.join(packRoot, unit.audio));
  const original = readFileSync(path.join(root, 'aideo', sourceForUnit[unit.id]));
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

// ---- 桌面壳：CSS / DOM 审计 -------------------------------------------------
const htmlPath = path.join(root, '九上英语早读跟读词汇.html');
const originalHtml = readFileSync(htmlPath, 'utf8').replace(/\r\n/g, '\n');
const appHtml = readFileSync(path.join(root, 'apps', 'desktop', 'src', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const originalCss = originalHtml.split('<style>\n', 2)[1].split('\n</style>', 1)[0];
const appCss = readFileSync(path.join(root, 'apps', 'desktop', 'src', 'style.css'), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '');
const originalBody = originalHtml.split('<body data-theme="light">', 2)[1].split('\n<script>', 1)[0];
const appBody = appHtml.split('<body data-theme="light">', 2)[1].split('\n<script ', 1)[0];
// Android 阶段 A 仅在文件末尾追加窄屏媒体查询；桌面 CSS 其余部分必须保留。
const narrowCssMarker = '\n\n/* ---- 窄屏 / Android 竖屏：顶部操作完整可见、可触摸，不靠横向裁切 ---- */\n';
const cssParts = appCss.split(narrowCssMarker);
const desktopCss = cssParts[0];
const narrowCss = cssParts.slice(1).join(narrowCssMarker);
const narrowCssValid = cssParts.length === 2 && narrowCss.startsWith('@media(max-width:760px){') && narrowCss.trim().endsWith('}');

// 多册改造只允许：移除 .unitbar 与旧 .unit-btn 布局 4 行，新增侧边栏/分组/内容区规则。
const sidebarBlockStart = '/* ---- 多册工作区：可折叠侧边栏（每册一个隔断）+ 右侧内容 ---- */';
const removedCssLines = [
  '.unitbar{display:flex;gap:6px;padding:4px 20px;background:var(--panel);border-bottom:1px solid var(--line);overflow-x:auto;flex:none}',
  '.unit-btn{flex:none;min-width:96px;max-width:172px;text-align:left;padding:4px 9px;display:flex;flex-direction:column;gap:1px}',
  '.unit-btn b{font-size:clamp(13px,1vw,19px)}',
  '.unit-btn small{font-size:clamp(9px,.6vw,11px);color:var(--muted);line-height:1.15;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:154px}',
];
const origLines = originalCss.split('\n');
const deskLines = desktopCss.split('\n');
const removedActual = origLines.filter((l) => !deskLines.includes(l));
const addedActual = deskLines.filter((l) => !origLines.includes(l));
const sidebarStartIdx = deskLines.indexOf(sidebarBlockStart);
const toolbarIdx = deskLines.findIndex((l) => l.startsWith('.toolbar{'));
const contentIdx = deskLines.indexOf('.content{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}');
const addedInAllowedBlock = addedActual.filter((l) => {
  const i = deskLines.indexOf(l);
  return (i >= sidebarStartIdx && i < toolbarIdx) || i === contentIdx;
});
check(
  '原桌面 CSS 除“移除横向单元栏 + 新增侧边栏/分组”外逐行保留，且仅在末尾追加窄屏覆盖',
  narrowCssValid &&
    sidebarStartIdx > 0 &&
    toolbarIdx > sidebarStartIdx &&
    contentIdx > 0 &&
    removedActual.length === removedCssLines.length &&
    removedActual.every((l) => removedCssLines.includes(l)) &&
    addedActual.length > 0 &&
    addedActual.length === addedInAllowedBlock.length &&
    ['sidebar', 'book-group', 'book-head', 'book-units'].every((token) => desktopCss.includes(token)),
  {
    originalDesktopChars: originalCss.length,
    retainedDesktopChars: desktopCss.length,
    narrowOverrideChars: narrowCss.length,
    removed: removedActual.length,
    added: addedActual.length,
  },
);

const normalizeLines = (s) => s.split('\n').map((l) => l.trim()).join('\n');
const origTail = normalizeLines(originalBody.slice(originalBody.indexOf('<div class="toolbar">')));
const appTailFull = normalizeLines(appBody.slice(appBody.indexOf('<div class="toolbar">')));
const tailEnd = '</footer>';
const appTail = appTailFull.slice(0, appTailFull.indexOf(tailEnd) + tailEnd.length);
const origTailCut = origTail.slice(0, origTail.indexOf(tailEnd) + tailEnd.length);
const controlIds = [
  'modePage', 'modeScroll', 'prevBtn', 'pageInfo', 'nextBtn', 'autoBtn', 'modeBtn', 'followBtn', 'advBtn',
  'themeBtn', 'fsBtn', 'advanced', 'speedSel', 'perPageSel', 'fontMinus', 'fontPlus', 'resultCount',
  'stage', 'cards', 'empty', 'progressBar', 'toast',
];
check(
  '多册 DOM：新增可折叠侧边栏（每册一个隔断）与内容区，移除横向 unitBar，其余控件标记不变',
  appBody.includes('<div class="workspace">') &&
    appBody.includes('<aside class="sidebar" id="sidebar"') &&
    appBody.includes('<div class="sidebar-head">') &&
    appBody.includes('<button id="sidebarToggle"') &&
    appBody.includes('<nav class="book-list" id="bookList">') &&
    appBody.includes('<div class="content">') &&
    appBody.includes('id="brandTitle"') &&
    appBody.includes('id="brandSub"') &&
    !appBody.includes('unitBar') &&
    appBody.indexOf('id="sidebar"') < appBody.indexOf('<div class="toolbar">') &&
    controlIds.every((id) => appBody.includes(`id="${id}"`)) &&
    appTail === origTailCut,
  {
    chars: appBody.length,
    toolbarToFooterIdentical: appTail === origTailCut,
    hasSidebar: appBody.includes('id="sidebar"'),
    hasUnitBar: appBody.includes('unitBar'),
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
