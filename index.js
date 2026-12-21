/**
 * Tra Cứu Worldbook (Worldbook Lore Popup) - Điểm khởi chạy chính của extension SillyTavern
 *
 * Tính năng:
 * - Extension thuần giao diện: không tốn token, không sửa dữ liệu chat, không chèn prompt;
 * - Đọc hai kênh SillyTavern gốc + Tavern Helper toàn bộ Entry của Worldbook chính, phụ, chat và toàn cục;
 * - Khớp AliasTrie O(N) + ưu tiên tin nhắn gần nhất + quét nền lịch sử khi rảnh, tránh giật lag;
 * - Tích hợp Danh mục quản lý bật/tắt từng Entry và 3 giao diện đọc (Giấy da cổ thư / Hắc diệu thạch đêm / Giấy sớm ban mai).
 */

import { createOrb, mascotURL } from './orb.js';
import {
  classifyLoreEntry,
  EXTENSION_ID,
  EXTENSION_VERSION,
  MASCOT_NAMES,
  DEFAULT_SETTINGS,
  mergeSettings,
  getCardProfile,
  normalizeRawEntry,
  buildLoreDatabase,
  prepareEntryContent,
  extractSubEntrySlice,
  splitWordList,
  trimQuotes,
  buildWorldviewSummary,
  formatWorldviewMarkdown,
  compareSemver,
  createSearchMatcher,
} from './engine.js';

const OVERLAY_ID = 'wblp-overlay';
const SETTINGS_PANEL_ID = 'wblp-extension-settings';
const GLOBAL_API_NAME = 'WorldbookLorePopup';
const REPO_HOMEPAGE = 'https://github.com/Despolca/WorldbookLorePopup';
const RAW_MANIFEST_BASE = 'https://raw.githubusercontent.com/Despolca/WorldbookLorePopup';
// Bỏ qua khối mã, nút bấm, liên kết, ô nhập liệu và thẻ [data-wb-lore-link] đã được bọc sẵn
const SKIP_SELECTOR = [
  'script', 'style', 'noscript', 'pre', 'code', 'textarea', 'select', 'option',
  'button', 'a', 'iframe', 'summary', '.ap-upd-wrap',
  '[contenteditable="true"]', '[data-wblp-link]', '[data-wblp-skip]',
  '[data-wb-lore-link]', '[data-wb-lore-skip]',
].join(',');

const IMMEDIATE_RECENT_FLOORS = 6;
const IDLE_BUDGET_MS = 8;

const state = {
  activated: false,
  orb: null,
  abort: null,
  editTimer: null,
  running: false,
  streamingUntil: 0,
  stEventsBound: false,
  postRenderTimers: [],
  mutatingDom: false,
  currentCardKey: 'default',
  currentCardLabel: 'Chưa chọn nhân vật',
  loadedBooks: [],
  rawEntries: [],
  bookCache: new Map(), // bookName -> rawEntry[]
  db: {
    entries: [],
    entryMap: new Map(),
    aliasIndex: new Map(),
    trie: null,
    stats: { totalEntries: 0, activeEntries: 0, mutedEntries: 0, keywordCount: 0 },
  },
  processedTexts: new WeakSet(),
  idleQueue: [],
  idleQueuedSet: new Set(),
  idleHandle: null,
  idleUsingRIC: false,
  timers: new Set(),
  docListeners: [],
  stListeners: [],
  observer: null,
  observedRoot: null,
  reloadSeq: 0,
  updater: {
    discovered: false,
    folderName: EXTENSION_ID,
    isGlobal: false,
    autoChecked: false,
    status: 'idle',        // 'idle' | 'checking' | 'up-to-date' | 'update-available' | 'updating' | 'updated-need-reload' | 'not-git' | 'error'
    remoteVersion: '',
    shortHash: '',
    branch: 'main',
    message: '',
  },
  modal: {
    overlay: null,
    dialog: null,
    kickerEl: null,
    backBtn: null,
    rawToggleBtn: null,
    tab: 'directory',
    tabs: null,
    dirLimit: 80,
    closeBtn: null,
    titleEl: null,
    subtitleEl: null,
    bodyEl: null,
    footLeftEl: null,
    footRightEl: null,
    opener: null,
    isOpen: false,
    prevOverflow: '',
    vpCleanup: null,
    viewMode: 'entry',     // 'entry' | 'chooser' | 'directory' | 'worldview' | 'settings'
    currentEntryId: null,
    showingRaw: false,
    focusAlias: '',
    showingFullEntry: false,
    activeSlice: null,
    scopeBar: null,
    scopeNoteEl: null,
    scopeToggleBtn: null,
    historyStack: [],      // Trang hiện tại, Entry đang chọn, vị trí cuộn và tiêu điểm
    dirFilter: 'all',      // 'all' | 'active' | 'muted' | 'constant' | 'selective'
    dirQuery: '',
    wvMode: 'brief',       // 'brief' | 'detailed'
    wvCategory: 'all',
    wvQuery: '',
  },
};

/* ==================== Ngữ cảnh SillyTavern & Lưu trữ cài đặt ==================== */

function getSTContext() {
  try {
    const st = globalThis.SillyTavern;
    if (st && typeof st.getContext === 'function') return st.getContext();
  } catch {}
  return null;
}

function getHelper() {
  try {
    return globalThis.TavernHelper || null;
  } catch {
    return null;
  }
}

function getSettings() {
  const ctx = getSTContext();
  if (!ctx || !ctx.extensionSettings) {
    if (!state.fallbackSettings) state.fallbackSettings = mergeSettings(DEFAULT_SETTINGS);
    return state.fallbackSettings;
  }
  const merged = mergeSettings(ctx.extensionSettings[EXTENSION_ID]);
  ctx.extensionSettings[EXTENSION_ID] = merged;
  return merged;
}

function saveSettings() {
  const ctx = getSTContext();
  if (ctx && typeof ctx.saveSettingsDebounced === 'function') {
    ctx.saveSettingsDebounced();
  }
}

function ensureCardProfileMut(cardKey) {
  const settings = getSettings();
  const key = String(cardKey || state.currentCardKey || 'default').trim() || 'default';
  if (!settings.cardProfiles || typeof settings.cardProfiles !== 'object') {
    settings.cardProfiles = {};
  }
  const normalized = getCardProfile(settings, key);
  settings.cardProfiles[key] = normalized;
  return normalized;
}

function applyRootAttributes() {
  const settings = getSettings();
  const root = document.documentElement;
  if (!root) return;
  root.setAttribute('data-wblp-theme', settings.theme || 'parchment');
  root.setAttribute('data-wblp-underline', settings.underlineStyle || 'dotted');
  if (state.modal.overlay) {
    state.modal.overlay.setAttribute('data-theme', settings.theme || 'parchment');
    state.modal.overlay.setAttribute('data-fontsize', settings.fontSize || 'normal');
  }
}

function resolveCurrentCardIdentity() {
  const ctx = getSTContext();
  if (!ctx) return { key: 'default', label: 'Phiên hiện tại', charName: 'Nhân vật', userName: 'Bạn' };
  const userName = ctx.name1 || ctx.username || 'Bạn';

  if (ctx.groupId && Array.isArray(ctx.groups)) {
    const grp = ctx.groups.find(g => String(g.id) === String(ctx.groupId));
    const grpName = (grp && grp.name) ? grp.name : String(ctx.groupId);
    return {
      key: `group::${ctx.groupId}`,
      label: `Chat nhóm - ${grpName}`,
      charName: grpName,
      userName,
    };
  }

  const ch = Array.isArray(ctx.characters) && ctx.characterId !== undefined
    ? ctx.characters[ctx.characterId]
    : null;

  if (ch) {
    const idKey = ch.avatar || ch.name || String(ctx.characterId);
    return {
      key: `char::${idKey}`,
      label: ch.name || idKey,
      charName: ch.name || ctx.name2 || 'Nhân vật',
      userName,
    };
  }

  return {
    key: 'default',
    label: ctx.name2 || 'Chưa chọn nhân vật',
    charName: ctx.name2 || 'Nhân vật',
    userName,
  };
}

/* ==================== Đọc Worldbook hai kênh (ST gốc + Tavern Helper) ==================== */

function addBookTarget(list, seen, name, roleLabel) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed || seen.has(trimmed)) return;
  seen.add(trimmed);
  list.push({ name: trimmed, roleLabel });
}

async function discoverTargetWorldbooks(settings) {
  const ctx = getSTContext();
  const helper = getHelper();
  const targets = [];
  const seen = new Set();
  const srcCfg = settings.sources || DEFAULT_SETTINGS.sources;

  // Kênh 1: Nếu đã cài Tavern Helper, ưu tiên đọc danh sách Worldbook qua Tavern Helper
  if (helper) {
    try {
      if ((srcCfg.charPrimary || srcCfg.charAdditional) && typeof helper.getCharWorldbookNames === 'function') {
        const cw = await helper.getCharWorldbookNames('current');
        if (typeof cw === 'string') {
          if (srcCfg.charPrimary) addBookTarget(targets, seen, cw, 'Worldbook chính');
        } else if (cw && typeof cw === 'object') {
          if (srcCfg.charPrimary && cw.primary) addBookTarget(targets, seen, cw.primary, 'Worldbook chính');
          if (srcCfg.charAdditional) {
            const extra = cw.additional || cw.secondary || [];
            if (Array.isArray(extra)) extra.forEach(n => addBookTarget(targets, seen, n, 'Worldbook phụ'));
          }
        }
      }
    } catch {}

    try {
      if (srcCfg.chatBook && typeof helper.getChatWorldbookName === 'function') {
        const chatBook = await helper.getChatWorldbookName('current');
        if (chatBook) addBookTarget(targets, seen, chatBook, 'Worldbook chat');
      }
    } catch {}

    try {
      if (srcCfg.globalBooks && typeof helper.getGlobalWorldbookNames === 'function') {
        const globals = await helper.getGlobalWorldbookNames();
        if (Array.isArray(globals)) globals.forEach(n => addBookTarget(targets, seen, n, 'Worldbook toàn cục'));
      }
    } catch {}
  }

  // Kênh 2: Ngữ cảnh SillyTavern gốc (hoạt động độc lập khi không có Tavern Helper và bổ sung Worldbook thành viên nhóm)
  if (ctx) {
    const findCharExtraBooks = ch => {
      if (!ch || !srcCfg.charAdditional) return;
      const wiSettings = ctx.worldInfo || globalThis.world_info;
      const charLore = wiSettings && Array.isArray(wiSettings.charLore) ? wiSettings.charLore : [];
      for (const item of charLore) {
        if (!item) continue;
        if (item.name === ch.avatar || item.name === ch.name) {
          if (Array.isArray(item.extraBooks)) {
            item.extraBooks.forEach(n => addBookTarget(targets, seen, n, 'Worldbook phụ'));
          }
        }
      }
    };

    if (ctx.groupId && Array.isArray(ctx.groups) && Array.isArray(ctx.characters)) {
      const grp = ctx.groups.find(g => String(g.id) === String(ctx.groupId));
      const members = (grp && Array.isArray(grp.members)) ? grp.members : [];
      for (const memberAvatar of members) {
        const ch = ctx.characters.find(c => c && (c.avatar === memberAvatar || c.name === memberAvatar));
        if (!ch) continue;
        if (srcCfg.charPrimary) {
          const primary = ch?.data?.extensions?.world;
          addBookTarget(targets, seen, primary, `Worldbook chính (${ch.name || 'Thành viên'})`);
        }
        findCharExtraBooks(ch);
      }
    } else if (Array.isArray(ctx.characters) && ctx.characterId !== undefined) {
      const ch = ctx.characters[ctx.characterId];
      if (ch) {
        if (srcCfg.charPrimary) {
          const primary = ch?.data?.extensions?.world;
          addBookTarget(targets, seen, primary, 'Worldbook chính');
        }
        findCharExtraBooks(ch);
      }
    }

    if (srcCfg.chatBook && ctx.chatMetadata && ctx.chatMetadata.world_info) {
      addBookTarget(targets, seen, ctx.chatMetadata.world_info, 'Worldbook chat');
    }

    if (srcCfg.globalBooks) {
      const wiSettings = ctx.worldInfo || globalThis.world_info;
      const globalList = (wiSettings && Array.isArray(wiSettings.globalSelect))
        ? wiSettings.globalSelect
        : (Array.isArray(globalThis.selected_world_info) ? globalThis.selected_world_info : null);
      if (globalList) {
        globalList.forEach(n => addBookTarget(targets, seen, n, 'Worldbook toàn cục'));
      } else {
        const domOpts = document.querySelectorAll('#world_info option:checked');
        domOpts.forEach(opt => {
          const text = (opt.textContent || '').trim();
          if (text && text !== '--- None ---') addBookTarget(targets, seen, text, 'Worldbook toàn cục');
        });
      }
    }
  }

  return targets;
}

async function fetchWorldbookRawEntries(bookName, useCache = true) {
  if (!bookName) return [];
  if (useCache && state.bookCache.has(bookName)) {
    return state.bookCache.get(bookName);
  }

  const epoch = state.reloadSeq;
  const helper = getHelper();
  if (helper && typeof helper.getWorldbook === 'function') {
    try {
      const res = await helper.getWorldbook(bookName);
      const arr = Array.isArray(res) ? res : (res && Array.isArray(res.entries) ? res.entries : null);
      if (arr) {
        if (epoch === state.reloadSeq) state.bookCache.set(bookName, arr);
        return arr;
      }
    } catch {}
  }

  if (epoch !== state.reloadSeq || !state.running) return [];
  const ctx = getSTContext();
  const headers = {
    ...(ctx && typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : {}),
    'Content-Type': 'application/json',
  };

  try {
    const resp = await fetch('/api/worldinfo/get', {
      signal: state.abort?.signal,
      method: 'POST',
      headers,
      body: JSON.stringify({ name: bookName }),
    });
    if (resp.ok) {
      const data = await resp.json();
      let arr = [];
      if (Array.isArray(data)) arr = data;
      else if (data && Array.isArray(data.entries)) arr = data.entries;
      else if (data && data.entries && typeof data.entries === 'object') arr = Object.values(data.entries);
      if (epoch === state.reloadSeq) state.bookCache.set(bookName, arr);
      return arr;
    }
  } catch {}

  return [];
}

