import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  APP_VERSION,
  FAVORITES_KEY,
  FAVORITES_SEEN_KEY,
  SPEEDS,
  WordLoop,
  bookLabel,
  buildUnitModels,
  cardHtml,
  computeScaleVariables,
  computeView,
  createDefaultState,
  currentSlice,
  documentTitle,
  escapeHtml,
  favoriteKey,
  filterWords,
  findWordIndex,
  hasUnreadFavorites,
  highlight,
  isFavorite,
  loadPrefs,
  matchScore,
  nextScale,
  pageInfo,
  parseFavorites,
  parseSeenFavoriteKeys,
  playModeLabel,
  playModeTitle,
  playModeToast,
  resolvePlayTarget,
  resultCount,
  selectLoopWords,
  serializeFavorites,
  serializePrefs,
  serializeSeenFavoriteKeys,
  soloHtml,
  speedFor,
  stopAtFor,
  stopThresholdFor,
  toggleFavorite,
  totalPages,
  unitRangeLabel,
  validatePackAndVocab,
  wantFor,
  wordIndexAtTime,
} from '@early-reading/core';
import type {
  BootstrapPayload,
  PackManifest,
  PrefsPayload,
  ReadingState,
  VocabData,
  VocabWord,
} from '@early-reading/core';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const vocab = JSON.parse(
  readFileSync(path.join(ROOT, 'resources', 'packs', 'grade9-vol1', 'vocab.json'), 'utf8'),
) as VocabData;
const pack = JSON.parse(
  readFileSync(path.join(ROOT, 'resources', 'packs', 'grade9-vol1', 'pack.json'), 'utf8'),
) as PackManifest;
const words = vocab.words;

function state(overrides: Partial<ReadingState> = {}): ReadingState {
  return { ...createDefaultState(), ...overrides };
}

function firstWord(name: string): VocabWord {
  const found = words.find((w) => w.word === name);
  assert.ok(found, 'fixture missing word: ' + name);
  return found;
}

test('P-01/P-11 数据与默认状态：263 词、6 单元、默认值原样', () => {
  assert.equal(words.length, 263);
  assert.deepEqual([31, 45, 40, 58, 33, 56], [1, 2, 3, 4, 5, 6].map((u) => words.filter((w) => w.unit === u).length));
  assert.deepEqual(createDefaultState(), {
    unit: 'all',
    query: '',
    mode: 'page',
    page: 1,
    perPage: 1,
    auto: false,
    speedIdx: 2,
    scale: 1,
    theme: 'light',
    follow: false,
    wordGap: 0,
  });
  assert.equal(firstWord('leisure').start, 12.6);
  assert.equal(firstWord('leisure').natural, 2);
  assert.equal(firstWord('leisure').end2, 15.4);
});

test('P-03 单元栏：由数据统计生成、标题/计数/选中态正确', () => {
  const models = buildUnitModels(vocab, 'all');
  assert.equal(models.length, 7);
  assert.deepEqual(models.map((m) => m.key), ['all', 1, 2, 3, 4, 5, 6]);
  assert.equal(models[0].heading, '全部单元');
  assert.equal(models[0].detail, '263 词 · 顺序跟读');
  assert.equal(models[0].active, true);
  assert.equal(models[2].heading, 'Unit 2');
  assert.equal(models[2].detail, 'Brilliant Thoughts · 45 词');
  assert.equal(models[2].active, false);
  assert.equal(buildUnitModels(vocab, 6).at(-1)?.active, true);
});

test('D-05 filtered：按原字段顺序与规则匹配，unit 与 query 组合', () => {
  assert.equal(filterWords(words, 'all', '').length, 263);
  assert.equal(filterWords(words, 2, '').length, 45);
  assert.equal(filterWords(words, 2, 'leisure').length, 0);
  assert.equal(filterWords(words, 'all', '  LEISURE  ').length, 1);
  assert.deepEqual(filterWords(words, 'all', 'gray').map((w) => w.word), ['grey']);
  assert.ok(filterWords(words, 'all', '美式拼写').some((w) => w.word === 'grey'));
  assert.ok(filterWords(words, 'all', 'Exploring the Topic').length > 0);
  assert.ok(filterWords(words, 'all', 'leʒ').some((w) => w.word === 'leisure'));
  assert.equal(filterWords(words, 1, '安慰').length, 1);
  assert.equal(filterWords(words, 1, '灰色').length, 0);
  assert.ok(filterWords(words, 'all', String(firstWord('wake').page)).some((w) => w.word === 'wake'));
  assert.equal(filterWords(words, 'all', '__no_such_query__').length, 0);
});

