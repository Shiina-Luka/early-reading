import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const checks = [];
function check(name, ok, evidence) {
  checks.push({ name, ok: Boolean(ok), evidence });
}

const packRoot = path.join(root, 'resources', 'packs', 'grade9-vol1');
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
check('资源目录只带六个规范命名的 MP3', JSON.stringify(mp3Files) === JSON.stringify(manifest.units.map((u) => path.basename(u.audio)).sort()), mp3Files);

const htmlPath = path.join(root, '九上英语早读跟读词汇.html');
const originalHtml = readFileSync(htmlPath, 'utf8').replace(/\r\n/g, '\n');
const appHtml = readFileSync(path.join(root, 'apps', 'desktop', 'src', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const originalCss = originalHtml.split('<style>\n', 2)[1].split('\n</style>', 1)[0];
const appCss = readFileSync(path.join(root, 'apps', 'desktop', 'src', 'style.css'), 'utf8').replace(/\n$/, '');
const originalBody = originalHtml.split('<body data-theme="light">', 2)[1].split('\n<script>', 1)[0];
const appBody = appHtml.split('<body data-theme="light">', 2)[1].split('\n<script ', 1)[0];
// Android 阶段 A 仅在文件末尾追加窄屏媒体查询；原桌面 CSS 必须逐字符保留。
const narrowCssMarker = '\n\n/* ---- 窄屏 / Android 竖屏：顶部操作完整可见、可触摸，不靠横向裁切 ---- */\n';
const cssParts = appCss.split(narrowCssMarker);
const desktopCss = cssParts[0];
const narrowCss = cssParts.slice(1).join(narrowCssMarker);
const narrowCssValid = cssParts.length === 2 && narrowCss.startsWith('@media(max-width:760px){') && narrowCss.trim().endsWith('}');
check('原桌面 CSS 逐字符保留；仅在末尾追加 @media(max-width:760px) 窄屏覆盖', desktopCss === originalCss && narrowCssValid, {
  originalDesktopChars: originalCss.length,
  retainedDesktopChars: desktopCss.length,
  narrowOverrideChars: narrowCss.length,
});
check('静态表单 DOM 与原 HTML 逐字符相同（仅拆出脚本并增加 CSP）', appBody === originalBody, { chars: appBody.length });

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