function readEmbeddedCharacterBookFallback(ctx) {
  if (!ctx || !Array.isArray(ctx.characters) || ctx.characterId === undefined) return null;
  const ch = ctx.characters[ctx.characterId];
  const cb = ch && ch.data && ch.data.character_book;
  if (!cb || !cb.entries) return null;
  const entries = Array.isArray(cb.entries)
    ? cb.entries
    : (typeof cb.entries === 'object' ? Object.values(cb.entries) : []);
  if (!entries.length) return null;
  return {
    bookName: cb.name || `Worldbook tích hợp (${ch.name || 'Nhân vật'})`,
    entries,
  };
}

async function reloadWorldbooks(clearCache = false) {
  if (!state.running) return;
  const seq = ++state.reloadSeq;
  if (clearCache) state.bookCache.clear();

  const settings = getSettings();
  const identity = resolveCurrentCardIdentity();
  state.currentCardKey = identity.key;
  state.currentCardLabel = identity.label;

  const targets = await discoverTargetWorldbooks(settings);
  if (seq !== state.reloadSeq || !state.running) return;

  const normalized = [];
  const loadedBooks = [];

  for (const target of targets) {
    const rawList = await fetchWorldbookRawEntries(target.name, !clearCache);
    if (seq !== state.reloadSeq || !state.running) return;
    if (rawList.length) {
      loadedBooks.push({ name: target.name, roleLabel: target.roleLabel, count: rawList.length });
      rawList.forEach((raw, idx) => {
        const item = normalizeRawEntry(raw, target.name, idx);
        if (item) normalized.push(item);
      });
    }
  }

  // Nếu không đọc được Worldbook ngoài nào và đang bật Worldbook chính, tự chuyển sang đọc character_book tích hợp
  if (!normalized.length && settings.sources?.charPrimary) {
    const embedded = readEmbeddedCharacterBookFallback(getSTContext());
    if (embedded) {
      loadedBooks.push({ name: embedded.bookName, roleLabel: 'Tích hợp trong card', count: embedded.entries.length });
      embedded.entries.forEach((raw, idx) => {
        const item = normalizeRawEntry(raw, embedded.bookName, idx);
        if (item) normalized.push(item);
      });
    }
  }

  state.loadedBooks = loadedBooks;
  state.rawEntries = normalized;
  rebuildDatabaseAndRelink();
}

function rebuildDatabaseAndRelink() {
  const settings = getSettings();
  applyRootAttributes();
  state.db = buildLoreDatabase(state.rawEntries, settings, state.currentCardKey);
  updateSettingsPanelUI();
  relinkAllMessages();
  if (state.modal.isOpen) {
    const y = state.modal.bodyEl.scrollTop;
    if (state.modal.viewMode === 'directory') renderDirectoryView();
    else if (state.modal.viewMode === 'worldview') renderWorldviewView();
    state.modal.bodyEl.scrollTop = y;
  }
}

/* ==================== Quét DOM tốc độ cao & Hàng đợi gia tăng ==================== */

function isHostStreaming() {
  if (state.streamingUntil > 0) {
    if (performance.now() < state.streamingUntil) return true;
    state.streamingUntil = 0;
  }
  try {
    if (document.querySelector('#chat .mes.streaming')) return true;
  } catch {}
  return false;
}

function shouldProcessMesText(mesText, ctx) {
  if (!mesText || !mesText.isConnected) return false;
  const mes = mesText.closest ? mesText.closest('.mes') : null;
  if (!mes) return true;
  const idAttr = mes.getAttribute('mesid');
  const id = idAttr !== null ? Number(idAttr) : NaN;
  if (ctx && Array.isArray(ctx.chat) && Number.isFinite(id) && ctx.chat[id]) {
    if (ctx.chat[id].is_user || ctx.chat[id].is_system) return false;
    return true;
  }
  if (mes.getAttribute('is_user') === 'true') return false;
  if (mes.getAttribute('is_system') === 'true') return false;
  if (mes.classList && mes.classList.contains('user-mes')) return false;
  return true;
}

function wrapTextNode(textNode, trie) {
  const text = textNode.nodeValue || '';
  if (!text.length) return;
  const matches = trie.scan(text);
  if (!matches.length) return;

  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of matches) {
    if (m.start > last) {
      const plain = document.createTextNode(text.slice(last, m.start));
      state.processedTexts.add(plain);
      frag.appendChild(plain);
    }
    const span = document.createElement('span');
    span.setAttribute('data-wblp-link', m.alias);
    span.setAttribute('role', 'button');
    span.setAttribute('tabindex', '0');
    span.setAttribute('aria-haspopup', 'dialog');
    span.setAttribute('aria-label', `${m.alias}, xem hồ sơ Worldbook`);
    span.setAttribute('title', 'Bấm để xem hồ sơ Worldbook');
    span.textContent = text.slice(m.start, m.end);
    if (span.firstChild) state.processedTexts.add(span.firstChild);
    frag.appendChild(span);
    last = m.end;
  }
  if (last < text.length) {
    const tail = document.createTextNode(text.slice(last));
    state.processedTexts.add(tail);
    frag.appendChild(tail);
  }
  if (textNode.parentNode) {
    textNode.parentNode.replaceChild(frag, textNode);
  }
}

function scanSingleMesText(mesText, ignoreProcessed = false) {
  const settings = getSettings();
  const trie = state.db.trie;
  if (!settings.enabled || !trie || !trie.size || !mesText || !mesText.isConnected) return;

  const walker = document.createTreeWalker(mesText, NodeFilter.SHOW_TEXT, null);
  const targets = [];
  let node = walker.nextNode();
  while (node) {
    if (node.nodeValue && node.nodeValue.trim() && (ignoreProcessed || !state.processedTexts.has(node))) {
      const parent = node.parentElement;
      if (parent && typeof parent.closest === 'function' && !parent.closest(SKIP_SELECTOR)) {
        targets.push(node);
      }
    }
    node = walker.nextNode();
  }

  if (!targets.length) return;
  state.mutatingDom = true;
  try {
    for (const textNode of targets) {
      if (!textNode.isConnected) continue;
      state.processedTexts.add(textNode);
      wrapTextNode(textNode, trie);
    }
  } finally {
    state.mutatingDom = false;
  }
}

function cancelIdleQueue() {
  if (state.idleHandle !== null) {
    if (state.idleUsingRIC && typeof globalThis.cancelIdleCallback === 'function') {
      globalThis.cancelIdleCallback(state.idleHandle);
    } else {
      clearTimeout(state.idleHandle);
    }
    state.idleHandle = null;
  }
  state.idleQueue.length = 0;
  state.idleQueuedSet.clear();
}

function scheduleIdleDrain() {
  if (state.idleHandle !== null || !state.idleQueue.length) return;

  const runBatch = deadline => {
    state.idleHandle = null;
    if (!state.running || !getSettings().enabled) {
      cancelIdleQueue();
      return;
    }
    if (isHostStreaming()) {
      // Tạm hoãn khi đang tạo chữ streaming, sẽ thử lại sau
      const t = setTimeout(() => {
        state.timers.delete(t);
        scheduleIdleDrain();
      }, 240);
      state.timers.add(t);
      return;
    }

    const start = performance.now();
    const ctx = getSTContext();
    let processedCount = 0;

    while (state.idleQueue.length > 0) {
      const el = state.idleQueue.shift();
      state.idleQueuedSet.delete(el);
      if (shouldProcessMesText(el, ctx)) {
        scanSingleMesText(el);
      }
      processedCount++;
      const elapsed = performance.now() - start;
      const outOfTime = deadline && typeof deadline.timeRemaining === 'function'
        ? (deadline.timeRemaining() < 2 && processedCount >= 2)
        : (elapsed >= IDLE_BUDGET_MS && processedCount >= 2);
      if (outOfTime) break;
    }

    if (state.idleQueue.length > 0) {
      scheduleIdleDrain();
    }
  };

  if (typeof globalThis.requestIdleCallback === 'function') {
    state.idleUsingRIC = true;
    state.idleHandle = globalThis.requestIdleCallback(runBatch, { timeout: 300 });
  } else {
    state.idleUsingRIC = false;
    state.idleHandle = setTimeout(() => runBatch(null), 16);
  }
}

function enqueueMesText(mesText, immediate = false) {
  if (!state.running || !getSettings().enabled || !mesText) return;
  if (immediate && !isHostStreaming()) {
    if (shouldProcessMesText(mesText, getSTContext())) {
      scanSingleMesText(mesText);
    }
    return;
  }
  if (!state.idleQueuedSet.has(mesText)) {
    state.idleQueuedSet.add(mesText);
    state.idleQueue.push(mesText);
  }
  scheduleIdleDrain();
}

/**
 * Quét khung chat: xử lý ngay 6 tin nhắn mới nhất, các tin nhắn cũ hơn đưa vào hàng đợi quét dần khi rảnh
 */
function scanAllChatFloors(force = false, ignoreRecentProcessed = false) {
  if (!state.running || !getSettings().enabled) return;
  const trie = state.db.trie;
  if (!trie || !trie.size) return;

  const chat = document.getElementById('chat');
  if (!chat) return;
  const allNodes = [...chat.querySelectorAll('.mes_text')];
  if (!allNodes.length) return;

  const ctx = getSTContext();
  const recentStart = Math.max(0, allNodes.length - IMMEDIATE_RECENT_FLOORS);

  if (force || !isHostStreaming()) {
    for (let i = allNodes.length - 1; i >= recentStart; i--) {
      const el = allNodes[i];
      if (shouldProcessMesText(el, ctx)) scanSingleMesText(el, ignoreRecentProcessed);
    }
  } else {
    for (let i = allNodes.length - 1; i >= recentStart; i--) {
      enqueueMesText(allNodes[i], false);
    }
  }

  // Đưa các tin nhắn cũ hơn theo thứ tự từ gần tới xa vào hàng đợi quét nền
  for (let i = recentStart - 1; i >= 0; i--) {
    enqueueMesText(allNodes[i], false);
  }
}

function unwrapAllLinks() {
  const links = document.querySelectorAll('#chat [data-wblp-link]');
  if (!links.length) return;
  state.mutatingDom = true;
  try {
    const parentsToNormalize = new Set();
    for (const link of links) {
      const parent = link.parentNode;
      if (!parent) continue;
      parent.replaceChild(document.createTextNode(link.textContent || ''), link);
      parentsToNormalize.add(parent);
    }
    // Gộp các text node liền kề để không bị đứt từ khóa khi quét lại
    for (const parent of parentsToNormalize) {
      try { parent.normalize(); } catch {}
    }
  } finally {
    state.mutatingDom = false;
  }
}

function relinkAllMessages() {
  cancelIdleQueue();
  unwrapAllLinks();
  state.processedTexts = new WeakSet();
  if (state.running && getSettings().enabled) {
    scanAllChatFloors();
  }
}

/* ==================== Trình đọc hồ sơ & Modal quản lý Danh mục ==================== */
/* Các chế độ xem dùng chung một modal, quản lý tiêu điểm và ngăn xếp lịch sử. */

const glyphs = {
  book: 'M12 6Q7 2 2 4v14q5-2 10 2 5-4 10-2V4q-5-2-10 2v14M5 8l4 1M5 12l4 1m6-4 4-1m-4 5 4-1',
  compass: 'M22 12a10 10 0 11-20 0 10 10 0 0120 0M17 7l-3 7-7 3 3-7zM11 11l2 2',
  settings: 'M3 6h3m4 0h11M3 12h11m4 0h3M3 18h5m4 0h9M10 6a2 2 0 11-4 0 2 2 0 014 0M18 12a2 2 0 11-4 0 2 2 0 014 0M12 18a2 2 0 11-4 0 2 2 0 014 0',
  close: 'M5 5l14 14M5 19L19 5',
  search: 'M17 10a7 7 0 11-14 0 7 7 0 0114 0m-2 5 6 6',
  back: 'M21 12H3m7-7-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  reset: 'M3 5v6h6M4 10a8.5 8.5 0 117 11',
  copy: 'M9 8h11v13H9zM6 16H4V3h11v2',
  update: 'M12 2v13l-5-5m5 5 5-5M3 15v5h18v-5',
  check: 'M4 13l5 5 11-12',
  star: 'M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z',
  quill: 'M2 22l14-14M6 18l1-9 7-6 7-1-1 7-4 4-4 1 2 1-3 3z',
  world: 'M22 12a10 10 0 11-20 0 10 10 0 0120 0M12 2q-9 10 0 20 9-10 0-20M2 12h20M4 6q8 4 16 0M4 18q8-4 16 0',
  character: 'M16 8a4 4 0 11-8 0 4 4 0 018 0M4 20q0-6 8-6t8 6zM12 14v6',
  geography: 'M1 19l7-12 3 5 4-8 8 15zM8 18l3-6M5 12l3 1 2-1m2-2 3 1 3-1',
  faction: 'M12 2l8 3v6q0 6-8 11-8-5-8-11V5zM8 8l4 2 4-2m-4 2v6',
  species_item: 'M3 9l5-6h8l5 6-9 12zM3 9h18M8 3l2 6 2 12 2-12 2-6',
  other: 'M5 3h14v18l-7-4-7 4zM9 8h6m-6 4h3',
  moon: 'M21 14A10 10 0 0110 3a9.5 9.5 0 1011 11zm-4-12v6m-3-3h6',
  sun: 'M17 12a5 5 0 11-10 0 5 5 0 0110 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
};
function ui(tag, cls, ...children) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.append(...children);
  return el;
}
const block = (cls, ...children) => ui('div', cls, ...children);
const labelText = (cls, text) => ui('span', cls, text);
function glyph(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'wblp-icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', glyphs[name] || glyphs.book);
  svg.append(path);
  return svg;
}
function action(cls, title, handler, symbol) {
  const btn = ui('button', cls);
  btn.type = 'button';
  if (symbol) btn.append(glyph(symbol));
  if (title) btn.append(title);
  btn.addEventListener('click', handler);
  return btn;
}
function later(fn, delay) {
  const timer = setTimeout(() => {
    state.timers.delete(timer);
    if (state.running) fn();
  }, delay);
  state.timers.add(timer);
  return timer;
}
function syncModalViewport() {
  const { overlay } = state.modal;
  if (!overlay) return;
  const vp = globalThis.visualViewport;
  const height = vp?.height || globalThis.innerHeight;
  Object.assign(overlay.style, {
    top: (vp?.offsetTop || 0) + 'px',
    left: (vp?.offsetLeft || 0) + 'px',
    width: (vp?.width || globalThis.innerWidth) + 'px',
    height: height + 'px',
  });
  overlay.classList.toggle('wblp-short', height < 485);
}

