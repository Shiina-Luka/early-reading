import type { ReadingState, SpeedPreset } from './types';

/** 原网页 L196–L198：休眠自动引擎的速度档；方案 A 下不驱动任何循环。 */
export const SPEEDS: readonly SpeedPreset[] = [
  { sec: 20, px: 24 },
  { sec: 14, px: 42 },
  { sec: 9, px: 66 },
  { sec: 6, px: 100 },
  { sec: 3.5, px: 155 },
];

export const SPEED_LABELS: readonly string[] = ['很慢', '较慢', '适中', '较快', '很快'];
export const PER_PAGE_OPTIONS: readonly number[] = [1, 4, 6, 8, 10];
export const GAP_OPTIONS: readonly number[] = [0, 2, 3, 4];
export const PREFS_KEY = 'morningVocab';
export const APP_VERSION = '1.0.0';
export const TOAST_DURATION_MS = 1800;
export const GAP_THRESHOLD_GRACE_SECONDS = 0.1;

/** 原网页 L199–L203 / L206 的默认值（独立 playMode 由调用方另存）。 */
export function createDefaultState(): ReadingState {
  return {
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
}

export const DEFAULT_STATE: Readonly<ReadingState> = Object.freeze(createDefaultState());
