/** 教材包数据模型：与阶段 1 提取的 vocab.json 一一对应。 */
export interface Definition {
  pos: string;
  meaning: string;
}

export interface VocabWord {
  unit: number;
  section: string;
  word: string;
  ipa: string[];
  star: boolean;
  page: number;
  note: string;
  defs: Definition[];
  start: number;
  end: number;
  natural: number;
  end2: number;
}

export interface VocabMeta {
  book: string;
  source: string;
  ipa_note: string;
  units: Array<{ id: number; title: string }>;
}

export interface VocabData {
  meta: VocabMeta;
  words: VocabWord[];
}

export interface PackUnit {
  id: number;
  title: string;
  audio: string;
  bytes: number;
  sha256: string;
  wordCount: number;
}

export interface PackManifest {
  schema: number;
  id: string;
  grade: number;
  volume: string;
  scope: string;
  vocab: string;
  units: PackUnit[];
}

/** 主进程从安装目录读出的单册教材包；audioUrls 是按逻辑 unit 生成的自定义协议 URL。 */
export interface BookPayload {
  vocab: VocabData;
  pack: PackManifest;
  audioUrls: Record<string, string>;
}

/** 单册 payload（Android 桥与旧调用方沿用）。 */
export interface BootstrapPayload extends BookPayload {
  e2e: boolean;
}

/** 桌面多册库：books 按年级/册次排好序。 */
export interface LibraryPayload {
  books: BookPayload[];
  e2e: boolean;
}

export type ViewMode = 'page' | 'scroll';
export type Theme = 'light' | 'dark';
export type PlayMode = 1 | 2;
export type UnitSelection = 'all' | number;

export interface ReadingState {
  unit: UnitSelection;
  query: string;
  mode: ViewMode;
  page: number;
  perPage: number;
  auto: boolean;
  speedIdx: number;
  scale: number;
  theme: Theme;
  follow: boolean;
  wordGap: number;
}

export interface SpeedPreset {
  sec: number;
  px: number;
}

export interface PrefsPayload {
  theme: Theme;
  scale: number;
  perPage: number;
  mode: ViewMode;
  speedIdx: number;
  playmode: PlayMode;
  wordGap: number;
  /** 可选：当前册 id（多册库）。 */
  book?: string;
  /** 可选：侧边栏折叠状态。 */
  sidebarCollapsed?: boolean;
}
