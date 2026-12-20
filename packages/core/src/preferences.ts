import { GAP_OPTIONS } from './constants';
import type { PlayMode, PrefsPayload, ReadingState, Theme, ViewMode } from './types';

export interface LoadedPrefs {
  state: ReadingState;
  playMode: PlayMode;
  /** 多册库：上次查看的册 id（缺省/非法时为 undefined）。 */
  book?: string;
  /** 多册库：侧边栏是否折叠。 */
  sidebarCollapsed: boolean;
}

export interface PrefsExtras {
  book?: string;
  sidebarCollapsed?: boolean;
}

/**
 * 原版 loadPrefs（L366–L377）只做宽松校验：字符串仅判 truthy、数值仅判 typeof number。
 * 为保留“损坏 JSON 不崩、缺字段回落默认”的行为，这里不额外收紧。
 * book / sidebarCollapsed 为多册版新增的可选字段，缺省不影响原字段。
 */
export function loadPrefs(raw: string | null | undefined): LoadedPrefs {
  const state: ReadingState = {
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
  };
  let playMode: PlayMode = 1;
  let book: string | undefined;
  let sidebarCollapsed = false;
  try {
    const p = JSON.parse(raw || '{}') as Record<string, unknown>;
    if (p.theme) state.theme = p.theme as Theme;
    if (typeof p.scale === 'number') state.scale = p.scale;
    if (p.perPage) state.perPage = p.perPage as number;
    if (p.mode) state.mode = p.mode as ViewMode;
    if (typeof p.speedIdx === 'number') state.speedIdx = p.speedIdx;
    if (p.playmode === 2) playMode = 2;
    if (typeof p.wordGap === 'number' && GAP_OPTIONS.includes(p.wordGap)) state.wordGap = p.wordGap;
    if (typeof p.book === 'string' && p.book) book = p.book;
    if (typeof p.sidebarCollapsed === 'boolean') sidebarCollapsed = p.sidebarCollapsed;
  } catch {
    // 原版静默处理损坏 JSON / null / 非对象值；上面已建立默认值。
  }
  return { state, playMode, book, sidebarCollapsed };
}

/** 原版 savePrefs（L378–L383）的字段顺序与形状；多册字段仅在提供时追加在末尾。 */
export function serializePrefs(state: ReadingState, playMode: PlayMode, extras?: PrefsExtras): string {
  const payload: PrefsPayload = {
    theme: state.theme,
    scale: state.scale,
    perPage: state.perPage,
    mode: state.mode,
    speedIdx: state.speedIdx,
    playmode: playMode,
    wordGap: state.wordGap,
  };
  if (extras?.book) payload.book = extras.book;
  if (typeof extras?.sidebarCollapsed === 'boolean') payload.sidebarCollapsed = extras.sidebarCollapsed;
  return JSON.stringify(payload);
}

export function parsePrefs(raw: string | null | undefined): PrefsPayload | null {
  try {
    return JSON.parse(raw || '{}') as PrefsPayload;
  } catch {
    return null;
  }
}

export function acceptsGap(n: number): boolean {
  return GAP_OPTIONS.includes(n);
}
