import { GAP_OPTIONS } from './constants';
import type { PlayMode, PrefsPayload, ReadingState, Theme, ViewMode } from './types';

/**
 * 原版 loadPrefs（L366–L377）只做宽松校验：字符串仅判 truthy、数值仅判 typeof number。
 * 为保留“损坏 JSON 不崩、缺字段回落默认”的行为，这里不额外收紧。
 */
export function loadPrefs(raw: string | null | undefined): { state: ReadingState; playMode: PlayMode } {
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
  try {
    const p = JSON.parse(raw || '{}') as Record<string, unknown>;
    if (p.theme) state.theme = p.theme as Theme;
    if (typeof p.scale === 'number') state.scale = p.scale;
    if (p.perPage) state.perPage = p.perPage as number;
    if (p.mode) state.mode = p.mode as ViewMode;
    if (typeof p.speedIdx === 'number') state.speedIdx = p.speedIdx;
    if (p.playmode === 2) playMode = 2;
    if (typeof p.wordGap === 'number' && GAP_OPTIONS.includes(p.wordGap)) state.wordGap = p.wordGap;
  } catch {
    // 原版静默处理损坏 JSON / null / 非对象值；上面已建立默认值。
  }
  return { state, playMode };
}

/** 原版 savePrefs（L378–L383）的字段顺序与形状。 */
export function serializePrefs(state: ReadingState, playMode: PlayMode): string {
  const payload: PrefsPayload = {
    theme: state.theme,
    scale: state.scale,
    perPage: state.perPage,
    mode: state.mode,
    speedIdx: state.speedIdx,
    playmode: playMode,
    wordGap: state.wordGap,
  };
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
