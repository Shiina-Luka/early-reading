import type {
  BootstrapPayload,
  PackManifest,
  PlayMode,
  ReadingState,
  UnitSelection,
  VocabData,
  VocabWord,
} from './types';
import { SPEEDS } from './constants';

/** 原版 filtered（L433–L442）的字段顺序与匹配规则。 */
export function filterWords(words: readonly VocabWord[], unit: UnitSelection, query: string): VocabWord[] {
  const q = query.trim().toLowerCase();
  return words.filter((e) => {
    if (unit !== 'all' && e.unit !== unit) return false;
    if (!q) return true;
    const parts: string[] = [e.word, e.note, e.section, String(e.page), ...e.ipa];
    e.defs.forEach((d) => {
      parts.push(d.pos, d.meaning);
    });
    return parts.join(' ').toLowerCase().indexOf(q) >= 0;
  });
}

export function totalPages(listLength: number, perPage: number): number {
  return Math.max(1, Math.ceil(listLength / perPage));
}

export interface PageView {
  list: VocabWord[];
  total: number;
  slice: VocabWord[];
  solo: boolean;
}

/**
 * 原版 render（L574–L583）的切片规则。page 超出总页数时只向下夹到 total；
 * 滚动模式忽略 page/perPage，返回整个 filtered 列表。
 */
export function computeView(state: ReadingState, list: VocabWord[]): PageView {
  const total = state.mode === 'page' ? totalPages(list.length, state.perPage) : 1;
  if (state.page > total) state.page = total;
  const slice =
    state.mode === 'page'
      ? list.slice((state.page - 1) * state.perPage, state.page * state.perPage)
      : list;
  const solo = state.mode === 'page' && state.perPage === 1 && slice.length === 1;
  return { list, total, slice, solo };
}

export function currentSlice(state: ReadingState, list: VocabWord[]): VocabWord[] {
  if (state.mode === 'scroll') return list;
  const start = (state.page - 1) * state.perPage;
  return list.slice(start, start + state.perPage);
}

export function pageInfo(state: ReadingState, view: PageView): string {
  if (state.mode === 'page') {
    return '第 ' + state.page + ' / ' + view.total + (view.solo ? ' 词' : ' 页');
  }
  return '连续滚动 · ' + view.list.length + ' 词';
}

export function resultCount(wordsLength: number, filteredLength: number): string {
  return '共 ' + wordsLength + ' 词 · 当前 ' + filteredLength + ' 词';
}

export function documentTitle(state: ReadingState, q: string, bookLabel = '', unitRange = '1–6'): string {
  const unitText = state.unit === 'all' ? 'Unit ' + unitRange : 'Unit ' + state.unit;
  const base = (bookLabel ? bookLabel + ' · ' : '') + unitText + ' · 早读跟读词汇';
  return base + (q ? ' · 搜索「' + q + '」' : '');
}

const GRADE_LABELS: Record<number, string> = {
  1: '一年级',
  2: '二年级',
  3: '三年级',
  4: '四年级',
  5: '五年级',
  6: '六年级',
  7: '七年级',
  8: '八年级',
  9: '九年级',
};

/** 册标签，如 “九年级上册”；未知年级回落到 “7年级上册”。 */
export function bookLabel(pack: Pick<PackManifest, 'grade' | 'volume'>): string {
  const grade = GRADE_LABELS[pack.grade] ?? pack.grade + '年级';
  return grade + (pack.volume || '');
}

/** 单元范围标签：连续则 “1–6” / “7–12”，否则用顿号连接。 */
export function unitRangeLabel(units: ReadonlyArray<{ id: number }>): string {
  const ids = units.map((u) => u.id).sort((a, b) => a - b);
  if (!ids.length) return '';
  const contiguous = ids.every((id, i) => i === 0 || id === ids[i - 1] + 1);
  if (contiguous) return ids.length === 1 ? String(ids[0]) : ids[0] + '–' + ids[ids.length - 1];
  return ids.join('、');
}

export function escapeHtml(s: unknown): string {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => {
    const table: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return table[c];
  });
}

/** 原版 hl（L422–L428）：先转义，再以大小写不敏感正则标 <mark>；坏正则原样返回。 */
export function highlight(s: unknown, q: string): string {
  const t = escapeHtml(s);
  if (!q) return t;
  let re: RegExp;
  try {
    re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  } catch {
    return t;
  }
  return t.replace(re, (m) => '<mark>' + m + '</mark>');
}

export interface UnitButtonModel {
  key: 'all' | number;
  heading: string;
  detail: string;
  active: boolean;
}

/** 原版 buildUnitBar（L556–L573）的数据部分；不写死任何词数。 */
export function buildUnitModels(data: VocabData, selected: UnitSelection): UnitButtonModel[] {
  const counts = new Map<number, number>();
  data.words.forEach((e) => counts.set(e.unit, (counts.get(e.unit) || 0) + 1));
  return [
    {
      key: 'all',
      heading: '全部单元',
      detail: data.words.length + ' 词 · 顺序跟读',
      active: selected === 'all',
    },
    ...data.meta.units.map((u) => ({
      key: u.id,
      heading: 'Unit ' + u.id,
      detail: escapeHtml(u.title) + ' · ' + (counts.get(u.id) || 0) + ' 词',
      active: selected === u.id,
    })),
  ];
}

