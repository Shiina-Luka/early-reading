import {
  APP_VERSION,
  bookLabel,
  buildUnitModels,
  cardHtml,
  computeScaleVariables,
  computeView,
  createDefaultState,
  currentSlice as sliceForState,
  documentTitle,
  escapeHtml,
  FAVORITES_KEY,
  FAVORITES_SEEN_KEY,
  favoriteKey,
  filterWords,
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
  PREFS_KEY,
  resultCount,
  selectLoopWords,
  serializeFavorites,
  serializePrefs,
  serializeSeenFavoriteKeys,
  soloHtml,
  stopThresholdFor,
  TOAST_DURATION_MS,
  toggleFavorite,
  totalPages,
  unitRangeLabel,
  wantFor,
  WordLoop,
  wordIndexAtTime,
} from '@early-reading/core';
import type {
  BookPayload,
  FavoriteRef,
  LibraryPayload,
  PlayMode,
  ReadingState,
  Theme,
  UnitSelection,
  ViewMode,
  VocabData,
  VocabWord,
} from '@early-reading/core';
import { HtmlAudioAdapter } from '@early-reading/audio';
import type { AudioPort } from '@early-reading/audio';
import type { TestSnapshot } from './global';

function $<T extends Element>(selector: string): T {
  const el = document.querySelector(selector);
  if (!el) throw new Error('Missing UI element: ' + selector);
  return el as T;
}