function bindModalViewport() {
  if (state.modal.vpCleanup) return;
  const onResize = () => { if (state.modal.isOpen) syncModalViewport(); };
  globalThis.addEventListener('resize', onResize, { passive: true });
  if (globalThis.visualViewport) {
    globalThis.visualViewport.addEventListener('resize', onResize, { passive: true });
    globalThis.visualViewport.addEventListener('scroll', onResize, { passive: true });
  }
  state.modal.vpCleanup = () => {
    globalThis.removeEventListener('resize', onResize);
    if (globalThis.visualViewport) {
      globalThis.visualViewport.removeEventListener('resize', onResize);
      globalThis.visualViewport.removeEventListener('scroll', onResize);
    }
    state.modal.vpCleanup = null;
  };
}

const pages = [
  ['directory', 'Danh mục', 'book'],
  ['worldview', 'Thế giới', 'compass'],
  ['settings', 'Cài đặt', 'settings'],
];

function openPage(key, opener = null, fromTab = false) {
  if (!state.running) return;
  const m = state.modal;
  if (m.isOpen && m.viewMode === key && fromTab) return;
  if (m.isOpen && ['entry', 'chooser'].includes(m.viewMode) && fromTab) rememberView();
  if (m.isOpen && m.viewMode === 'settings') flushTextChanges();
  openModalShell(opener);
  m.currentEntryId = null;
  m.focusAlias = '';
  m.showingFullEntry = false;
  m.activeSlice = null;
  m.viewMode = key;
  m.tab = key;
  m.bodyEl.scrollTop = 0;
  if (key === 'directory') renderDirectoryView();
  else if (key === 'worldview') renderWorldviewView();
  else renderSettings();
  if (fromTab) focusQuiet(m.tabs.get(key));
}
function focusQuiet(node) {
  try { node?.focus({ preventScroll: true }); } catch {}
}
function rememberView() {
  const m = state.modal;
  if (!m.isOpen) return;
  const { viewMode, currentEntryId, showingRaw, focusAlias, showingFullEntry, tab, chooser } = m;
  const focusIndex = [...m.bodyEl.querySelectorAll('button,[tabindex="0"]')].indexOf(document.activeElement);
  m.historyStack.push({ viewMode, currentEntryId, showingRaw, focusAlias, showingFullEntry, tab, chooser, focusIndex, top: m.bodyEl.scrollTop });
  if (m.historyStack.length > 60) m.historyStack.shift();
}
function restoreView() {
  const m = state.modal;
  let prev;
  do { prev = m.historyStack.pop(); }
  while (prev?.viewMode === 'entry' && !state.db.entryMap.has(prev.currentEntryId));
  if (!prev) return openPage('directory');
  if (m.viewMode === 'settings') flushTextChanges();
  m.tab = prev.tab;
  if (prev.viewMode === 'entry') {
    showEntryById(prev.currentEntryId, m.opener, false, prev.focusAlias || '');
    if (prev.showingRaw || prev.showingFullEntry) {
      m.showingRaw = Boolean(prev.showingRaw);
      m.showingFullEntry = Boolean(prev.showingFullEntry);
      renderCurrentEntryBody();
    }
  } else if (prev.viewMode === 'chooser') {
    openChooserModal(prev.chooser.alias, prev.chooser.candidateIds);
  } else openPage(prev.viewMode);
  m.bodyEl.scrollTop = prev.top;
  const prevNode = m.bodyEl.querySelectorAll('button,[tabindex="0"]')[prev.focusIndex];
  focusQuiet(prevNode || m.tabs.get(m.tab));
}
function updateHeader() {
  const m = state.modal;
  if (!m.overlay) return;
  m.overlay.dataset.view = m.viewMode;
  m.backBtn.hidden = !m.historyStack.length;
  m.rawToggleBtn.hidden = m.viewMode !== 'entry';
  if (m.viewMode !== 'entry' && m.scopeBar) {
    m.scopeBar.hidden = true;
    m.scopeToggleBtn.hidden = true;
  }
  for (const [key, btn] of m.tabs) {
    btn.setAttribute('aria-selected', String(m.tab === key));
    btn.tabIndex = m.tab === key ? 0 : -1;
  }
  m.bodyEl.setAttribute('aria-labelledby', m.tabs.get(m.tab).id);
  const main = m.viewMode === m.tab;
  if (main) {
    m.kickerEl.textContent = state.currentCardLabel;
    m.kickerEl.title = state.currentCardLabel;
    m.titleEl.textContent = 'Tra Cứu Worldbook';
    m.subtitleEl.hidden = true;
    m.footLeftEl.textContent = '';
    m.footRightEl.textContent = '';
  }
  m.footer.hidden = main;
}

function ensureModal() {
  const m = state.modal;
  if (m.overlay?.isConnected) return;
  document.getElementById(OVERLAY_ID)?.remove();
  const overlay = block();
  overlay.id = OVERLAY_ID;
  overlay.hidden = true;
  const dialog = block('wblp-dialog');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'wblp-dialog-title');
  dialog.tabIndex = -1;
  const backBtn = action('wblp-action-btn wblp-back', 'Quay lại', restoreView, 'back');
  const rawToggleBtn = action('wblp-action-btn', '', () => {
    m.showingRaw = !m.showingRaw;
    renderCurrentEntryBody();
  });
  const closeBtn = action('wblp-close', '', closeModal, 'close');
  closeBtn.setAttribute('aria-label', 'Đóng popup');
  const titleEl = ui('h2', 'wblp-title');
  titleEl.id = 'wblp-dialog-title';
  const kickerEl = block('wblp-kicker');
  const subtitleEl = block('wblp-subtitle');
  const seal = block('wblp-seal', glyph('book'));
  const head = block('wblp-head', block('wblp-head-top', seal,
    block('wblp-caption', titleEl, kickerEl),
    block('wblp-head-actions', backBtn, rawToggleBtn, closeBtn)), subtitleEl);
  const tabs = new Map();
  const strip = block('wblp-tabs');
  strip.setAttribute('role', 'tablist');
  strip.setAttribute('aria-label', 'Tra Cứu Worldbook');
  for (const [i, [key, title, icon]] of pages.entries()) {
    const btn = action('wblp-tab', title, () => openPage(key, m.opener, true), icon);
    btn.setAttribute('role', 'tab');
    btn.id = 'wblp-tab-' + key;
    btn.setAttribute('aria-controls', 'wblp-page');
    btn.addEventListener('keydown', ev => {
      const idx = { ArrowRight: (i + 1) % 3, ArrowLeft: (i + 2) % 3, Home: 0, End: 2 }[ev.key];
      if (typeof idx !== 'number') return;
      ev.preventDefault();
      openPage(pages[idx][0], m.opener, true);
    });
    tabs.set(key, btn);
    strip.append(btn);
  }
  const scopeNoteEl = labelText('wblp-scope-note', '');
  const scopeToggleBtn = action('wblp-scope-btn', '', () => {
    m.showingFullEntry = !m.showingFullEntry;
    renderCurrentEntryBody();
  });
  scopeToggleBtn.hidden = true;
  const scopeBar = block('wblp-scope-bar', scopeNoteEl, scopeToggleBtn);
  scopeBar.hidden = true;
  const bodyEl = block('wblp-body');
  bodyEl.id = 'wblp-page';
  bodyEl.tabIndex = 0;
  bodyEl.setAttribute('role', 'tabpanel');
  const footLeftEl = ui('span');
  const footRightEl = ui('span');
  const footer = block('wblp-foot', footLeftEl, footRightEl);
  dialog.append(head, strip, scopeBar, bodyEl, footer);
  overlay.append(dialog);
  overlay.addEventListener('click', ev => {
    if (ev.target === overlay) return closeModal();
    const choice = closestFromTarget(ev.target, '[data-wblp-choose]');
    if (choice) {
      const chosenAlias = m.chooser?.alias || '';
      rememberView();
      showEntryById(choice.dataset.wblpChoose, m.opener, false, chosenAlias);
      return;
    }
    const inner = closestFromTarget(ev.target, '[data-wblp-inner]');
    if (inner) activateAlias(inner.dataset.wblpInner, m.opener, m.currentEntryId);
  });
  document.body.append(overlay);
  Object.assign(m, { overlay, dialog, kickerEl, backBtn, rawToggleBtn, tabs, closeBtn,
    titleEl, subtitleEl, scopeBar, scopeNoteEl, scopeToggleBtn, bodyEl, footer, footLeftEl, footRightEl });
  applyRootAttributes();
}

function openModalShell(opener) {
  ensureModal();
  const m = state.modal;
  if (m.isOpen) return;
  m.opener = opener || document.activeElement;
  m.tab = 'directory';
  m.prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  m.overlay.hidden = false;
  m.isOpen = true;
  syncModalViewport();
  bindModalViewport();
  focusQuiet(m.dialog);
}

function closeModal() {
  const m = state.modal;
  if (!m.isOpen) return;
  const opener = m.opener;
  m.isOpen = false;
  flushTextChanges();
  m.historyStack = [];
  m.chooser = null;
  m.currentEntryId = null;
  m.focusAlias = '';
  m.showingFullEntry = false;
  m.activeSlice = null;
  m.vpCleanup?.();
  m.overlay.hidden = true;
  m.bodyEl.replaceChildren();
  document.body.style.overflow = m.prevOverflow || '';
  m.opener = null;
  if (opener?.isConnected) focusQuiet(opener);
}
/* ---------- Định dạng văn bản an toàn + Nhảy chéo từ khóa trong popup ---------- */

function appendInlineWithLinks(parent, text, currentEntryId, linkContext = null) {
  const settings = getSettings();
  const trie = (settings.enableInnerLinks && state.db.trie && currentEntryId) ? state.db.trie : null;
  const allowSiblings = Boolean(linkContext && linkContext.allowSameEntrySiblings);
  const selfTokens = (linkContext && linkContext.selfTokens) || null;
  const excludeSet = (!allowSiblings && currentEntryId) ? new Set([currentEntryId]) : null;

  const isSelfSliceAlias = alias => {
    if (!allowSiblings || !currentEntryId) return false;
    const ids = state.db.aliasIndex.get(alias) || [];
    if (!ids.length || ids.some(id => id !== currentEntryId)) return false;
    if (!selfTokens) return false;
    return selfTokens.has(trimQuotes(alias).replace(/\s+/g, '').toLowerCase());
  };

  const appendPlainWithInnerLinks = segment => {
    if (!segment) return;
    if (!trie) {
      parent.appendChild(document.createTextNode(segment));
      return;
    }
    const hits = trie.scan(segment, excludeSet);
    if (!hits.length) {
      parent.appendChild(document.createTextNode(segment));
      return;
    }
    let pos = 0;
    for (const h of hits) {
      if (isSelfSliceAlias(h.alias)) continue;
      if (h.start > pos) {
        parent.appendChild(document.createTextNode(segment.slice(pos, h.start)));
      }
      const span = document.createElement('span');
      span.className = 'wblp-inner-link';
      span.setAttribute('data-wblp-inner', h.alias);
      span.setAttribute('role', 'button');
      span.setAttribute('tabindex', '0');
      span.setAttribute('title', `Chuyển tới: ${h.alias}`);
      span.textContent = segment.slice(h.start, h.end);
      parent.appendChild(span);
      pos = h.end;
    }
    if (pos < segment.length) {
      parent.appendChild(document.createTextNode(segment.slice(pos)));
    }
  };

  const src = String(text || '');
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
  let last = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) appendPlainWithInnerLinks(src.slice(last, m.index));
    const token = m[0];
    if (token.startsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    }
    last = m.index + token.length;
  }
  if (last < src.length) appendPlainWithInnerLinks(src.slice(last));
}