test('N-02/N-03/P-07/P-08/P-09 computeView：分页、滚动、solo、边界与文案', () => {
  const pageAll = state();
  let view = computeView(pageAll, words);
  assert.equal(view.total, 263);
  assert.equal(view.slice.length, 1);
  assert.equal(view.solo, true);
  assert.equal(pageInfo(pageAll, view), '第 1 / 263 词');

  for (const perPage of [4, 6, 8, 10]) {
    const s = state({ perPage, page: 1 });
    view = computeView(s, words);
    assert.equal(view.total, Math.ceil(263 / perPage));
    assert.equal(view.slice.length, Math.min(perPage, 263));
    assert.equal(view.solo, false);
    assert.equal(pageInfo(s, view), `第 1 / ${view.total} 页`);
  }
  const nearEnd = state({ perPage: 10, page: 27 });
  view = computeView(nearEnd, words);
  assert.equal(view.slice.length, 3);
  assert.equal(nearEnd.page, 27);

  const clamped = state({ perPage: 6, page: 999 });
  view = computeView(clamped, words);
  assert.equal(clamped.page, 44);
  assert.equal(view.slice.length, 5);
  assert.equal(clamped.page, 44);

  const scroll = state({ mode: 'scroll', perPage: 6, page: 17 });
  view = computeView(scroll, words);
  assert.equal(view.total, 1);
  assert.equal(view.slice.length, 263);
  assert.equal(view.solo, false);
  // 原版 render L576–577 对滚动模式也令 total=1 并夹 page；◀▶ 分支本身不改 page。
  assert.equal(scroll.page, 1);
  assert.equal(pageInfo(scroll, view), '连续滚动 · 263 词');

  const empty = state();
  view = computeView(empty, []);
  assert.deepEqual(view.slice, []);
  assert.equal(view.total, 1);
  assert.equal(view.solo, false);
  assert.equal(pageInfo(empty, view), '第 1 / 1 页');
  assert.equal(resultCount(263, 0), '共 263 词 · 当前 0 词');
  assert.equal(resultCount(263, 263), '共 263 词 · 当前 263 词');
  assert.equal(totalPages(0, 10), 1);
  assert.equal(currentSlice(state({ mode: 'scroll', page: 7 }), words).length, 263);
  assert.equal(currentSlice(state({ perPage: 4, page: 2 }), words)[0].word, words[4].word);
});

