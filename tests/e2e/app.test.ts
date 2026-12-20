import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { VocabData, VocabWord } from '@early-reading/core';
import {
  closeAdvanced,
  closeHarness,
  isFullScreen,
  launchHarness,
  openAdvanced,
  repoRoot,
  resetApp,
  seekAudio,
  snapshot,
  waitForSnapshot,
} from './harness';
import type { Harness } from './harness';

const vocab = JSON.parse(
  readFileSync(path.join(repoRoot, 'resources', 'packs', 'grade9-vol1', 'vocab.json'), 'utf8'),
) as VocabData;
const words = vocab.words;
const g7Vocab = JSON.parse(
  readFileSync(path.join(repoRoot, 'resources', 'packs', 'grade7-vol1', 'vocab.json'), 'utf8'),
) as VocabData;

function word(name: string, unit?: number): VocabWord {
  const found = words.find((entry) => entry.word === name && (unit === undefined || entry.unit === unit));
  if (!found) throw new Error(`测试词不存在：${unit ?? '*'} / ${name}`);
  return found;
}

async function waitForFullScreen(harness: Harness, expected: boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = false;
  while (Date.now() < deadline) {
    last = await isFullScreen(harness);
    if (last === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(`等待全屏状态 ${expected} 超时，最后状态=${last}`);
}

let harness: Harness;

before(async () => {
  harness = await launchHarness();
});

after(async () => {
  if (!harness) return;
  try {
    assert.deepEqual(harness.pageErrors, [], '渲染进程不应出现未捕获异常');
  } finally {
    await closeHarness(harness);
  }
});

test('E2E-01 首屏、安装内资源、离线隔离与整段播放按钮', async () => {
  await resetApp(harness);
  const p = harness.page;

  assert.equal(await p.title(), '九年级上册 · Unit 1–6 · 早读跟读词汇');
  let s = await snapshot(p);
  assert.deepEqual(s.state, {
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
  assert.equal(s.book, 'grade9-vol1');
  assert.equal(s.sidebarCollapsed, false);
  assert.deepEqual(s.openBooks, ['grade9-vol1']);
  assert.equal(s.playMode, 1);
  assert.equal(s.playing, false);
  assert.equal(s.audio.currentTime, 0);
  assert.equal(s.audio.isPaused, true);
  assert.equal(s.audio.sourceKey, null);
  assert.equal(s.audio.playbackRate, 1);

  assert.equal(await p.locator('#brandTitle').innerText(), '早读跟读 · 九年级上册英语词汇');
  assert.equal(
    await p.locator('#brandSub').innerText(),
    '新仁爱英语 九年级上册（2026秋） · Unit 1–6 · 共 263 词',
  );
  assert.equal(await p.locator('#sidebar .sidebar-title').innerText(), '功能导航');
  assert.equal(await p.locator('#sidebar').evaluate((el) => el.classList.contains('collapsed')), false);
  assert.equal(await p.locator('#sidebarToggle').getAttribute('aria-expanded'), 'true');

  assert.equal(await p.locator('#settingsModal').evaluate((el) => (el as HTMLElement).hidden), true);
  assert.equal(await p.locator('#advBtn').count(), 0, '旧“设置”按钮已移除');
  assert.equal(await p.locator('#prevBtn').isDisabled(), true);
  assert.equal(await p.locator('#nextBtn').isDisabled(), false);
  assert.equal(await p.locator('#cards .solo-card').count(), 1);
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'leisure');
  assert.equal(await p.locator('#pageInfo').innerText(), '第 1 / 263 词');
  assert.equal(await p.locator('#resultCount').innerText(), '共 263 词 · 当前 263 词');
  assert.equal(await p.locator('#progressBar').evaluate((el) => (el as HTMLElement).style.width), '0%');
  assert.equal(await p.locator('#autoBtn').innerText(), '▶ 播放');
  assert.equal(await p.locator('#followBtn').innerText(), '▶ 跟读');

  const groups = await p.locator('#bookList .book-group').evaluateAll((els) =>
    els.map((el) => ({
      id: el.getAttribute('data-book'),
      active: el.classList.contains('active'),
      open: el.classList.contains('open'),
      caret: el.querySelector('.book-caret')?.textContent ?? '',
      name: el.querySelector('.book-name')?.textContent ?? '',
      count: el.querySelector('.book-count')?.textContent ?? '',
      units: Array.from(el.querySelectorAll('.unit-btn')).map((b) => b.getAttribute('data-unit')),
    })),
  );
  assert.deepEqual(
    groups.map((g) => g.id),
    ['grade7-vol1', 'grade7-vol2', 'grade8-vol1', 'grade8-vol2', 'grade9-vol1'],
  );
  assert.deepEqual(
    groups.map((g) => [g.name, g.count]),
    [
      ['七年级上册', '603 词'],
      ['七年级下册', '423 词'],
      ['八年级上册', '525 词'],
      ['八年级下册', '399 词'],
      ['九年级上册', '263 词'],
    ],
  );
  assert.deepEqual(
    groups.map((g) => g.active),
    [false, false, false, false, true],
  );
  assert.deepEqual(
    groups.map((g) => g.open),
    [false, false, false, false, true],
  );
  assert.deepEqual(
    groups.map((g) => g.caret),
    ['▸', '▸', '▸', '▸', '▾'],
  );
  assert.deepEqual(groups[4].units, ['all', '1', '2', '3', '4', '5', '6']);
  assert.ok(groups.slice(0, 4).every((g) => g.units.length === 0), '未展开的册不渲染单元按钮');

  const unitButtons = await p.locator('#bookList .book-group[data-book="grade9-vol1"] .unit-btn').evaluateAll((els) =>
    els.map((el) => ({
      key: el.getAttribute('data-unit'),
      active: el.classList.contains('active'),
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
    })),
  );
  assert.deepEqual(unitButtons.map((entry) => entry.key), ['all', '1', '2', '3', '4', '5', '6']);
  assert.equal(unitButtons.filter((entry) => entry.active).length, 1);
  assert.equal(unitButtons[0].active, true);
  assert.match(unitButtons[0].text, /全部单元/);
  assert.match(unitButtons[0].text, /263 词/);
  for (const [i, count] of [31, 45, 40, 58, 33, 56].entries()) {
    assert.equal(unitButtons[i + 1].active, false);
    assert.ok(unitButtons[i + 1].text.includes(`Unit ${i + 1}`));
    assert.ok(unitButtons[i + 1].text.includes(`${count} 词`), unitButtons[i + 1].text);
  }

  assert.equal(await p.locator('[src^="http"],[href^="http"]').count(), 0);
  const offline = await p.evaluate(async () => {
    try {
      await fetch('https://example.invalid/early-reading-e2e-offline');
      return 'allowed';
    } catch {
      return 'blocked';
    }
  });
  assert.equal(offline, 'blocked');
  assert.equal(await p.evaluate(() => typeof (window as unknown as Record<string, unknown>).require), 'undefined');
  assert.equal(await p.evaluate(() => typeof (window as unknown as Record<string, unknown>).process), 'undefined');

  const bootstrap = await p.evaluate(async () => {
    const b = await window.earlyReading.getBootstrap();
    const g9 = b.books.find((x) => x.pack.id === 'grade9-vol1')!;
    const g7 = b.books.find((x) => x.pack.id === 'grade7-vol1')!;
    return {
      e2e: b.e2e,
      ids: b.books.map((x) => x.pack.id),
      grade9: {
        packId: g9.pack.id,
        words: g9.vocab.words.length,
        unitIds: g9.pack.units.map((u) => u.id),
        audio: g9.pack.units.map((u) => u.audio),
        urls: g9.audioUrls,
        metaBook: g9.vocab.meta.book,
      },
      grade7: {
        words: g7.vocab.words.length,
        unitIds: g7.pack.units.map((u) => u.id),
        unitTitles: g7.vocab.meta.units.map((u) => u.title),
        firstUnitWords: g7.vocab.words.filter((w) => w.unit === 1).length,
        audio: g7.pack.units.map((u) => u.audio),
        urls: g7.audioUrls,
      },
    };
  });
  assert.equal(bootstrap.e2e, true);
  assert.deepEqual(bootstrap.ids, ['grade7-vol1', 'grade7-vol2', 'grade8-vol1', 'grade8-vol2', 'grade9-vol1']);
  assert.equal(bootstrap.grade9.packId, 'grade9-vol1');
  assert.equal(bootstrap.grade9.words, 263);
  assert.equal(bootstrap.grade9.metaBook, '新仁爱英语 九年级上册（2026秋）');
  assert.deepEqual(bootstrap.grade9.unitIds, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(bootstrap.grade9.audio, [
    'audio/unit1.mp3',
    'audio/unit2.mp3',
    'audio/unit3.mp3',
    'audio/unit4.mp3',
    'audio/unit5.mp3',
    'audio/unit6.mp3',
  ]);
  for (let unit = 1; unit <= 6; unit++) {
    assert.equal(bootstrap.grade9.urls[String(unit)], `early-reading://pack/grade9-vol1/audio/unit${unit}.mp3`);
  }
  assert.equal(bootstrap.grade7.words, 603);
  assert.equal(bootstrap.grade7.firstUnitWords, 139);
  assert.deepEqual(bootstrap.grade7.unitIds, [1, 2, 3, 4, 5, 6]);
  assert.equal(bootstrap.grade7.unitTitles[0], "Let's Be Friends!");
  assert.equal(bootstrap.grade7.audio[0], 'audio/unit1.mp3');
  assert.equal(bootstrap.grade7.urls['1'], 'early-reading://pack/grade7-vol1/audio/unit1.mp3');

  const durations = await p.evaluate(async () => {
    const b = await window.earlyReading.getBootstrap();
    const g9 = b.books.find((x) => x.pack.id === 'grade9-vol1')!;
    const loaded = await Promise.all(
      Object.entries(g9.audioUrls).map(
        ([unit, url]) =>
          new Promise<{ unit: number; duration: number; readyState: number }>((resolve, reject) => {
            const a = new Audio();
            const timer = setTimeout(() => reject(new Error(`音频 ${unit} metadata 超时`)), 15000);
            a.preload = 'metadata';
            a.onloadedmetadata = () => {
              clearTimeout(timer);
              resolve({ unit: Number(unit), duration: a.duration, readyState: a.readyState });
              a.src = '';
            };
            a.onerror = () => {
              clearTimeout(timer);
              reject(new Error(`音频 ${unit} 加载失败`));
            };
            a.src = url;
          }),
      ),
    );
    return loaded.sort((a, b) => a.unit - b.unit);
  });
  // Chromium's MP3 parser reports slightly shorter durations than Mutagen's
  // header estimate. These are the measured durations of the normalized
  // bridge U2 (from original Unit_3) and bridge U3 (from original Unit_2).
  const expectedDurations = [142.2378, 172.852245, 173.401882, 249.286531, 155.508005, 227.762698];
  assert.equal(durations.length, 6);
  for (const [i, meta] of durations.entries()) {
    assert.equal(meta.unit, i + 1);
    assert.ok(meta.readyState >= 1);
    assert.ok(
      Math.abs(meta.duration - expectedDurations[i]) < 0.02,
      `unit ${i + 1} duration=${meta.duration}, expected=${expectedDurations[i]}`,
    );
  }

  await p.locator('#autoBtn').click();
  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.playing &&
      !cur.audio.isPaused &&
      cur.state.follow &&
      cur.state.unit === 1 &&
      cur.audio.sourceKey === 'grade9-vol1:1' &&
      cur.audio.currentTime >= word('leisure', 1).start,
    '自动按钮起播',
  );
  const firstClock = s.audio.currentTime;
  s = await waitForSnapshot(p, (cur) => cur.audio.currentTime > firstClock + 0.12, '真实播放前进');
  assert.ok(s.audio.currentTime > firstClock);
  assert.equal(s.loop.active, false);
  assert.equal(s.state.auto, false);
  assert.equal(s.audio.playbackRate, 1);
  assert.equal(await p.locator('#progressBar').evaluate((el) => (el as HTMLElement).style.width), '0%');
  assert.equal(await p.locator('#followBtn').innerText(), '■ 停止');
  // D-06：autoBtn 文案不随 follow 状态同步，保持初始的“▶ 播放”。
  assert.equal(await p.locator('#autoBtn').innerText(), '▶ 播放');

  // 速度选择只写偏好并调用休眠 stopAuto；不碰正在播放的音频速率/进度。
  await openAdvanced(p);
  await p.locator('#speedSel').selectOption('4');
  s = await waitForSnapshot(p, (cur) => cur.state.speedIdx === 4, '速度选择已保存');
  assert.equal(s.playing, true);
  assert.equal(s.audio.playbackRate, 1);
  assert.equal(await p.locator('#progressBar').evaluate((el) => (el as HTMLElement).style.width), '0%');
  await closeAdvanced(p);

  await p.locator('#autoBtn').click();
  s = await waitForSnapshot(
    p,
    (cur) =>
      !cur.playing &&
      cur.audio.isPaused &&
      !cur.state.follow &&
      Math.abs(cur.audio.currentTime) < 0.05,
    '再次点自动按钮停止并归零',
  );
  assert.equal(s.loop.active, false);
  assert.equal(await p.locator('#followBtn').innerText(), '▶ 跟读');
  assert.equal(await p.locator('#progressBar').evaluate((el) => (el as HTMLElement).style.width), '0%');
});

test('E2E-02 快捷键、输入框优先级、非静默停止与 G/g', async () => {
  await resetApp(harness);
  const p = harness.page;

  await p.keyboard.press('ArrowRight');
  await waitForSnapshot(p, (cur) => cur.state.page === 2, '→ 翻到第2词');
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'treatment');
  await p.keyboard.press('PageDown');
  await waitForSnapshot(p, (cur) => cur.state.page === 3, 'PageDown 翻到第3词');
  await p.keyboard.press('PageUp');
  await waitForSnapshot(p, (cur) => cur.state.page === 2, 'PageUp 回到第2词');
  await p.keyboard.press('ArrowLeft');
  await waitForSnapshot(p, (cur) => cur.state.page === 1, '← 回到第1词');

  await openAdvanced(p);
  await p.locator('#speedSel').focus();
  await p.keyboard.press('ArrowRight');
  await p.keyboard.press('g');
  await p.keyboard.press('r');
  await p.waitForTimeout(120);
  let s = await snapshot(p);
  assert.equal(s.state.page, 1, '焦点控件中方向键不得翻词');
  assert.equal(s.state.follow, false, '焦点控件中 g 不得启动跟读');
  assert.equal(s.playing, false, '焦点控件中 r 不得开始播放');
  assert.equal(await p.evaluate(() => document.activeElement?.id), 'speedSel');
  await p.keyboard.press('Escape');
  assert.notEqual(await p.evaluate(() => document.activeElement?.id), 'speedSel');
  await p.locator('#speedSel').selectOption('2');
  await closeAdvanced(p);
  await p.keyboard.press('ArrowRight');
  await waitForSnapshot(p, (cur) => cur.state.page === 2, 'Escape 释放焦点后 → 恢复翻词');
  await p.keyboard.press('ArrowLeft');
  await waitForSnapshot(p, (cur) => cur.state.page === 1, '返回首词');

  await p.keyboard.press('r');
  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.playing &&
      !cur.audio.isPaused &&
      !cur.state.follow &&
      cur.audio.sourceKey === 'grade9-vol1:1' &&
      cur.audio.currentTime >= word('leisure', 1).start,
    'R 从当前词整段播放',
  );
  assert.equal(s.loop.active, false);
  await waitForSnapshot(p, (cur) => cur.audio.currentTime > word('leisure', 1).start + 0.2, 'R 播放前进');

  await p.keyboard.press('Space');
  s = await waitForSnapshot(
    p,
    (cur) => !cur.playing && cur.audio.isPaused && !cur.state.follow && cur.audio.currentTime > 12.75,
    'Space 暂停非跟读播放并保留位置',
  );
  const pausedAt = s.audio.currentTime;
  assert.ok(pausedAt > word('leisure', 1).start);

  await p.keyboard.press('Space');
  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.playing &&
      !cur.audio.isPaused &&
      cur.state.follow &&
      cur.audio.sourceKey === 'grade9-vol1:1' &&
      cur.audio.currentTime >= word('leisure', 1).start &&
      cur.audio.currentTime < pausedAt - 0.01,
    'Space 在非跟读暂停后再次按：按 A-06/F-05 从当前词首开启 follow',
  );
  assert.equal(await p.locator('#followBtn').innerText(), '■ 停止');
  assert.ok(s.audio.currentTime < pausedAt, '非跟读 pause 保留位置，但下一次 Space 是重新起播当前词而非断点续播');

  await p.keyboard.press('Space');
  s = await waitForSnapshot(
    p,
    (cur) =>
      !cur.playing &&
      cur.audio.isPaused &&
      !cur.state.follow &&
      Math.abs(cur.audio.currentTime) < 0.05,
    '跟读中 Space 非静默停止归零',
  );
  assert.equal(await p.locator('#toast').innerText(), '已停止');
  assert.equal(await p.locator('#followBtn').innerText(), '▶ 跟读');
  assert.equal(await p.locator('#progressBar').evaluate((el) => (el as HTMLElement).style.width), '0%');

  await p.keyboard.press('g');
  s = await waitForSnapshot(
    p,
    (cur) => cur.state.follow && cur.playing && cur.audio.sourceKey === 'grade9-vol1:1' && cur.state.mode === 'page',
    'g 启动跟读',
  );
  assert.equal(s.state.perPage, 1);
  assert.equal(await p.locator('#toast').innerText(), '播放中，屏幕跟随音频');
  assert.equal(await p.locator('#autoBtn').innerText(), '▶ 自动播放');
  await p.keyboard.press('G');
  await waitForSnapshot(p, (cur) => !cur.state.follow && !cur.playing && cur.audio.isPaused, 'G 停止跟读');
  assert.equal(await p.locator('#toast').innerText(), '已停止');
  assert.equal(await p.locator('#followBtn').innerText(), '▶ 跟读');

  await p.locator('#followBtn').click();
  s = await waitForSnapshot(p, (cur) => cur.state.follow && cur.playing, '跟读按钮启动');
  assert.equal(s.state.perPage, 1);
  assert.equal(await p.locator('#soloFollow').innerText(), '■ 停止跟读');
  assert.equal(await p.locator('#cards .solo-card.following').count(), 1);
  await p.locator('#soloFollow').click();
  await waitForSnapshot(p, (cur) => !cur.state.follow && !cur.playing && Math.abs(cur.audio.currentTime) < 0.05, '跟读卡片按钮停止');
  assert.equal(await p.locator('#soloFollow').innerText(), '▶ 开始跟读');
});