function renderRichLoreText(container, text, currentEntryId, linkContext = null) {
  container.textContent = '';
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  let list = null;
  let inFence = false;
  let fenceLines = [];

  const closeList = () => { list = null; };
  const flushFence = () => {
    if (!fenceLines.length) return;
    const pre = document.createElement('pre');
    pre.className = 'wblp-codeblock';
    pre.textContent = fenceLines.join('\n');
    container.appendChild(pre);
    fenceLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (trimmed.startsWith('```')) {
      closeList();
      if (inFence) {
        flushFence();
        inFence = false;
      } else {
        inFence = true;
      }
      continue;
    }
    if (inFence) {
      fenceLines.push(rawLine);
      continue;
    }

    if (!trimmed) {
      closeList();
      continue;
    }

    const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (heading) {
      closeList();
      const level = Math.min(6, heading[1].length + 2);
      const h = document.createElement(`h${level}`);
      appendInlineWithLinks(h, heading[2], currentEntryId, linkContext);
      container.appendChild(h);
      continue;
    }

    const section = /^(?:【(.+)】|\[([^\]\n]+)\])$/.exec(trimmed);
    if (section) {
      closeList();
      const div = document.createElement('div');
      div.className = 'wblp-section';
      appendInlineWithLinks(div, `[${section[1] || section[2]}]`, currentEntryId, linkContext);
      container.appendChild(div);
      continue;
    }

    if (/^-{3,}$/.test(trimmed)) {
      closeList();
      container.appendChild(document.createElement('hr'));
      continue;
    }

    const ulMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      if (!list || list.tagName !== 'UL') {
        list = document.createElement('ul');
        container.appendChild(list);
      }
      const li = document.createElement('li');
      appendInlineWithLinks(li, ulMatch[1], currentEntryId, linkContext);
      list.appendChild(li);
      continue;
    }

    const olMatch = /^\d+[.、)]\s*(.+)$/.exec(trimmed);
    if (olMatch) {
      if (!list || list.tagName !== 'OL') {
        list = document.createElement('ol');
        container.appendChild(list);
      }
      const li = document.createElement('li');
      appendInlineWithLinks(li, olMatch[1], currentEntryId, linkContext);
      list.appendChild(li);
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(trimmed);
    if (quote) {
      closeList();
      const q = document.createElement('blockquote');
      appendInlineWithLinks(q, quote[1], currentEntryId, linkContext);
      container.appendChild(q);
      continue;
    }

    closeList();
    const p = document.createElement('p');
    appendInlineWithLinks(p, trimmed, currentEntryId, linkContext);
    container.appendChild(p);
  }

  if (inFence) flushFence();
  if (!container.childNodes.length) {
    const empty = document.createElement('div');
    empty.className = 'wblp-empty';
    empty.textContent = 'Entry này hiện chưa có nội dung.';
    container.appendChild(empty);
  }
}

function highlightAndScrollToAlias(container, alias, preferredHeading = '') {
  const needle = trimQuotes(String(alias || '').trim()).normalize('NFC');
  if (!container || !needle) return false;
  const lowerNeedle = needle.toLowerCase();
  const lowerPref = String(preferredHeading || '').trim().normalize('NFC').toLowerCase();
  const wordCharRe = /[\p{Script=Latin}\p{Nd}\p{M}]/u;

  const findBoundIdx = text => {
    const hay = String(text || '').normalize('NFC').toLowerCase();
    let pos = 0;
    while ((pos = hay.indexOf(lowerNeedle, pos)) !== -1) {
      const end = pos + lowerNeedle.length;
      const leftOk = pos === 0 || !wordCharRe.test(hay[pos]) || !wordCharRe.test(hay[pos - 1]);
      const rightOk = end >= hay.length || !wordCharRe.test(hay[end - 1]) || !wordCharRe.test(hay[end]);
      if (leftOk && rightOk) return pos;
      pos += 1;
    }
    return -1;
  };

  const findInRoot = root => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    let fallback = null;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || parent.closest('.wblp-whole-title, pre, code')) continue;
      const rawVal = node.nodeValue || '';
      const boundIdx = findBoundIdx(rawVal);
      if (boundIdx !== -1) return { node, idx: boundIdx };
      if (!fallback) {
        const rawIdx = rawVal.toLowerCase().indexOf(lowerNeedle);
        if (rawIdx !== -1) fallback = { node, idx: rawIdx };
      }
    }
    return fallback;
  };

  let hit = null;
  if (lowerPref) {
    for (const blockEl of container.querySelectorAll('h3, h4, h5, h6, .wblp-section, li, p')) {
      if ((blockEl.textContent || '').toLowerCase().includes(lowerPref)) {
        hit = findInRoot(blockEl);
        if (hit) break;
      }
    }
  }
  if (!hit) hit = findInRoot(container);
  if (!hit) return false;

  const targetNode = hit.idx > 0 ? hit.node.splitText(hit.idx) : hit.node;
  if (targetNode.nodeValue.length > needle.length) {
    targetNode.splitText(needle.length);
  }
  const mark = document.createElement('mark');
  mark.className = 'wblp-focus-hit';
  targetNode.parentNode.replaceChild(mark, targetNode);
  mark.appendChild(targetNode);

  // Chỉ cuộn vùng nội dung bên trong popup để tránh kéo lệch trang chat trên iOS Safari
  const cRect = container.getBoundingClientRect();
  const mRect = mark.getBoundingClientRect();
  if (cRect.height > 0) {
    const offset = (mRect.top - cRect.top) + container.scrollTop - Math.min(72, cRect.height * 0.22);
    container.scrollTop = Math.max(0, Math.round(offset));
  }
  return true;
}

function buildSelfSliceTokens(focusAlias, slice) {
  const set = new Set();
  const add = raw => {
    const s = trimQuotes(String(raw || '').trim()).replace(/\s+/g, '').toLowerCase();
    if (s) set.add(s);
  };
  add(focusAlias);
  if (slice) {
    add(slice.shortTitle);
    add(slice.subTitle);
    for (const m of String(slice.subTitle || '').matchAll(/[「『“"（(]([^」』”"）)\n]{1,60})[」』”"）)]/g)) {
      add(m[1]);
    }
  }
  return set;
}

function renderCurrentEntryBody() {
  const m = state.modal;
  const entry = state.db.entryMap.get(m.currentEntryId);
  if (!entry || !m.bodyEl) return;

  const settings = getSettings();
  const identity = resolveCurrentCardIdentity();
  const prepared = prepareEntryContent(entry.content, {
    userName: identity.userName,
    charName: identity.charName,
    cleanPromptNoise: settings.cleanPromptNoise && !m.showingRaw,
  });

  // Chỉ hiện nút chuyển 'Xem bản gốc / Đọc sạch' khi Entry thực sự có nội dung script/thẻ bị lọc
  const probeClean = prepareEntryContent(entry.content, {
    userName: identity.userName,
    charName: identity.charName,
    cleanPromptNoise: true,
  });

  if (settings.cleanPromptNoise && probeClean.hasCleanedDiff) {
    m.rawToggleBtn.hidden = false;
    m.rawToggleBtn.textContent = m.showingRaw ? 'Đọc sạch' : 'Xem bản gốc';
  } else {
    m.rawToggleBtn.hidden = true;
  }

  const slice = (settings.focusSubEntries && m.focusAlias)
    ? extractSubEntrySlice(probeClean.text, m.focusAlias, entry.title, {
        entryDisplay: entry.display,
        entryFullName: entry.fullName,
        honorificSuffixes: splitWordList(settings.honorificSuffixes),
      })
    : { matched: false, sliceText: '', subTitle: '', shortTitle: '' };
  m.activeSlice = slice;

  const isFocusedView = Boolean(slice.matched && !m.showingFullEntry && !m.showingRaw);
  const allOtherNames = [...new Set([...entry.parts.slice(1), ...entry.aliases, ...entry.derivedAliases])]
    .filter(n => n && n !== entry.title);

  if (isFocusedView) {
    m.titleEl.textContent = slice.subTitle;
    m.kickerEl.textContent = `Trích từ: ${entry.title} - ${formatBookDisplayName(entry.bookName)}`;
    const selfSet = buildSelfSliceTokens(m.focusAlias, slice);
    const sliceLowerNfc = slice.sliceText.normalize('NFC').toLowerCase();
    const localNames = allOtherNames
      .filter(n => !selfSet.has(trimQuotes(n).replace(/\s+/g, '').toLowerCase()) && sliceLowerNfc.includes(n.normalize('NFC').toLowerCase()))
      .slice(0, 6);
    if (localNames.length) {
      m.subtitleEl.textContent = `Từ khóa mục này: ${localNames.join(' / ')}`;
      m.subtitleEl.hidden = false;
    } else {
      m.subtitleEl.textContent = '';
      m.subtitleEl.hidden = true;
    }
  } else {
    m.titleEl.textContent = entry.title;
    const kickerParts = [formatBookDisplayName(entry.bookName)];
    if (entry.category) kickerParts.push(entry.category);
    kickerParts.push(entry.strategyType === 'constant' ? 'Thường trực (Constant)' : 'Kích hoạt (Selective)');
    m.kickerEl.textContent = kickerParts.join(' - ');
    const topNames = allOtherNames.slice(0, 8);
    if (topNames.length) {
      m.subtitleEl.textContent = `Từ khóa: ${topNames.join(' / ')}`;
      m.subtitleEl.hidden = false;
    } else {
      m.subtitleEl.textContent = '';
      m.subtitleEl.hidden = true;
    }
  }

  if (m.scopeBar) {
    if (slice.matched && !m.showingRaw) {
      m.scopeBar.hidden = false;
      m.scopeToggleBtn.hidden = false;
      if (!m.showingFullEntry) {
        m.scopeNoteEl.textContent = `Chỉ hiển thị mục "${slice.shortTitle}" (Gộp: ${entry.title})`;
        m.scopeToggleBtn.textContent = 'Xem toàn bộ';
      } else {
        m.scopeNoteEl.textContent = `Đang hiển thị toàn bộ Entry "${entry.title}"`;
        m.scopeToggleBtn.textContent = `Chỉ xem "${slice.shortTitle}"`;
      }
    } else {
      m.scopeBar.hidden = true;
      m.scopeToggleBtn.hidden = true;
    }
  }

  if (m.showingRaw) {
    m.bodyEl.replaceChildren(ui('pre', 'wblp-codeblock', probeClean.rawText));
  } else if (isFocusedView) {
    renderRichLoreText(m.bodyEl, slice.sliceText, entry.id, {
      allowSameEntrySiblings: true,
      selfTokens: buildSelfSliceTokens(m.focusAlias, slice),
    });
  } else if (!prepared.text && probeClean.hasCleanedDiff) {
    m.bodyEl.replaceChildren(block('wblp-empty', 'Chế độ đọc sạch đã ẩn script và ghi chú. Bấm "Xem bản gốc" để kiểm tra.'));
  } else {
    renderRichLoreText(m.bodyEl, prepared.text, entry.id);
  }

  const currentHeading = m.titleEl.textContent || entry.title;
  if (m.titleEl.scrollWidth > m.titleEl.clientWidth) {
    m.bodyEl.prepend(ui('h3', 'wblp-whole-title', currentHeading));
  }
  m.bodyEl.scrollTop = 0;

  // Tự động tô sáng và cuộn tới vị trí từ khóa tương ứng khi mở ở chế độ xem toàn bộ
  if (!m.showingRaw && !isFocusedView && m.focusAlias) {
    const normFocus = trimQuotes(m.focusAlias).replace(/\s+/g, '').toLowerCase();
    const normTitle = trimQuotes(entry.title).replace(/\s+/g, '').toLowerCase();
    const normDisplay = trimQuotes(entry.display).replace(/\s+/g, '').toLowerCase();
    if (normFocus && normFocus !== normTitle && normFocus !== normDisplay) {
      highlightAndScrollToAlias(m.bodyEl, m.focusAlias, slice.subTitle);
    }
  }
}

function formatBookDisplayName(bookName) {
  const raw = String(bookName || '').trim();
  if (!raw) return 'Hồ sơ Worldbook';
  // Rút gọn dấu thời gian mili-giây tự động sinh của Worldbook chat (VD: "Tên - 2026-..." -> "Tên (Worldbook chat)")
  const cleaned = raw.replace(/\s*-\s*\d{4}-\d{1,2}-\d{1,2}@\d{1,2}h\s*\d{1,2}m\s*\d{1,2}s(?:\s*\d+ms)?$/i, '');
  if (cleaned && cleaned !== raw) {
    return `${cleaned} (Worldbook chat)`;
  }
  return raw;
}

function showEntryById(entryId, opener, pushCurrentToHistory = false, clickedAlias = '') {
  const entry = state.db.entryMap.get(entryId);
  if (!entry) return;

  const m = state.modal;
  if (pushCurrentToHistory) rememberView();
  if (!state.running) return;
  openModalShell(opener);
  m.viewMode = 'entry';
  m.currentEntryId = entryId;
  m.showingRaw = false;
  m.focusAlias = String(clickedAlias || '').trim();
  m.showingFullEntry = false;
  m.kickerEl.title = entry.bookName || '';

  updateHeader();

  m.footLeftEl.textContent = formatBookDisplayName(entry.bookName);
  m.footLeftEl.title = entry.bookName;
  m.footRightEl.textContent = entry.linkActive ? 'Gạch chân: Đang bật' : `Gạch chân: Đã tắt (${entry.muteReason || 'Chưa bật'})`;

  renderCurrentEntryBody();
  syncModalViewport();
  focusQuiet(m.bodyEl);
}

function openChooserModal(alias, candidateIds, opener) {
  openModalShell(opener);
  const m = state.modal;
  m.viewMode = 'chooser';
  m.currentEntryId = null;
  m.focusAlias = '';
  m.showingFullEntry = false;
  m.activeSlice = null;
  m.chooser = { alias, candidateIds };
  updateHeader();

  m.kickerEl.textContent = 'Chọn Entry trùng tên';
  m.titleEl.textContent = alias;
  m.subtitleEl.textContent = `Có ${candidateIds.length} Entry khớp từ khóa này, hãy chọn Entry muốn xem:`;
  m.subtitleEl.hidden = false;

  m.bodyEl.textContent = '';
  const ul = document.createElement('ul');
  ul.className = 'wblp-choices';

  for (const id of candidateIds) {
    const entry = state.db.entryMap.get(id);
    if (!entry) continue;
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wblp-choice-btn';
    btn.setAttribute('data-wblp-choose', entry.id);

    const nameSpan = document.createElement('span');
    nameSpan.className = 'wblp-choice-name';
    nameSpan.textContent = entry.fullName;

    const metaSpan = document.createElement('span');
    metaSpan.className = 'wblp-choice-meta';
    metaSpan.textContent = [formatBookDisplayName(entry.bookName), entry.category].filter(Boolean).join(' - ');
    metaSpan.title = entry.bookName || '';

    btn.append(nameSpan, metaSpan);
    li.appendChild(btn);
    ul.appendChild(li);
  }

  m.bodyEl.appendChild(ul);
  m.bodyEl.scrollTop = 0;
  m.footLeftEl.textContent = 'Có thể tắt gạch chân của Entry trùng tên trong Danh mục.';
  m.footLeftEl.title = '';
  focusQuiet(m.bodyEl);
  m.footRightEl.textContent = '';
  syncModalViewport();
}