test('P-10/D-05 标题与安全转义/高亮', () => {
  assert.equal(documentTitle(state(), ''), 'Unit 1–6 · 早读跟读词汇');
  assert.equal(documentTitle(state({ unit: 2 }), ''), 'Unit 2 · 早读跟读词汇');
  assert.equal(documentTitle(state({ unit: 2 }), 'gray'), 'Unit 2 · 早读跟读词汇 · 搜索「gray」');
  assert.equal(escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(escapeHtml(null), '');
  assert.equal(highlight('A+B & a+b', 'a+b'), '<mark>A+B</mark> &amp; <mark>a+b</mark>');
  assert.equal(highlight('x[y].z <i>', '[y].z'), 'x<mark>[y].z</mark> &lt;i&gt;');
  assert.equal(highlight('a <b> c', ''), 'a &lt;b&gt; c');
  assert.equal(highlight('<script>', '('), '&lt;script&gt;');
});

test('P-05/P-06/P-07 cardHtml/soloHtml：字段、序号、音标、星标、备注、缩小与按钮', () => {
  const wake = firstWord('wake');
  const card = cardHtml(wake, 0, '');
  assert.match(card, /^<article class="card">/);
  assert.ok(card.includes('<span class="idx">01</span>'));
  assert.ok(card.includes('<span class="star">∗ 小学已学</span>'));
  assert.ok(card.includes('data-word="wake"'));
  assert.ok(card.includes('<span class="word" data-word="wake">wake</span>'));
  assert.ok(card.includes('课本 P35'));
  assert.ok(!card.includes('class="note"'));
  assert.equal(cardHtml(wake, 9, '').includes('<span class="idx">10</span>'), true);

  const comfort = firstWord('comfort');
  const multi = cardHtml(comfort, 3, '');
  assert.ok(multi.includes('<span class="ipa-main">/ˈkʌmfət/</span>'));
  assert.ok(multi.includes('<span class="ipa-alt">又读 /ˈkʌmfərt/</span>'));
  assert.equal((multi.match(/class="def"/g) || []).length, 2);
  assert.ok(multi.includes('<span class="pos">v.</span>'));

  const grey = firstWord('grey');
  assert.ok(cardHtml(grey, 0, '').includes('<div class="note">备注：美式拼写：gray</div>'));
  assert.equal((soloHtml(comfort, 1, 263, '', false).match(/class="solo-def"/g) || []).length, 2);

  const solo = soloHtml(firstWord('leisure'), 0, 263, '', false);
  assert.ok(solo.includes('<article class="solo-card">'));
  assert.ok(solo.includes('第 <b>1</b> / 263 词'));
  assert.ok(solo.includes('▶ 再读一遍'));
  assert.ok(solo.includes('▶ 开始跟读'));
  assert.ok(solo.includes('id="soloPrev"'));
  assert.ok(solo.includes('id="soloNext"'));
  assert.ok(solo.includes('--word-shrink:1.00'));
  const following = soloHtml({ ...wake, word: 'averyveryverylongword' }, 261, 263, '', true);
  assert.ok(following.includes('class="solo-card following"'));
  assert.ok(following.includes('第 <b>262</b> / 263 词'));
  assert.ok(following.includes('■ 停止跟读'));
  assert.ok(following.includes('∗ 小学已学二级词'));
  assert.ok(!following.includes('--word-shrink:1.00'));
  const injected = { ...comfort, word: '<img src=x onerror="1">&\'', note: '<b>坏</b>' };
  const escaped = cardHtml(injected, 0, '');
  assert.ok(escaped.includes('data-word="&lt;img src=x onerror=&quot;1&quot;&gt;&amp;&#39;"'));
  assert.ok(escaped.includes('备注：&lt;b&gt;坏&lt;/b&gt;'));
  assert.ok(!escaped.includes('<img'));
  assert.ok(cardHtml(comfort, 0, 'comfort').includes('<mark>comfort</mark>'));
});

test('A-07 wordIndexAtTime：-0.08/+0.15 窗口、当前音频单元和最后一个命中', () => {
  const leisure = firstWord('leisure');
  const unit1 = words.filter((w) => w.unit === 1);
  assert.equal(wordIndexAtTime(unit1, 1, leisure.start - 0.08), 0);
  assert.equal(wordIndexAtTime(unit1, 1, leisure.start - 0.081), null);
  assert.equal(wordIndexAtTime(unit1, 1, leisure.end + 0.149), 0);
  assert.equal(wordIndexAtTime(unit1, 1, leisure.end + 0.15), null);
  assert.equal(wordIndexAtTime(unit1, 2, leisure.start), null);
  assert.equal(wordIndexAtTime(unit1, 0, leisure.start), 0);
  assert.equal(wordIndexAtTime(words, 1, leisure.start), 0);
});

test('L-03/L-04 wantFor/stopAtFor：全部 263 词、18 疑点及 9 条回退', () => {
  assert.equal(words.filter((w) => wantFor(w) === 1).length, 78);
  assert.equal(words.filter((w) => wantFor(w) === 2).length, 185);
  for (const w of words) {
    assert.equal(wantFor(w), w.natural === 2 ? 1 : 2);
    const expected = typeof w.end2 === 'number' && w.end2 > w.end ? w.end2 : w.end;
    assert.equal(stopAtFor(w), expected);
    assert.equal(stopThresholdFor(w), expected + 0.1);
  }
  assert.equal(wantFor(firstWord('leisure')), 1);
  assert.equal(wantFor(firstWord('treatment')), 2);
  assert.equal(wantFor(firstWord('AI')), 2, 'AI natural=1 不特判');
  assert.equal(wantFor({ natural: 0 }), 2);
  const fallback = words.filter((w) => w.end2 <= w.end);
  assert.deepEqual(
    fallback.map((w) => w.word),
    ['needle', 'giraffe', 'pardon', 'lung', 'wave', 'sixth', 'path', 'electric', 'jump'],
  );
  assert.ok(fallback.every((w) => stopAtFor(w) === w.end));
  assert.equal(stopAtFor(firstWord('leisure')), 15.4);
});

test('A-02/L-01/L-12 选词、队列范围与大小写规则', () => {
  assert.equal(findWordIndex(words.filter((w) => w.unit === 2), 'CERTAINLY'), 7);
  assert.equal(findWordIndex(words, 'not-there'), 0);
  assert.equal(findWordIndex(words, ''), 0);
  assert.equal(resolvePlayTarget(words, 'LEISURE')?.unit, 1);
  assert.equal(resolvePlayTarget(words, 'certainly')?.unit, 2);
  assert.equal(resolvePlayTarget(words, 'missing'), null);
  assert.equal(resolvePlayTarget(words, null), null);
  assert.equal(selectLoopWords(filterWords(words, 1, ''), 1).length, 31);
  assert.equal(selectLoopWords(filterWords(words, 2, ''), 2).length, 45);
  assert.equal(selectLoopWords(words, 2).length, 45);
  assert.equal(selectLoopWords(filterWords(words, 2, 'certainly'), 2)[0].word, 'certainly');
  const malformed = { ...firstWord('certainly'), start: undefined } as unknown as VocabWord;
  assert.equal(selectLoopWords([malformed], 2).length, 0);
});

test('A-04/A-08/D-03 模式文案与五档休眠速度常量', () => {
  assert.equal(playModeLabel(1), '整段念');
  assert.equal(playModeLabel(2), '逐词×2');
  assert.match(playModeTitle(1), /^当前：整段按原音频念/);
  assert.match(playModeTitle(2), /^当前：原音频读一遍的词补读一遍，已读两遍的不重复/);
  assert.equal(playModeToast(1), '整段按原音频念');
  assert.equal(playModeToast(2), '原音频只读一遍的词补读一遍，已读两遍的不重复');
  assert.deepEqual(SPEEDS.map((s) => ({ ...s })), [
    { sec: 20, px: 24 },
    { sec: 14, px: 42 },
    { sec: 9, px: 66 },
    { sec: 6, px: 100 },
    { sec: 3.5, px: 155 },
  ]);
  for (let i = 0; i < 5; i++) assert.equal(speedFor(i), SPEEDS[i]);
});

test('S-04/S-03 字号公式：初始/边界/矮窗 hf=.7，9 个变量', () => {
  assert.deepEqual(computeScaleVariables(1280, 900, 1), {
    '--fs-word': '60px',
    '--fs-ipa': '30px',
    '--fs-def': '35px',
    '--fs-meta': '12px',
    '--fs-note': '13px',
    '--fs-btn': '12px',
    '--fs-solo': '133px',
    '--fs-solo-ipa': '39px',
    '--fs-solo-def': '38px',
  });
  const giant = computeScaleVariables(1280, 900, 1.6);
  assert.equal(giant['--fs-word'], '96px');
  assert.equal(giant['--fs-ipa'], '48px');
  assert.equal(giant['--fs-def'], '55px');
  assert.equal(giant['--fs-solo'], '213px');
  assert.equal(Object.keys(giant).length, 9);
  for (const value of Object.values(giant)) assert.match(value, /^\d+px$/);
  const tiny = computeScaleVariables(500, 450, 0.7);
  assert.equal(tiny['--fs-word'], '19px');
  assert.equal(tiny['--fs-ipa'], '11px');
  assert.equal(tiny['--fs-meta'], '6px');
  assert.equal(nextScale(1, 1), 1.1);
  assert.equal(nextScale(1, -1), 0.9);
  assert.equal(nextScale(0.7, -1), 0.7);
  assert.equal(nextScale(1.6, 1), 1.6);
  assert.equal(nextScale(1.05, 1), 1.2);
  assert.equal(nextScale(0.75, -1), 0.7);
});

test('S-06/S-07 偏好：字段顺序、往返、损坏 JSON 与非法 gap 回落', () => {
  const s = state({
    theme: 'dark',
    scale: 1.2,
    perPage: 6,
    mode: 'scroll',
    speedIdx: 4,
    wordGap: 3,
    unit: 2,
    page: 9,
    follow: true,
  });
  const raw = serializePrefs(s, 2);
  assert.equal(raw, JSON.stringify({ theme: 'dark', scale: 1.2, perPage: 6, mode: 'scroll', speedIdx: 4, playmode: 2, wordGap: 3 }));
  const loaded = loadPrefs(raw);
  assert.equal(loaded.playMode, 2);
  assert.deepEqual(loaded.state, state({ theme: 'dark', scale: 1.2, perPage: 6, mode: 'scroll', speedIdx: 4, wordGap: 3 }));
  assert.equal(loaded.state.unit, 'all');
  assert.equal(loaded.state.page, 1);
  assert.equal(loaded.state.follow, false);
  assert.equal(loaded.state.auto, false);
  for (const bad of [null, undefined, '', '{', 'null', '[]', '{"wordGap":1,"playmode":1}']) {
    const d = loadPrefs(bad);
    assert.deepEqual(d.state, createDefaultState());
    assert.equal(d.playMode, 1);
  }
  const loose = loadPrefs('{"theme":"x","scale":0,"perPage":7,"mode":"m","speedIdx":0,"playmode":1,"wordGap":2}');
  assert.equal(loose.state.theme, 'x');
  assert.equal(loose.state.scale, 0);
  assert.equal(loose.state.perPage, 7);
  assert.equal(loose.state.speedIdx, 0);
  assert.equal(loose.state.wordGap, 2);
  assert.equal(loose.playMode, 1);
  assert.equal((JSON.parse(raw) as PrefsPayload).wordGap, 3);
});

test('T-03/T-06 数据包校验：当前 pack 通过、只认规范化音频路径且与词数一致', () => {
  const payload: BootstrapPayload = {
    vocab,
    pack,
    audioUrls: Object.fromEntries(pack.units.map((u) => [String(u.id), `early-reading://pack/${pack.id}/${u.audio}`])),
    e2e: false,
  };
  assert.deepEqual(validatePackAndVocab(payload), []);
  assert.ok(pack.units.every((u) => /^audio\/unit[1-6]\.mp3$/.test(u.audio)));
  assert.deepEqual(pack.units.map((u) => u.id), [1, 2, 3, 4, 5, 6]);
  const broken: BootstrapPayload = { ...payload, audioUrls: { ...payload.audioUrls, '2': '' } };
  assert.ok(validatePackAndVocab(broken).includes('missing audio URL for unit 2'));
  const badPath: PackManifest = { ...pack, units: pack.units.map((u) => (u.id === 2 ? { ...u, audio: 'audio/Unit_3.mp3' } : u)) };
  assert.ok(validatePackAndVocab({ ...payload, pack: badPath }).some((e) => e.includes('non-normalized audio path for unit 2')));
});

test('多册：册标签、单元范围标签与 book/sidebarCollapsed 偏好往返', () => {
  assert.equal(bookLabel(pack), '九年级上册');
  assert.equal(bookLabel({ grade: 7, volume: '下册' }), '七年级下册');
  assert.equal(bookLabel({ grade: 8, volume: '' }), '八年级');
  assert.equal(unitRangeLabel(pack.units), '1–6');
  assert.equal(unitRangeLabel([{ id: 7 }, { id: 8 }, { id: 9 }, { id: 10 }, { id: 11 }, { id: 12 }]), '7–12');
  assert.equal(unitRangeLabel([{ id: 3 }]), '3');
  assert.equal(unitRangeLabel([{ id: 2 }, { id: 4 }]), '2、4');
  assert.equal(unitRangeLabel([]), '');

  const s = state({ theme: 'dark', wordGap: 2 });
  const raw = serializePrefs(s, 2, { book: 'grade7-vol2', sidebarCollapsed: true });
  assert.equal(
    raw,
    JSON.stringify({ theme: 'dark', scale: 1, perPage: 1, mode: 'page', speedIdx: 2, playmode: 2, wordGap: 2, book: 'grade7-vol2', sidebarCollapsed: true }),
  );
  const loaded = loadPrefs(raw);
  assert.equal(loaded.book, 'grade7-vol2');
  assert.equal(loaded.sidebarCollapsed, true);
  assert.equal(loaded.playMode, 2);
  assert.equal(loadPrefs('{"book":"","sidebarCollapsed":"yes"}').book, undefined);
  assert.equal(loadPrefs('{"book":"","sidebarCollapsed":"yes"}').sidebarCollapsed, false);
  assert.equal(serializePrefs(s, 1, { sidebarCollapsed: false }), JSON.stringify({ theme: 'dark', scale: 1, perPage: 1, mode: 'page', speedIdx: 2, playmode: 1, wordGap: 2, sidebarCollapsed: false }));
});

test('多册：七上 / 七下 / 八上 / 八下 pack 均通过校验且单元 1–6 或 7–12', () => {
  for (const id of ['grade7-vol1', 'grade7-vol2', 'grade8-vol1', 'grade8-vol2']) {
    const p = JSON.parse(readFileSync(path.join(ROOT, 'resources', 'packs', id, 'pack.json'), 'utf8')) as PackManifest;
    const v = JSON.parse(readFileSync(path.join(ROOT, 'resources', 'packs', id, 'vocab.json'), 'utf8')) as VocabData;
    const payload: BootstrapPayload = {
      vocab: v,
      pack: p,
      audioUrls: Object.fromEntries(p.units.map((u) => [String(u.id), `early-reading://pack/${p.id}/${u.audio}`])),
      e2e: false,
    };
    assert.deepEqual(validatePackAndVocab(payload), [], id);
    assert.equal(p.id, id);
    assert.equal(v.words.length, p.units.reduce((sum, u) => sum + u.wordCount, 0), id);
    assert.ok(p.units.every((u) => /^audio\/unit\d{1,2}\.mp3$/.test(u.audio)), id);
    assert.ok(v.words.every((w) => typeof w.start === 'number' && typeof w.end === 'number' && w.end2 > w.end && (w.natural === 1 || w.natural === 2)), id);
  }
});

function loopWords(...names: string[]): VocabWord[] {
  return names.map(firstWord);
}

test('L-04/L-05/L-06 WordLoop：natural=1 回补一次、waitFor 守卫、严格阈值', () => {
  const w = firstWord('treatment');
  assert.equal(w.natural, 1);
  const stopAt = stopAtFor(w);
  const loop = new WordLoop();
  assert.equal(loop.start([w]), 0);
  assert.deepEqual(loop.tick(w.start, 1, 0), {});
  assert.deepEqual(loop.tick(stopAt + 0.099, 1, 0), {});
  assert.deepEqual(loop.tick(stopAt + 0.1, 1, 0), { seekTo: w.start });
  assert.equal(loop.played, 2);
  assert.equal(loop.waitFor, w.start);
  assert.equal(loop.index, 0);
  // seek 还没落地：旧时钟/目标±0.2 之外都不推进，即便超过 stopAt。
  assert.deepEqual(loop.tick(stopAt + 0.2, 1, 0), {});
  assert.deepEqual(loop.tick(w.start + 0.21, 1, 0), {});
  assert.equal(loop.played, 2);
  // 实际时间进入目标 ±0.2 的严格范围：清守卫，但尚未到 stopAt 就继续等。
  assert.deepEqual(loop.tick(w.start - 0.199, 1, 0), {});
  assert.equal(loop.waitFor, null);
  assert.deepEqual(loop.tick(w.start, 1, 0), {});
  // 第二遍到阈值：前进到下一个词，gap0 直接 seek。
  const next = firstWord('nowadays');
  const loop2 = new WordLoop();
  loop2.start([w, next]);
  loop2.tick(stopAt + 0.1, 1, 0);
  loop2.tick(w.start, 1, 0);
  assert.ok(stopAt > w.start);
  assert.deepEqual(loop2.tick(stopAt + 0.1, 1, 0), { seekTo: next.start });
  assert.equal(loop2.index, 1);
  assert.equal(loop2.played, 1);
  assert.equal(loop2.waitFor, next.start);
  assert.equal(loop2.active, true);
});

test('L-03/L-10 WordLoop：natural=2 与 9 条回退词不重播，末词到阈值即结束', () => {
  const leisure = firstWord('leisure');
  const loop = new WordLoop();
  loop.start([leisure]);
  const threshold = stopAtFor(leisure) + 0.1;
  assert.deepEqual(loop.tick(threshold - 0.0001, 1, 0), {});
  assert.deepEqual(loop.tick(threshold, 1, 0), { finished: true });
  assert.equal(loop.active, false);
  assert.equal(loop.waitFor, null);
  assert.equal(loop.played, 1);

  for (const name of ['needle', 'giraffe', 'pardon', 'lung', 'wave', 'sixth', 'path', 'electric', 'jump']) {
    const w = firstWord(name);
    const m = new WordLoop();
    m.start([w]);
    // natural=2 的词读一遍补一遍；natural=1 的词到阈值直接结束。
    // end2<=end 的回退词若用 end2 会提前触发；这里必须等 end+0.1。
    if (w.end2 < w.end) assert.deepEqual(m.tick(w.end2 + 0.1, 1, 0), {});
    if (wantFor(w) === 2) {
      assert.deepEqual(m.tick(w.end + 0.1, 1, 0), { seekTo: w.start });
      m.tick(w.start, 1, 0);
      assert.deepEqual(m.tick(w.end + 0.1, 1, 0), { finished: true });
    } else {
      assert.deepEqual(m.tick(w.end + 0.1, 1, 0), { finished: true });
    }
  }
});

test('L-07/L-08/L-09 WordLoop：gap0/2/3/4 的换词副作用与停止清理', () => {
  const [a, b, c] = loopWords('treatment', 'nowadays', 'leisure');
  for (const gap of [2, 3, 4]) {
    const loop = new WordLoop();
    loop.start([a, b, c]);
    // 第一遍 a → 回补也绝不等待 gap。
    assert.deepEqual(loop.tick(stopAtFor(a) + 0.1, 1, gap), { seekTo: a.start });
    loop.tick(a.start, 1, gap);
    assert.deepEqual(loop.tick(stopAtFor(a) + 0.1, 1, gap), { pauseForGapMs: gap * 1000, gapNextStart: b.start });
    assert.equal(loop.index, 1);
    assert.equal(loop.played, 1);
    assert.equal(loop.waitFor, null);
    assert.equal(loop.active, true);
    assert.equal(loop.resumeAfterGap(b.start), true);
    assert.equal(loop.waitFor, b.start);
  }
  const noGap = new WordLoop();
  noGap.start([a, b]);
  noGap.tick(stopAtFor(a) + 0.1, 1, 0);
  assert.deepEqual(noGap.tick(stopAtFor(a) + 0.1, 1, 0), {}, 'waitFor 守卫挡住未落地 seek');
  noGap.tick(a.start, 1, 0);
  const nxt = noGap.tick(stopAtFor(a) + 0.1, 1, 0);
  assert.deepEqual(nxt, { seekTo: b.start });
  assert.equal(noGap.waitFor, b.start);
  assert.equal(noGap.played, 1);
  noGap.stop();
  assert.equal(noGap.active, false);
  assert.equal(noGap.waitFor, null);
  assert.equal(noGap.resumeAfterGap(1), false);
  assert.deepEqual(noGap.tick(999, 99, 4), {});
});

test('L-02/L-06 WordLoop：page 按当前 loopIndex+1 同步且暂停后状态保留', () => {
  const [a, b] = loopWords('treatment', 'nowadays');
  const loop = new WordLoop();
  loop.start([a, b], 'NOWADAYS');
  assert.equal(loop.index, 1);
  assert.deepEqual(loop.tick(b.start, 7, 0), { page: 2 });
  assert.deepEqual(loop.tick(b.start, 2, 0), {});
  // b=nowadays 的原音频只读一遍：先补读，再等第二轮阈值结束。
  assert.deepEqual(loop.tick(stopAtFor(b) + 0.1, 2, 0), { seekTo: b.start });
  assert.equal(loop.active, true);
  assert.equal(loop.waitFor, b.start);
  loop.tick(b.start, 2, 0);
  assert.deepEqual(loop.tick(stopAtFor(b) + 0.1, 2, 0), { finished: true });
  assert.equal(loop.active, false);

  const mismatch = new WordLoop();
  mismatch.start([a, b]);
  assert.deepEqual(mismatch.tick(a.start, 5, 0), { page: 1 });
  // 即使 t 超出阈值，本轮仍先把 page 对齐。
  assert.deepEqual(mismatch.tick(stopAtFor(a) + 0.1, 5, 0), { page: 1, seekTo: a.start });
});

test('V-01 版本号与生词表工具：宽松解析、切换、键与搜索排序', () => {
  assert.equal(APP_VERSION, '1.0.0');
  assert.equal(FAVORITES_KEY, 'earlyReadingFavorites');
  const ref = { book: 'grade9-vol1', unit: 1, word: 'Leisure' };
  assert.equal(favoriteKey(ref), 'grade9-vol1|1|leisure');
  assert.deepEqual(parseFavorites(null), []);
  assert.deepEqual(parseFavorites('{bad'), []);
  assert.deepEqual(parseFavorites('{"a":1}'), []);
  assert.deepEqual(
    parseFavorites('[{"book":"grade7-vol1","unit":1,"word":"let"},{"book":"grade7-vol1","unit":1,"word":"LET"},{"book":"","unit":2,"word":"x"},null,5]'),
    [{ book: 'grade7-vol1', unit: 1, word: 'let' }],
  );
  let list = parseFavorites(serializeFavorites([ref]));
  assert.equal(isFavorite(list, { ...ref, word: 'leisure' }), true);
  const added = toggleFavorite(list, { book: 'grade7-vol1', unit: 1, word: 'let' });
  assert.equal(added.added, true);
  list = added.list;
  assert.equal(list.length, 2);
  const removed = toggleFavorite(list, { ...ref, word: 'LEISURE' });
  assert.equal(removed.added, false);
  assert.deepEqual(removed.list, [{ book: 'grade7-vol1', unit: 1, word: 'let' }]);

  const words = [firstWord('treatment'), firstWord('leisure')];
  assert.equal(matchScore(words[0], 'treat'), 1);
  assert.equal(matchScore(words[0], 'leisure'), null);
  assert.equal(matchScore(words[0], 'eat'), 2);
  assert.equal(matchScore(words[0], '治疗'), 3);
  assert.equal(matchScore(words[0], '   '), null);
});

test('V-02 cardHtml / soloHtml 星标按钮：可选、转义、开合状态', () => {
  const e = firstWord('leisure');
  const plainCard = cardHtml(e, 0, '');
  assert.ok(!plainCard.includes('fav-btn'));
  const offCard = cardHtml(e, 0, '', { key: 'grade9-vol1|1|leisure', on: false });
  assert.match(offCard, /<div class="card-foot"><button class="fav-btn" type="button" data-fav="grade9-vol1\|1\|leisure" aria-pressed="false"/);
  assert.ok(offCard.includes('☆'));
  assert.ok(offCard.includes('>收藏<'));
  const onCard = cardHtml(e, 0, '', { key: 'grade9-vol1|1|leisure', on: true });
  assert.ok(onCard.includes('class="fav-btn on"'));
  assert.ok(onCard.includes('aria-pressed="true"'));
  assert.ok(onCard.includes('★'));
  assert.ok(onCard.includes('>已收藏<'));

  const solo = soloHtml(e, 0, 263, '', false, { key: 'k|x"<&', on: false });
  assert.ok(solo.includes('class="fav-btn solo-fav-btn"'));
  assert.ok(solo.includes('data-fav="k|x&quot;&lt;&amp;"'));
});

test('V-03 生词表红点：已查看键解析与未读判断', () => {
  assert.equal(FAVORITES_SEEN_KEY, 'earlyReadingFavoritesSeen');
  assert.deepEqual(parseSeenFavoriteKeys(null), []);
  assert.deepEqual(parseSeenFavoriteKeys('{bad'), []);
  assert.deepEqual(parseSeenFavoriteKeys('{"a":1}'), []);
  assert.deepEqual(parseSeenFavoriteKeys('["k1",2,"","k1","k2"]'), ['k1', 'k2']);
  assert.equal(serializeSeenFavoriteKeys(['k2', 'k1', 'k2']), '["k2","k1"]');
  const a = { book: 'grade9-vol1', unit: 1, word: 'leisure' };
  const b = { book: 'grade7-vol1', unit: 1, word: 'let' };
  assert.equal(hasUnreadFavorites([], []), false);
  assert.equal(hasUnreadFavorites([a], []), true);
  assert.equal(hasUnreadFavorites([a], ['grade9-vol1|1|leisure']), false);
  assert.equal(hasUnreadFavorites([a, b], ['grade9-vol1|1|leisure']), true);
});