test('E2E-03 点词按逻辑单元映射、点击重播、屏幕自然跟随与跟读中导航', async () => {
  await resetApp(harness);
  const p = harness.page;
  const certainly = word('certainly', 2);
  const sort = word('sort', 3);
  const pollution = word('pollution', 3);
  const union = word('union', 3);
  const raincoat = word('raincoat', 2);
  const wooden = word('wooden', 2);

  await p.locator('#modeScroll').click();
  await waitForSnapshot(p, (cur) => cur.state.mode === 'scroll', '进入连续滚动');
  assert.equal(await p.locator('#cards .card').count(), 263);

  await p.locator('#cards .word[data-word="certainly"]').click();
  let s = await waitForSnapshot(
    p,
    (cur) =>
      cur.playing &&
      !cur.audio.isPaused &&
      cur.state.unit === 2 &&
      cur.state.page === 1 &&
      cur.state.mode === 'scroll' &&
      cur.audio.sourceKey === 'grade9-vol1:2' &&
      cur.audio.currentTime >= certainly.start &&
      cur.audio.currentTime < certainly.start + 0.5,
    '点 certainly 使用逻辑 Unit 2 音频并从词起点播放',
  );
  assert.equal(s.state.follow, false);
  assert.equal(s.audio.playbackRate, 1);

  await p.locator('#bookList .book-group[data-book="grade9-vol1"] .unit-btn[data-unit="3"]').click();
  s = await waitForSnapshot(
    p,
    (cur) => cur.state.unit === 3 && cur.state.page === 1 && cur.state.mode === 'scroll',
    '非跟读切单元只重绘',
  );
  assert.equal(s.audio.sourceKey, 'grade9-vol1:2', '非跟读切单元不自动切源也不停原音频');
  assert.equal(s.playing, true);
  assert.equal(await p.locator('#cards .card').count(), 40);

  await p.locator('#cards .word[data-word="sort"]').click();
  await waitForSnapshot(
    p,
    (cur) =>
      cur.playing &&
      cur.audio.sourceKey === 'grade9-vol1:3' &&
      cur.state.unit === 3 &&
      cur.audio.currentTime >= sort.start &&
      cur.audio.currentTime < sort.start + 0.6,
    '点 sort 使用逻辑 Unit 3 音频并重新定位',
  );
  await waitForSnapshot(p, (cur) => cur.audio.currentTime > sort.start + 0.4, 'sort 音频已播过0.4秒');
  await p.locator('#cards button.speak[data-word="sort"]').click();
  await waitForSnapshot(
    p,
    (cur) =>
      cur.playing &&
      cur.audio.sourceKey === 'grade9-vol1:3' &&
      cur.audio.currentTime >= sort.start &&
      cur.audio.currentTime < sort.start + 0.28,
    '点击朗读按钮从该词重新起播',
  );

  await p.keyboard.press('g');
  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.state.follow &&
      cur.state.mode === 'page' &&
      cur.state.perPage === 1 &&
      cur.state.page === 1 &&
      cur.loop.active === false &&
      cur.playing &&
      cur.audio.sourceKey === 'grade9-vol1:3' &&
      cur.audio.currentTime >= pollution.start &&
      cur.audio.currentTime < pollution.start + 0.5,
    'g 从 U3 当前首词整段跟读并强制分页单栏',
  );
  assert.equal(s.loop.active, false);
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'pollution');

  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.state.follow &&
      cur.state.page === 2 &&
      cur.playing &&
      cur.audio.sourceKey === 'grade9-vol1:3' &&
      cur.audio.currentTime >= union.start - 0.05,
    '整段跟读到下一词自动翻页（约3秒）',
    8000,
  );
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'union');
  assert.equal(await p.locator('#cards .solo-card.following').count(), 1);

  await p.locator('#bookList .book-group[data-book="grade9-vol1"] .unit-btn[data-unit="2"]').click();
  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.state.unit === 2 &&
      cur.state.follow &&
      cur.state.page === 1 &&
      cur.audio.sourceKey === 'grade9-vol1:2' &&
      cur.playing &&
      cur.audio.currentTime >= raincoat.start &&
      cur.audio.currentTime < raincoat.start + 0.5,
    '跟读中切到 U2：归一到首词雨衣并使用逻辑 Unit 2 音频',
  );
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'raincoat');

  await p.locator('#soloNext').click();
  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.state.follow &&
      cur.state.page === 2 &&
      cur.audio.sourceKey === 'grade9-vol1:2' &&
      cur.audio.currentTime >= wooden.start &&
      cur.audio.currentTime < wooden.start + 0.5,
    '跟读中 soloNext 翻词并立即播下一词',
  );
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'wooden');

  await p.locator('#soloPrev').click();
  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.state.follow &&
      cur.state.page === 1 &&
      cur.audio.sourceKey === 'grade9-vol1:2' &&
      cur.audio.currentTime >= raincoat.start &&
      cur.audio.currentTime < raincoat.start + 0.5,
    '跟读中 soloPrev 回到雨衣并从词起点播',
  );
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'raincoat');

  await p.locator('#soloFollow').click();
  s = await waitForSnapshot(
    p,
    (cur) => !cur.state.follow && !cur.playing && cur.audio.isPaused && Math.abs(cur.audio.currentTime) < 0.05,
    'soloFollow 停止归零',
  );
  assert.equal(await p.locator('#toast').innerText(), '已停止');
  // 跟读中切换单元会先走 buildUnitBar 的 stopAuto()，把 autoBtn 文案重置为“▶ 播放”。
  assert.equal(await p.locator('#autoBtn').innerText(), '▶ 播放');
});