function activateAlias(alias, opener, fromEntryId = null) {
  const trimmed = String(alias || '').trim();
  if (!trimmed) return;
  const allIds = state.db.aliasIndex.get(trimmed) || [];
  let candidates = allIds.filter(id => id !== fromEntryId);
  // Khi đang đọc lát cắt một nhân vật trong Entry gộp, cho phép bấm tên nhân vật khác cùng Entry để chuyển nhanh
  if (!candidates.length && fromEntryId && allIds.includes(fromEntryId)) {
    const m = state.modal;
    if (m.viewMode === 'entry' && m.currentEntryId === fromEntryId && m.activeSlice?.matched && !m.showingFullEntry) {
      const selfSet = buildSelfSliceTokens(m.focusAlias, m.activeSlice);
      if (!selfSet.has(trimQuotes(trimmed).replace(/\s+/g, '').toLowerCase())) {
        candidates = [fromEntryId];
      }
    }
  }
  if (!candidates.length) return;

  // Nếu có nhiều ứng viên, ưu tiên Entry khớp chính xác tiêu đề hiển thị
  if (candidates.length > 1) {
    const exact = candidates.filter(id => {
      const e = state.db.entryMap.get(id);
      const normTrim = trimmed.normalize('NFC').toLowerCase();
      return e && (e.title.normalize('NFC').toLowerCase() === normTrim || e.display.normalize('NFC').toLowerCase() === normTrim);
    });
    if (exact.length === 1) candidates = exact;
  }

  if (candidates.length === 1) {
    showEntryById(candidates[0], opener, state.modal.isOpen, trimmed);
  } else {
    if (state.modal.isOpen) rememberView();
    openChooserModal(trimmed, candidates, opener);
  }
}

/* ---------- Giao diện Danh mục & Bật/tắt từng Entry ---------- */

function toggleSingleEntryOverride(entryId) {
  const entry = state.db.entryMap.get(entryId);
  if (!entry) return;
  const profile = ensureCardProfileMut(state.currentCardKey);
  const nextActive = !entry.linkActive;
  profile.entryOverrides[entryId] = nextActive ? 'on' : 'off';
  saveSettings();
  rebuildDatabaseAndRelink();
}

function resetCardEntryOverrides() {
  const profile = ensureCardProfileMut(state.currentCardKey);
  profile.entryOverrides = {};
  saveSettings();
  rebuildDatabaseAndRelink();
}

function makeSearch(value, placeholder, onSearch) {
  const input = ui('input', 'wblp-dir-search');
  input.type = 'search';
  input.placeholder = placeholder;
  input.setAttribute('aria-label', placeholder);
  input.value = value;
  input.addEventListener('input', () => onSearch(input.value));
  return block('wblp-search', glyph('search'), input);
}

function makeChip(key, label, total, selected, onSelect) {
  const chip = action('wblp-chip', label, () => onSelect(key));
  chip.setAttribute('aria-pressed', String(key === selected));
  chip.dataset.filter = key;
  chip.append(labelText('wblp-number', String(total)));
  return chip;
}

function directoryCard(entry) {
  const m = state.modal;
  const main = action('wblp-dir-main', '', () => {
    rememberView();
    showEntryById(entry.id);
  });
  const badge = labelText('wblp-lamp ' + (!entry.enabled ? 'is-disabled' :
    entry.strategyType === 'constant' ? 'is-constant' : 'is-selective'), '');
  badge.title = !entry.enabled ? 'Đang tắt trong Worldbook' : entry.strategyType === 'constant' ? 'Đèn xanh dương (Constant)' : 'Đèn xanh lục (Selective)';
  const titleRow = block('wblp-dir-title-row', badge, labelText('wblp-dir-name', entry.display));
  const details = block('wblp-sources');
  if (entry.category) details.append(labelText('wblp-dir-tag', entry.category));
  if (state.loadedBooks.length > 1) {
    const book = labelText('wblp-source', formatBookDisplayName(entry.bookName));
    book.title = entry.bookName;
    details.append(book);
  }
  const words = [...entry.aliases, ...entry.derivedAliases];
  const caption = entry.linkActive ? (words.slice(0, 6).join(', ') || 'Chưa có từ khóa đạt độ dài tối thiểu')
    : (entry.muteReason || 'Đã tắt gạch chân');
  const sub = block('wblp-dir-sub', caption + (entry.linkActive && words.length > 6 ? '...' : ''));
  sub.title = entry.linkActive ? words.join(', ') : caption;
  const kind = classifyLoreEntry(entry);
  const icon = block('wblp-bestiary', glyph(kind));
  main.append(icon, block('wblp-dir-info', titleRow, details, sub));
  const toggleBtn = action('wblp-toggle-btn wblp-line-switch', '', () => {
    const index = [...m.bodyEl.querySelectorAll('.wblp-line-switch')].indexOf(toggleBtn);
    const top = m.bodyEl.scrollTop;
    toggleSingleEntryOverride(entry.id);
    m.bodyEl.scrollTop = top;
    const switches = m.bodyEl.querySelectorAll('.wblp-line-switch');
    focusQuiet(switches[Math.min(index, switches.length - 1)] || m.bodyEl);
  });
  toggleBtn.setAttribute('aria-pressed', String(entry.linkActive));
  toggleBtn.setAttribute('aria-label', 'Gạch chân cho ' + entry.display);
  toggleBtn.append(labelText('', entry.linkActive ? 'Bật' : 'Tắt'), labelText('wblp-switch', ''));
  return block('wblp-dir-item' + (entry.linkActive ? '' : ' is-muted'), main, toggleBtn);
}

function renderDirectoryView() {
  const m = state.modal;
  updateHeader();
  const { entries, stats } = state.db;
  const profile = getCardProfile(getSettings(), state.currentCardKey);
  const list = block('wblp-choices');
  const result = labelText('wblp-count', '');
  result.setAttribute('role', 'status');
  const reset = action('wblp-text-btn', 'Khôi phục mặc định', resetCardEntryOverrides, 'reset');
  reset.disabled = !Object.keys(profile.entryOverrides).length;
  const filterRow = block('wblp-dir-filters');
  const blue = entries.filter(e => e.strategyType === 'constant').length;
  const filters = [
    ['all', 'Tất cả', stats.totalEntries],
    ['active', 'Đang bật', stats.activeEntries],
    ['muted', 'Đã tắt', stats.mutedEntries],
    ['constant', 'Lam', blue],
    ['selective', 'Lục', entries.length - blue],
  ];
  function renderList() {
    const q = m.dirQuery.trim();
    const matchQuery = createSearchMatcher(q);
    const filtered = entries.filter(e => {
      if (m.dirFilter === 'active' && !e.linkActive) return false;
      if (m.dirFilter === 'muted' && e.linkActive) return false;
      if (m.dirFilter === 'constant' && e.strategyType !== 'constant') return false;
      if (m.dirFilter === 'selective' && e.strategyType === 'constant') return false;
      if (!q) return true;
      return [e.fullName, e.bookName, e.category, ...e.keys, ...e.aliases, ...e.derivedAliases, e.content]
        .some(word => matchQuery(word));
    });
    result.textContent = filtered.length + ' Entry - ' + stats.keywordCount + ' từ khóa';
    list.replaceChildren();
    if (!filtered.length) {
      list.append(block('wblp-empty', entries.length ? 'Không tìm thấy Entry phù hợp, thử từ khóa hoặc bộ lọc khác.' : 'Chưa có Entry nào, hãy kiểm tra phạm vi Worldbook trong Cài đặt.'));
      return;
    }
    // Tạo phần tử danh mục theo từng đợt để tránh render hàng ngàn dòng cùng lúc.
    let offset = 0;
    function more() {
      const frag = document.createDocumentFragment();
      const limit = Math.min(offset ? offset + 80 : m.dirLimit, filtered.length);
      m.dirLimit = Math.max(80, limit);
      while (offset < limit) frag.append(directoryCard(filtered[offset++]));
      if (offset < filtered.length) {
        const next = action('wblp-toggle-btn wblp-more', 'Xem thêm (còn ' + (filtered.length - offset) + ' Entry)', () => {
          next.remove();
          more();
        });
        frag.append(next);
      }
      list.append(frag);
    }
    more();
  }
  const select = key => {
    m.dirFilter = key;
    m.dirLimit = 80;
    for (const chip of filterRow.children) chip.setAttribute('aria-pressed', String(chip.dataset.filter === key));
    renderList();
  };
  for (const [key, label, total] of filters) filterRow.append(makeChip(key, label, total, m.dirFilter, select));
  const search = makeSearch(m.dirQuery, 'Tìm Entry, từ khóa hoặc nội dung', val => {
    m.dirLimit = 80;
    m.dirQuery = val;
    renderList();
  });
  m.bodyEl.replaceChildren(block('wblp-dir-toolbar', search, filterRow), block('wblp-result-row', result, reset), list);
  renderList();
}

function openDirectoryModal(opener = null) {
  openPage('directory', opener);
}
/* ---------- Giao diện Tổng quan thế giới cục bộ (Rút gọn / Chi tiết) ---------- */

async function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  try {
    const ta = ui('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px';
    state.modal.overlay.append(ta);
    try {
      ta.select();
      return Boolean(document.execCommand('copy'));
    } finally { ta.remove(); }
  } catch {
    return false;
  }
}

function renderWorldviewView() {
  const m = state.modal;
  if (!m.bodyEl) return;

  const identity = resolveCurrentCardIdentity();
  const summary = buildWorldviewSummary(state.db.entries, {
    userName: identity.userName,
    charName: identity.charName,
  });

  updateHeader();
  m.bodyEl.replaceChildren();

  // Nếu nhóm đang chọn không có ở card mới, đặt lại về Tất cả
  if (m.wvCategory !== 'all' && !summary.categories.some(c => c.key === m.wvCategory)) {
    m.wvCategory = 'all';
  }

  const toolbar = document.createElement('div');
  toolbar.className = 'wblp-wv-toolbar';

  const topRow = document.createElement('div');
  topRow.className = 'wblp-wv-toprow';

  const segGroup = document.createElement('div');
  segGroup.className = 'wblp-seg-group';
  for (const [modeKey, modeLabel] of [['brief', 'Rút gọn'], ['detailed', 'Chi tiết']]) {
    const segBtn = document.createElement('button');
    segBtn.type = 'button';
    segBtn.className = 'wblp-seg-btn';
    segBtn.setAttribute('aria-pressed', m.wvMode === modeKey ? 'true' : 'false');
    segBtn.textContent = modeLabel;
    segBtn.addEventListener('click', () => {
      if (m.wvMode === modeKey) return;
      m.wvMode = modeKey;
      renderWorldviewView();
    });
    segGroup.appendChild(segBtn);
  }

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'wblp-toggle-btn';
  copyBtn.append(glyph('copy'), 'Chép Markdown');
  copyBtn.addEventListener('click', async () => {
    const md = formatWorldviewMarkdown(summary, m.wvMode);
    const ok = await copyTextToClipboard(md);
    copyBtn.textContent = ok ? 'Đã chép ✓' : 'Lỗi sao chép';
    if (copyBtn.isConnected && state.running) later(() => { copyBtn.replaceChildren(glyph('copy'), 'Chép Markdown'); }, 1600);
  });

  topRow.append(segGroup, copyBtn);

  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'wblp-dir-search';
  searchInput.placeholder = 'Tìm thế giới quan, từ khóa hoặc mô tả';
  searchInput.setAttribute('aria-label', searchInput.placeholder);
  searchInput.value = m.wvQuery || '';

  const filterRow = document.createElement('div');
  filterRow.className = 'wblp-dir-filters';

  const catFilters = [
    ['all', 'Tất cả', summary.includedCount],
    ...summary.categories.map(c => [c.key, c.shortLabel, c.items.length]),
  ];
  for (const [catKey, catLabel, count] of catFilters) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'wblp-chip';
    chip.setAttribute('aria-pressed', m.wvCategory === catKey ? 'true' : 'false');
    chip.append(catLabel, labelText('wblp-number', String(count)));
    chip.addEventListener('click', () => {
      m.wvCategory = catKey;
      renderWorldviewView();
    });
    filterRow.appendChild(chip);
  }

  toolbar.append(topRow, block('wblp-search', glyph('search'), searchInput), filterRow);

  const contentWrap = document.createElement('div');

  const renderSections = () => {
    contentWrap.textContent = '';
    if (!summary.includedCount) {
      const empty = document.createElement('div');
      empty.className = 'wblp-empty';
      empty.textContent = 'Chưa phát hiện Entry Worldbook nào để tổng hợp cho nhân vật/phiên hiện tại.';
      contentWrap.appendChild(empty);
      return;
    }

    const q = (m.wvQuery || '').trim();
    const matchQuery = createSearchMatcher(q);
    const matchedGroups = [];
    let totalVisible = 0;

    for (const cat of summary.categories) {
      if (m.wvCategory !== 'all' && cat.key !== m.wvCategory) continue;
      const items = q
        ? cat.items.filter(it =>
          matchQuery(it.title) ||
          matchQuery(it.brief) ||
          matchQuery(it.detailText) ||
          it.keywords.some(k => matchQuery(k))
        )
        : cat.items;
      if (items.length) {
        matchedGroups.push({ ...cat, items });
        totalVisible += items.length;
      }
    }

    if (!matchedGroups.length) {
      const empty = document.createElement('div');
      empty.className = 'wblp-empty';
      empty.textContent = 'Không tìm thấy thiết lập thế giới quan nào khớp từ khóa.';
      contentWrap.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    let globalIndex = 0;
    // Ở bản Chi tiết khi có > 20 Entry chỉ mở sẵn 14 mục đầu, các mục còn lại bấm mới render để tránh lag trên điện thoại
    const autoCollapseThreshold = totalVisible > 20 ? 14 : Infinity;

    for (const group of matchedGroups) {
      const sec = document.createElement('div');
      sec.className = 'wblp-wv-section';

      const head = document.createElement('h3');
      head.className = 'wblp-wv-cat-head';
      const headTitle = document.createElement('span');
      headTitle.textContent = group.label;
      const headCount = document.createElement('span');
      headCount.className = 'wblp-wv-cat-count';
      headCount.textContent = `${group.items.length} Entry`;
      head.append(glyph(group.key), headTitle, headCount);
      sec.appendChild(head);

      const list = document.createElement('div');
      list.className = 'wblp-wv-list';

      for (const item of group.items) {
        globalIndex++;
        if (m.wvMode === 'brief') {
          const card = document.createElement('button');
          card.type = 'button';
          card.className = 'wblp-wv-brief-card';
          card.setAttribute('title', 'Bấm để xem toàn văn Entry này');
          card.addEventListener('click', () => {
            rememberView();
            showEntryById(item.id, m.opener, false);
          });

          const titleRow = document.createElement('div');
          titleRow.className = 'wblp-dir-title-row';

          const lamp = document.createElement('span');
          lamp.className = `wblp-lamp ${item.strategyType === 'constant' ? 'is-constant' : 'is-selective'}`;
          const nameEl = document.createElement('span');
          nameEl.className = 'wblp-dir-name';
          nameEl.textContent = item.title;
          titleRow.append(lamp, nameEl);

          for (const kw of item.keywords.slice(0, 3)) {
            const tag = document.createElement('span');
            tag.className = 'wblp-dir-tag';
            tag.textContent = kw;
            titleRow.appendChild(tag);
          }

          const briefEl = document.createElement('div');
          briefEl.className = 'wblp-wv-brief-text';
          briefEl.textContent = item.brief;

          card.append(titleRow, briefEl);
          list.appendChild(card);
        } else {
          const startCollapsed = globalIndex > autoCollapseThreshold;
          const card = document.createElement('div');
          card.className = `wblp-wv-detail-card${startCollapsed ? ' is-collapsed' : ''}`;

          const cardHead = document.createElement('div');
          cardHead.className = 'wblp-wv-detail-head';

          const titleRow = document.createElement('div');
          titleRow.className = 'wblp-dir-title-row';
          const lamp = document.createElement('span');
          lamp.className = `wblp-lamp ${item.strategyType === 'constant' ? 'is-constant' : 'is-selective'}`;
          const nameEl = document.createElement('span');
          nameEl.className = 'wblp-dir-name';
          nameEl.textContent = item.title;
          titleRow.append(lamp, nameEl);
          for (const kw of item.keywords.slice(0, 2)) {
            const tag = document.createElement('span');
            tag.className = 'wblp-dir-tag';
            tag.textContent = kw;
            titleRow.appendChild(tag);
          }

          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'wblp-wv-open-link';
          openBtn.textContent = 'Xem đầy đủ';
          openBtn.addEventListener('click', () => {
            rememberView();
            showEntryById(item.id);
          });
          const cardBody = document.createElement('div');
          cardBody.className = 'wblp-wv-detail-body';
          let rendered = false;
          const ensureBodyRendered = () => {
            if (rendered) return;
            rendered = true;
            renderRichLoreText(cardBody, item.detailText, item.id);
          };
          if (!startCollapsed) ensureBodyRendered();

          const fold = action('wblp-fold', '', () => {
            const collapsed = card.classList.toggle('is-collapsed');
            if (!collapsed) ensureBodyRendered();
            fold.setAttribute('aria-expanded', String(!collapsed));
          });
          fold.setAttribute('aria-expanded', String(!startCollapsed));
          fold.append(glyph('next'), titleRow);
          cardHead.append(fold, openBtn);
          card.append(cardHead, cardBody);
          list.appendChild(card);
        }
      }

      sec.appendChild(list);
      frag.appendChild(sec);
    }

    contentWrap.appendChild(frag);
  };

  searchInput.addEventListener('input', () => {
    m.wvQuery = searchInput.value;
    renderSections();
  });

  m.bodyEl.append(toolbar, contentWrap);
  renderSections();
  m.bodyEl.scrollTop = 0;

  syncModalViewport();
}

