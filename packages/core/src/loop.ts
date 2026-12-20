import type { PlayMode, VocabWord } from './types';

/** 原版 L307。AI 等异常 natural 值不享受任何特判。 */
export function wantFor(w: Pick<VocabWord, 'natural'>): number {
  return w.natural === 2 ? 1 : 2;
}

/** 原版 L308：严格大于才用 end2，否则回退 end。 */
export function stopAtFor(w: Pick<VocabWord, 'end' | 'end2'>): number {
  return typeof w.end2 === 'number' && w.end2 > w.end ? w.end2 : w.end;
}

/** 原版 L309：t >= stopAt + 0.1 才触发补读/换词。 */
export function stopThresholdFor(w: Pick<VocabWord, 'end' | 'end2'>): number {
  return stopAtFor(w) + 0.1;
}

/**
 * 原版 playLoopFrom（L343–L361）的队列选择：
 * 当前 audio unit、当前 filtered、start/end 都为 number。
 */
export function selectLoopWords(
  filtered: readonly VocabWord[],
  audioUnit: number,
): VocabWord[] {
  return filtered.filter(
    (w) =>
      (!audioUnit || w.unit === audioUnit) &&
      typeof w.start === 'number' &&
      typeof w.end === 'number',
  );
}

export function findWordIndex(list: readonly VocabWord[], word: string | null | undefined): number {
  if (!word) return 0;
  const needle = String(word).toLowerCase();
  for (let i = 0; i < list.length; i++) {
    if (list[i].word.toLowerCase() === needle) return i;
  }
  return 0;
}

/** 原版 playUnitFrom 的选词规则：全词表里首个不区分大小写、start 为 number 的词。 */
export function resolvePlayTarget(
  words: readonly VocabWord[],
  word: string | null | undefined,
): VocabWord | null {
  if (!word) return null;
  const needle = String(word).toLowerCase();
  for (const w of words) {
    if (w.word.toLowerCase() === needle && typeof w.start === 'number') return w;
  }
  return null;
}

export interface LoopTickResult {
  /** 按照原版顺序：先做 wait guard，再同步当前词页；render 前应用。 */
  page?: number;
  seekTo?: number;
  pauseForGapMs?: number;
  gapNextStart?: number;
  finished?: boolean;
}

/**
 * 原版 onLoopTime（L299–L342）的纯状态机。
 * 只计算状态与期望副作用（seek/pause/换页/结束），不碰 DOM、计时器或 Audio。
 * 任何一刻 loopPlayed<want 只增一次；seek 后由 waitFor 等待实际时钟进入 ±0.2 秒。
 */
export class WordLoop {
  list: VocabWord[] = [];
  index = 0;
  played = 1;
  active = false;
  waitFor: number | null = null;

  start(list: readonly VocabWord[], word?: string | null): number {
    this.list = [...list];
    this.index = findWordIndex(this.list, word);
    this.played = 1;
    this.waitFor = null;
    this.active = true;
    return this.index;
  }

  stop(): void {
    this.active = false;
    this.waitFor = null;
  }

  /**
   * 对应“gap 计时器到点”：只在仍 active 时设 waitFor 到下一词起点。
   * 设置后播放恢复由调用方执行。
   */
  resumeAfterGap(nextStart: number): boolean {
    if (!this.active) return false;
    this.waitFor = nextStart;
    return true;
  }

  tick(t: number, page: number, wordGap: number): LoopTickResult {
    if (!this.active) return {};
    const w = this.list[this.index];
    if (!w) return {};
    if (this.waitFor !== null) {
      if (Math.abs(t - this.waitFor) < 0.2) this.waitFor = null;
      else return {};
    }
    const result: LoopTickResult = {};
    if (page !== this.index + 1) result.page = this.index + 1;
    const want = wantFor(w);
    const stopAt = stopAtFor(w);
    if (t < stopAt + 0.1) return result;
    if (this.played < want) {
      this.played++;
      this.waitFor = w.start;
      result.seekTo = w.start;
      return result;
    }
    this.index++;
    if (this.index >= this.list.length) {
      this.active = false;
      this.waitFor = null;
      result.finished = true;
      return result;
    }
    this.played = 1;
    const nw = this.list[this.index];
    if (wordGap > 0) {
      result.pauseForGapMs = wordGap * 1000;
      result.gapNextStart = nw.start;
    } else {
      this.waitFor = nw.start;
      result.seekTo = nw.start;
    }
    return result;
  }
}

export type LoopStep = LoopTickResult;

/** 原版 L358：follow 起始页 = loopIndex+1（仅在 perPage=1 的常规跟读中即词序）。 */
export function loopStartPage(m: WordLoop): number {
  return m.index + 1;
}

export function playModeIsLoop(playMode: PlayMode): boolean {
  return playMode === 2;
}