test('E2E-04 分页数量、边界按钮、滚动步进、单栏与双列布局', async () => {
  await resetApp(harness);
  const p = harness.page;
  await openAdvanced(p);

  assert.equal(await p.locator('#prevBtn').isDisabled(), true);
  assert.equal(await p.locator('#nextBtn').isDisabled(), false);
  await closeAdvanced(p);
  await p.locator('#nextBtn').click();
  await waitForSnapshot(p, (cur) => cur.state.page === 2, '下一页按钮');
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'treatment');
  assert.equal(await p.locator('#prevBtn').isDisabled(), false);
  await p.locator('#prevBtn').click();
  await waitForSnapshot(p, (cur) => cur.state.page === 1, '上一页按钮');

  await openAdvanced(p);
  for (const [perPage, total] of [
    [4, 66],
    [6, 44],
    [8, 33],
    [10, 27],
  ] as const) {
    await p.locator('#perPageSel').selectOption(String(perPage));
    await waitForSnapshot(p, (cur) => cur.state.perPage === perPage && cur.state.page === 1, `切换每页${perPage}`);
    assert.equal(await p.locator('#cards .card').count(), perPage);
    assert.equal(await p.locator('#pageInfo').innerText(), `第 1 / ${total} 页`);
    assert.equal(await p.locator('#cards .solo-card').count(), 0);
  }
  await closeAdvanced(p);

  for (let i = 0; i < 26; i++) await p.locator('#nextBtn').click();
  await waitForSnapshot(p, (cur) => cur.state.page === 27, 'U10 翻至最后一页');
  assert.equal(await p.locator('#cards .card').count(), 3, '263 % 10 = 3');
  assert.equal(await p.locator('#nextBtn').isDisabled(), true);
  assert.equal(await p.locator('#prevBtn').isDisabled(), false);
  assert.equal(await p.locator('#pageInfo').innerText(), '第 27 / 27 页');

  await openAdvanced(p);
  await p.locator('#perPageSel').selectOption('6');
  await waitForSnapshot(p, (cur) => cur.state.perPage === 6 && cur.state.page === 1, '回到每页6');
  await closeAdvanced(p);
  const colsOf = () =>
    p.locator('#cards').evaluate((el) => getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length);
  assert.equal(await colsOf(), 2);
  await harness.electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setSize(820, 700);
  });
  await p.waitForFunction(() => window.innerWidth <= 1100, undefined, { timeout: 5000 });
  assert.equal(await colsOf(), 1);
  await harness.electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setSize(1280, 900);
  });
  await p.waitForFunction(() => window.innerWidth > 1100, undefined, { timeout: 5000 });
  assert.equal(await colsOf(), 2);

  await p.locator('#modeScroll').click();
  let s = await waitForSnapshot(p, (cur) => cur.state.mode === 'scroll', '进入滚动');
  assert.equal(s.state.page, 1);
  assert.equal(await p.locator('#cards .card').count(), 263);
  assert.equal(await p.locator('#cards .solo-card').count(), 0);
  assert.equal(await p.locator('#perPageSel').isDisabled(), true);
  assert.equal(await p.locator('#prevBtn').isDisabled(), false);
  assert.equal(await p.locator('#nextBtn').isDisabled(), false);
  assert.match(await p.locator('#pageInfo').innerText(), /连续滚动/);
  assert.equal(await p.locator('#stage').evaluate((el) => el.scrollTop), 0);

  await p.locator('#nextBtn').click();
  await p.waitForFunction(() => (document.querySelector('#stage') as HTMLElement).scrollTop > 1, undefined, {
    timeout: 5000,
  });
  const scrolled = await p.locator('#stage').evaluate((el) => el.scrollTop);
  await p.locator('#prevBtn').click();
  await p.waitForFunction(
    (previous) => (document.querySelector('#stage') as HTMLElement).scrollTop < previous - 1,
    scrolled,
    { timeout: 5000 },
  );
  s = await snapshot(p);
  assert.equal(s.state.mode, 'scroll');
  assert.equal(s.state.page, 1);

  await p.locator('#modePage').click();
  await waitForSnapshot(p, (cur) => cur.state.mode === 'page', '回到分页');
  assert.equal(await p.locator('#cards .card').count(), 6);
  assert.equal(await p.locator('#perPageSel').isDisabled(), false);
  await p.locator('#bookList .book-group[data-book="grade9-vol1"] .unit-btn[data-unit="2"]').click();
  await waitForSnapshot(p, (cur) => cur.state.unit === 2, '查看 U2 分页');
  assert.equal(await p.locator('#pageInfo').innerText(), '第 1 / 8 页');
  assert.equal(await p.locator('#cards .card').count(), 6);
  assert.equal(await p.locator('#bookList .book-group[data-book="grade9-vol1"] .unit-btn.active').getAttribute('data-unit'), '2');
  await p.locator('#modeScroll').click();
  await waitForSnapshot(p, (cur) => cur.state.mode === 'scroll' && cur.state.unit === 2, 'U2 连续滚动');
  assert.equal(await p.locator('#cards .card').count(), 45);
});