function openWorldviewModal(opener = null, preferredMode = null) {
  if (preferredMode === 'brief' || preferredMode === 'detailed') state.modal.wvMode = preferredMode;
  openPage('worldview', opener);
}

/* ==================== Kiểm tra phiên bản & Cập nhật trực tiếp (API gốc SillyTavern) ==================== */

function getAuthHeaders() {
  const ctx = getSTContext();
  return {
    ...(ctx && typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : {}),
    'Content-Type': 'application/json',
  };
}

async function discoverSelfExtension() {
  const signal = state.abort?.signal;
  if (!signal || signal.aborted || state.updater.discovered) return state.updater;
  const headers = getAuthHeaders();

  // Thử dò tên thư mục thực tế từ thẻ <link> / <script> đã nạp trên trang
  let domHintFolder = '';
  try {
    const assets = document.querySelectorAll('link[href*="/extensions/third-party/"], script[src*="/extensions/third-party/"]');
    for (const el of assets) {
      const url = el.getAttribute('href') || el.getAttribute('src') || '';
      const m = /\/extensions\/third-party\/([^/?#]+)\/(?:index\.js|style\.css)/i.exec(url);
      if (m && m[1] && m[1].toLowerCase().includes('lore-popup')) {
        domHintFolder = decodeURIComponent(m[1]);
        break;
      }
    }
  } catch {}

  try {
    const resp = await fetch('/api/extensions/discover', { method: 'GET', headers, signal });
    if (resp.ok) {
      const list = await resp.json();
      if (Array.isArray(list)) {
        const candidates = [EXTENSION_ID, domHintFolder, 'worldbook-lore-popup'].filter(Boolean);
        let hit = null;
        for (const folder of candidates) {
          hit = list.find(item => item && (item.name === `third-party/${folder}` || item.name === folder));
          if (hit) break;
        }
        // Nếu người dùng đổi tên thư mục khi clone, đối chiếu theo manifest.homePage
        if (!hit) {
          const thirdParties = list.filter(item => item && typeof item.name === 'string' && item.name.startsWith('third-party/'));
          for (const item of thirdParties) {
            if (signal.aborted) return;
            try {
              const mResp = await fetch(`/scripts/extensions/${item.name}/manifest.json`, { signal });
              if (mResp.ok) {
                const mJson = await mResp.json();
                if (mJson && mJson.homePage === REPO_HOMEPAGE) {
                  hit = item;
                  break;
                }
              }
            } catch {}
          }
        }
        if (!signal.aborted && hit && typeof hit.name === 'string') {
          state.updater.folderName = hit.name.replace(/^third-party\//, '');
          state.updater.isGlobal = hit.type === 'global';
          state.updater.discovered = true;
          return state.updater;
        }
      }
    }
  } catch {}

  if (domHintFolder && !signal.aborted) state.updater.folderName = domHintFolder;
  return state.updater;
}

async function fetchRemoteManifestVersion(branch = 'main') {
  const signal = state.abort?.signal;
  if (!signal || signal.aborted) return '';
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timer = later(abort, 3800);
  try {
    const url = `${RAW_MANIFEST_BASE}/${encodeURIComponent(branch || 'main')}/manifest.json?t=${Date.now()}`;
    const resp = await fetch(url, controller ? { signal: controller.signal, cache: 'no-store' } : { cache: 'no-store' });
    if (resp.ok) {
      const data = await resp.json();
      if (data && typeof data.version === 'string') return data.version.trim();
    }
  } catch {} finally {
    clearTimeout(timer);
    state.timers.delete(timer);
    signal.removeEventListener('abort', abort);
  }
  return '';
}

async function checkExtensionUpdate(manual = false) {
  const u = state.updater;
  if (!manual) return u;
  if (!state.running || ['checking', 'updating', 'updated-need-reload'].includes(u.status)) return u;

  u.status = 'checking';
  u.message = 'Đang kiểm tra phiên bản từ kho gốc tiếng Trung trên GitHub...';
  updateUpdaterUI();

  await discoverSelfExtension();
  if (!state.running || u !== state.updater) return;

  try {
    const resp = await fetch('/api/extensions/version', {
      method: 'POST',
      signal: state.abort.signal,
      headers: getAuthHeaders(),
      body: JSON.stringify({
        extensionName: u.folderName,
        global: u.isGlobal,
      }),
    });

    if (!resp.ok) {
      const remoteVer = await fetchRemoteManifestVersion('main');
      if (remoteVer && compareSemver(remoteVer, EXTENSION_VERSION) > 0) {
        u.status = 'not-git';
        u.remoteVersion = remoteVer;
        u.message = `Kho gốc tiếng Trung đã có v${remoteVer} (bản Việt hóa cục bộ không tự ghi đè để tránh mất tiếng Việt)`;
      } else {
        u.status = manual ? 'error' : 'idle';
        u.message = manual ? `Kiểm tra thất bại (mã trạng thái ${resp.status})` : '';
      }
      updateUpdaterUI();
      return u;
    }

    const data = await resp.json();
    if (!state.running || u !== state.updater) return;
    const branch = (data && data.currentBranchName) || 'main';
    const commitHash = String((data && data.currentCommitHash) || '');
    u.branch = branch;
    u.shortHash = commitHash ? commitHash.slice(0, 7) : '';

    // Cài đặt bằng cách chép thư mục thủ công (không có .git)
    if (!commitHash) {
      const remoteVer = await fetchRemoteManifestVersion('main');
      u.remoteVersion = remoteVer;
      if (remoteVer && compareSemver(remoteVer, EXTENSION_VERSION) > 0) {
        u.status = 'not-git';
        u.message = `Kho gốc tiếng Trung đã có v${remoteVer} (đang dùng bản Việt hóa cục bộ; chỉ cập nhật bằng gói Việt hóa mới để tránh mất tiếng Việt)`;
      } else {
        u.status = 'not-git';
        u.message = 'Đang dùng bản Việt hóa cài thủ công (khớp phiên bản kho gốc)';
      }
      updateUpdaterUI();
      return u;
    }

    if (data && data.isUpToDate === false) {
      const remoteVer = await fetchRemoteManifestVersion(branch);
      u.remoteVersion = remoteVer;
      u.status = 'update-available';
      u.message = (remoteVer && compareSemver(remoteVer, EXTENSION_VERSION) > 0)
        ? `Kho gốc tiếng Trung có v${remoteVer} (lưu ý: cập nhật trực tiếp sẽ ghi đè bản Việt hóa)`
        : 'Kho gốc tiếng Trung có commit mới (lưu ý: cập nhật trực tiếp sẽ ghi đè bản Việt hóa)';
    } else {
      u.status = 'up-to-date';
      u.message = 'Đang ở phiên bản mới nhất';
    }
  } catch {
    u.status = manual ? 'error' : 'idle';
    u.message = manual ? 'Kiểm tra cập nhật thất bại, hãy kiểm tra server SillyTavern và kết nối mạng' : '';
  }

  updateUpdaterUI();
  return u;
}

async function performExtensionUpdate() {
  const u = state.updater;
  if (!state.running || u.status !== 'update-available') return;
  if (typeof globalThis.confirm === 'function') {
    const ok = globalThis.confirm(
      'Cập nhật trực tiếp từ kho gốc GitHub sẽ ghi đè toàn bộ bản Việt hóa và các bản vá tiếng Việt về bản gốc tiếng Trung. Bạn vẫn muốn tiếp tục?'
    );
    if (!ok) return;
  }

  u.status = 'updating';
  u.message = 'Đang tải mã mới nhất từ GitHub...';
  updateUpdaterUI();

  await discoverSelfExtension();
  if (!state.running || u !== state.updater) return;

  try {
    const resp = await fetch('/api/extensions/update', {
      method: 'POST',
      signal: state.abort.signal,
      headers: getAuthHeaders(),
      body: JSON.stringify({
        extensionName: u.folderName,
        global: u.isGlobal,
      }),
    });

    if (resp.status === 403) {
      u.status = 'error';
      u.message = 'Cập nhật bị từ chối: thư mục extension toàn cục yêu cầu quyền quản trị viên SillyTavern.';
      updateUpdaterUI();
      return;
    }

    if (!resp.ok) {
      u.status = 'error';
      u.message = `Cập nhật thất bại (mã ${resp.status}), xem log Git ở terminal server SillyTavern.`;
      updateUpdaterUI();
      return;
    }

    const data = await resp.json();
    if (!state.running || u !== state.updater) return;
    if (data && data.shortCommitHash) u.shortHash = data.shortCommitHash;
    u.status = 'updated-need-reload';
    u.message = 'Đã tải bản cập nhật, tải lại trang để áp dụng';
    try {
      if (globalThis.toastr && typeof globalThis.toastr.success === 'function') {
        globalThis.toastr.success('Tra Cứu Worldbook đã cập nhật xong, hãy tải lại trang để áp dụng.');
      }
    } catch {}
  } catch {
    u.status = 'error';
    u.message = 'Lỗi mạng khi tải cập nhật, vui lòng thử lại sau.';
  }

  updateUpdaterUI();
}

function needsUpdate() {
  const u = state.updater;
  return u.status === 'update-available';
}

function updateUpdaterUI() {
  if (!state.running) return;
  const u = state.updater;
  const available = needsUpdate();
  const ready = u.status === 'updated-need-reload';
  state.orb?.setUpdate(available);
  const badge = document.getElementById('wblp-drawer-update-badge');
  if (badge) {
    badge.hidden = !available && !ready;
    badge.textContent = ready ? 'Chờ tải lại' : 'Có bản mới';
  }
  const nav = state.modal.tabs?.get('settings');
  nav?.classList.toggle('wblp-notice', available || ready);
  for (const host of [document.getElementById(SETTINGS_PANEL_ID), state.modal.overlay]) {
    const bar = host?.querySelector('.wblp-update-bar');
    if (!bar) continue;
    const check = bar.querySelector('[data-update="check"]');
    const pull = bar.querySelector('[data-update="install"]');
    const reload = bar.querySelector('[data-update="reload"]');
    const note = bar.querySelector('.wblp-version-note');
    const version = bar.querySelector('.wblp-version');
    version.textContent = 'Phiên bản ' + EXTENSION_VERSION + (u.shortHash ? ' - ' + u.shortHash : '');
    note.textContent = u.message || 'Bản Việt hóa cục bộ (đã tắt tự động cập nhật từ kho gốc tiếng Trung)';
    bar.classList.toggle('has-update', available || ready);
    check.hidden = ready || u.status === 'updating' || u.status === 'update-available';
    check.disabled = u.status === 'checking';
    check.textContent = check.disabled ? 'Đang kiểm tra...' : 'Kiểm tra cập nhật';
    pull.hidden = !['update-available', 'updating'].includes(u.status);
    pull.disabled = u.status === 'updating';
    pull.textContent = pull.disabled ? 'Đang cập nhật...' : 'Cập nhật ngay';
    reload.hidden = !ready;
    reload.textContent = 'Tải lại trang';
  }
}

function versionCard(native = false) {
  const info = block('wblp-version-info', ui('strong', 'wblp-version'), block('wblp-version-note'));
  info.setAttribute('aria-live', 'polite');
  const controls = block('wblp-update-actions');
  for (const [name, id, handler] of [
    ['check', 'check-update', () => checkExtensionUpdate(true)],
    ['install', 'do-update', performExtensionUpdate],
    ['reload', 'reload-page', () => globalThis.location.reload()],
  ]) {
    const btn = action(native ? 'menu_button' : 'wblp-toggle-btn', '', handler);
    btn.dataset.update = name;
    if (native) btn.id = 'wblp-btn-' + id;
    controls.append(btn);
  }
  const card = block('wblp-update-bar', info, controls);
  if (!native) card.prepend(block('wblp-bestiary', glyph('update')));
  return card;
}
function scheduleAutoUpdateCheck() {
  // Đã tắt tự động kiểm tra kho gốc tiếng Trung khi khởi chạy để tránh báo chấm đỏ và ghi đè bản Việt hóa.
  state.updater.autoChecked = true;
}

/* ==================== Tùy chọn hiển thị & Nút nổi ==================== */

function setPreference(key, value, effect) {
  const s = getSettings();
  if (effect === 'source') s.sources[key] = value;
  else s[key] = value;
  if (key === 'mascotId') s.mascotRandom = false;
  saveSettings();
  if (effect === 'source') void reloadWorldbooks(false);
  else if (effect === 'index') rebuildDatabaseAndRelink();
  else if (effect === 'orb') state.orb?.sync();
  else applyRootAttributes();
  updateSettingsPanelUI();
}

function flag(key, title, effect, id = key) {
  const input = ui('input');
  input.type = 'checkbox';
  input.id = 'wblp-opt-' + id;
  input.dataset.flag = key;
  if (effect === 'source') input.dataset.source = 'true';
  input.addEventListener('change', () => setPreference(key, input.checked, effect));
  return ui('label', 'wblp-flag', labelText('', title), input);
}

function segments(key, title, labels, effect = 'view') {
  const box = block('wblp-seg-group');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', title);
  for (const [value, label] of Object.entries(labels)) {
    const btn = action('wblp-seg-btn', label, () => setPreference(key, value, effect));
    btn.dataset.pref = key;
    btn.dataset.value = value;
    box.append(btn);
  }
  return block('wblp-field', labelText('', title), box);
}

function prefGroup(icon, title, ...parts) {
  return block('wblp-pref', ui('h3', 'wblp-pref-title', glyph(icon), title), ...parts);
}

function orbGallery() {
  const gallery = block('wblp-gallery');
  MASCOT_NAMES.forEach((name, i) => {
    const btn = action('wblp-mascot', '', () => setPreference('mascotId', i + 1, 'orb'));
    btn.dataset.mascotId = String(i + 1);
    btn.title = 'Chọn ' + name;
    const img = ui('img');
    img.alt = '';
    img.draggable = false;
    img.src = mascotURL(i + 1);
    btn.append(img, labelText('', name), glyph('check'));
    gallery.append(btn);
  });
  const reset = action('wblp-text-btn', 'Đặt lại vị trí', () => state.orb?.reset(), 'reset');
  const tip = block('wblp-orb-hint', labelText('', 'Nhấn giữ nửa giây ở mép màn hình để thu gọn hoặc mở rộng.'), reset);
  return prefGroup('star', 'Linh vật nút nổi', gallery,
    block('wblp-check-grid', flag('orbEnabled', 'Hiện nút nổi', 'orb', 'orb'), flag('mascotRandom', 'Ngẫu nhiên linh vật mỗi lần', 'orb')),
    segments('orbSize', 'Cỡ nút nổi', { small: 'Nhỏ', medium: 'Vừa', large: 'Lớn' }, 'orb'), tip);
}

function readerChoices() {
  const themes = block('wblp-themes');
  for (const [key, title, icon] of [
    ['parchment', 'Giấy da cổ thư', 'quill'], ['obsidian', 'Hắc diệu thạch đêm', 'moon'], ['daylight', 'Giấy sớm ban mai', 'sun'],
  ]) {
    const sample = action('wblp-skin', '', () => setPreference('theme', key, 'view'));
    sample.dataset.skin = key;
    sample.append(block('wblp-page-sample', glyph(icon)), labelText('', title), glyph('check'));
    themes.append(sample);
  }
  return prefGroup('quill', 'Giao diện đọc', themes,
    segments('underlineStyle', 'Kiểu gạch chân', { dotted: 'Nét đứt', solid: 'Nét mảnh', pill: 'Viên thuốc' }),
    segments('fontSize', 'Cỡ chữ', { normal: 'Tiêu chuẩn', large: 'Lớn' }),
    block('wblp-check-grid',
      flag('focusSubEntries', 'Tách riêng mục con trong Entry gộp', 'view'),
      flag('cleanPromptNoise', 'Đọc sạch (ẩn khối script/nhiễu)', 'view'),
      flag('enableInnerLinks', 'Nhảy chéo từ khóa trong popup', 'view')));
}

function flushTextChanges() {
  if (state.editTimer == null) return;
  clearTimeout(state.editTimer);
  state.timers.delete(state.editTimer);
  state.editTimer = null;
  if (state.running) rebuildDatabaseAndRelink();
}

function textSetting(id, key, title, hint, global = false) {
  const ta = ui('textarea', 'wblp-textarea');
  const card = state.currentCardKey;
  ta.id = 'wblp-' + id;
  ta.rows = 2;
  ta.placeholder = hint;
  const settings = getSettings();
  ta.value = global ? settings[key] : getCardProfile(settings, card)[key];
  ta.addEventListener('input', () => {
    // Lưu ngay theo card hiện tại khi nhập, chỉ trì hoãn dựng lại chỉ mục để không mất dữ liệu khi chuyển card.
    const target = global ? getSettings() : ensureCardProfileMut(card);
    target[key] = ta.value;
    saveSettings();
    clearTimeout(state.editTimer);
    state.timers.delete(state.editTimer);
    state.editTimer = later(() => {
      state.editTimer = null;
      if (state.currentCardKey === card || global) rebuildDatabaseAndRelink();
    }, 320);
  });
  return ui('label', 'wblp-long-field', labelText('', title), ta);
}

function renderSettings() {
  const m = state.modal;
  updateHeader();
  const min = ui('input');
  min.type = 'number';
  min.min = '1';
  min.max = '20';
  min.step = '1';
  min.value = String(getSettings().minAliasLength);
  min.id = 'wblp-opt-minlen';
  min.addEventListener('change', () => {
    const value = Math.max(1, Math.min(20, Math.round(Number(min.value)) || 2));
    min.value = String(value);
    setPreference('minAliasLength', value, 'index');
  });
  const rescan = action('wblp-toggle-btn', 'Quét lại', async () => {
    rescan.disabled = true;
    rescan.textContent = 'Đang quét...';
    try {
      await reloadWorldbooks(true);
      rescan.textContent = 'Đã quét';
    } catch {
      rescan.textContent = 'Lỗi quét';
    } finally {
      if (rescan.isConnected && state.running) {
        rescan.disabled = false;
        later(() => { rescan.textContent = 'Quét lại'; }, 1500);
      }
    }
  });
  const scope = prefGroup('compass', 'Nguồn từ khóa & Phạm vi',
    flag('enabled', 'Gạch chân từ khóa trong tin nhắn', 'index', 'enabled'),
    block('wblp-check-grid', ...[
      ['includeConstant','Đèn lam (Constant)'], ['includeSelective','Đèn lục (Selective)'],
      ['includeDisabled','Gồm cả Entry đang tắt'], ['autoMuteCodeEntries','Tự tắt Entry hệ thống'],
      ['useEntryTitle','Khớp tiêu đề Entry'], ['useEntryKeys','Khớp từ khóa (Keys)'],
      ['splitSlashAliases','Tách biệt danh theo dấu /'], ['deriveDotPrefixAlias','Lấy tên rút gọn (trước dấu · hoặc tên Tây)'],
    ].map(([k, name]) => flag(k, name, 'index'))),
    ui('label', 'wblp-field', 'Độ dài từ khóa tối thiểu', min),
    ui('h4', 'wblp-subhead', 'Nguồn Worldbook cần đọc'),
    block('wblp-check-grid',
      flag('charPrimary', 'Worldbook chính', 'source'), flag('charAdditional', 'Worldbook phụ', 'source'),
      flag('chatBook', 'Worldbook chat', 'source'), flag('globalBooks', 'Worldbook toàn cục', 'source')),
    block('wblp-scan-row', labelText('wblp-scan-status', ''), rescan));
  const custom = prefGroup('character', 'Biệt danh & Từ loại trừ',
    block('wblp-card-context', 'Thẻ nhân vật hiện tại - ' + state.currentCardLabel),
    textSetting('card-aliases', 'extraAliasesText', 'Biệt danh bổ sung (riêng card này)', 'Mỗi dòng một mục, ví dụ: Trà Cức = Long Nữ Trà, Rồng Trà'),
    textSetting('card-excludes', 'excludedWordsText', 'Từ loại trừ (riêng card này)', 'Ngăn cách bằng dấu phẩy hoặc xuống dòng'),
    textSetting('global-excludes', 'globalExcludedWords', 'Từ loại trừ toàn cục', 'Các từ không gạch chân ở mọi thẻ nhân vật'));
  m.bodyEl.replaceChildren(versionCard(), orbGallery(), readerChoices(), scope, custom);
  updateSettingsPanelUI();
}

function mountSettingsPanel() {
  if (document.getElementById(SETTINGS_PANEL_ID)) return updateSettingsPanelUI();
  const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
  if (!host) return;
  const wrapper = block('wblp-settings-root');
  wrapper.id = SETTINGS_PANEL_ID;
  const badge = labelText('wblp-update-badge', '');
  badge.id = 'wblp-drawer-update-badge';
  const toggle = block('inline-drawer-toggle inline-drawer-header',
    ui('b', '', 'Tra Cứu Worldbook'), badge, block('inline-drawer-icon fa-solid fa-circle-chevron-down down'));
  const launch = action('menu_button', 'Mở bảng chính', () => openDirectoryModal(launch));
  launch.id = 'wblp-btn-directory';
  const recover = ui('input');
  recover.type = 'checkbox';
  recover.id = 'wblp-recover-orb';
  recover.addEventListener('change', () => setPreference('orbEnabled', recover.checked, 'orb'));
  const reset = action('menu_button', 'Đặt lại vị trí nút nổi', () => {
    state.orb?.reset();
    setPreference('orbEnabled', true, 'orb');
  });
  reset.id = 'wblp-btn-reset-orb';
  const content = block('inline-drawer-content', versionCard(true),
    block('wblp-recovery', launch, ui('label', '', recover, 'Hiện nút nổi'), reset));
  wrapper.append(block('inline-drawer', toggle, content));
  host.append(wrapper);
  updateSettingsPanelUI();
}

function updateSettingsPanelUI() {
  if (!state.running) return;
  const settings = getSettings();
  const toggle = document.getElementById('wblp-recover-orb');
  if (toggle) toggle.checked = settings.orbEnabled;
  const m = state.modal;
  if (m.isOpen && m.viewMode === 'settings') {
    const root = m.bodyEl;
    root.querySelectorAll('[data-flag]').forEach(node => {
      node.checked = (node.dataset.source ? settings.sources : settings)[node.dataset.flag];
    });
    root.querySelectorAll('[data-mascot-id]').forEach(btn => {
      const current = settings.mascotRandom ? Number(document.getElementById('wblp-orb-root')?.dataset.mascot) : settings.mascotId;
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.mascotId) === current));
    });
    root.querySelectorAll('[data-pref],[data-skin]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.skin
        ? btn.dataset.skin === settings.theme : btn.dataset.value === settings[btn.dataset.pref]));
    });
    const stats = root.querySelector('.wblp-scan-status');
    if (stats) stats.textContent = state.loadedBooks.length + ' Worldbook - ' + state.db.stats.totalEntries + ' Entry';
  }
  updateUpdaterUI();
}
/* ==================== Gắn sự kiện, quản lý tiêu điểm & Theo dõi gia tăng ==================== */