export interface ScaleVariables {
  [key: string]: string;
  '--fs-word': string;
  '--fs-ipa': string;
  '--fs-def': string;
  '--fs-meta': string;
  '--fs-note': string;
  '--fs-btn': string;
  '--fs-solo': string;
  '--fs-solo-ipa': string;
  '--fs-solo-def': string;
}

/** 原版 applyScale（L402–L416）逐变量复写。 */
export function computeScaleVariables(innerWidth: number, innerHeight: number, scale: number): ScaleVariables {
  const w = innerWidth;
  const hf = Math.min(1, Math.max(0.7, innerHeight / 900));
  function c(min: number, vwv: number, max: number): string {
    return Math.round(Math.min(max, Math.max(min, (w * vwv) / 100)) * scale * hf) + 'px';
  }
  return {
    '--fs-word': c(38, 4.7, 88),
    '--fs-ipa': c(22, 2.35, 44),
    '--fs-def': c(24, 2.7, 48),
    '--fs-meta': c(12, 0.95, 17),
    '--fs-note': c(13, 1.05, 19),
    '--fs-btn': c(12, 0.9, 16),
    '--fs-solo': c(70, 10.4, 220),
    '--fs-solo-ipa': c(28, 3.05, 62),
    '--fs-solo-def': c(26, 2.95, 58),
  };
}

export function nextScale(current: number, direction: -1 | 1): number {
  if (direction < 0) return Math.max(0.7, Math.round((current - 0.1) * 10) / 10);
  return Math.min(1.6, Math.round((current + 0.1) * 10) / 10);
}

/** 原版 currentWordByTime（L263–L272）的匹配窗口。 */
export function wordIndexAtTime(
  list: readonly VocabWord[],
  audioUnit: number,
  t: number,
): number | null {
  let found: number | null = null;
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    if (audioUnit && w.unit !== audioUnit) continue;
    if (typeof w.start !== 'number') continue;
    if (t + 0.08 >= w.start && t < w.end + 0.15) found = i;
  }
  return found;
}

export interface FavoriteButtonModel {
  key: string;
  on: boolean;
}

const FAV_ICON_OFF = '☆';
const FAV_ICON_ON = '★';

/** 生词表星标按钮：卡片左下角（普通卡与每页1词卡共用）。 */
export function favButtonHtml(fav: FavoriteButtonModel, extraClass = ''): string {
  const label = fav.on ? '已收藏，点击移出生词表' : '加入生词表';
  return (
    '<button class="fav-btn' +
    (fav.on ? ' on' : '') +
    (extraClass ? ' ' + extraClass : '') +
    '" type="button" data-fav="' +
    escapeHtml(fav.key) +
    '" aria-pressed="' +
    (fav.on ? 'true' : 'false') +
    '" aria-label="' +
    label +
    '" title="' +
    label +
    '"><span class="fav-ico" aria-hidden="true">' +
    (fav.on ? FAV_ICON_ON : FAV_ICON_OFF) +
    '</span><span class="fav-text">' +
    (fav.on ? '已收藏' : '收藏') +
    '</span></button>'
  );
}

export interface CardModelOptions {
  query: string;
  follow: boolean;
  favorite?: FavoriteButtonModel;
}

/** 原版 cardHTML（L449–L470）逐字复写；普通卡的序号是当前切片内的 i+1。 */
export function cardHtml(e: VocabWord, i: number, q: string, favorite?: FavoriteButtonModel): string {
  const ipaHtml = e.ipa
    .map((x, k) =>
      k === 0
        ? '<span class="ipa-main">' + highlight(x, q) + '</span>'
        : '<span class="ipa-alt">又读 ' + highlight(x, q) + '</span>',
    )
    .join('');
  const defs = e.defs
    .map(
      (d) =>
        '<div class="def"><span class="pos">' +
        highlight(d.pos, q) +
        '</span><span class="meaning">' +
        highlight(d.meaning, q) +
        '</span></div>',
    )
    .join('');
  return (
    '<article class="card">' +
    '<div class="card-head"><span class="idx">' +
    String(i + 1).padStart(2, '0') +
    '</span>' +
    '<span class="section">' +
    escapeHtml(e.section) +
    '</span>' +
    '<span class="pg">课本 P' +
    e.page +
    '</span></div>' +
    '<div class="word-row"><span class="word" data-word="' +
    escapeHtml(e.word) +
    '">' +
    highlight(e.word, q) +
    '</span>' +
    (e.star ? '<span class="star">∗ 小学已学</span>' : '') +
    '<button class="speak" type="button" data-word="' +
    escapeHtml(e.word) +
    '">朗读</button></div>' +
    '<div class="ipa">' +
    ipaHtml +
    '</div>' +
    '<div class="defs">' +
    defs +
    '</div>' +
    (e.note ? '<div class="note">备注：' + escapeHtml(e.note) + '</div>' : '') +
    (favorite ? '<div class="card-foot">' + favButtonHtml(favorite) + '</div>' : '') +
    '</article>'
  );
}