test('E2E-05 设置项、偏好保存、主题/字号实质生效并重载恢复', async () => {
  await resetApp(harness);
  const p = harness.page;
  assert.equal(await p.locator('#settingsModal').evaluate((el) => (el as HTMLElement).hidden), true);
  await p.locator('#settingsBtn').click();
  assert.equal(await p.locator('#settingsModal').evaluate((el) => (el as HTMLElement).hidden), false);
  await p.locator('#settingsClose').click();
  assert.equal(await p.locator('#settingsModal').evaluate((el) => (el as HTMLElement).hidden), true);
  await openAdvanced(p);

  const lightBg = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const initialWordSize = await p.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--fs-word'));
  const initialSoloSize = await p.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--fs-solo'));

  await p.locator('#speedSel').selectOption('4');
  await p.locator('.gap-btn[data-gap="3"]').click();
  let s = await snapshot(p);
  assert.equal(s.state.speedIdx, 4);
  assert.equal(s.state.wordGap, 3);
  assert.equal(await p.locator('#toast').innerText(), '换词间隔 3 秒');
  assert.deepEqual(
    await p.locator('.gap-btn').evaluateAll((els) => els.map((el) => el.classList.contains('on'))),
    [false, false, true, false],
  );

  await p.locator('#fontPlus').click();
  await p.locator('#fontPlus').click();
  s = await snapshot(p);
  assert.ok(Math.abs(s.state.scale - 1.2) < 1e-9);
  const scaledWordSize = await p.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--fs-word'));
  const scaledSoloSize = await p.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--fs-solo'));
  assert.notEqual(scaledWordSize, initialWordSize);
  assert.notEqual(scaledSoloSize, initialSoloSize);
  assert.equal(await p.locator('#toast').innerText(), '字号 120%');
  await closeAdvanced(p);

  await p.locator('#themeBtn').click();
  s = await snapshot(p);
  assert.equal(s.state.theme, 'dark');
  assert.equal(await p.locator('body').getAttribute('data-theme'), 'dark');
  const darkBg = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.notEqual(darkBg, lightBg);
  assert.equal(await p.locator('#themeBtn').innerText(), '日间模式');

  await p.locator('#modeBtn').click();
  s = await snapshot(p);
  assert.equal(s.playMode, 2);
  assert.equal(await p.locator('#modeBtn').innerText(), '逐词×2');
  assert.equal(await p.locator('#toast').innerText(), '原音频只读一遍的词补读一遍，已读两遍的不重复');
  assert.equal(await p.locator('#progressBar').evaluate((el) => (el as HTMLElement).style.width), '0%');
  assert.equal(await p.locator('#cards .solo-card').count(), 1);

  await openAdvanced(p);
  await p.locator('#perPageSel').selectOption('6');
  await waitForSnapshot(p, (cur) => cur.state.perPage === 6 && cur.state.page === 1, '每页6保存');
  await closeAdvanced(p);
  await p.locator('#nextBtn').click();
  await waitForSnapshot(p, (cur) => cur.state.page === 2, '翻到第2页后保存');
  const stored = await p.evaluate(() => JSON.parse(localStorage.getItem('morningVocab') ?? 'null'));
  assert.deepEqual(stored, {
    theme: 'dark',
    scale: 1.2,
    perPage: 6,
    mode: 'page',
    speedIdx: 4,
    playmode: 2,
    wordGap: 3,
    book: 'grade9-vol1',
    sidebarCollapsed: false,
  });

  await p.reload({ waitUntil: 'load' });
  await p.waitForFunction(() => window.__earlyReadingTest !== undefined, undefined, { timeout: 30000 });
  s = await snapshot(p);
  assert.equal(s.state.theme, 'dark');
  assert.equal(s.state.scale, 1.2);
  assert.equal(s.state.perPage, 6);
  assert.equal(s.state.mode, 'page');
  assert.equal(s.state.speedIdx, 4);
  assert.equal(s.playMode, 2);
  assert.equal(s.state.wordGap, 3);
  assert.equal(s.state.unit, 'all', 'unit 不持久化');
  assert.equal(s.state.page, 1, 'page 不持久化');
  assert.equal(s.state.follow, false, 'follow 不持久化');
  assert.equal(s.state.auto, false);
  assert.equal(s.book, 'grade9-vol1', '上次查看的册已恢复');
  assert.equal(s.sidebarCollapsed, false);
  assert.equal(await p.locator('#settingsModal').evaluate((el) => (el as HTMLElement).hidden), true);
  assert.equal(await p.locator('#speedSel').inputValue(), '4');
  assert.equal(await p.locator('#perPageSel').inputValue(), '6');
  assert.equal(await p.locator('#modeBtn').innerText(), '逐词×2');
  assert.equal(await p.locator('#themeBtn').innerText(), '日间模式');
  assert.equal(await p.locator('.gap-btn.on').getAttribute('data-gap'), '3');
  assert.equal(await p.locator('#cards .card').count(), 6);
  assert.equal(await p.locator('body').getAttribute('data-theme'), 'dark');
  assert.equal(
    await p.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--fs-word')),
    scaledWordSize,
  );
  assert.equal(
    await p.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--fs-solo')),
    scaledSoloSize,
  );
  // 恢复后仍可继续使用模式切换。
  await p.locator('#modeBtn').click();
  s = await snapshot(p);
  assert.equal(s.playMode, 1);
  assert.equal(await p.locator('#modeBtn').innerText(), '整段念');
});