function getFocusableElements() {
  const dialog = state.modal.dialog;
  if (!dialog) return [];
  const nodes = dialog.querySelectorAll('button:not([hidden]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
  return [...nodes].filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length > 0);
}

function trapModalFocus(ev) {
  const list = getFocusableElements();
  if (!list.length) {
    ev.preventDefault();
    state.modal.dialog?.focus();
    return;
  }
  const first = list[0];
  const last = list[list.length - 1];
  const active = document.activeElement;
  if (ev.shiftKey) {
    if (active === first || active === state.modal.dialog || !state.modal.dialog.contains(active)) {
      ev.preventDefault();
      last.focus();
    }
  } else if (active === last) {
    ev.preventDefault();
    first.focus();
  }
}

function closestFromTarget(target, selector) {
  if (!target) return null;
  const el = target.nodeType === 1 ? target : target.parentElement;
  return (el && typeof el.closest === 'function') ? el.closest(selector) : null;
}

function onDocumentClick(ev) {
  if (!state.running || state.modal.isOpen) return;
  const link = closestFromTarget(ev.target, '#chat [data-wblp-link]');
  if (!link) return;
  ev.preventDefault();
  ev.stopPropagation();
  const alias = link.getAttribute('data-wblp-link') || trimQuotes(link.textContent || '');
  activateAlias(alias, link, null);
}