/** 原版 soloHTML（L472–L496）；favorite 存在时在卡片左下角渲染星标按钮。 */
export function soloHtml(
  e: VocabWord,
  globalIdx: number,
  total: number,
  q: string,
  follow: boolean,
  favorite?: FavoriteButtonModel,
): string {
  const ipaHtml = e.ipa
    .map((x, k) =>
      k === 0 ? highlight(x, q) : '<span class="ipa-alt">又读 ' + highlight(x, q) + '</span>',
    )
    .join('');
  const defs = e.defs
    .map(
      (d) =>
        '<div class="solo-def"><span class="pos">' +
        highlight(d.pos, q) +
        '</span><span class="meaning">' +
        highlight(d.meaning, q) +
        '</span></div>',
    )
    .join('');
  const shrink = Math.min(1, 15 / Math.max(15, e.word.length));
  return (
    '<article class="solo-card' +
    (follow ? ' following' : '') +
    '">' +
    '<div class="solo-meta"><span>第 <b>' +
    (globalIdx + 1) +
    '</b> / ' +
    total +
    ' 词</span>' +
    '<span>Unit ' +
    e.unit +
    '</span><span>' +
    escapeHtml(e.section) +
    '</span><span>课本 P' +
    e.page +
    '</span>' +
    (e.star ? '<span>∗ 小学已学二级词</span>' : '') +
    '</div>' +
    '<div class="solo-word" style="--word-shrink:' +
    shrink.toFixed(2) +
    '" data-word="' +
    escapeHtml(e.word) +
    '">' +
    highlight(e.word, q) +
    '</div>' +
    '<div class="solo-ipa">' +
    ipaHtml +
    '</div>' +
    '<div class="solo-defs">' +
    defs +
    '</div>' +
    (e.note ? '<div class="solo-note">备注：' + escapeHtml(e.note) + '</div>' : '') +
    '<div class="solo-actions">' +
    '<button type="button" data-word="' +
    escapeHtml(e.word) +
    '">▶ 再读一遍</button>' +
    '<button type="button" id="soloFollow" class="' +
    (follow ? 'on' : '') +
    '">' +
    (follow ? '■ 停止跟读' : '▶ 开始跟读') +
    '</button>' +
    '<button type="button" id="soloPrev">◀ 上一个词</button>' +
    '<button type="button" id="soloNext">下一个词 ▶</button>' +
    '</div>' +
    (favorite ? favButtonHtml(favorite, 'solo-fav-btn') : '') +
    '</article>'
  );
}

export function playModeLabel(playMode: PlayMode): string {
  return playMode === 1 ? '整段念' : '逐词×2';
}

export function playModeTitle(playMode: PlayMode): string {
  return playMode === 1
    ? '当前：整段按原音频念。点击切换为逐词补足两遍'
    : '当前：原音频读一遍的词补读一遍，已读两遍的不重复。点击切换为整段念';
}

export function playModeToast(playMode: PlayMode): string {
  return playMode === 1
    ? '整段按原音频念'
    : '原音频只读一遍的词补读一遍，已读两遍的不重复';
}

/** 第一阶段确认的映射：U2 用规范 unit2，U3 用规范 unit3；此处只依赖 pack。 */
export function validatePackAndVocab(payload: BootstrapPayload): string[] {
  const errors: string[] = [];
  const { pack, vocab, audioUrls } = payload;
  if (!pack || !vocab || !Array.isArray(vocab.words) || !Array.isArray(pack.units)) {
    return ['bootstrap shape invalid'];
  }
  if (vocab.words.length === 0) errors.push('empty vocab');
  if (pack.units.length === 0) errors.push('empty pack units');
  const ids = new Set<number>();
  for (const u of pack.units) {
    if (ids.has(u.id)) errors.push('duplicate pack unit ' + u.id);
    ids.add(u.id);
    if (!audioUrls[String(u.id)]) errors.push('missing audio URL for unit ' + u.id);
    if (!/^audio\/unit\d{1,2}\.mp3$/.test(u.audio)) errors.push('non-normalized audio path for unit ' + u.id);
    const count = vocab.words.filter((w) => w.unit === u.id).length;
    if (count !== u.wordCount) errors.push('word count mismatch for unit ' + u.id);
  }
  for (const u of vocab.meta.units) {
    const p = pack.units.find((x) => x.id === u.id);
    if (!p || p.title !== u.title) errors.push('unit title mismatch for ' + u.id);
  }
  for (const u of pack.units) {
    if (!vocab.meta.units.some((x) => x.id === u.id)) errors.push('missing vocab meta unit ' + u.id);
  }
  const unknown = vocab.words.find((w) => !ids.has(w.unit));
  if (unknown) errors.push('word unit not in pack: ' + unknown.unit);
  return errors;
}

export function speedFor(index: number) {
  return SPEEDS[index];
}

export type { PackManifest };