test('E2E-06 逐词×2真实跟读：natural=2只读一遍不重复、natural=1回补一遍、自动翻词', async () => {
  await resetApp(harness);
  const p = harness.page;
  await openAdvanced(p);
  await closeAdvanced(p);
  await p.locator('#modeBtn').click();
  let s = await snapshot(p);
  assert.equal(s.playMode, 2);
  await p.locator('#followBtn').click();
  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.playing &&
      !cur.audio.isPaused &&
      cur.state.follow &&
      cur.state.page === 1 &&
      cur.loop.active &&
      cur.loop.word === 'leisure' &&
      cur.loop.index === 0 &&
      cur.loop.length === 31 &&
      cur.loop.played === 1 &&
      cur.audio.sourceKey === 'grade9-vol1:1' &&
      cur.audio.currentTime >= 12.6 &&
      cur.audio.currentTime < 13.1,
    'mode2 从 leisure 开始真实播放',
  );
  assert.equal(s.state.mode, 'page');
  assert.equal(s.state.perPage, 1);
  assert.equal(await p.locator('#toast').innerText(), '逐词连读两遍，屏幕跟随音频');
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'leisure');

  // leisure: natural=2，want=1，stopAt=end2=15.40，阈值15.50。第一遍后不得回补。
  await seekAudio(p, 15.47);
  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.loop.word === 'treatment' &&
      cur.loop.index === 1 &&
      cur.loop.played === 1 &&
      cur.loop.waitFor === null &&
      cur.state.page === 2 &&
      cur.playing &&
      cur.audio.currentTime >= 17.22 &&
      cur.audio.currentTime < 17.8,
    'natural=2 的 leisure 越过end2只读一遍，直接换到treatment并seek17.24',
    5000,
  );
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'treatment');

  // treatment: natural=1，want=2，阈值18.55。越阈先补读，不回页初。
  await seekAudio(p, 18.52);
  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.loop.word === 'treatment' &&
      cur.loop.played === 2 &&
      cur.state.page === 2 &&
      cur.playing &&
      cur.audio.currentTime >= 17.22 &&
      cur.audio.currentTime < 17.8,
    'natural=1 的 treatment 越阈后played=2并回补到17.24',
    5000,
  );
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'treatment');

  // 正常时钟进入 |t-waitFor|<0.2 后清 guard，再越阈才换下一词。
  await waitForSnapshot(
    p,
    (cur) =>
      cur.loop.word === 'treatment' &&
      cur.loop.played === 2 &&
      cur.loop.waitFor === null &&
      cur.audio.currentTime >= 17.22 &&
      cur.audio.currentTime < 17.8,
    '回补播放实际时钟清掉waitFor',
    5000,
  );
  await seekAudio(p, 18.52);
  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.loop.word === 'nowadays' &&
      cur.loop.index === 2 &&
      cur.loop.played === 1 &&
      cur.loop.waitFor === null &&
      cur.state.page === 3 &&
      cur.playing &&
      cur.audio.currentTime >= 20.32 &&
      cur.audio.currentTime < 20.9,
    'treatment第二遍后才换nowadays并自动翻到第3词',
    5000,
  );
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'nowadays');

  await p.keyboard.press('Space');
  s = await waitForSnapshot(
    p,
    (cur) =>
      !cur.state.follow &&
      !cur.loop.active &&
      !cur.playing &&
      cur.audio.isPaused &&
      !cur.hasGapTimer &&
      !cur.hasLoopRaf &&
      Math.abs(cur.audio.currentTime) < 0.05,
    '逐词跟读中Space停止并清计时器/RAF',
  );
  assert.equal(await p.locator('#toast').innerText(), '已停止');
  assert.equal(await p.locator('#soloFollow').innerText(), '▶ 开始跟读');
  assert.equal(await p.locator('#autoBtn').innerText(), '▶ 自动播放');
});

test('E2E-07 换词间隔2秒真实暂停/恢复、跟读UI和0/3/4秒控件', async () => {
  await resetApp(harness);
  const p = harness.page;
  await openAdvanced(p);
  const gaps = await p.locator('.gap-btn').evaluateAll((els) => els.map((el) => el.getAttribute('data-gap')));
  assert.deepEqual(gaps, ['0', '2', '3', '4']);
  await p.locator('.gap-btn[data-gap="2"]').click();
  assert.equal(await p.locator('#toast').innerText(), '换词间隔 2 秒');
  await closeAdvanced(p);
  await p.locator('#modeBtn').click();
  await p.locator('#followBtn').click();
  let s = await waitForSnapshot(
    p,
    (cur) =>
      cur.state.follow &&
      cur.loop.active &&
      cur.loop.word === 'leisure' &&
      cur.playing &&
      cur.audio.sourceKey === 'grade9-vol1:1' &&
      cur.audio.currentTime >= 12.6 &&
      cur.audio.currentTime < 13.1,
    '2秒间隔逐词跟读起播',
  );
  assert.equal(s.state.wordGap, 2);
  assert.equal(s.state.perPage, 1);

  await seekAudio(p, 15.47);
  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.loop.active &&
      cur.loop.word === 'treatment' &&
      cur.loop.index === 1 &&
      cur.loop.played === 1 &&
      cur.state.page === 1 &&
      cur.hasGapTimer &&
      !cur.playing &&
      cur.audio.isPaused &&
      cur.state.follow,
    'leisure读完进入2秒换词间隔：已指向treatment，但界面仍停在前一词，暂停且loop保持active',
    5000,
  );
  const gapObservedAt = Date.now();
  const pausedClock = s.audio.currentTime;
  assert.ok(pausedClock >= 15.4 && pausedClock < 16, `gap暂停时刻=${pausedClock}`);
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'leisure');

  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.loop.active &&
      cur.loop.word === 'treatment' &&
      cur.loop.played === 1 &&
      cur.state.page === 2 &&
      !cur.hasGapTimer &&
      cur.playing &&
      !cur.audio.isPaused &&
      cur.audio.sourceKey === 'grade9-vol1:1' &&
      cur.audio.currentTime >= 17.24 &&
      cur.audio.currentTime < 18.0,
    '约2秒后从treatment起点自动恢复播放',
    5000,
  );
  const gapWallMs = Date.now() - gapObservedAt;
  assert.ok(gapWallMs >= 1500 && gapWallMs < 3800, `实测换词间隔=${gapWallMs}ms（预期约2000ms）`);
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'treatment');
  assert.equal(await p.locator('#cards .solo-card.following').count(), 1);
  assert.equal(await p.locator('#autoBtn').innerText(), '▶ 自动播放');

  await p.locator('#soloFollow').click();
  s = await waitForSnapshot(
    p,
    (cur) =>
      !cur.state.follow &&
      !cur.loop.active &&
      !cur.hasGapTimer &&
      !cur.playing &&
      cur.audio.isPaused &&
      Math.abs(cur.audio.currentTime) < 0.05,
    'gap恢复后点击停止可立即归零',
  );
  assert.equal(await p.locator('#toast').innerText(), '已停止');
});