function escapeAttr(s: unknown): string {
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

/** 侧边栏标签页 */
type SideTab = 'list' | 'stars' | 'about';

interface SearchHit {
  bookId: string;
  bookLabel: string;
  unit: number;
  word: string;
  meaning: string;
  score: number;
}

/**
 * 桌面控制器：对应原网页 <script> 的状态、事件与时间逻辑。
 * 纯规则在 @early-reading/core；声音唯一出入口是 AudioPort（桌面为 HtmlAudioAdapter）。
 */
class ReadingApp {
  private state: ReadingState = createDefaultState();
  private playMode: PlayMode = 1;
  private readonly books: BookPayload[];
  private activeBookId = '';
  private data: VocabData;
  private words: VocabWord[];
  private audioUrls: Record<string, string>;
  private sidebarCollapsed = false;
  private readonly openBooks = new Set<string>();
  private favorites: FavoriteRef[] = [];
  private seenFavorites = new Set<string>();
  private activeTab: SideTab = 'list';
  private readonly supportsFullscreen = window.earlyReading.supportsFullscreen !== false;
  private targetTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly audio: AudioPort;
  private readonly loop = new WordLoop();
  private playing = false;
  private loopRaf: number | null = null;
  private gapTimer: ReturnType<typeof setTimeout> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private playRequestId = 0;
  private loopEpoch = 0;

  private readonly prevBtn = $<HTMLButtonElement>('#prevBtn');
  private readonly nextBtn = $<HTMLButtonElement>('#nextBtn');
  private readonly pageInfoEl = $<HTMLButtonElement>('#pageInfo');
  private readonly resultCountEl = $<HTMLSpanElement>('#resultCount');
  private readonly autoBtn = $<HTMLButtonElement>('#autoBtn');
  private readonly modeBtn = $<HTMLButtonElement>('#modeBtn');
  private readonly followBtn = $<HTMLButtonElement>('#followBtn');
  private readonly settingsBtn = $<HTMLButtonElement>('#settingsBtn');
  private readonly settingsModal = $<HTMLDivElement>('#settingsModal');
  private readonly settingsClose = $<HTMLButtonElement>('#settingsClose');
  private readonly sideTabs = $<HTMLDivElement>('#sideTabs');
  private readonly panels = Array.from(document.querySelectorAll<HTMLElement>('[data-panel]'));
  private readonly starList = $<HTMLDivElement>('#starList');
  private readonly favDot = $<HTMLSpanElement>('#favDot');
  private readonly favCountText = $<HTMLSpanElement>('#favCountText');
  private readonly wordListModal = $<HTMLDivElement>('#wordListModal');
  private readonly wordListTitle = $<HTMLHeadingElement>('#wordListTitle');
  private readonly wordListSub = $<HTMLSpanElement>('#wordListSub');
  private readonly wordListBody = $<HTMLDivElement>('#wordListBody');
  private readonly wordListClose = $<HTMLButtonElement>('#wordListClose');
  private readonly wordSearch = $<HTMLInputElement>('#wordSearch');
  private readonly searchResults = $<HTMLDivElement>('#searchResults');
  private readonly searchWrap = $<HTMLDivElement>('#searchWrap');
  private readonly githubLink = $<HTMLButtonElement>('#githubLink');
  private readonly modePage = $<HTMLButtonElement>('#modePage');
  private readonly modeScroll = $<HTMLButtonElement>('#modeScroll');
  private readonly speedSel = $<HTMLSelectElement>('#speedSel');
  private readonly perPageSel = $<HTMLSelectElement>('#perPageSel');
  private readonly fontMinus = $<HTMLButtonElement>('#fontMinus');
  private readonly fontPlus = $<HTMLButtonElement>('#fontPlus');
  private readonly themeBtn = $<HTMLButtonElement>('#themeBtn');
  private readonly fsBtn = $<HTMLButtonElement>('#fsBtn');
  private readonly sidebar = $<HTMLElement>('#sidebar');
  private readonly bookList = $<HTMLElement>('#bookList');
  private readonly sidebarToggle = $<HTMLButtonElement>('#sidebarToggle');
  private readonly brandTitle = $<HTMLDivElement>('#brandTitle');
  private readonly brandSub = $<HTMLDivElement>('#brandSub');
  private readonly stage = $<HTMLElement>('#stage');
  private readonly cards = $<HTMLDivElement>('#cards');
  private readonly empty = $<HTMLDivElement>('#empty');
  private readonly progressBar = $<HTMLDivElement>('#progressBar');
  private readonly toastEl = $<HTMLDivElement>('#toast');
  private readonly gapButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.gap-btn'));

  constructor(payload: LibraryPayload) {
    if (!payload.books.length) throw new Error('No books in bootstrap payload');
    this.books = payload.books;
    const initial = this.books[this.books.length - 1];
    this.data = initial.vocab;
    this.words = initial.vocab.words;
    this.audioUrls = initial.audioUrls;
    this.activeBookId = initial.pack.id;
    this.audio = new HtmlAudioAdapter();

    this.audio.on('timeupdate', () => this.onAudioTime());
    this.audio.on('ended', () => this.onAudioEnded());
    this.audio.on('pause', () => {
      this.playing = false;
      this.syncPlayBtn();
    });
    this.audio.on('play', () => {
      this.playing = true;
      this.syncPlayBtn();
      if (this.loop.active) this.startLoopTick();
    });
  }

  init(): void {
    this.bindEvents();
    this.loadFavorites();
    this.loadSeenFavorites();
    if (!this.supportsFullscreen) {
      this.fsBtn.hidden = true;
      document.body.classList.add('no-fs');
    }
    document.querySelectorAll<HTMLElement>('[data-version]').forEach((el) => {
      el.textContent = 'v' + APP_VERSION;
    });
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(PREFS_KEY);
    } catch {
      raw = null;
    }
    const loaded = loadPrefs(raw);
    this.state = loaded.state;
    this.playMode = loaded.playMode;
    this.sidebarCollapsed = loaded.sidebarCollapsed;
    // 窄屏（Android 竖屏/小窗）首次启动默认收起抽屉，避免侧边栏盖住单词卡。
    if (!(typeof raw === 'string' && raw.includes('"sidebarCollapsed"')) && this.isNarrowLayout()) {
      this.sidebarCollapsed = true;
    }
    const initial = this.bookById(loaded.book) ?? this.defaultBook();
    this.applyBook(initial);
    this.openBooks.add(initial.pack.id);
    this.applySidebarCollapsed();
    this.setPlayMode(this.playMode);
    this.setGap(this.state.wordGap);
    document.body.setAttribute('data-theme', this.state.theme);
    this.themeBtn.textContent = this.state.theme === 'dark' ? '日间模式' : '夜间模式';
    this.speedSel.value = String(this.state.speedIdx);
    this.perPageSel.value = String(this.state.perPage);
    this.followBtn.textContent = '▶ 跟读';
    this.applyScale();
    this.buildSidebar();
    this.buildStarList();
    this.setSidebarTab('list');
    this.render();
    this.autoBtn.textContent = '▶ 播放';
  }

  // ------------------------------------------------------------------
  // 生词表（星标单词）：独立 localStorage 键，不改动原偏好结构
  // ------------------------------------------------------------------

  private loadFavorites(): void {
    try {
      this.favorites = parseFavorites(localStorage.getItem(FAVORITES_KEY));
    } catch {
      this.favorites = [];
    }
  }

  private saveFavorites(): void {
    try {
      localStorage.setItem(FAVORITES_KEY, serializeFavorites(this.favorites));
    } catch {
      // 本地存储不可用时静默（与偏好保存一致）。
    }
  }

  private loadSeenFavorites(): void {
    try {
      this.seenFavorites = new Set(parseSeenFavoriteKeys(localStorage.getItem(FAVORITES_SEEN_KEY)));
    } catch {
      this.seenFavorites = new Set();
    }
  }

  private saveSeenFavorites(): void {
    try {
      localStorage.setItem(FAVORITES_SEEN_KEY, serializeSeenFavoriteKeys(this.seenFavorites));
    } catch {
      // 本地存储不可用时静默（与偏好保存一致）。
    }
  }

  /** 生词表标签红点：只有存在“尚未点开查看过”的收藏时才显示。 */
  private updateFavDot(): void {
    this.favDot.hidden = !hasUnreadFavorites(this.favorites, this.seenFavorites);
  }

  /** 打开生词表标签时，把当前所有收藏标为已查看，红点消失。 */
  private markFavoritesSeen(): void {
    let changed = false;
    for (const ref of this.favorites) {
      const key = favoriteKey(ref);
      if (!this.seenFavorites.has(key)) {
        this.seenFavorites.add(key);
        changed = true;
      }
    }
    if (changed) this.saveSeenFavorites();
    this.updateFavDot();
  }

  private favKeyFor(e: VocabWord): string {
    return favoriteKey({ book: this.activeBookId, unit: e.unit, word: e.word });
  }

  private isFavWord(e: VocabWord): boolean {
    return isFavorite(this.favorites, { book: this.activeBookId, unit: e.unit, word: e.word });
  }

  private favModel(e: VocabWord): { key: string; on: boolean } {
    return { key: this.favKeyFor(e), on: this.isFavWord(e) };
  }

  private toggleFavKey(key: string, bookId: string, unit: number, word: string): boolean {
    if (!key) return false;
    const result = toggleFavorite(this.favorites, { book: bookId, unit, word });
    this.favorites = result.list;
    this.saveFavorites();
    if (!result.added) {
      this.seenFavorites.delete(key);
      this.saveSeenFavorites();
    }
    this.syncFavButtons();
    this.buildStarList();
    if (result.added && this.activeTab === 'stars') this.markFavoritesSeen();
    this.toast(result.added ? '已加入生词表：' + word : '已移出生词表：' + word);
    return result.added;
  }

  private syncFavButtons(): void {
    this.cards.querySelectorAll<HTMLButtonElement>('.fav-btn').forEach((btn) => {
      const key = btn.getAttribute('data-fav') || '';
      const on = this.favorites.some((f) => favoriteKey(f) === key);
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
      const label = on ? '已收藏，点击移出生词表' : '加入生词表';
      btn.setAttribute('aria-label', label);
      btn.title = label;
      const ico = btn.querySelector('.fav-ico');
      const text = btn.querySelector('.fav-text');
      if (ico) ico.textContent = on ? '★' : '☆';
      if (text) text.textContent = on ? '已收藏' : '收藏';
    });
  }

  private buildStarList(): void {
    const rows: string[] = [];
    let total = 0;
    const list = this.favorites.slice().reverse();
    for (const ref of list) {
      const book = this.bookById(ref.book);
      if (!book) continue;
      const word = book.vocab.words.find(
        (w) => w.unit === ref.unit && w.word.toLowerCase() === ref.word.toLowerCase(),
      );
      if (!word) continue;
      total++;
      const key = favoriteKey(ref);
      const pos = word.defs[0]?.pos || '';
      const meaning = word.defs[0]?.meaning || '';
      const ipa = word.ipa[0] || '';
      rows.push(
        '<div class="star-item" role="button" tabindex="0" data-star-book="' +
          escapeAttr(ref.book) +
          '" data-star-unit="' +
          ref.unit +
          '" data-star-word="' +
          escapeAttr(ref.word) +
          '"><div class="star-main"><div class="star-word-row"><b class="star-word">' +
          escapeHtml(ref.word) +
          '</b><span class="star-ipa">' +
          escapeHtml(ipa) +
          '</span></div><div class="star-meta">' +
          escapeHtml(bookLabel(book.pack)) +
          ' · Unit ' +
          ref.unit +
          ' · ' +
          escapeHtml(pos) +
          ' ' +
          escapeHtml(meaning) +
          '</div></div>' +
          '<button class="fav-btn star-remove on" type="button" data-fav="' +
          escapeAttr(key) +
          '" data-star-book="' +
          escapeAttr(ref.book) +
          '" data-star-unit="' +
          ref.unit +
          '" data-star-word="' +
          escapeAttr(ref.word) +
          '" aria-label="移出生词表" title="移出生词表"><span class="fav-ico" aria-hidden="true">★</span></button></div>',
      );
    }
    this.starList.innerHTML = rows.length
      ? rows.join('')
      : '<div class="star-empty"><span aria-hidden="true">☆</span><b>还没有生词</b><small>点击单词卡片左下角的星标，把不熟的词收进来。</small></div>';
    this.favCountText.textContent = total ? '共 ' + total + ' 词' : '';
    this.updateFavDot();
  }

  private setSidebarTab(tab: SideTab): void {
    this.activeTab = tab;
    this.sideTabs.querySelectorAll<HTMLButtonElement>('.side-tab').forEach((btn) => {
      const on = btn.getAttribute('data-tab') === tab;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', String(on));
    });
    this.panels.forEach((panel) => {
      panel.hidden = panel.getAttribute('data-panel') !== tab;
    });
    if (tab === 'stars') {
      this.buildStarList();
      this.markFavoritesSeen();
    }
  }

  // ------------------------------------------------------------------
  // 设置弹窗
  // ------------------------------------------------------------------

  private openSettings(): void {
    if (!this.settingsModal.hidden) return;
    this.settingsModal.hidden = false;
    document.body.classList.add('modal-open');
    this.settingsClose.focus();
  }

  private closeSettings(): void {
    if (this.settingsModal.hidden) return;
    this.settingsModal.hidden = true;
    document.body.classList.remove('modal-open');
    this.settingsBtn.focus();
  }

  // ------------------------------------------------------------------
  // 搜索定位
  // ------------------------------------------------------------------

  private searchBooks(query: string): SearchHit[] {
    const q = query.trim();
    if (!q) return [];
    const hits: SearchHit[] = [];
    for (const book of this.books) {
      let order = 0;
      for (const w of book.vocab.words) {
        const score = matchScore(w, q);
        if (score !== null) {
          hits.push({
            bookId: book.pack.id,
            bookLabel: bookLabel(book.pack),
            unit: w.unit,
            word: w.word,
            meaning: (w.defs[0]?.pos ? w.defs[0].pos + ' ' : '') + (w.defs[0]?.meaning || ''),
            score: score * 100000 + order,
          });
        }
        order++;
      }
    }
    hits.sort((a, b) => a.score - b.score);
    return hits.slice(0, 8);
  }

  private renderSearchResults(): void {
    const q = this.wordSearch.value.trim();
    if (!q) {
      this.searchResults.hidden = true;
      this.searchResults.innerHTML = '';
      return;
    }
    const hits = this.searchBooks(q);
    this.searchResults.innerHTML = hits.length
      ? hits
          .map(
            (h) =>
              '<button class="search-hit" type="button" data-book="' +
              escapeAttr(h.bookId) +
              '" data-unit="' +
              h.unit +
              '" data-word="' +
              escapeAttr(h.word) +
              '"><span class="search-hit-word"><b>' +
              highlight(h.word, q) +
              '</b><small>' +
              escapeHtml(h.bookLabel) +
              ' · Unit ' +
              h.unit +
              '</small></span><span class="search-hit-def">' +
              escapeHtml(h.meaning) +
              '</span></button>',
          )
          .join('')
      : '<div class="search-empty">没有找到匹配的单词</div>';
    this.searchResults.hidden = false;
  }

  private clearSearch(): void {
    this.wordSearch.value = '';
    this.searchResults.hidden = true;
    this.searchResults.innerHTML = '';
  }

  private locateWord(bookId: string, unit: number, word: string): boolean {
    const book = this.bookById(bookId);
    if (!book) return false;
    const unitWords = book.vocab.words.filter((w) => w.unit === unit);
    const idx = unitWords.findIndex((w) => w.word.toLowerCase() === word.toLowerCase());
    if (idx < 0) return false;
    if (this.state.follow) this.stopFollow(true);
    else {
      this.stopOfficial();
      this.stopAuto();
    }
    if (bookId !== this.activeBookId) this.applyBook(book);
    this.openBooks.add(bookId);
    this.state.unit = unit;
    this.state.query = '';
    this.state.mode = 'page';
    const per = Math.max(1, this.state.perPage);
    this.state.page = Math.floor(idx / per) + 1;
    this.stopAuto();
    this.buildSidebar();
    this.render();
    this.savePrefs();
    if (this.isNarrowLayout()) {
      this.sidebarCollapsed = true;
      this.applySidebarCollapsed();
      this.savePrefs();
    }
    const target = Array.from(this.cards.querySelectorAll<HTMLElement>('[data-word]')).find(
      (el) => (el.getAttribute('data-word') || '').toLowerCase() === word.toLowerCase(),
    );
    const card = target?.closest<HTMLElement>('.card, .solo-card');
    if (card) {
      if (this.targetTimer !== null) clearTimeout(this.targetTimer);
      card.classList.add('is-target');
      this.targetTimer = setTimeout(() => {
        card.classList.remove('is-target');
        this.targetTimer = null;
      }, 1500);
    }
    return true;
  }

  private chooseSearchHit(bookId: string, unit: number, word: string): void {
    if (this.locateWord(bookId, unit, word)) {
      this.clearSearch();
      this.wordSearch.blur();
      this.toast('已定位：' + word);
    } else {
      this.toast('未找到该单词');
    }
  }

  // ------------------------------------------------------------------
  // 当前单元单词列表弹窗（点击顶部“第 X / Y 词”打开）
  // ------------------------------------------------------------------

  private openWordList(): void {
    const unit = this.state.unit;
    const list = unit === 'all' ? this.words : this.words.filter((w) => w.unit === unit);
    if (!list.length) {
      this.toast('当前单元暂无单词');
      return;
    }
    let title = bookLabel(this.activeBook.pack) + ' · 全部单词';
    if (unit !== 'all') {
      const meta = this.data.meta.units.find((u) => u.id === unit);
      title = 'Unit ' + unit + (meta?.title ? ' · ' + meta.title : '');
    }
    this.wordListTitle.textContent = title;
    this.wordListSub.textContent = '共 ' + list.length + ' 词 · 点击单词可定位到该词';
    const current = new Set(this.currentSlice().map((w) => w.unit + '|' + w.word.toLowerCase()));
    this.wordListBody.innerHTML = list
      .map((w, idx) => {
        const pos = w.defs[0]?.pos || '';
        const meaning = w.defs.map((d) => d.meaning).join('；');
        const isCurrent = current.has(w.unit + '|' + w.word.toLowerCase());
        return (
          '<button class="word-list-item' +
          (isCurrent ? ' current' : '') +
          '" type="button" data-wl-unit="' +
          w.unit +
          '" data-wl-word="' +
          escapeAttr(w.word) +
          '"><span class="wl-idx">' +
          String(idx + 1).padStart(2, '0') +
          '</span><span class="wl-word-wrap"><b class="wl-word">' +
          escapeHtml(w.word) +
          '</b><small class="wl-ipa">' +
          escapeHtml(w.ipa[0] || '') +
          '</small></span><span class="wl-def">' +
          (pos ? '<i class="pos">' + escapeHtml(pos) + '</i> ' : '') +
          escapeHtml(meaning) +
          '</span></button>'
        );
      })
      .join('');
    this.wordListModal.hidden = false;
    this.wordListBody.scrollTop = 0;
    this.wordListClose.focus();
  }

  private closeWordList(): void {
    if (this.wordListModal.hidden) return;
    this.wordListModal.hidden = true;
    this.pageInfoEl.focus();
  }

  // ------------------------------------------------------------------
  // 多册：当前册切换、侧边栏（每册一个隔断）
  // ------------------------------------------------------------------

  private bookById(id: string | undefined): BookPayload | undefined {
    if (!id) return undefined;
    return this.books.find((book) => book.pack.id === id);
  }

  private defaultBook(): BookPayload {
    return this.bookById('grade9-vol1') ?? this.books[this.books.length - 1];
  }

  private get activeBook(): BookPayload {
    return this.bookById(this.activeBookId) ?? this.books[0];
  }

  private applyBook(book: BookPayload): void {
    this.activeBookId = book.pack.id;
    this.data = book.vocab;
    this.words = book.vocab.words;
    this.audioUrls = book.audioUrls;
    this.brandTitle.textContent = '早读跟读 · ' + bookLabel(book.pack) + '英语词汇';
    const range = unitRangeLabel(book.vocab.meta.units);
    this.brandSub.textContent = book.vocab.meta.book + ' · Unit ' + range + ' · 共 ' + book.vocab.words.length + ' 词';
  }

  private applySidebarCollapsed(): void {
    this.sidebar.classList.toggle('collapsed', this.sidebarCollapsed);
    this.sidebarToggle.textContent = this.sidebarCollapsed ? '☰' : '«';
    this.sidebarToggle.title = this.sidebarCollapsed ? '展开早读列表' : '折叠侧边栏';
    this.sidebarToggle.setAttribute('aria-expanded', String(!this.sidebarCollapsed));
  }

  private isNarrowLayout(): boolean {
    return typeof window.matchMedia === 'function' && window.matchMedia('(max-width:760px)').matches;
  }

  private toggleSidebar(): void {
    this.sidebarCollapsed = !this.sidebarCollapsed;
    this.applySidebarCollapsed();
    this.savePrefs();
  }

  private selectUnit(bookId: string, unit: UnitSelection): void {
    const book = this.bookById(bookId);
    if (!book) return;
    if (bookId !== this.activeBookId) {
      if (this.state.follow) this.stopFollow(true);
      else {
        this.stopOfficial();
        this.stopAuto();
      }
      this.applyBook(book);
    }
    this.openBooks.add(bookId);
    this.state.unit = unit;
    this.state.page = 1;
    this.stopAuto();
    this.buildSidebar();
    this.render();
    // 窄屏上选完单元自动收起抽屉，让单词卡完整显示。
    if (!this.sidebarCollapsed && this.isNarrowLayout()) {
      this.sidebarCollapsed = true;
      this.applySidebarCollapsed();
    }
    this.savePrefs();
    if (this.state.follow) this.followCurrent();
  }

  // ------------------------------------------------------------------
  // 音频：原版 getAudio / syncPlayBtn / stopOfficial / playUnitFrom
  // ------------------------------------------------------------------

  /** 原版 #playBtn 在 DOM 中不存在，因此这个方法没有可见效果（D-06）。 */
  private syncPlayBtn(): void {}

  private stopOfficial(): void {
    this.playRequestId++;
    this.loopEpoch++;
    try {
      this.audio.pause();
      void this.audio.seek(0).catch(() => {});
    } catch {
      // 与原版 try/catch 一样，音频尚未创建/加载时静默。
    }
    this.playing = false;
    this.loop.stop();
    this.clearGapTimer();
    this.stopLoopTick();
    this.syncPlayBtn();
  }

  /** 原版 playUnitFrom（L232–L262）。返回 false 的路径与原版一致。 */
  private playUnitFrom(word: string | null): boolean {
    let u: number = this.state.unit === 'all' ? this.firstUnitId() : this.state.unit;
    let target: VocabWord | null = null;
    if (word) {
      const needle = String(word).toLowerCase();
      for (let i = 0; i < this.words.length; i++) {
        const candidate = this.words[i];
        if (candidate.word.toLowerCase() === needle && typeof candidate.start === 'number') {
          target = candidate;
          u = candidate.unit;
          break;
        }
      }
    }
    const src = this.audioUrls[String(u)];
    if (!src) {
      this.toast('该单元暂无音频');
      return false;
    }
    // 播放哪单元，屏幕就只看哪单元，避免时间戳跨单元错位。
    if (this.state.unit !== u) {
      this.state.unit = u;
      this.state.page = 1;
      this.syncUnitBarActive();
      this.render();
    }
    try {
      this.audio.load(this.activeBookId + ':' + u, src);
      const request = ++this.playRequestId;
      const start = target ? target.start : 0;
      void (async () => {
        try {
          await this.audio.seek(start);
          if (request !== this.playRequestId) return;
          await this.audio.play();
        } catch {
          if (request === this.playRequestId) this.toast('点一下页面再播放');
        }
      })();
      return true;
    } catch {
      return false;
    }
  }

  private firstUnitId(): number {
    const units = this.data.meta.units;
    return units.length ? units[0].id : 1;
  }

  private audioUnit(): number {
    const key = this.audio.currentSourceKey;
    if (!key) return 0;
    const sep = key.lastIndexOf(':');
    return Number(sep >= 0 ? key.slice(sep + 1) : key);
  }

  /** 原版 currentWordByTime（L263–L273）。 */
  private currentWordByTime(t: number): number | null {
    return wordIndexAtTime(this.filtered(), this.audioUnit(), t);
  }

  /** 原版 onAudioTime（L274–L280）：逐词模式由 loopTick 接管。 */
  private onAudioTime(): void {
    if (this.loop.active) return;
    if (!this.state.follow) return;
    const idx = this.currentWordByTime(this.audio.currentTime);
    if (idx === null) return;
    if (this.state.page !== idx + 1) {
      this.state.page = idx + 1;
      this.render();
    }
  }

  /** 原版 onAudioEnded（L281–L289）。 */
  private onAudioEnded(): void {
    if (this.loop.active) {
      this.loop.stop();
      this.stopLoopTick();
      this.playing = false;
      this.syncPlayBtn();
      this.toast('逐词两遍播放完毕');
      return;
    }
    this.playing = false;
    this.syncPlayBtn();
    if (this.state.follow) this.toast('本单元播放完毕');
  }

  // ------------------------------------------------------------------
  // 模式 2：每个单词连读两遍再换下一个（原版 L291–L361）
  // ------------------------------------------------------------------

  private startLoopTick(): void {
    if (this.loopRaf === null) this.loopRaf = requestAnimationFrame(this.loopTick);
  }

  private stopLoopTick(): void {
    if (this.loopRaf !== null) {
      cancelAnimationFrame(this.loopRaf);
      this.loopRaf = null;
    }
  }

  private readonly loopTick = (): void => {
    if (!this.loop.active || this.audio.isPaused()) {
      this.loopRaf = null;
      return;
    }
    this.onLoopTime(this.audio.currentTime);
    this.loopRaf = this.loop.active ? requestAnimationFrame(this.loopTick) : null;
  };

  /** 原版 onLoopTime / loopTick 的副作用执行部分；规则在 WordLoop.tick。 */
  private onLoopTime(t: number): void {
    const w = this.loop.list[this.loop.index];
    if (!w) return;
    const actions = this.loop.tick(t, this.state.page, this.state.wordGap);
    if (actions.page !== undefined) {
      this.state.page = actions.page;
      this.render();
    }
    if (actions.pauseForGapMs !== undefined) {
      this.clearGapTimer();
      try {
        this.audio.pause();
      } catch {
        // 原版忽略 pause 异常。
      }
      this.playing = false;
      this.syncPlayBtn();
      const nextStart = actions.gapNextStart as number;
      const epoch = this.loopEpoch;
      this.gapTimer = setTimeout(() => {
        this.gapTimer = null;
        if (!this.loop.active || epoch !== this.loopEpoch) return;
        // 原版先设 waitFor、seek 至下一词 start，再 play()；拒绝被吞掉，由 play 事件重启 RAF。
        if (!this.loop.resumeAfterGap(nextStart)) return;
        void (async () => {
          try {
            await this.audio.seek(nextStart);
            if (!this.loop.active || epoch !== this.loopEpoch) return;
            await this.audio.play();
          } catch {
            // 原版 L336 的空 catch。
          }
        })();
      }, actions.pauseForGapMs);
      return;
    }
    if (actions.seekTo !== undefined) {
      void this.audio.seek(actions.seekTo).catch(() => {});
    }
    if (actions.finished) {
      this.stopLoopTick();
      try {
        this.audio.pause();
      } catch {
        // 原版忽略 pause 异常。
      }
      this.playing = false;
      this.syncPlayBtn();
      this.toast('逐词两遍播放完毕');
    }
  }

  private playLoopFrom(word: string | null): boolean {
    this.clearGapTimer();
    if (!this.playUnitFrom(word)) return false;
    const au = this.audioUnit();
    const loopList = selectLoopWords(this.filtered(), au);
    if (!loopList.length) {
      this.toast('当前单元暂无音频时间戳');
      return false;
    }
    this.loopEpoch++;
    const idx = this.loop.start(loopList, word);
    this.state.page = idx + 1;
    this.render();
    this.startLoopTick();
    return true;
  }

  /** 统一播放入口（原版 L363–L365）。 */
  private playFrom(word: string | null): boolean {
    return this.playMode === 2 ? this.playLoopFrom(word) : this.playUnitFrom(word);
  }

  // ------------------------------------------------------------------
  // 偏好与可见状态更新（原版 L366–L442）
  // ------------------------------------------------------------------

  private savePrefs(): void {
    try {
      localStorage.setItem(
        PREFS_KEY,
        serializePrefs(this.state, this.playMode, {
          book: this.activeBookId,
          sidebarCollapsed: this.sidebarCollapsed,
        }),
      );
    } catch {
      // 原版静默。
    }
  }

  private setGap(n: number): void {
    if (![0, 2, 3, 4].includes(n)) return;
    this.state.wordGap = n;
    this.gapButtons.forEach((b) => {
      b.classList.toggle('on', Number(b.getAttribute('data-gap')) === n);
    });
    this.savePrefs();
  }

  private setPlayMode(n: number): void {
    this.playMode = n === 2 ? 2 : 1;
    const b = this.modeBtn;
    if (b) {
      b.textContent = playModeLabel(this.playMode);
      b.classList.toggle('on', this.playMode === 2);
      b.title = playModeTitle(this.playMode);
    }
    this.savePrefs();
  }

  private applyScale(): void {
    const vars = computeScaleVariables(window.innerWidth, window.innerHeight, this.state.scale);
    const rootStyle = document.documentElement.style;
    Object.entries(vars).forEach(([name, value]) => rootStyle.setProperty(name, value));
  }

  private toast(msg: string): void {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('show');
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastEl.classList.remove('show');
      this.toastTimer = null;
    }, TOAST_DURATION_MS);
  }

  private filtered(): VocabWord[] {
    return filterWords(this.words, this.state.unit, this.state.query);
  }

  private currentSlice(): VocabWord[] {
    return sliceForState(this.state, this.filtered());
  }

  // ------------------------------------------------------------------
  // 渲染：与原版 cardHTML / soloHTML / buildUnitBar / render 同 DOM
  // ------------------------------------------------------------------

  private buildSidebar(): void {
    let html = '';
    for (const book of this.books) {
      const id = book.pack.id;
      const isActive = id === this.activeBookId;
      const isOpen = this.openBooks.has(id);
      const models = buildUnitModels(book.vocab, isActive ? this.state.unit : -1);
      let unitsHtml = '';
      for (const m of models) {
        unitsHtml +=
          '<button class="unit-btn' +
          (m.active ? ' active' : '') +
          '" data-book="' +
          escapeAttr(id) +
          '" data-unit="' +
          m.key +
          '" type="button"><b>' +
          m.heading +
          '</b><small>' +
          m.detail +
          '</small></button>';
      }
      html +=
        '<section class="book-group' +
        (isActive ? ' active' : '') +
        (isOpen ? ' open' : '') +
        '" data-book="' +
        escapeAttr(id) +
        '">' +
        '<button class="book-head" type="button" data-book-toggle="' +
        escapeAttr(id) +
        '" aria-expanded="' +
        (isOpen ? 'true' : 'false') +
        '"><span class="book-caret">' +
        (isOpen ? '▾' : '▸') +
        '</span><span class="book-name">' +
        escapeAttr(bookLabel(book.pack)) +
        '</span><span class="book-count">' +
        book.vocab.words.length +
        ' 词</span></button>' +
        (isOpen ? '<div class="book-units">' + unitsHtml + '</div>' : '') +
        '</section>';
    }
    this.bookList.innerHTML = html;
  }

  private syncUnitBarActive(): void {
    this.bookList.querySelectorAll<HTMLElement>('.unit-btn').forEach((b) => {
      const on = b.getAttribute('data-book') === this.activeBookId && b.getAttribute('data-unit') === String(this.state.unit);
      b.classList.toggle('active', on);
    });
  }

  private render(): void {
    const list = this.filtered();
    const q = this.state.query.trim();
    const view = computeView(this.state, list);
    const solo = view.solo;
    this.stage.setAttribute('data-solo', solo ? '1' : '0');
    this.cards.className = solo ? 'solo' : '';
    this.cards.innerHTML = solo
      ? soloHtml(view.slice[0], (this.state.page - 1) * this.state.perPage, list.length, q, this.state.follow, this.favModel(view.slice[0]))
      : view.slice.map((e, i) => cardHtml(e, i, q, this.favModel(e))).join('');
    this.empty.classList.toggle('show', list.length === 0);
    this.pageInfoEl.textContent = pageInfo(this.state, view);
    this.resultCountEl.textContent = resultCount(this.words.length, list.length);
    this.prevBtn.disabled = this.state.mode === 'page' && this.state.page <= 1;
    this.nextBtn.disabled = this.state.mode === 'page' && this.state.page >= view.total;
    this.perPageSel.disabled = this.state.mode === 'scroll';
    this.modePage.classList.toggle('on', this.state.mode === 'page');
    this.modeScroll.classList.toggle('on', this.state.mode === 'scroll');
    this.stage.scrollTop = 0;
    this.progressBar.style.width = '0%';
    document.title = documentTitle(this.state, q, bookLabel(this.activeBook.pack), unitRangeLabel(this.data.meta.units));
  }

  // ------------------------------------------------------------------
  // 休眠自动引擎：方案 A —— 不启动、不调用；这些重置副作用保持原版。
  // ------------------------------------------------------------------

  private stopAuto(): void {
    this.state.auto = false;
    this.progressBar.style.width = '0%';
    this.autoBtn.classList.remove('on');
    this.autoBtn.textContent = '▶ 播放';
  }

  private toggleAuto(): void {
    if (this.state.follow) {
      this.stopFollow(true);
      return;
    }
    if (this.playing) {
      try {
        this.audio.pause();
      } catch {
        // 原版忽略 pause 异常。
      }
      this.playing = false;
      this.syncPlayBtn();
      return;
    }
    const list = this.filtered();
    this.state.follow = true;
    this.followBtn.classList.add('on');
    this.followBtn.textContent = '■ 停止';
    this.playFrom(list[this.state.page - 1] ? list[this.state.page - 1].word : null);
  }

  private prev(): void {
    if (this.state.mode === 'scroll') {
      this.stage.scrollTop -= this.stage.clientHeight * 0.88;
      return;
    }
    if (this.state.page > 1) {
      this.state.page--;
      this.render();
    }
  }

  private next(): void {
    if (this.state.mode === 'scroll') {
      this.stage.scrollTop += this.stage.clientHeight * 0.88;
      return;
    }
    const total = totalPages(this.filtered().length, this.state.perPage);
    if (this.state.page < total) {
      this.state.page++;
      this.render();
    }
  }

  private setMode(m: ViewMode): void {
    if (this.state.follow) this.stopFollow(true);
    this.stopOfficial();
    this.stopAuto();
    this.state.mode = m;
    this.state.page = 1;
    this.render();
    this.savePrefs();
    this.autoBtn.textContent = m === 'page' ? '▶ 自动播放' : '▶ 自动滚动';
  }

  // ------------------------------------------------------------------
  // 朗读与跟读（原版 L498–L555、L665–L676）
  // ------------------------------------------------------------------

  private speak(text: string): boolean {
    if (this.playFrom(text)) return true;
    if (!('speechSynthesis' in window)) {
      this.toast('当前浏览器不支持语音朗读');
      return false;
    }
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US';
      u.rate = 0.82;
      u.pitch = 1;
      window.speechSynthesis.speak(u);
      return true;
    } catch {
      this.toast('朗读失败，请检查浏览器语音设置');
      return false;
    }
  }

  private clearGapTimer(): void {
    if (this.gapTimer !== null) {
      clearTimeout(this.gapTimer);
      this.gapTimer = null;
    }
  }

  private stopFollow(silent = false): void {
    this.state.follow = false;
    this.stopOfficial();
    try {
      if (window.speechSynthesis) window.speechSynthesis.cancel();
    } catch {
      // 原版静默。
    }
    this.followBtn.classList.remove('on');
    this.followBtn.textContent = '▶ 跟读';
    this.render();
    if (!silent) this.toast('已停止');
  }

  private followCurrent(): void {
    if (!this.state.follow) return;
    const list = this.filtered();
    if (!list.length) {
      this.render();
      return;
    }
    const e = list[this.state.page - 1] || list[0];
    this.render();
    this.playFrom(e.word);
  }

  private startFollow(): void {
    this.stopAuto();
    const list = this.filtered();
    const cur = (this.state.page - 1) * this.state.perPage;
    this.state.perPage = 1;
    this.state.mode = 'page';
    this.state.page = Math.min(Math.max(1, cur + 1), Math.max(1, list.length));
    this.perPageSel.value = '1';
    this.modePage.classList.add('on');
    this.modeScroll.classList.remove('on');
    this.autoBtn.textContent = '▶ 自动播放';
    this.state.follow = true;
    this.followBtn.classList.add('on');
    this.followBtn.textContent = '■ 停止';
    this.savePrefs();
    this.toast(this.playMode === 1 ? '播放中，屏幕跟随音频' : '逐词连读两遍，屏幕跟随音频');
    this.followCurrent();
  }

  private toggleFollow(): void {
    if (this.state.follow) this.stopFollow();
    else this.startFollow();
  }

  private userNav(fn: () => void): void {
    this.stopAuto();
    fn();
    if (this.state.follow) this.followCurrent();
  }

  // ------------------------------------------------------------------
  // 主题 / 全屏 / 键盘 / 初始化事件（原版 L677–L767）
  // ------------------------------------------------------------------

  /** 全屏按钮状态：进入全屏后变为“缩小”，再点退出并恢复“全屏”。 */
  private syncFsButton(full: boolean): void {
    this.fsBtn.classList.toggle('is-fs', full);
    const label = this.fsBtn.querySelector<HTMLElement>('.fs-label');
    if (label) label.textContent = full ? '缩小' : '全屏';
    this.fsBtn.title = full ? '退出全屏' : '进入全屏';
    this.fsBtn.setAttribute('aria-label', full ? '退出全屏' : '进入全屏');
  }

  private toggleFs(): void {
    if (!this.supportsFullscreen) return;
    void window.earlyReading
      .toggleFullscreen()
      .then((full) => this.syncFsButton(Boolean(full)))
      .catch(() => {});
  }

  private setTheme(t: Theme): void {
    this.state.theme = t;
    document.body.setAttribute('data-theme', t);
    this.themeBtn.textContent = t === 'dark' ? '日间模式' : '夜间模式';
    this.savePrefs();
  }

  private onKeyDown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    const tag = (target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      if (e.key === 'Escape') target?.blur();
      return;
    }
    if (e.key === 'Escape') {
      if (!this.wordListModal.hidden) {
        this.closeWordList();
        return;
      }
      if (!this.settingsModal.hidden) {
        this.closeSettings();
        return;
      }
      if (!this.searchResults.hidden) {
        this.clearSearch();
        return;
      }
      if (this.state.follow) this.stopFollow();
      else this.stopAuto();
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      this.userNav(() => this.prev());
      return;
    }
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      this.userNav(() => this.next());
      return;
    }
    if (e.key === ' ') {
      e.preventDefault();
      if (this.state.follow) this.stopFollow();
      else this.toggleAuto();
      return;
    }
    if (e.key === 'g' || e.key === 'G') {
      e.preventDefault();
      this.toggleFollow();
      return;
    }
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      const cur = this.currentSlice()[0];
      if (cur) this.speak(cur.word);
      return;
    }
    if (e.key === 'f' || e.key === 'F') {
      this.toggleFs();
    }
  }

  private bindEvents(): void {
    this.sidebarToggle.addEventListener('click', () => this.toggleSidebar());
    this.sideTabs.addEventListener('click', (ev) => {
      const tab = (ev.target as Element | null)?.closest<HTMLElement>('.side-tab')?.getAttribute('data-tab');
      if (tab === 'list' || tab === 'stars' || tab === 'about') this.setSidebarTab(tab);
    });
    this.starList.addEventListener('click', (ev) => {
      const target = ev.target as Element | null;
      const remove = target?.closest<HTMLElement>('.star-remove');
      if (remove) {
        const key = remove.getAttribute('data-fav') || '';
        this.toggleFavKey(
          key,
          remove.getAttribute('data-star-book') || '',
          Number(remove.getAttribute('data-star-unit')),
          remove.getAttribute('data-star-word') || '',
        );
        return;
      }
      const item = target?.closest<HTMLElement>('.star-item');
      if (item) {
        const ok = this.locateWord(
          item.getAttribute('data-star-book') || '',
          Number(item.getAttribute('data-star-unit')),
          item.getAttribute('data-star-word') || '',
        );
        if (ok) this.toast('已定位：' + (item.getAttribute('data-star-word') || ''));
      }
    });
    this.starList.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      const item = (ev.target as Element | null)?.closest<HTMLElement>('.star-item');
      if (!item || (ev.target as Element | null)?.closest('.star-remove')) return;
      ev.preventDefault();
      item.click();
    });
    this.settingsBtn.addEventListener('click', () => this.openSettings());
    this.settingsClose.addEventListener('click', () => this.closeSettings());
    this.settingsModal.addEventListener('click', (ev) => {
      if (ev.target === this.settingsModal) this.closeSettings();
    });
    this.pageInfoEl.addEventListener('click', () => this.openWordList());
    this.wordListClose.addEventListener('click', () => this.closeWordList());
    this.wordListModal.addEventListener('click', (ev) => {
      if (ev.target === this.wordListModal) this.closeWordList();
    });
    this.wordListBody.addEventListener('click', (ev) => {
      const item = (ev.target as Element | null)?.closest<HTMLElement>('.word-list-item');
      if (!item) return;
      const unit = Number(item.getAttribute('data-wl-unit'));
      const word = item.getAttribute('data-wl-word') || '';
      if (this.locateWord(this.activeBookId, unit, word)) {
        this.closeWordList();
        this.toast('已定位：' + word);
      }
    });
    this.githubLink.addEventListener('click', () => {
      void window.earlyReading.openRepo().catch(() => {});
    });
    this.wordSearch.addEventListener('input', () => this.renderSearchResults());
    this.wordSearch.addEventListener('focus', () => {
      if (this.wordSearch.value.trim()) this.renderSearchResults();
    });
    this.wordSearch.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        const hits = this.searchBooks(this.wordSearch.value);
        if (hits.length) this.chooseSearchHit(hits[0].bookId, hits[0].unit, hits[0].word);
        else this.toast('未找到该单词');
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        this.clearSearch();
        this.wordSearch.blur();
      }
    });
    this.searchResults.addEventListener('pointerdown', (ev) => ev.preventDefault());
    this.searchResults.addEventListener('click', (ev) => {
      const hit = (ev.target as Element | null)?.closest<HTMLElement>('.search-hit');
      if (!hit) return;
      this.chooseSearchHit(
        hit.getAttribute('data-book') || '',
        Number(hit.getAttribute('data-unit')),
        hit.getAttribute('data-word') || '',
      );
    });
    document.addEventListener('pointerdown', (ev) => {
      const target = ev.target as Node | null;
      if (target && !this.searchWrap.contains(target)) this.searchResults.hidden = true;
    });
    this.bookList.addEventListener('click', (ev) => {
      const target = ev.target as Element | null;
      const toggle = target?.closest<HTMLElement>('[data-book-toggle]');
      if (toggle) {
        const id = toggle.getAttribute('data-book-toggle') || '';
        if (this.openBooks.has(id)) this.openBooks.delete(id);
        else this.openBooks.add(id);
        this.buildSidebar();
        return;
      }
      const btn = target?.closest<HTMLElement>('.unit-btn');
      if (btn) {
        const bookId = btn.getAttribute('data-book') || '';
        const raw = btn.getAttribute('data-unit');
        const unit: UnitSelection = raw === 'all' ? 'all' : Number(raw);
        this.selectUnit(bookId, unit);
      }
    });
    this.prevBtn.addEventListener('click', () => this.userNav(() => this.prev()));
    this.nextBtn.addEventListener('click', () => this.userNav(() => this.next()));
    this.autoBtn.addEventListener('click', () => this.toggleAuto());
    this.modeBtn.addEventListener('click', () => {
      if (this.state.follow) this.stopFollow(true);
      else this.stopOfficial();
      this.setPlayMode(this.playMode === 1 ? 2 : 1);
      this.toast(playModeToast(this.playMode));
    });
    this.modePage.addEventListener('click', () => this.setMode('page'));
    this.modeScroll.addEventListener('click', () => this.setMode('scroll'));
    this.speedSel.addEventListener('change', () => {
      this.state.speedIdx = Number(this.speedSel.value);
      this.stopAuto();
      this.savePrefs();
    });
    this.perPageSel.addEventListener('change', () => {
      const v = Number(this.perPageSel.value);
      if (v !== 1 && this.state.follow) this.stopFollow(true);
      this.state.perPage = v;
      this.state.page = 1;
      this.stopAuto();
      this.render();
      this.savePrefs();
    });
    this.followBtn.addEventListener('click', () => this.toggleFollow());
    this.fontMinus.addEventListener('click', () => {
      this.state.scale = nextScale(this.state.scale, -1);
      this.applyScale();
      this.savePrefs();
      this.toast('字号 ' + Math.round(this.state.scale * 100) + '%');
    });
    this.fontPlus.addEventListener('click', () => {
      this.state.scale = nextScale(this.state.scale, 1);
      this.applyScale();
      this.savePrefs();
      this.toast('字号 ' + Math.round(this.state.scale * 100) + '%');
    });
    this.gapButtons.forEach((b) => {
      b.addEventListener('click', () => {
        const n = Number(b.getAttribute('data-gap'));
        this.setGap(n);
        this.toast(n === 0 ? '换词间隔 0 秒：读完立刻换' : '换词间隔 ' + n + ' 秒');
      });
    });
    this.themeBtn.addEventListener('click', () => this.setTheme(this.state.theme === 'dark' ? 'light' : 'dark'));
    this.fsBtn.addEventListener('click', () => this.toggleFs());
    this.cards.addEventListener('click', (ev) => {
      const target = ev.target as Element | null;
      const fav = target?.closest<HTMLElement>('.fav-btn');
      if (fav) {
        const key = fav.getAttribute('data-fav') || '';
        const parts = key.split('|');
        const bookId = parts.shift() || '';
        const unit = Number(parts.shift());
        const word = parts.join('|');
        this.toggleFavKey(key, bookId, unit, word);
        return;
      }
      const t = target?.closest('[data-word]');
      if (t) {
        this.speak(t.getAttribute('data-word') || '');
        return;
      }
      if (target?.closest('#soloPrev')) {
        this.userNav(() => this.prev());
        return;
      }
      if (target?.closest('#soloNext')) {
        this.userNav(() => this.next());
        return;
      }
      if (target?.closest('#soloFollow')) {
        this.toggleFollow();
      }
    });
    // 休眠引擎下 state.auto 永远为 false；保留与原版相同的处理条件（无额外可见效果）。
    this.stage.addEventListener(
      'wheel',
      () => {
        if (this.state.auto && this.state.mode === 'scroll') this.stopAuto();
      },
      { passive: true },
    );
    this.stage.addEventListener(
      'touchstart',
      () => {
        if (this.state.auto && this.state.mode === 'scroll') this.stopAuto();
      },
      { passive: true },
    );
    document.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('resize', () => this.applyScale());
  }

  // ------------------------------------------------------------------
  // 测试专用只读快照 / seek 注入；只有 E2E 环境变量打开时才挂到 window。
  // ------------------------------------------------------------------

  testSnapshot(): TestSnapshot {
    return {
      state: { ...this.state },
      book: this.activeBookId,
      sidebarCollapsed: this.sidebarCollapsed,
      openBooks: [...this.openBooks],
      playMode: this.playMode,
      playing: this.playing,
      audio: {
        currentTime: this.audio.currentTime,
        isPaused: this.audio.isPaused(),
        playbackRate: this.audio.playbackRate,
        sourceKey: this.audio.currentSourceKey,
      },
      loop: {
        active: this.loop.active,
        index: this.loop.index,
        played: this.loop.played,
        waitFor: this.loop.waitFor,
        length: this.loop.list.length,
        word: this.loop.list[this.loop.index]?.word ?? null,
      },
      hasGapTimer: this.gapTimer !== null,
      hasLoopRaf: this.loopRaf !== null,
    };
  }

  seekForTest(seconds: number): Promise<void> {
    return this.audio.seek(seconds);
  }

  thresholds(): { want: number; stopAt: number; threshold: number } | null {
    const w = this.loop.list[this.loop.index];
    if (!w) return null;
    return { want: wantFor(w), stopAt: stopThresholdFor(w) - 0.1, threshold: stopThresholdFor(w) };
  }
}

async function main(): Promise<void> {
  const payload = await window.earlyReading.getBootstrap();
  const app = new ReadingApp(payload);
  app.init();
  if (payload.e2e) {
    window.__earlyReadingTest = {
      snapshot: () => app.testSnapshot(),
      seekAudio: (seconds: number) => app.seekForTest(seconds),
    };
  }
}

void main().catch((error) => {
  console.error('Early Reading renderer initialization failed', error);
  const message = document.createElement('div');
  message.textContent = '资源加载失败，请重新安装应用。';
  message.style.padding = '40px';
  document.body.appendChild(message);
});