function onDocumentKeydown(ev) {
  if (!state.running) return;
  if (state.modal.isOpen) {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      closeModal();
      return;
    }
    if (ev.key === 'Tab') {
      trapModalFocus(ev);
      return;
    }
    if (ev.key === 'Enter' || ev.key === ' ') {
      const inner = closestFromTarget(ev.target, '[data-wblp-inner]');
      if (inner) {
        ev.preventDefault();
        activateAlias(inner.getAttribute('data-wblp-inner'), state.modal.opener, state.modal.currentEntryId);
      }
    }
    return;
  }

  if (ev.key !== 'Enter' && ev.key !== ' ') return;
  const link = closestFromTarget(ev.target, '#chat [data-wblp-link]');
  if (!link) return;
  ev.preventDefault();
  ev.stopPropagation();
  const alias = link.getAttribute('data-wblp-link') || trimQuotes(link.textContent || '');
  activateAlias(alias, link, null);
}

function addDocListener(type, fn, capture = false) {
  document.addEventListener(type, fn, capture);
  state.docListeners.push([type, fn, capture]);
}

function addSTEvent(eventName, handler) {
  const ctx = getSTContext();
  if (!ctx || !ctx.eventSource || !eventName) return;
  ctx.eventSource.on(eventName, handler);
  state.stListeners.push([ctx.eventSource, eventName, handler]);
}

function observeChatContainer() {
  if (!state.running) return;
  const root = document.getElementById('chat');
  if (!root) return;
  if (state.observer && state.observedRoot === root && root.isConnected) return;
  if (state.observer) state.observer.disconnect();

  state.observedRoot = root;
  state.observer = new MutationObserver(mutations => {
    if (!state.running || state.mutatingDom || !getSettings().enabled) return;
    const dirtyFloors = new Set();

    for (const m of mutations) {
      const targetNode = m.target;
      if (!targetNode) continue;
      const el = targetNode.nodeType === Node.ELEMENT_NODE ? targetNode : targetNode.parentElement;
      if (!el || typeof el.closest !== 'function') continue;
      if (el.closest(`#${OVERLAY_ID}`)) continue;

      if (m.type === 'characterData' && !el.closest('[data-wblp-link]')) state.processedTexts.delete(targetNode);
      const mesText = el.closest('.mes_text');
      if (mesText) {
        dirtyFloors.add(mesText);
        continue;
      }

      if (m.type === 'childList' && m.addedNodes && m.addedNodes.length) {
        for (const added of m.addedNodes) {
          if (added.nodeType !== Node.ELEMENT_NODE) continue;
          if (added.matches && added.matches('.mes_text')) {
            dirtyFloors.add(added);
          } else if (added.querySelectorAll) {
            added.querySelectorAll('.mes_text').forEach(mt => dirtyFloors.add(mt));
          }
        }
      }
    }

    if (!dirtyFloors.size) return;
    // Khi đang streaming, mỗi token gia hạn khóa ngắn 340ms; ngừng tạo chữ sẽ tự mở khóa
    if (state.streamingUntil > performance.now()) {
      state.streamingUntil = Math.max(state.streamingUntil, performance.now() + 340);
    }
    const immediate = dirtyFloors.size <= 2 && !isHostStreaming();
    for (const mt of dirtyFloors) {
      enqueueMesText(mt, immediate);
    }
  });

  state.observer.observe(root, { childList: true, subtree: true, characterData: true });
}

function clearPostRenderTimers() {
  for (const t of state.postRenderTimers) {
    clearTimeout(t);
    state.timers.delete(t);
  }
  state.postRenderTimers.length = 0;
}

function maybeSyncDynamicChatBook() {
  if (!state.running) return false;
  const settings = getSettings();
  if (!settings.sources?.chatBook) return false;
  const ctx = getSTContext();
  const chatBook = String(ctx?.chatMetadata?.world_info || '').trim();
  if (chatBook && !state.loadedBooks.some(b => b.name === chatBook)) {
    void reloadWorldbooks(false);
    return true;
  }
  return false;
}

function scanTargetOrRecent(messageId = null, force = true) {
  if (!state.running || !getSettings().enabled) return;
  observeChatContainer();
  if (typeof messageId === 'number' || (typeof messageId === 'string' && /^\d+$/.test(messageId))) {
    const target = document.querySelector(`#chat .mes[mesid="${messageId}"] .mes_text`);
    if (target) {
      if (force || !isHostStreaming()) {
        if (shouldProcessMesText(target, getSTContext())) {
          scanSingleMesText(target, true);
        }
      } else {
        enqueueMesText(target, false);
      }
      return;
    }
  }
  scanAllChatFloors(force, true);
}

function schedulePostRenderScan(messageId = null, clearStreaming = true) {
  if (!state.running) return;
  if (clearStreaming) state.streamingUntil = 0;
  if (!state.rawEntries.length) {
    void reloadWorldbooks(false);
  } else {
    maybeSyncDynamicChatBook();
  }
  scanTargetOrRecent(messageId, true);
  clearPostRenderTimers();
  // Quét bổ sung nhẹ sau 120ms và 420ms để tương thích regex làm đẹp, khung suy nghĩ hoặc MVU vẽ lại DOM sau khi sinh xong
  for (const delay of [120, 420]) {
    const t = setTimeout(() => {
      state.timers.delete(t);
      const idx = state.postRenderTimers.indexOf(t);
      if (idx !== -1) state.postRenderTimers.splice(idx, 1);
      if (!state.running) return;
      if (!maybeSyncDynamicChatBook()) {
        scanAllChatFloors(!isHostStreaming(), true);
      }
    }, delay);
    state.postRenderTimers.push(t);
    state.timers.add(t);
  }
}

function ensureSTEventsBound() {
  if (state.stEventsBound) return;
  const ctx = getSTContext();
  if (!ctx || !ctx.eventSource) return;
  state.stEventsBound = true;
  const ev = ctx.eventTypes || ctx.event_types || {};

  addSTEvent(ev.APP_READY || 'app_ready', () => {
    mountSettingsPanel();
    observeChatContainer();
    void reloadWorldbooks(false);
    scheduleAutoUpdateCheck();
  });

  addSTEvent(ev.CHAT_CHANGED || 'chat_id_changed', () => {
    state.streamingUntil = 0;
    clearPostRenderTimers();
    closeModal();
    Object.assign(state.modal, { dirQuery: '', dirFilter: 'all', dirLimit: 80, wvCategory: 'all', wvQuery: '' });
    observeChatContainer();
    void reloadWorldbooks(false);
  });

  addSTEvent(ev.CHARACTER_EDITED || 'character_edited', () => { void reloadWorldbooks(true); });
  addSTEvent(ev.WORLDINFO_UPDATED || 'worldinfo_updated', () => { void reloadWorldbooks(true); });
  addSTEvent(ev.WORLDINFO_SETTINGS_UPDATED || 'worldinfo_settings_updated', () => { void reloadWorldbooks(false); });

  addSTEvent(ev.GENERATION_STARTED || 'generation_started', (type, _options, dryRun) => {
    // Bỏ qua chạy thử đếm token (dryRun) và tạo ngầm (quiet) để tránh kẹt khóa streaming
    if (dryRun === true || type === 'quiet') return;
    state.streamingUntil = performance.now() + 1800;
  });
  addSTEvent(ev.STREAM_TOKEN_RECEIVED || 'stream_token_received', () => {
    state.streamingUntil = performance.now() + 420;
  });

  const onGenEnd = () => schedulePostRenderScan(null, true);
  addSTEvent(ev.GENERATION_ENDED || 'generation_ended', onGenEnd);
  addSTEvent(ev.GENERATION_STOPPED || 'generation_stopped', onGenEnd);

  const onFloorEvent = messageId => schedulePostRenderScan(messageId, true);
  addSTEvent(ev.CHARACTER_MESSAGE_RENDERED || 'character_message_rendered', onFloorEvent);
  addSTEvent(ev.MESSAGE_RECEIVED || 'message_received', onFloorEvent);
  addSTEvent(ev.MESSAGE_UPDATED || 'message_updated', onFloorEvent);
  addSTEvent(ev.MESSAGE_EDITED || 'message_edited', onFloorEvent);
  addSTEvent(ev.MESSAGE_SWIPED || 'message_swiped', onFloorEvent);
  addSTEvent(ev.MORE_MESSAGES_LOADED || 'more_messages_loaded', () => {
    observeChatContainer();
    scanAllChatFloors(true, false);
  });
}

function bindHostEvents() {
  addDocListener('click', onDocumentClick, true);
  addDocListener('keydown', onDocumentKeydown, true);
  ensureSTEventsBound();
}

/* ==================== Hook vòng đời extension & API công khai ==================== */

function startRuntime() {
  if (state.running) return;
  state.running = true;
  state.activated = true;
  cancelBoot();
  state.abort = new AbortController();
  state.updater = { ...state.updater, status: 'idle', autoChecked: false, message: '', remoteVersion: '' };
  getSettings();
  applyRootAttributes();
  mountSettingsPanel();
  ensureModal();
  state.orb = createOrb({ getSettings, saveSettings, onOpen: openDirectoryModal });
  updateUpdaterUI();
  bindHostEvents();
  observeChatContainer();
  void reloadWorldbooks(false);
  scheduleAutoUpdateCheck();

  // Tương thích trường hợp trang tải lần đầu gắn DOM trễ
  const t = setTimeout(() => {
    state.timers.delete(t);
    if (!state.running) return;
    ensureSTEventsBound();
    mountSettingsPanel();
    observeChatContainer();
    if (!state.rawEntries.length) void reloadWorldbooks(false);
    else scanAllChatFloors();
  }, 900);
  state.timers.add(t);
}

function stopRuntime(removeSettingsPanel = true) {
  if (!state.running) return;
  state.running = false;
  state.abort?.abort();
  state.abort = null;
  state.orb?.destroy();
  state.orb = null;
  state.editTimer = null;
  state.bookCache.clear();
  state.streamingUntil = 0;
  state.stEventsBound = false;
  clearPostRenderTimers();
  state.reloadSeq++;

  cancelIdleQueue();
  for (const t of state.timers) clearTimeout(t);
  state.timers.clear();

  if (state.observer) {
    state.observer.disconnect();
    state.observer = null;
    state.observedRoot = null;
  }

  for (const [type, fn, capture] of state.docListeners) {
    document.removeEventListener(type, fn, capture);
  }
  state.docListeners.length = 0;

  for (const [source, name, handler] of state.stListeners) {
    try { (source.removeListener || source.off)?.call(source, name, handler); } catch {}
  }
  state.stListeners.length = 0;

  closeModal();
  unwrapAllLinks();
  state.processedTexts = new WeakSet();

  if (state.modal.overlay) {
    state.modal.overlay.remove();
    for (const key of Object.keys(state.modal)) {
      if (state.modal[key] instanceof Node || key === 'tabs') state.modal[key] = null;
    }
    document.documentElement.removeAttribute('data-wblp-theme');
    document.documentElement.removeAttribute('data-wblp-underline');
  }

  if (removeSettingsPanel) {
    document.getElementById(SETTINGS_PANEL_ID)?.remove();
  }
}

const publicApi = {
  id: EXTENSION_ID,
  version: EXTENSION_VERSION,
  reload: () => reloadWorldbooks(true),
  refresh: () => rebuildDatabaseAndRelink(),
  openDirectory: () => openDirectoryModal(null),
  openSettings: () => openPage('settings'),
  openWorldview: mode => openWorldviewModal(null, mode),
  openEntry: entryId => showEntryById(entryId, null, false),
  checkUpdate: () => checkExtensionUpdate(true),
  getStats: () => ({ ...state.db.stats, books: state.loadedBooks.slice() }),
  destroy: () => onDisable(),
};

export function onInstall() {
  getSettings();
  saveSettings();
}

export function onActivate() {
  state.activated = true;
  globalThis[GLOBAL_API_NAME] = publicApi;
  startRuntime();
}

export function onEnable() {
  globalThis[GLOBAL_API_NAME] = publicApi;
  startRuntime();
}

export function onDisable() {
  state.activated = true;
  cancelBoot();
  stopRuntime(true);
  if (globalThis[GLOBAL_API_NAME] === publicApi) {
    delete globalThis[GLOBAL_API_NAME];
  }
}

export async function onClean() {
  state.bookCache.clear();
  const ctx = getSTContext();
  if (ctx && ctx.extensionSettings && ctx.extensionSettings[EXTENSION_ID]) {
    ctx.extensionSettings[EXTENSION_ID] = mergeSettings(DEFAULT_SETTINGS);
    saveSettings();
  }
  state.fallbackSettings = mergeSettings(DEFAULT_SETTINGS);
  if (state.running) {
    closeModal();
    state.orb?.sync();
    await reloadWorldbooks(true);
  }
}

// Tương thích phiên bản chưa gọi hook vòng đời trong manifest và cho phép tắt trước khi khởi chạy trễ.
let bootTimer;
function cancelBoot() {
  clearTimeout(bootTimer);
  if (typeof document !== 'undefined') document.removeEventListener('DOMContentLoaded', deferBoot);
}
function deferBoot() {
  bootTimer = setTimeout(() => {
    if (!state.activated && !state.running && globalThis.SillyTavern) onActivate();
  }, 120);
}
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', deferBoot, { once: true });
  else deferBoot();
}