test('E2E-08 F/f与全屏按钮调用真实原生全屏并可恢复，按钮文案切换为缩小', async () => {
  await resetApp(harness);
  const p = harness.page;
  assert.equal(await isFullScreen(harness), false);
  assert.equal(await p.locator('#fsBtn .fs-label').innerText(), '全屏');
  assert.equal(await p.locator('#fsBtn').evaluate((el) => el.classList.contains('is-fs')), false);
  await p.keyboard.press('f');
  await waitForFullScreen(harness, true);
  await p.waitForFunction(() => document.querySelector('#fsBtn .fs-label')?.textContent === '缩小');
  assert.equal(await p.locator('#fsBtn').evaluate((el) => el.classList.contains('is-fs')), true);
  await p.keyboard.press('F');
  await waitForFullScreen(harness, false);
  await p.waitForFunction(() => document.querySelector('#fsBtn .fs-label')?.textContent === '全屏');
  await p.locator('#fsBtn').click();
  await waitForFullScreen(harness, true);
  await p.waitForFunction(() => document.querySelector('#fsBtn .fs-label')?.textContent === '缩小');
  assert.equal(await p.locator('#fsBtn').getAttribute('aria-label'), '退出全屏');
  await p.locator('#fsBtn').click();
  await waitForFullScreen(harness, false);
  await p.waitForFunction(() => document.querySelector('#fsBtn .fs-label')?.textContent === '全屏');
  assert.equal(await p.locator('#fsBtn').evaluate((el) => el.classList.contains('is-fs')), false);
  assert.equal(await isFullScreen(harness), false);
});

test('E2E-09 折叠侧边栏、每册一个隔断、多册切换与偏好持久化', async () => {
  await resetApp(harness);
  const p = harness.page;
  const first = g7Vocab.words[0];
  assert.equal(first.word, 'let');
  assert.equal(first.unit, 1);
  const grade7 = '#bookList .book-group[data-book="grade7-vol1"]';
  const grade9 = '#bookList .book-group[data-book="grade9-vol1"]';

  // 侧边栏折叠 / 展开
  assert.ok((await p.locator('#sidebar').evaluate((el) => el.getBoundingClientRect().width)) > 200);
  await p.locator('#sidebarToggle').click();
  let s = await waitForSnapshot(p, (cur) => cur.sidebarCollapsed === true, '侧边栏折叠');
  assert.equal(await p.locator('#sidebar').evaluate((el) => el.classList.contains('collapsed')), true);
  assert.equal(await p.locator('#sidebarToggle').getAttribute('aria-expanded'), 'false');
  assert.equal(await p.locator('#sidebarToggle').innerText(), '☰');
  await p.waitForFunction(() => (document.querySelector('#sidebar') as HTMLElement).getBoundingClientRect().width <= 60);
  assert.equal(
    await p.evaluate(() => JSON.parse(localStorage.getItem('morningVocab') ?? '{}').sidebarCollapsed),
    true,
  );
  await p.locator('#sidebarToggle').click();
  await waitForSnapshot(p, (cur) => cur.sidebarCollapsed === false, '侧边栏展开');
  await p.waitForFunction(() => (document.querySelector('#sidebar') as HTMLElement).getBoundingClientRect().width > 200);
  assert.equal(await p.locator('#sidebarToggle').innerText(), '«');
  assert.equal(
    await p.evaluate(() => JSON.parse(localStorage.getItem('morningVocab') ?? '{}').sidebarCollapsed),
    false,
  );
  assert.equal(s.book, 'grade9-vol1');

  // 每册一个隔断：点击册头展开 / 收起
  await p.locator(`${grade7} .book-head`).click();
  s = await waitForSnapshot(p, (cur) => cur.openBooks.includes('grade7-vol1'), '展开七年级上册');
  assert.deepEqual(s.openBooks.sort(), ['grade7-vol1', 'grade9-vol1']);
  assert.equal(await p.locator(`${grade7}.open`).count(), 1);
  const g7Units = await p.locator(`${grade7} .unit-btn`).evaluateAll((els) =>
    els.map((el) => ({
      key: el.getAttribute('data-unit'),
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
      active: el.classList.contains('active'),
    })),
  );
  assert.deepEqual(g7Units.map((u) => u.key), ['all', '1', '2', '3', '4', '5', '6']);
  assert.ok(g7Units.every((u) => !u.active));
  assert.match(g7Units[0].text, /全部单元/);
  assert.match(g7Units[0].text, /603 词/);
  for (const [i, count] of [139, 110, 110, 77, 82, 85].entries()) {
    assert.ok(g7Units[i + 1].text.includes(`Unit ${i + 1}`), g7Units[i + 1].text);
    assert.ok(g7Units[i + 1].text.includes(`${count} 词`), g7Units[i + 1].text);
  }
  await p.locator(`${grade7} .book-head`).click();
  s = await waitForSnapshot(p, (cur) => !cur.openBooks.includes('grade7-vol1'), '收起七年级上册');
  assert.equal(await p.locator(`${grade7} .unit-btn`).count(), 0);
  assert.equal(await p.locator(`${grade9} .unit-btn`).count(), 7);

  // 切换册：七年级上册全部单元
  await p.locator(`${grade7} .book-head`).click();
  await waitForSnapshot(p, (cur) => cur.openBooks.includes('grade7-vol1'), '再次展开七年级上册');
  await p.locator(`${grade7} .unit-btn[data-unit="all"]`).click();
  s = await waitForSnapshot(p, (cur) => cur.book === 'grade7-vol1' && cur.state.unit === 'all', '切到七年级上册');
  assert.equal(s.state.page, 1);
  assert.equal(await p.title(), '七年级上册 · Unit 1–6 · 早读跟读词汇');
  assert.equal(await p.locator('#brandTitle').innerText(), '早读跟读 · 七年级上册英语词汇');
  assert.equal(
    await p.locator('#brandSub').innerText(),
    '新仁爱英语 七年级上册（2024课标） · Unit 1–6 · 共 603 词',
  );
  assert.equal(await p.locator('#pageInfo').innerText(), '第 1 / 603 词');
  assert.equal(await p.locator('#resultCount').innerText(), '共 603 词 · 当前 603 词');
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'let');
  assert.equal(await p.locator(`${grade7}.active`).count(), 1);
  assert.equal(await p.locator(`${grade9}.active`).count(), 0);
  assert.equal(await p.locator(`${grade7} .unit-btn.active`).getAttribute('data-unit'), 'all');
  assert.equal(
    await p.evaluate(() => JSON.parse(localStorage.getItem('morningVocab') ?? '{}').book),
    'grade7-vol1',
  );

  // 点词播放：使用新册自己的音频与时间戳
  await p.locator('#cards .solo-word[data-word="let"]').click();
  s = await waitForSnapshot(
    p,
    (cur) =>
      cur.playing &&
      !cur.audio.isPaused &&
      cur.audio.sourceKey === 'grade7-vol1:1' &&
      cur.state.unit === 1 &&
      cur.audio.currentTime >= first.start &&
      cur.audio.currentTime < first.start + 0.6,
    '点 let 播放七年级上册 Unit 1 音频',
  );
  assert.equal(s.book, 'grade7-vol1');
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'let');
  await p.keyboard.press('Space');
  await waitForSnapshot(p, (cur) => !cur.playing && cur.audio.isPaused, '暂停七年级音频');

  // 同册切单元：词数/页码按新册统计
  await p.locator(`${grade7} .unit-btn[data-unit="2"]`).click();
  s = await waitForSnapshot(p, (cur) => cur.book === 'grade7-vol1' && cur.state.unit === 2, '切到七上 Unit 2');
  assert.equal(s.state.page, 1);
  assert.equal(await p.locator('#pageInfo').innerText(), '第 1 / 110 词');
  assert.equal(await p.locator('#resultCount').innerText(), '共 603 词 · 当前 110 词');
  assert.equal(await p.title(), '七年级上册 · Unit 2 · 早读跟读词汇');

  // 切回九年级上册 Unit 2
  await p.locator(`${grade9} .unit-btn[data-unit="2"]`).click();
  s = await waitForSnapshot(p, (cur) => cur.book === 'grade9-vol1' && cur.state.unit === 2, '切回九上 Unit 2');
  assert.equal(s.state.page, 1);
  assert.equal(await p.locator('#pageInfo').innerText(), '第 1 / 45 词');
  assert.equal(await p.locator('#resultCount').innerText(), '共 263 词 · 当前 45 词');
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), words.find((w) => w.unit === 2)!.word);
  assert.equal(await p.title(), '九年级上册 · Unit 2 · 早读跟读词汇');

  // 重载：恢复上次查看的册，单元/页码回到全部/第 1 页
  await p.reload({ waitUntil: 'load' });
  await p.waitForFunction(() => window.__earlyReadingTest !== undefined, undefined, { timeout: 30000 });
  s = await snapshot(p);
  assert.equal(s.book, 'grade9-vol1');
  assert.equal(s.state.unit, 'all');
  assert.equal(s.state.page, 1);
  assert.deepEqual(s.openBooks, ['grade9-vol1']);

  // 旧偏好 / 非法册 id 回落默认册
  await p.evaluate(() => localStorage.setItem('morningVocab', JSON.stringify({ theme: 'light', book: 'no-such-book' })));
  await p.reload({ waitUntil: 'load' });
  await p.waitForFunction(() => window.__earlyReadingTest !== undefined, undefined, { timeout: 30000 });
  s = await snapshot(p);
  assert.equal(s.book, 'grade9-vol1');
  assert.equal(await p.title(), '九年级上册 · Unit 1–6 · 早读跟读词汇');
});

