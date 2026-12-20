/** 生词表（星标单词）：按 book + unit + word 唯一标识，存 localStorage。 */
export interface FavoriteRef {
  book: string;
  unit: number;
  word: string;
}

export const FAVORITES_KEY = 'earlyReadingFavorites';
/** 已查看过的收藏键（生词表红点：有未查看的新收藏时才显示）。 */
export const FAVORITES_SEEN_KEY = 'earlyReadingFavoritesSeen';
export type FavoriteKeyString = string;

export function favoriteKey(ref: FavoriteRef): string {
  return ref.book + '|' + ref.unit + '|' + ref.word.toLowerCase();
}

/** 宽松解析：忽略坏条目与重复项，损坏 JSON 返回空列表（不抛异常）。 */
export function parseFavorites(raw: string | null | undefined): FavoriteRef[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: FavoriteRef[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const v = item as Record<string, unknown>;
    if (typeof v.book !== 'string' || !v.book) continue;
    if (typeof v.unit !== 'number' || !Number.isFinite(v.unit)) continue;
    if (typeof v.word !== 'string' || !v.word) continue;
    const ref: FavoriteRef = { book: v.book, unit: v.unit, word: v.word };
    const key = favoriteKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

export function serializeFavorites(list: readonly FavoriteRef[]): string {
  return JSON.stringify(list.map((x) => ({ book: x.book, unit: x.unit, word: x.word })));
}

/** 宽松解析已查看的收藏键列表；坏 JSON 返回空列表。 */
export function parseSeenFavoriteKeys(raw: string | null | undefined): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (typeof item === 'string' && item) seen.add(item);
  }
  return [...seen];
}

export function serializeSeenFavoriteKeys(keys: Iterable<string>): string {
  return JSON.stringify([...new Set(keys)]);
}

/** 是否存在未查看的新收藏（用于“生词表”标签红点）。 */
export function hasUnreadFavorites(
  list: readonly FavoriteRef[],
  seenKeys: ReadonlySet<string> | readonly string[],
): boolean {
  const seen = seenKeys instanceof Set ? seenKeys : new Set(seenKeys);
  return list.some((x) => !seen.has(favoriteKey(x)));
}

export function isFavorite(list: readonly FavoriteRef[], ref: FavoriteRef): boolean {
  const key = favoriteKey(ref);
  return list.some((x) => favoriteKey(x) === key);
}

/** 切换收藏状态，返回新列表与是否已加入。 */
export function toggleFavorite(
  list: readonly FavoriteRef[],
  ref: FavoriteRef,
): { list: FavoriteRef[]; added: boolean } {
  const key = favoriteKey(ref);
  if (list.some((x) => favoriteKey(x) === key)) {
    return { list: list.filter((x) => favoriteKey(x) !== key), added: false };
  }
  return { list: [...list, { book: ref.book, unit: ref.unit, word: ref.word }], added: true };
}

/** 搜索建议排序：全词命中 → 前缀命中 → 包含 → 释义/音标命中。 */
export function matchScore(word: VocabSearchable, query: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const w = word.word.toLowerCase();
  if (w === q) return 0;
  if (w.startsWith(q)) return 1;
  if (w.includes(q)) return 2;
  const hay = [word.note, ...word.ipa, ...word.defs.flatMap((d) => [d.pos, d.meaning])]
    .join(' ')
    .toLowerCase();
  return hay.includes(q) ? 3 : null;
}

export interface VocabSearchable {
  word: string;
  note: string;
  ipa: string[];
  defs: Array<{ pos: string; meaning: string }>;
}