test('E2E-10 侧边栏三标签、生词表星标与红点、搜索定位、关于卡片、设置与单词列表弹窗', async () => {
  await resetApp(harness);
  const p = harness.page;
  assert.equal(await p.locator('#themeBtn').innerText(), '夜间模式');

  // 侧边栏三个可点击标签，关于右侧为浅色小号版本号
  const tabs = await p.locator('#sideTabs .side-tab').evaluateAll((els) =>
    els.map((el) => ({
      tab: el.getAttribute('data-tab'),
      text: (el.textContent ?? '').replace(/\s+/g, ''),
      selected: el.getAttribute('aria-selected'),
    })),
  );
  assert.deepEqual(
    tabs.map((t) => [t.tab, t.text]),
    [
      ['list', '早读列表'],
      ['stars', '生词表'],
      ['about', '关于v1.0.0'],
    ],
  );
  const verStyle = await p.locator('#sideTabs .ver').evaluate((el) => {
    const s = getComputedStyle(el);
    return { fontSize: parseFloat(s.fontSize), color: s.color, text: el.textContent ?? '' };
  });
  assert.equal(verStyle.text, 'v1.0.0');
  assert.ok(verStyle.fontSize <= 10, '版本号字号更小');
  const tabColor = await p.locator('#sideTabs .side-tab.on').evaluate((el) => getComputedStyle(el).color);
  assert.notEqual(verStyle.color, tabColor, '版本号颜色更淡');

  assert.equal(await p.locator('#panelList').isVisible(), true);
  assert.equal(await p.locator('#panelStars').isHidden(), true);
  assert.equal(await p.locator('#panelAbout').isHidden(), true);
  assert.equal(await p.locator('#favDot').isHidden(), true, '初始无新收藏，不显示红点');

  // 空生词表
  await p.locator('.side-tab[data-tab="stars"]').click();
  assert.equal(await p.locator('#panelStars').isVisible(), true);
  assert.equal(await p.locator('#starList .star-item').count(), 0);
  assert.ok((await p.locator('.star-empty').innerText()).includes('还没有生词'));
  await p.locator('.side-tab[data-tab="list"]').click();

  // 主界面每页1词卡片左下角有星标，点击加入生词表并持久化
  const fav = p.locator('#cards .solo-card .solo-fav-btn');
  assert.equal(await fav.count(), 1);
  assert.equal(((await fav.textContent()) ?? '').replace(/\s+/g, ''), '☆收藏');
  await fav.click();
  assert.equal(await p.locator('#cards .solo-card .solo-fav-btn').getAttribute('aria-pressed'), 'true');
  assert.ok((await p.locator('#cards .solo-card .solo-fav-btn').innerText()).includes('已收藏'));
  assert.equal(await p.locator('#toast').innerText(), '已加入生词表：leisure');
  assert.deepEqual(
    await p.evaluate(() => JSON.parse(localStorage.getItem('earlyReadingFavorites') ?? '[]')),
    [{ book: 'grade9-vol1', unit: 1, word: 'leisure' }],
  );
  assert.equal(await p.locator('#favDot').isVisible(), true, '收藏后生词表标签出现红点');

  // 点开生词表：红点消失，生词表里能看到、定位、移除
  await p.locator('.side-tab[data-tab="stars"]').click();
  assert.equal(await p.locator('#favDot').isHidden(), true, '点开生词表后红点消失');
  assert.equal(await p.locator('#starList .star-item').count(), 1);
  assert.ok((await p.locator('#starList .star-item').innerText()).includes('leisure'));
  assert.ok((await p.locator('#starList .star-item').innerText()).includes('九年级上册 · Unit 1'));
  await p.locator('#starList .star-item').click();
  let s = await snapshot(p);
  assert.equal(s.book, 'grade9-vol1');
  assert.equal(s.state.unit, 1);
  assert.equal(s.state.page, 1);
  assert.equal(await p.locator('#toast').innerText(), '已定位：leisure');
  await p.locator('.side-tab[data-tab="stars"]').click();
  await p.locator('#starList .star-remove').click();
  assert.equal(await p.locator('#starList .star-item').count(), 0);
  assert.equal(await p.evaluate(() => localStorage.getItem('earlyReadingFavorites')), '[]');
  await p.locator('.side-tab[data-tab="list"]').click();

  // 普通多词卡片同样有左下角星标
  await openAdvanced(p);
  await p.locator('#perPageSel').selectOption('4');
  await closeAdvanced(p);
  assert.equal(await p.locator('#cards .card .card-foot .fav-btn').count(), 4);
  await p.locator('#cards .card .fav-btn').first().click();
  assert.equal(await p.locator('#cards .card .fav-btn').first().getAttribute('aria-pressed'), 'true');
  assert.equal(await p.locator('#favDot').isVisible(), true, '新增收藏后红点再次出现');
  await p.reload({ waitUntil: 'load' });
  await p.waitForFunction(() => window.__earlyReadingTest !== undefined, undefined, { timeout: 30000 });
  assert.equal(await p.locator('#cards .card .fav-btn.on').count(), 1, '星标重载后保留');
  assert.equal(await p.locator('#favDot').isVisible(), true, '未查看的新收藏红点重载后仍在');
  await p.locator('.side-tab[data-tab="stars"]').click();
  assert.equal(await p.locator('#favDot').isHidden(), true);
  assert.equal(await p.locator('#starList .star-item').count(), 1);
  await p.reload({ waitUntil: 'load' });
  await p.waitForFunction(() => window.__earlyReadingTest !== undefined, undefined, { timeout: 30000 });
  assert.equal(await p.locator('#favDot').isHidden(), true, '查看过的收藏红点重载后仍不显示');
  assert.equal(await p.locator('#favCountText').innerText(), '共 1 词');
  await p.locator('.side-tab[data-tab="list"]').click();
  await openAdvanced(p);
  await p.locator('#perPageSel').selectOption('1');
  await closeAdvanced(p);

  // 搜索栏在侧边栏底部，左侧是设置按钮
  assert.equal(
    await p.evaluate(() => document.querySelector('#settingsBtn')?.nextElementSibling?.id),
    'searchWrap',
  );
  await p.locator('#wordSearch').fill('treatment');
  assert.equal(await p.locator('#searchResults').isVisible(), true);
  assert.equal(await p.locator('#searchResults .search-hit').count(), 1);
  assert.ok((await p.locator('#searchResults .search-hit').innerText()).includes('treatment'));
  await p.locator('#wordSearch').press('Enter');
  s = await snapshot(p);
  assert.equal(s.state.unit, 1);
  assert.equal(s.state.page, 2);
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'treatment');
  assert.equal(await p.locator('#toast').innerText(), '已定位：treatment');
  assert.equal(await p.locator('#wordSearch').inputValue(), '');

  // 跨册搜索并定位
  await p.locator('#wordSearch').fill('let');
  await p.locator('#searchResults .search-hit').first().click();
  s = await waitForSnapshot(p, (cur) => cur.book === 'grade7-vol1' && cur.state.page === 1, '搜索定位到七上 let');
  assert.equal(s.state.unit, 1);
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), 'let');
  assert.equal(await p.locator('#toast').innerText(), '已定位：let');

  // 搜索无结果提示
  await p.locator('#wordSearch').fill('zzzznotaword');
  assert.ok((await p.locator('#searchResults').innerText()).includes('没有找到匹配的单词'));
  await p.locator('#wordSearch').press('Escape');
  assert.equal(await p.locator('#searchResults').isHidden(), true);

  // 关于面板：顶部 GitHub 账号卡片（头像图片 + 名字 + 右侧跳转）、软件信息
  await p.locator('.side-tab[data-tab="about"]').click();
  assert.equal(await p.locator('#panelAbout').isVisible(), true);
  const gh = p.locator('#githubLink');
  assert.ok((await gh.innerText()).includes('Shiina-Luka'));
  assert.equal(await gh.locator('.gh-avatar').count(), 1);
  const avatar = gh.locator('.gh-avatar-img');
  assert.equal(await avatar.count(), 1);
  assert.match((await avatar.getAttribute('src')) || '', /assets\/github-avatar\.jpg$/);
  assert.ok((await avatar.evaluate((el) => (el as HTMLImageElement).naturalWidth)) > 0, 'GitHub 头像本地图片已加载');
  assert.equal(await gh.locator('.gh-go').count(), 0, '右侧跳转按钮已取消，整卡可点');
  const ghChildren = await gh.evaluate((el) => Array.from(el.children).map((c) => c.className));
  assert.deepEqual(ghChildren, ['gh-avatar', 'gh-info']);
  const ghSizes = await gh.evaluate((el) => ({
    avatar: parseFloat(getComputedStyle(el.querySelector('.gh-avatar')!).width),
    name: parseFloat(getComputedStyle(el.querySelector('.gh-info strong')!).fontSize),
    cursor: getComputedStyle(el).cursor,
  }));
  assert.ok(ghSizes.avatar >= 50, '头像已放大');
  assert.ok(ghSizes.name >= 15, '名字字号已放大');
  assert.equal(ghSizes.cursor, 'pointer');
  assert.ok((await p.locator('#panelAbout').innerText()).includes('v1.0.0'));
  assert.ok((await p.locator('#panelAbout').innerText()).includes('纯离线'));

  // 点击顶部“第 X / Y 词”打开当前单元完整单词列表弹窗，可点击单词定位
  await p.locator('.side-tab[data-tab="list"]').click();
  await p.locator('#bookList .book-group[data-book="grade9-vol1"] .unit-btn[data-unit="2"]').click();
  s = await waitForSnapshot(p, (cur) => cur.book === 'grade9-vol1' && cur.state.unit === 2 && cur.state.page === 1, '切到九上 Unit 2');
  await p.locator('#pageInfo').click();
  assert.equal(await p.locator('#wordListModal').isVisible(), true);
  assert.ok((await p.locator('#wordListTitle').innerText()).startsWith('Unit 2 ·'));
  assert.equal(await p.locator('#wordListSub').innerText(), '共 45 词 · 点击单词可定位到该词');
  assert.equal(await p.locator('#wordListBody .word-list-item').count(), 45);
  const targetWl = p.locator('#wordListBody .word-list-item').nth(6);
  const targetWord = (await targetWl.getAttribute('data-wl-word')) || '';
  assert.equal(await targetWl.evaluate((el) => el.classList.contains('current')), false);
  await targetWl.click();
  assert.equal(await p.locator('#wordListModal').isHidden(), true);
  s = await waitForSnapshot(p, (cur) => cur.state.unit === 2 && cur.state.page === 7, '单词列表定位到第 7 词');
  assert.equal(await p.locator('#cards .solo-word').getAttribute('data-word'), targetWord);
  assert.equal(await p.locator('#toast').innerText(), '已定位：' + targetWord);
  // Esc 与关闭按钮都能关闭单词列表弹窗；“全部单元”时列出整册
  await p.locator('#pageInfo').click();
  assert.equal(await p.locator('#wordListModal').isVisible(), true);
  assert.equal(await p.locator('#wordListBody .word-list-item.current').getAttribute('data-wl-word'), targetWord);
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('#wordListModal').isHidden(), true);
  await p.locator('#bookList .book-group[data-book="grade9-vol1"] .unit-btn[data-unit="all"]').click();
  await waitForSnapshot(p, (cur) => cur.state.unit === 'all', '回到全部单元');
  await p.locator('#pageInfo').click();
  assert.ok((await p.locator('#wordListTitle').innerText()).includes('全部单词'));
  assert.equal(await p.locator('#wordListBody .word-list-item').count(), 263);
  await p.locator('#wordListClose').click();
  assert.equal(await p.locator('#wordListModal').isHidden(), true);

  // 设置按钮打开弹窗，原顶栏设置按钮已删除
  assert.equal(await p.locator('#advBtn').count(), 0);
  assert.equal(await p.locator('#advanced').isVisible(), false);
  await p.locator('.side-tab[data-tab="list"]').click();
  await p.locator('.side-tab[data-tab="about"]').click();
  await p.locator('#settingsBtn').click();
  assert.equal(await p.locator('#settingsModal').isVisible(), true);
  assert.equal(await p.locator('#advanced').isVisible(), true);
  assert.equal(await p.locator('#speedSel').isVisible(), true);
  assert.equal(await p.locator('#perPageSel').isVisible(), true);
  await p.locator('#settingsModal').click({ position: { x: 5, y: 5 } });
  assert.equal(await p.locator('#settingsModal').isHidden(), true);

  // 全屏按钮固定在屏幕右下角
  const fsRect = await p.locator('#fsBtn').evaluate((el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return { right: innerWidth - r.right, bottom: innerHeight - r.bottom, position: s.position };
  });
  assert.equal(fsRect.position, 'fixed');
  assert.ok(fsRect.right >= 0 && fsRect.right <= 32, '全屏按钮贴近右边缘');
  assert.ok(fsRect.bottom >= 0 && fsRect.bottom <= 32, '全屏按钮贴近下边缘');
});
