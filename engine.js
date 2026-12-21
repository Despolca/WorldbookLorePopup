/**
 * Tra Cứu Worldbook - Lõi xử lý chung (Zero-DOM, dùng chung cho extension, preview offline và kiểm thử tự động)
 *
 * Nhiệm vụ chính:
 * 1. Tương thích cả 3 cấu trúc Entry: SillyTavern gốc /api/worldinfo/get, character_book tích hợp và Tavern Helper;
 * 2. Mặc định thu thập mọi Entry (Constant + Selective), tự động tắt tiếng Entry thuần script/khởi tạo và cho phép ghi đè theo từng card;
 * 3. Dùng cây tiền tố AliasTrie khớp O(N) ưu tiên từ dài nhất, tránh giật lag khi tiêu đề dài và có hàng ngàn từ khóa;
 * 4. Làm sạch nội dung an toàn và định dạng gọn nhẹ, hỗ trợ ẩn nhiễu EJS/XML và chuyển nhanh sang bản gốc.
 */

export const EXTENSION_ID = 'st-worldbook-lore-popup';
export const EXTENSION_VERSION = '1.2.2';

export const MASCOT_NAMES = Object.freeze([
  'Pháp Sư Tinh Quyển', 'Hiệp Sĩ Khiên Bạc', 'Tinh Linh Ngữ Lâm', 'Vu Nữ Hồ Ly Đỏ', 'Học Giả Quan Tinh', 'Dược Sư Ảo Sắc',
  'Long Cơ Đêm Tối', 'Long Cơ Băng Tinh', 'Long Cơ Vương Miện Đỏ', 'Miêu Nữ Hạnh Ấm', 'Long Cơ Thánh Huy', 'Long Nữ Sừng Đen',
]);
export const MASCOT_COUNT = MASCOT_NAMES.length;

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  includeConstant: true,
  includeSelective: true,
  includeDisabled: false,
  useEntryTitle: true,
  useEntryKeys: true,
  splitSlashAliases: true,
  deriveDotPrefixAlias: true,
  autoMuteCodeEntries: true,
  minAliasLength: 2,
  theme: 'parchment',        // 'parchment' | 'obsidian' | 'daylight'
  underlineStyle: 'dotted',  // 'dotted' | 'solid' | 'pill'
  fontSize: 'normal',        // 'normal' | 'large'
  cleanPromptNoise: true,
  enableInnerLinks: true,
  focusSubEntries: true,
  mascotId: 1,
  mascotRandom: false,
  orbEnabled: true,
  orbSize: 'medium',
  orbX: 1,
  orbY: 0.7,
  orbTucked: false,
  sources: {
    charPrimary: true,
    charAdditional: true,
    chatBook: true,
    globalBooks: false,
  },
  globalExcludedWords: '',
  honorificSuffixes: '',
  cardProfiles: {},
});

const CATEGORY_WORDS = new Set([
  '人物', '角色', '女主', '男主', '配角', '核心人物', '主要人物', '重要人物', 'NPC', 'npc',
  '地点', '地区', '区域', '场景', '地图', '地名', '建筑', '据点',
  '势力', '组织', '阵营', '宗门', '家族', '门派', '国家', '城邦',
  '物品', '道具', '武器', '装备', '法宝', '奇物', '材料',
  '技能', '能力', '魔法', '功法', '招式', '神通',
  '种族', '怪物', '魔物', '生物', '龙种', '灵兽',
  '历史', '事件', '传闻', '设定', '名词', '词条', '档案', '百科', '世界观',
  // Tiếng Việt (song ngữ)
  'Nhân vật', 'nhân vật', 'Nữ chính', 'Nam chính', 'Nhân vật chính', 'Nhân vật phụ', 'Vai phụ',
  'Địa điểm', 'địa điểm', 'Khu vực', 'khu vực', 'Bối cảnh', 'Địa danh', 'Công trình', 'Căn cứ', 'Địa lý',
  'Thế lực', 'thế lực', 'Tổ chức', 'tổ chức', 'Phe phái', 'Tông môn', 'Gia tộc', 'Môn phái', 'Quốc gia', 'Thành bang', 'Giáo hội', 'Hội',
  'Vật phẩm', 'vật phẩm', 'Đạo cụ', 'Vũ khí', 'Trang bị', 'Pháp bảo', 'Kỳ vật', 'Nguyên liệu',
  'Kỹ năng', 'kỹ năng', 'Năng lực', 'Ma pháp', 'Phép thuật', 'Công pháp', 'Chiêu thức',
  'Chủng tộc', 'chủng tộc', 'Quái vật', 'Ma vật', 'Sinh vật', 'Long tộc', 'Linh thú',
  'Lịch sử', 'Sự kiện', 'Tin đồn', 'Thiết lập', 'Thuật ngữ', 'Hồ sơ', 'Bách khoa', 'Thế giới quan', 'Thế giới',
]);

const CATEGORY_WORDS_LOWER = new Set([...CATEGORY_WORDS].map(w => w.normalize('NFC').toLowerCase()));

function toNfc(str) {
  return String(str || '').normalize('NFC');
}

function toNfcLower(str) {
  return toNfc(str).toLowerCase();
}

export function foldVietnamese(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

export function createSearchMatcher(rawQuery) {
  const q = toNfcLower(String(rawQuery || '').trim());
  if (!q) return () => true;
  const qFold = foldVietnamese(q);
  const hasDiacritics = q !== qFold;
  return text => {
    const s = toNfcLower(String(text || ''));
    if (s.includes(q)) return true;
    if (!hasDiacritics && foldVietnamese(s).includes(qFold)) return true;
    return false;
  };
}

const SYSTEM_TITLE_PATTERNS = [
  // 1. Tiêu đề khởi tạo biến, MVU, mẫu và script
  /^\s*\[?\s*(?:initvar|initialvariables|mvu[_\s-]*update|mvu[_\s-]*schema|mvu[_\s-]*init|stat[_\s-]*data|ejs|regex|css|style|script)\b/i,
  /(?:变量初始化|初始变量|变量结构|变量表|变量更新|变量规则|变量说明|状态初始化|正则说明|代码块格式)/i,
  // 2. Hỗ trợ tiêu đề bảng trạng thái, quyền kể chuyện, văn phong kèm tiền tố tên nhân vật/số thứ tự
  /(?:状态栏|控制栏|悬浮窗|顶部栏|底部栏|叙事权限|叙事规范|叙事规则|叙事要求|叙事视角|叙事风格|叙事节奏|行文规范|文风规范|文风要求|写作规范|写作要求|写作指导|扮演规则|扮演规范|扮演要求|扮演须知|防代写|防跑偏|防神转折|防OOC|禁止代写|禁止扮演玩家|输出格式|输出规范|输出要求|回复格式|回复要求|字数要求|字数限制|系统规则|系统提示|系统指令|全局指令|全局规则|核心指令|控制指令|思维链|破限|越狱|作者的话|更新日志|食用指南|使用说明)/i,
  /\b(?:cot|ooc|jailbreak|system\s*prompt|output\s*format|format\s*rules?|writing\s*style|status\s*bar)\b/i,
  // 3. Tiêu đề hệ thống/bảng trạng thái/quy tắc nhập vai tiếng Việt
  /(?:khởi tạo biến|biến khởi tạo|cấu trúc biến|bảng biến|cập nhật biến|quy tắc biến|mô tả biến|bảng trạng thái|thanh trạng thái|quyền kể chuyện|quy tắc kể chuyện|quy tắc nhập vai|yêu cầu văn phong|hướng dẫn viết|chống ooc|cấm viết thay|cấm đóng vai người chơi|định dạng phản hồi|định dạng đầu ra|quy tắc hệ thống|lệnh hệ thống|chỉ thị hệ thống|chuỗi suy luận|lời tác giả|nhật ký cập nhật|hướng dẫn sử dụng)/i,
  // 4. Entry đặt tên thuần bằng từ khóa điều khiển chung (khớp trọn chuỗi)
  /^(?:规则|格式|指令|提示词|文风|视角|人称|权限|注意事项|补充说明|quy tắc|định dạng|chỉ thị|lệnh|văn phong|góc nhìn|ngôi kể|lưu ý|hướng dẫn|prompt|rules?|instructions?|guidelines?)$/i,
];

const JSON_KEY_LABELS = Object.freeze({
  name: 'Tên',
  fullname: 'Họ tên',
  alias: 'Biệt danh',
  aliases: 'Biệt danh',
  title: 'Danh hiệu',
  age: 'Tuổi',
  gender: 'Giới tính',
  sex: 'Giới tính',
  height: 'Chiều cao',
  birthday: 'Ngày sinh',
  role: 'Vai trò',
  identity: 'Thân phận',
  occupation: 'Nghề nghiệp',
  job: 'Nghề nghiệp',
  affiliation: 'Trực thuộc',
  likes: 'Sở thích',
  dislikes: 'Chán ghét',
  hobby: 'Thú vui',
  hobbies: 'Thú vui',
  goal: 'Mục tiêu',
  goals: 'Mục tiêu',
  secret: 'Bí mật',
  secrets: 'Bí mật',
  weakness: 'Điểm yếu',
  tone: 'Giọng điệu',
});

const XML_SECTION_LABELS = Object.freeze({
  appearance: 'Ngoại hình',
  personality: 'Tính cách',
  background: 'Lai lịch & Quá khứ',
  history: 'Lịch sử',
  abilities: 'Năng lực & Sở trường',
  ability: 'Năng lực & Sở trường',
  skills: 'Kỹ năng',
  relationships: 'Mối quan hệ',
  relationship: 'Mối quan hệ',
  equipment: 'Trang bị & Vật sở hữu',
  items: 'Vật phẩm liên quan',
  description: 'Tổng quan',
  overview: 'Tổng quan',
  profile: 'Hồ sơ cơ bản',
  notes: 'Ghi chú bổ sung',
  trivia: 'Giai thoại & Chi tiết',
  traits: 'Đặc điểm',
  speech: 'Lời nói & Cử chỉ',
  quotes: 'Câu nói tiêu biểu',
  location: 'Vị trí',
  geography: 'Địa lý & Môi trường',
  faction: 'Thế lực trực thuộc',
  rules: 'Quy tắc vận hành',
});

const XML_WRAPPER_TAGS = new Set([
  'character', 'character_profile', 'npc', 'entry', 'lore', 'world_info',
  'location', 'region', 'item', 'faction', 'archive', 'document', 'record', 'info',
]);

/**
 * Gộp cài đặt người dùng với mặc định, giữ lại các trường mở rộng để đảm bảo cấu trúc đầy đủ
 */
export function mergeSettings(raw) {
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const sources = (src.sources && typeof src.sources === 'object' && !Array.isArray(src.sources))
    ? src.sources
    : {};
  const cardProfiles = (src.cardProfiles && typeof src.cardProfiles === 'object' &&
    src.cardProfiles !== DEFAULT_SETTINGS.cardProfiles && !Array.isArray(src.cardProfiles))
    ? src.cardProfiles
    : {};
  const flag = key => typeof src[key] === 'boolean' ? src[key] : DEFAULT_SETTINGS[key];
  const coordinate = key => Number.isFinite(src[key])
    ? Math.max(0, Math.min(1, src[key])) : DEFAULT_SETTINGS[key];

  return {
    ...DEFAULT_SETTINGS,
    ...src,
    cleanPromptNoise: flag('cleanPromptNoise'),
    enableInnerLinks: flag('enableInnerLinks'),
    focusSubEntries: flag('focusSubEntries'),
    mascotId: Number.isInteger(src.mascotId) && src.mascotId >= 1 && src.mascotId <= MASCOT_COUNT
      ? src.mascotId : DEFAULT_SETTINGS.mascotId,
    mascotRandom: flag('mascotRandom'),
    orbEnabled: flag('orbEnabled'),
    orbSize: ['small', 'medium', 'large'].includes(src.orbSize) ? src.orbSize : DEFAULT_SETTINGS.orbSize,
    orbX: coordinate('orbX'),
    orbY: coordinate('orbY'),
    orbTucked: flag('orbTucked'),
    minAliasLength: Math.max(1, Math.min(20, Number(src.minAliasLength) || DEFAULT_SETTINGS.minAliasLength)),
    sources: {
      ...DEFAULT_SETTINGS.sources,
      ...sources,
    },
    cardProfiles,
  };
}

export function getCardProfile(settings, cardKey) {
  const key = String(cardKey || 'default').trim() || 'default';
  const profiles = (settings && settings.cardProfiles) || {};
  const raw = profiles[key];
  if (!raw || typeof raw !== 'object') {
    return { entryOverrides: {}, extraAliasesText: '', excludedWordsText: '' };
  }
  return {
    entryOverrides: (raw.entryOverrides && typeof raw.entryOverrides === 'object') ? raw.entryOverrides : {},
    extraAliasesText: typeof raw.extraAliasesText === 'string' ? raw.extraAliasesText : '',
    excludedWordsText: typeof raw.excludedWordsText === 'string' ? raw.excludedWordsText : '',
  };
}

export function trimQuotes(str) {
  return String(str || '').replace(/^[“”"'「『【《（(]+|[“”"'」』】》）)]+$/g, '').trim();
}

export function splitWordList(text) {
  if (!text) return [];
  return String(text)
    .split(/[,，、;；\r\n]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * Phân tích danh sách biệt danh bổ sung cấu hình riêng cho từng card:
 * Định dạng mỗi dòng: `Tiêu đề Entry = Biệt danh 1, Biệt danh 2` hoặc `Tiêu đề Entry: Biệt danh 1, Biệt danh 2`
 */
export function parseExtraAliasesText(text) {
  const map = new Map();
  if (!text) return map;
  const lines = String(text).split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const match = /^([^=:：]+?)\s*[=:：]\s*(.+)$/.exec(line);
    if (!match) continue;
    const target = toNfcLower(match[1].trim());
    const aliases = splitWordList(match[2]);
    if (!target || !aliases.length) continue;
    if (!map.has(target)) map.set(target, []);
    map.get(target).push(...aliases);
  }
  return map;
}

/**
 * Tự động tách tiền tố phân loại/mã số trong tiêu đề Entry Worldbook
 * Tương thích:
 * - `CL-01 | Trà Cức`, `REGION | Rừng Xanh Phía Nam`
 * - `[Nhân vật] Alice`, `[Địa điểm] Vương Đô`
 * - `Nhân vật: Alice`, `NPC - Lão Jack` (chỉ tách khi phần trước dấu hai chấm/gạch ngang là từ phân loại hoặc mã ngắn)
 */
export function parseEntryTitle(rawTitle) {
  const fullName = String(rawTitle || '').trim();
  if (!fullName) return { fullName: '', category: '', display: '' };

  // 1. Ngăn cách bằng dấu gạch đứng: `CL-01 | Trà Cức` hoặc `Địa điểm | Vương Đô`
  const pipeMatch = /^([^｜|]{1,24}?)\s*[｜|]\s*(.+)$/.exec(fullName);
  if (pipeMatch) {
    return {
      fullName,
      category: pipeMatch[1].trim(),
      display: pipeMatch[2].trim(),
    };
  }

  // 2. Tiền tố ngoặc vuông: `[Nhân vật] Alice`, `[Bối cảnh thế giới] Đại Lục`
  const bracketMatch = /^(?:\[([^\]]{1,28})\]|【([^】]{1,28})】)\s*(.+)$/.exec(fullName);
  if (bracketMatch) {
    const cat = (bracketMatch[1] || bracketMatch[2] || '').trim();
    const rest = bracketMatch[3].trim();
    if (rest) {
      return { fullName, category: cat, display: rest };
    }
  }

  // 3. Từ phân loại + dấu hai chấm/gạch ngang: `Nhân vật: Alice`, `Địa điểm: Vương Đô`, `CHR-02: Violet`
  const colonMatch = /^([^:：\-—]{1,24}?)\s*(?:[:：]|-\s+|—\s*)\s*(.+)$/.exec(fullName);
  if (colonMatch) {
    const prefix = colonMatch[1].trim();
    const rest = colonMatch[2].trim();
    const isCodePrefix = /^[A-Za-z]{1,6}[-_]?\d{1,4}$/.test(prefix);
    if (rest && (CATEGORY_WORDS_LOWER.has(toNfcLower(prefix)) || isCodePrefix)) {
      return { fullName, category: prefix, display: rest };
    }
  }

  return { fullName, category: '', display: fullName };
}

/**
 * Thử phân tích toàn bộ chuỗi JSON (hoặc JSON bọc trong một khối mã ```json ... ```)
 */
function tryParseWholeJson(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;
  let candidate = trimmed;
  const fenceMatch = /^```(?:json|jsonc)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  if (fenceMatch) {
    candidate = fenceMatch[1].trim();
  }
  if (!((candidate.startsWith('{') && candidate.endsWith('}')) || (candidate.startsWith('[') && candidate.endsWith(']')))) {
    return null;
  }
  try {
    const parsed = JSON.parse(candidate);
    return (parsed && typeof parsed === 'object') ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Đo mật độ văn bản tự nhiên trong JSON để phân biệt:
 * - Bảng khởi tạo biến trạng thái thuần túy (không có câu mô tả dài -> tự động tắt tiếng)
 * - Hồ sơ nhân vật/thế giới viết bằng JSON (chứa câu mô tả -> bật gạch chân bình thường)
 */
function hasDescriptiveProseInJson(node) {
  let maxCjkStrLen = 0;
  let maxLatinStrLen = 0;
  let totalCjkChars = 0;
  let totalLatinChars = 0;
  const walk = val => {
    if (typeof val === 'string') {
      const s = val.trim();
      if (!s) return;
      const cjk = s.match(/[\u4e00-\u9fff]/g);
      if (cjk) {
        totalCjkChars += cjk.length;
        if (s.length > maxCjkStrLen) maxCjkStrLen = s.length;
      } else {
        const lat = s.match(/\p{L}/gu);
        if (lat) {
          totalLatinChars += lat.length;
          if (s.length > maxLatinStrLen) maxLatinStrLen = s.length;
        }
      }
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) walk(item);
      return;
    }
    if (val && typeof val === 'object') {
      for (const v of Object.values(val)) walk(v);
    }
  };
  walk(node);
  return maxCjkStrLen >= 8 || totalCjkChars >= 24 || maxLatinStrLen >= 28 || totalLatinChars >= 65;
}

const META_DIRECTIVE_CUES = [
  /禁止(?:扮演|代写|代替)/,
  /不要(?:替|代替).*?(?:说话|发言|行动|决定)/,
  /每次(?:回复|输出)(?:必须|末尾|都要|需)/,
  /状态栏(?:格式|模板|必须|输出)/,
  /叙事(?:权限|视角|人称)/,
  /保持(?:第三人称|第一人称|第二人称)/,
  /代码块包裹/,
  /(?:cấm|không được)\s*(?:đóng vai|viết thay|nói thay)/i,
  /không\s*(?:nói|hành động|quyết định)\s*thay/i,
  /mỗi\s*(?:lần trả lời|phản hồi|lượt)\s*(?:phải|cần|luôn)/i,
  /bảng trạng thái\s*(?:định dạng|mẫu|phải|xuất)/i,
  /(?:quyền kể chuyện|góc nhìn kể chuyện|ngôi thứ nhất|ngôi thứ hai|ngôi thứ ba)/i,
  /bọc trong khối mã/i,
];

/**
 * Kiểm tra Entry có phải thuần script, khởi tạo biến hay chỉ thị hệ thống để tự động tắt tiếng
 */
export function detectCodeOrSystemEntry(fullName, display, content) {
  const titleCheck = String(fullName || '').trim();
  const displayCheck = String(display || '').trim();
  for (const re of SYSTEM_TITLE_PATTERNS) {
    if (re.test(titleCheck) || re.test(displayCheck)) {
      return { autoMuted: true, reason: 'Entry bảng trạng thái hoặc quy tắc hệ thống' };
    }
  }

  const rawBody = String(content || '').trim();
  if (!rawBody) {
    return { autoMuted: true, reason: 'Nội dung Entry trống' };
  }

  // Nếu nội dung là JSON, phân biệt bảng biến trạng thái thuần số với hồ sơ nhân vật/thế giới
  const parsedJson = tryParseWholeJson(rawBody);
  if (parsedJson) {
    if (!hasDescriptiveProseInJson(parsedJson)) {
      return { autoMuted: true, reason: 'Dữ liệu khởi tạo biến trạng thái' };
    }
    return { autoMuted: false, reason: '' };
  }

  // Sau khi loại bỏ script EJS, ghi chú HTML và khối mã, kiểm tra xem còn văn bản tự nhiên không
  const stripped = rawBody
    .replace(/<%[\s\S]*?%>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/```[\s\S]*?```/g, '')
    .trim();

  if (stripped.length < 2) {
    return { autoMuted: true, reason: 'Entry thuần script mẫu hoặc ghi chú' };
  }

  // Dự phòng ngữ nghĩa: văn bản ngắn chứa dày đặc từ 3 nhóm chỉ thị nhập vai/bảng trạng thái trở lên
  const metaMaxLen = /[\u4e00-\u9fff]/.test(stripped) ? 1200 : 3000;
  if (stripped.length < metaMaxLen) {
    let cueHits = 0;
    for (const re of META_DIRECTIVE_CUES) {
      if (re.test(stripped)) cueHits++;
    }
    if (cueHits >= 3) {
      return { autoMuted: true, reason: 'Entry chỉ thị nhập vai hoặc định dạng' };
    }
  }

  return { autoMuted: false, reason: '' };
}

function isRegexLiteralKey(key) {
  const s = String(key || '').trim();
  return /^\/.+\/[gimsuy]*$/.test(s);
}

function extractRawKeys(raw) {
  const out = [];
  if (!raw || typeof raw !== 'object') return out;
  const pushList = list => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || isRegexLiteralKey(trimmed)) continue;
      // Tương thích Worldbook cũ gộp nhiều từ khóa trong cùng một chuỗi ngăn cách bằng dấu phẩy
      if (/[,，]/.test(trimmed) && trimmed.length > 6) {
        splitWordList(trimmed).forEach(part => {
          if (!isRegexLiteralKey(part)) out.push(part);
        });
      } else {
        out.push(trimmed);
      }
    }
  };

  // Định dạng Tavern Helper: strategy.keys
  if (raw.strategy && Array.isArray(raw.strategy.keys)) {
    pushList(raw.strategy.keys);
  }
  // Định dạng SillyTavern gốc: key (string[])
  pushList(raw.key);
  // Định dạng Character Card V2/V3 character_book: keys (string[])
  pushList(raw.keys);

  return [...new Set(out)];
}

/**
 * Chuẩn hóa 3 nguồn Entry (SillyTavern gốc, character_book, Tavern Helper) về cùng cấu trúc
 */
export function normalizeRawEntry(raw, bookName = 'Worldbook hiện tại', fallbackIndex = 0) {
  if (!raw || typeof raw !== 'object') return null;

  const uid = raw.uid !== undefined && raw.uid !== null
    ? String(raw.uid)
    : (raw.id !== undefined && raw.id !== null ? String(raw.id) : String(fallbackIndex));

  const keys = extractRawKeys(raw);
  const rawTitle = String(raw.comment ?? raw.name ?? raw.title ?? '').trim() || keys[0] || `Entry #${uid}`;
  const content = String(raw.content !== undefined ? raw.content : (raw.text !== undefined ? raw.text : ''));

  // Tương thích trạng thái bật/tắt: ST gốc dùng disable: true, Tavern Helper & V2 dùng enabled: false
  const enabled = (raw.disable === true || raw.enabled === false) ? false : true;

  // Tương thích đèn lam (Constant) và đèn lục (Selective)
  const isConstant = Boolean(
    raw.constant === true ||
    (raw.strategy && raw.strategy.type === 'constant')
  );
  const isVectorized = Boolean(
    raw.vectorized === true ||
    (raw.strategy && raw.strategy.type === 'vectorized')
  );
  const strategyType = isConstant ? 'constant' : (isVectorized ? 'vectorized' : 'selective');

  const { fullName, category, display } = parseEntryTitle(rawTitle);
  const id = `${bookName}::${uid}`;

  return {
    id,
    uid,
    bookName: String(bookName || 'Worldbook hiện tại'),
    fullName: fullName || rawTitle,
    category,
    display: display || rawTitle,
    keys,
    content,
    enabled,
    strategyType,
    order: Number.isFinite(Number(raw.order ?? raw.insertion_order))
      ? Number(raw.order ?? raw.insertion_order)
      : fallbackIndex,
  };
}

function isValidKeyword(word, minLen, excludedSet) {
  if (typeof word !== 'string') return false;
  const w = toNfc(word).trim();
  if (w.length < minLen || w.length > 60) return false;
  if (excludedSet && (excludedSet.has(w) || excludedSet.has(w.toLowerCase()))) return false;
  if (isRegexLiteralKey(w)) return false;
  if (/[{}\n\r]|<%|%>/.test(w)) return false;
  // Không tạo liên kết cho chuỗi thuần số hoặc thuần ký hiệu
  if (/^\d+$/.test(w)) return false;
  if (!/[\p{L}\p{N}]/u.test(w)) return false;
  return true;
}

function isChineseWord(word, minLen) {
  return typeof word === 'string' && word.length >= Math.max(2, minLen) && /^[\u4e00-\u9fff]+$/.test(word);
}

function isLatinWord(word, minLen) {
  return typeof word === 'string' && word.length >= Math.max(2, minLen) && word.length <= 32 && /^[\p{Script=Latin}\s·'-]+$/u.test(word);
}

/**
 * Xây dựng kho Entry (Roster) và cây tiền tố (AliasTrie) từ dữ liệu đã chuẩn hóa và cài đặt hiện tại
 */
export function buildLoreDatabase(normalizedEntries, settingsInput, cardKey = 'default') {
  const settings = mergeSettings(settingsInput);
  const profile = getCardProfile(settings, cardKey);
  const minLen = settings.minAliasLength;

  const excludedWords = new Set([
    ...splitWordList(settings.globalExcludedWords),
    ...splitWordList(profile.excludedWordsText),
    '无', '暂无', '未知', 'không', 'chưa rõ', 'không rõ', 'trống', 'null', 'undefined', 'none',
  ]);
  for (const w of [...excludedWords]) {
    const nfcW = toNfc(w);
    excludedWords.add(nfcW);
    excludedWords.add(nfcW.toLowerCase());
  }

  const extraAliasesMap = parseExtraAliasesText(profile.extraAliasesText);
  const honorifics = splitWordList(settings.honorificSuffixes);

  const entries = [];
  const entryMap = new Map();       // entry.id -> entryRecord
  const directAliases = new Map();  // alias -> Set<entry.id>

  for (const item of normalizedEntries || []) {
    if (!item || !item.id || entryMap.has(item.id)) continue;

    // 1. Lọc Entry theo trạng thái bật/tắt và loại đèn Constant/Selective
    if (!item.enabled && !settings.includeDisabled) continue;
    if (item.strategyType === 'constant' && !settings.includeConstant) continue;
    if (item.strategyType !== 'constant' && !settings.includeSelective) continue;

    // 2. Xác định trạng thái tự tắt Entry hệ thống và ghi đè thủ công của người dùng
    const codeCheck = detectCodeOrSystemEntry(item.fullName, item.display, item.content);
    const override = profile.entryOverrides[item.id] || null; // 'on' | 'off' | null
    let linkActive = true;
    let muteReason = '';

    if (override === 'off') {
      linkActive = false;
      muteReason = 'Đã tắt gạch chân thủ công';
    } else if (override === 'on') {
      linkActive = true;
      muteReason = '';
    } else if (settings.autoMuteCodeEntries && codeCheck.autoMuted) {
      linkActive = false;
      muteReason = codeCheck.reason;
    }

    // 3. Thu thập từ khóa ứng viên (tiêu đề, tách theo /, từ khóa Worldbook, biệt danh bổ sung)
    const titleParts = (settings.splitSlashAliases ? item.display.split(/\s*\/\s*/) : [item.display])
      .map(s => s.trim())
      .filter(Boolean);
    const primaryTitle = titleParts[0] || item.display;

    const candidateAliases = new Set();
    const addCandidate = rawWord => {
      const nfc = toNfc(rawWord).trim();
      if (nfc && isValidKeyword(nfc, minLen, excludedWords)) candidateAliases.add(nfc);
      const unquoted = trimQuotes(nfc);
      if (unquoted && isValidKeyword(unquoted, minLen, excludedWords)) candidateAliases.add(unquoted);
    };

    if (settings.useEntryTitle) {
      for (const part of titleParts) addCandidate(part);
    }

    if (settings.useEntryKeys && Array.isArray(item.keys)) {
      for (const k of item.keys) addCandidate(k);
    }

    // Khớp biệt danh bổ sung của card (hỗ trợ cả tiêu đề đầy đủ lẫn tiêu đề đã bỏ tiền tố, không phân biệt hoa/thường)
    const manualExtras = [
      ...(extraAliasesMap.get(toNfcLower(item.fullName)) || []),
      ...(extraAliasesMap.get(toNfcLower(item.display)) || []),
      ...(extraAliasesMap.get(toNfcLower(primaryTitle)) || []),
    ];
    for (const extra of manualExtras) {
      const nfc = toNfc(extra).trim();
      if (isValidKeyword(nfc, minLen, excludedWords)) candidateAliases.add(nfc);
    }

    const record = {
      ...item,
      title: primaryTitle,
      parts: titleParts,
      aliases: [...candidateAliases],
      derivedAliases: [],
      linkActive,
      override,
      autoMuted: codeCheck.autoMuted,
      muteReason,
    };

    entries.push(record);
    entryMap.set(record.id, record);

    if (record.linkActive) {
      for (const alias of record.aliases) {
        if (!directAliases.has(alias)) directAliases.set(alias, new Set());
        directAliases.get(alias).add(record.id);
      }
    }
  }

  // 4. Rút gọn tên đầu trước dấu '·' hoặc tên gọi đầu của nhân vật tên phương Tây (tránh đè biệt danh chính thức)
  if (settings.deriveDotPrefixAlias && settings.useEntryTitle) {
    const directAliasesLower = new Set([...directAliases.keys()].map(toNfcLower));
    const WESTERN_TITLE_STOPWORDS = new Set([
      'mr', 'mrs', 'ms', 'miss', 'dr', 'prof', 'professor', 'sir', 'madam', 'lady', 'lord',
      'king', 'queen', 'prince', 'princess', 'duke', 'duchess', 'count', 'countess', 'baron',
      'captain', 'general', 'commander', 'master', 'elder', 'saint', 'father', 'mother',
      'brother', 'sister', 'uncle', 'aunt', 'old', 'young', 'little', 'big', 'the', 'new',
    ]);
    const WESTERN_FULL_NAME_RE = /^([A-Z][a-z]{2,})(?: [A-Z][a-z]{1,}){1,2}$/;

    for (const record of entries) {
      if (!record.linkActive) continue;
      const recordAliasesLower = new Set(record.aliases.map(toNfcLower));
      const recordDerivedLower = new Set();
      let isCharCache = null;
      const isCharacterRecord = () => {
        if (isCharCache === null) isCharCache = classifyLoreEntry(record, record.content) === 'character';
        return isCharCache;
      };
      for (const part of record.parts) {
        const cleanPart = trimQuotes(part);
        let prefix = '';
        const dotIdx = cleanPart.indexOf('·');
        if (dotIdx > 0) {
          prefix = cleanPart.slice(0, dotIdx).trim();
        } else {
          const westernMatch = cleanPart.match(WESTERN_FULL_NAME_RE);
          if (westernMatch && !WESTERN_TITLE_STOPWORDS.has(westernMatch[1].toLowerCase()) && isCharacterRecord()) {
            prefix = westernMatch[1];
          }
        }
        if (!prefix || !isValidKeyword(prefix, minLen, excludedWords)) continue;
        const prefixLower = toNfcLower(prefix);
        if (recordAliasesLower.has(prefixLower) || recordDerivedLower.has(prefixLower)) continue;
        if (directAliasesLower.has(prefixLower)) continue;
        recordDerivedLower.add(prefixLower);
        record.derivedAliases.push(prefix);
      }
    }
  }

  const aliasIndex = new Map(); // alias -> string[] (entryIds)
  for (const [alias, idSet] of directAliases) {
    aliasIndex.set(alias, [...idSet]);
  }
  for (const record of entries) {
    if (!record.linkActive) continue;
    for (const alias of record.derivedAliases) {
      if (!aliasIndex.has(alias)) aliasIndex.set(alias, []);
      const arr = aliasIndex.get(alias);
      if (!arr.includes(record.id)) arr.push(record.id);
    }
  }

  // 5. Mở rộng hậu tố xưng hô tùy chọn (hỗ trợ cả tiếng Trung ghép liền lẫn tiếng Việt/Latin cách khoảng trắng)
  if (honorifics.length) {
    const expanded = new Map();
    const normHonorifics = honorifics.map(s => toNfc(s).trim()).filter(Boolean);
    for (const [alias, ids] of aliasIndex) {
      const isCjkAlias = isChineseWord(alias, minLen);
      const isLatAlias = !isCjkAlias && isLatinWord(alias, minLen);
      if (!isCjkAlias && !isLatAlias) continue;
      const lowerAlias = alias.toLowerCase();
      if (normHonorifics.some(sfx => lowerAlias.endsWith(sfx.toLowerCase()))) continue;
      for (const sfx of normHonorifics) {
        const sfxIsCjk = /^[\u4e00-\u9fff]+$/.test(sfx);
        if (isCjkAlias && !sfxIsCjk) continue;
        if (isLatAlias && sfxIsCjk) continue;
        const combined = isCjkAlias ? (alias + sfx) : `${alias} ${sfx}`;
        if (!isValidKeyword(combined, minLen, excludedWords)) continue;
        if (!expanded.has(combined)) expanded.set(combined, new Set());
        ids.forEach(id => expanded.get(combined).add(id));
      }
    }
    for (const [alias, idSet] of expanded) {
      const prev = aliasIndex.get(alias) || [];
      aliasIndex.set(alias, [...new Set([...prev, ...idSet])]);
    }
  }

  // 6. Hợp nhất từ khóa trùng nghĩa khác chữ hoa/thường rồi dựng cây tiền tố AliasTrie
  const canonicalByLower = new Map();
  for (const [alias, ids] of [...aliasIndex.entries()]) {
    const lowerKey = toNfcLower(alias);
    if (!canonicalByLower.has(lowerKey)) {
      canonicalByLower.set(lowerKey, alias);
    } else {
      const canon = canonicalByLower.get(lowerKey);
      const merged = [...new Set([...(aliasIndex.get(canon) || []), ...ids])];
      aliasIndex.set(canon, merged);
      aliasIndex.set(alias, merged);
    }
  }
  const trie = new AliasTrie();
  for (const [alias, ids] of aliasIndex) {
    if (ids.length) trie.insert(alias, ids);
  }

  return {
    entries,
    entryMap,
    aliasIndex,
    trie,
    stats: {
      totalEntries: entries.length,
      activeEntries: entries.filter(e => e.linkActive).length,
      mutedEntries: entries.filter(e => !e.linkActive).length,
      keywordCount: aliasIndex.size,
    },
  };
}

const LATIN_WORD_CHAR_RE = /[\p{Script=Latin}\p{Nd}\p{M}]/u;
const COMBINING_MARK_RE = /[\u0300-\u036f]/;

function isWordBoundaryChar(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
    return true;
  }
  return code >= 128 && LATIN_WORD_CHAR_RE.test(ch);
}

function checkWordBoundary(text, start, end) {
  if (start > 0 && isWordBoundaryChar(text[start]) && isWordBoundaryChar(text[start - 1])) {
    return false;
  }
  if (end < text.length && isWordBoundaryChar(text[end - 1]) && isWordBoundaryChar(text[end])) {
    return false;
  }
  return true;
}

/**
 * Cây tiền tố theo mã UTF-16 (quét O(N), không cấp phát slice, ưu tiên khớp từ dài nhất)
 */
function buildNfcWithIndexMap(rawText) {
  let nfc = '';
  const offsets = [];
  let i = 0;
  const len = rawText.length;
  while (i < len) {
    let end = i + 1;
    while (end < len && COMBINING_MARK_RE.test(rawText[end])) {
      end++;
    }
    const seg = rawText.slice(i, end).normalize('NFC');
    for (let k = 0; k < seg.length; k++) {
      offsets.push(i);
    }
    nfc += seg;
    i = end;
  }
  offsets.push(len);
  return { nfc, offsets };
}

export class AliasTrie {
  constructor() {
    this.root = new Map();
    this.size = 0;
  }

  insert(word, entryIds) {
    if (typeof word !== 'string' || !word.length) return;
    const nfcWord = toNfc(word);
    const key = nfcWord.toLowerCase();
    let map = this.root;
    let node = null;
    for (let i = 0; i < key.length; i++) {
      const code = key.charCodeAt(i);
      node = map.get(code);
      if (!node) {
        node = { children: new Map(), word: null, ids: null };
        map.set(code, node);
      }
      map = node.children;
    }
    if (node) {
      const incoming = Array.isArray(entryIds) ? entryIds : [];
      if (node.word === null) {
        this.size++;
        node.word = nfcWord;
        node.ids = incoming;
      } else {
        node.ids = [...new Set([...(node.ids || []), ...incoming])];
      }
    }
  }

  /**
   * Quét đoạn văn bản thuần không phân biệt hoa/thường và tương thích Unicode NFC/NFD
   * @param {string} text
   * @param {Set<string>|null} [excludeEntryIds] Tùy chọn: loại trừ chính Entry đang xem khi nhảy chéo trong popup
   */
  scan(text, excludeEntryIds = null) {
    const out = [];
    if (!text || !this.size) return out;

    let scanText = text;
    let offsets = null;
    if (COMBINING_MARK_RE.test(text)) {
      const mapped = buildNfcWithIndexMap(text);
      if (mapped.nfc !== text) {
        scanText = mapped.nfc;
        offsets = mapped.offsets;
      }
    }

    const lower = scanText.toLowerCase();
    const len = lower.length;
    let i = 0;

    while (i < len) {
      let node = this.root.get(lower.charCodeAt(i));
      if (!node) {
        i++;
        continue;
      }

      let j = i;
      let bestEnd = -1;
      let bestWord = null;

      while (node) {
        const endPos = j + 1;
        if (node.word !== null && checkWordBoundary(scanText, i, endPos)) {
          const usable = !excludeEntryIds || (node.ids && node.ids.some(id => !excludeEntryIds.has(id)));
          if (usable) {
            bestEnd = endPos;
            bestWord = node.word;
          }
        }
        j++;
        if (j >= len) break;
        node = node.children.get(lower.charCodeAt(j));
      }

      if (bestEnd !== -1) {
        out.push({
          start: offsets ? offsets[i] : i,
          end: offsets ? offsets[bestEnd] : bestEnd,
          alias: bestWord,
        });
        i = bestEnd;
      } else {
        i++;
      }
    }

    return out;
  }
}

function prettyJsonKey(rawKey) {
  const k = String(rawKey || '').trim();
  if (!k) return '';
  const lower = k.toLowerCase().replace(/[\s_-]+/g, '');
  if (XML_SECTION_LABELS[lower]) return XML_SECTION_LABELS[lower];
  if (JSON_KEY_LABELS[lower]) return JSON_KEY_LABELS[lower];
  if (XML_SECTION_LABELS[k.toLowerCase()]) return XML_SECTION_LABELS[k.toLowerCase()];
  if (JSON_KEY_LABELS[k.toLowerCase()]) return JSON_KEY_LABELS[k.toLowerCase()];
  return k.replace(/_/g, ' ');
}

function isPrimitiveJsonVal(v) {
  return v === null || v === undefined || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
}

function formatPrimitiveVal(v) {
  if (typeof v === 'boolean') return v ? 'Có' : 'Không';
  return String(v ?? '').trim();
}

function flattenObjectInline(obj) {
  const parts = [];
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === null || v === undefined || v === '') continue;
    const label = prettyJsonKey(k);
    if (isPrimitiveJsonVal(v)) {
      const s = formatPrimitiveVal(v);
      if (s) parts.push(`${label}: ${s}`);
    } else if (Array.isArray(v)) {
      const items = v.map(x => (isPrimitiveJsonVal(x) ? formatPrimitiveVal(x) : JSON.stringify(x))).filter(Boolean);
      if (items.length) parts.push(`${label}: ${items.join(', ')}`);
    } else if (typeof v === 'object') {
      const nested = flattenObjectInline(v);
      if (nested) parts.push(`${label} (${nested})`);
    }
  }
  return parts.join('; ');
}

/**
 * Chuyển đổi thiết lập nhân vật/thế giới viết bằng JSON sang dạng văn bản dễ đọc
 */
export function formatJsonLoreToMarkdown(parsed) {
  if (!parsed || typeof parsed !== 'object') return '';

  // Nếu lớp ngoài chỉ có một khóa bọc duy nhất (như { "character": { ... } }), tự động mở một lớp
  let root = parsed;
  if (!Array.isArray(root)) {
    const keys = Object.keys(root);
    if (keys.length === 1 && root[keys[0]] && typeof root[keys[0]] === 'object' && !Array.isArray(root[keys[0]])) {
      root = root[keys[0]];
    }
  }

  const out = [];

  if (Array.isArray(root)) {
    for (const item of root) {
      if (item === null || item === undefined || item === '') continue;
      if (isPrimitiveJsonVal(item)) {
        const s = formatPrimitiveVal(item);
        if (s) out.push(`- ${s}`);
      } else if (typeof item === 'object' && !Array.isArray(item)) {
        const summary = flattenObjectInline(item);
        if (summary) out.push(`- ${summary}`);
      }
    }
    return out.join('\n').trim();
  }

  for (const [rawKey, val] of Object.entries(root)) {
    if (val === null || val === undefined || val === '') continue;
    const label = prettyJsonKey(rawKey);

    if (isPrimitiveJsonVal(val)) {
      const str = formatPrimitiveVal(val);
      if (!str) continue;
      const inlineLimit = /[\u4e00-\u9fff]/.test(str) ? 64 : 130;
      if (str.length > inlineLimit || str.includes('\n')) {
        out.push('', `[${label}]`, str, '');
      } else {
        out.push(`- **${label}**: ${str}`);
      }
      continue;
    }

    if (Array.isArray(val)) {
      if (!val.length) continue;
      const allPrim = val.every(isPrimitiveJsonVal);
      if (allPrim) {
        const strs = val.map(formatPrimitiveVal).filter(Boolean);
        if (!strs.length) continue;
        const hasCjkArr = strs.some(s => /[\u4e00-\u9fff]/.test(s));
        const itemMax = hasCjkArr ? 22 : 36;
        const joinMax = hasCjkArr ? 68 : 120;
        const shortEnough = strs.every(s => s.length <= itemMax && !s.includes('\n')) && strs.join(', ').length <= joinMax;
        if (shortEnough) {
          out.push(`- **${label}**: ${strs.join(', ')}`);
        } else {
          out.push('', `[${label}]`, ...strs.map(s => `- ${s}`), '');
        }
      } else {
        const rows = [];
        for (const elem of val) {
          if (!elem || typeof elem !== 'object') {
            const s = formatPrimitiveVal(elem);
            if (s) rows.push(`- ${s}`);
            continue;
          }
          const entries = Object.entries(elem).filter(([, v]) => v !== null && v !== undefined && v !== '');
          if (!entries.length) continue;
          const headIdx = entries.findIndex(([k, v]) => isPrimitiveJsonVal(v) && /^(?:name|title|target|姓名|名称|对象|角色|标题|地点|tên|họ tên|tiêu đề|nhân vật|địa điểm)$/i.test(k.trim()));
          if (headIdx >= 0 && entries.length > 1) {
            const headText = formatPrimitiveVal(entries[headIdx][1]);
            const restObj = Object.fromEntries(entries.filter((_, idx) => idx !== headIdx));
            const restStr = flattenObjectInline(restObj);
            rows.push(restStr ? `- **${headText}**: ${restStr}` : `- **${headText}**`);
          } else {
            const line = flattenObjectInline(elem);
            if (line) rows.push(`- ${line}`);
          }
        }
        if (rows.length) out.push('', `[${label}]`, ...rows, '');
      }
      continue;
    }

    if (typeof val === 'object') {
      const subEntries = Object.entries(val).filter(([, v]) => v !== null && v !== undefined && v !== '');
      if (!subEntries.length) continue;
      out.push('', `[${label}]`);
      for (const [subK, subV] of subEntries) {
        const subLabel = prettyJsonKey(subK);
        if (isPrimitiveJsonVal(subV)) {
          const s = formatPrimitiveVal(subV);
          if (s) out.push(`- **${subLabel}**: ${s}`);
        } else if (Array.isArray(subV) && subV.every(isPrimitiveJsonVal)) {
          const items = subV.map(formatPrimitiveVal).filter(Boolean);
          if (items.length) out.push(`- **${subLabel}**: ${items.join(', ')}`);
        } else if (typeof subV === 'object') {
          const flat = flattenObjectInline(subV);
          if (flat) out.push(`- **${subLabel}**: ${flat}`);
        }
      }
      out.push('');
    }
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Thay thế macro cơ bản của SillyTavern và lọc nhiễu script/XML (hỗ trợ trình bày đẹp JSON)
 */
export function prepareEntryContent(rawContent, options = {}) {
  const user = options.userName || 'Bạn';
  const charName = options.charName || 'Nhân vật';
  const cleanNoise = options.cleanPromptNoise !== false;

  const macroReplaced = String(rawContent || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\{\{\s*user\s*\}\}/gi, user)
    .replace(/\{\{\s*char\s*\}\}/gi, charName);

  const rawTrimmed = macroReplaced.trim();
  if (!cleanNoise) {
    return { text: rawTrimmed, hasCleanedDiff: false, rawText: rawTrimmed };
  }

  let cleaned = macroReplaced
    // Loại bỏ khối logic mẫu EJS
    .replace(/<%[\s\S]*?%>/g, '')
    // Loại bỏ ghi chú HTML
    .replace(/<!--[\s\S]*?-->/g, '');

  // Nếu sau khi lọc script/ghi chú phần còn lại là JSON, tự động trình bày thành văn bản gọn gàng
  const parsedJson = tryParseWholeJson(cleaned);
  if (parsedJson) {
    const formatted = formatJsonLoreToMarkdown(parsedJson);
    if (formatted) {
      return {
        text: formatted,
        rawText: rawTrimmed,
        hasCleanedDiff: formatted !== rawTrimmed,
      };
    }
  }

  // Xử lý thẻ XML đứng riêng dòng: bỏ thẻ bọc ngoài, chuyển thẻ mục thành tiêu đề [Nhãn]
  const lines = cleaned.split('\n').map(line => {
    const trimmed = line.trim();
    const openOnly = /^<([\p{L}\u4e00-\u9fff][\p{L}\p{N}\u4e00-\u9fff_.\- ]{0,40})>$/u.exec(trimmed);
    if (openOnly) {
      const tag = openOnly[1].trim();
      const lower = tag.toLowerCase();
      if (XML_WRAPPER_TAGS.has(lower)) return '';
      if (XML_SECTION_LABELS[lower]) return `[${XML_SECTION_LABELS[lower]}]`;
      if (/^[\u4e00-\u9fff]+$/.test(tag)) return `[${tag}]`;
      return `[${tag.replace(/_/g, ' ')}]`;
    }
    const closeOnly = /^<\/([\p{L}\u4e00-\u9fff][\p{L}\p{N}\u4e00-\u9fff_.\- ]{0,40})>$/u.exec(trimmed);
    if (closeOnly) return '';

    // Chuyển thẻ một dòng `<tag>nội dung</tag>` sang `**Nhãn**: nội dung`
    const inlinePair = /^<([\p{L}\u4e00-\u9fff][\p{L}\p{N}\u4e00-\u9fff_.\- ]{0,36})>([^<\n]+)<\/\1>$/u.exec(trimmed);
    if (inlinePair) {
      const rawTag = inlinePair[1].trim();
      const lower = rawTag.toLowerCase();
      const label = XML_SECTION_LABELS[lower] || rawTag.replace(/_/g, ' ');
      return `**${label}**: ${inlinePair[2].trim()}`;
    }
    return line;
  });

  cleaned = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();

  return {
    // Nếu lọc sạch script/ghi chú ra rỗng, chỉ hiển thị lại khi người dùng bấm 'Xem bản gốc'.
    text: cleaned,
    rawText: rawTrimmed,
    hasCleanedDiff: cleaned !== rawTrimmed,
  };
}

/* ==================== Bộ tách lát mục con cục bộ không dùng AI ==================== */

const ATTRIBUTE_FIELD_NAMES = new Set([
  '性别', '年龄', '身高', '体重', '生日', '生辰', '种族', '血统', '出身', '籍贯',
  '身份', '职业', '职务', '职位', '定位', '头衔', '称号', '别名', '外号',
  '所属', '阵营', '势力', '组织', '部门', '派系', '等级', '阶位', '序列', '境界', '实力',
  '外貌', '外貌特征', '容貌', '长相', '体型', '身材', '发色', '瞳色',
  '装束', '衣装', '衣着', '穿搭', '服饰', '穿着', '打扮', '常态装束',
  '性格', '性格特点', '性格特征', '脾气', '作风', '行事风格', '属性', '萌点',
  '武器', '装备', '佩剑', '法宝', '持有物', '随身物品', '道具', '装备与持有物', '相关物品',
  '能力', '能力与专长', '技能', '天赋', '专长', '魔法', '术式', '功法', '神通', '特长', '战斗方式',
  '背景', '背景故事', '背景经历', '历史经历', '经历', '生平', '过去', '往事', '简介', '概述', '基本档案',
  '关系', '人际关系', '人物关系', '羁绊', '亲属', '同伴', '盟友', '敌对', '态度', '对玩家态度',
  '喜好', '喜欢', '爱好', '厌恶', '讨厌', '畏惧', '弱点', '缺点', '秘密', '隐患', '目标', '愿望', '动机',
  '台词', '代表台词', '口头禅', '口癖', '语气', '语调', '说话方式', '言谈举止', '习惯', '习惯细节',
  '位置', '地理位置', '所在位置', '地形', '地貌', '气候', '环境', '地理环境', '建筑', '地标', '代表街区',
  '缓冲区', '特产', '资源', '人口', '驻军', '防务', '统治者', '领主', '首领', '领袖', '总部', '据点', '下辖', '宗旨',
  '规则', '运作规则', '特性', '特征', '效果', '副作用', '材质', '产地', '危险度', '警戒度', '习性',
  '备注', '补充', '补充记录', '注意事项', '注', '说明', '其他', '轶事', '轶事与细节',
  // Thuộc tính tiếng Việt (song ngữ)
  'giới tính', 'tuổi', 'chiều cao', 'cân nặng', 'ngày sinh', 'chủng tộc', 'huyết thống', 'xuất thân',
  'thân phận', 'nghề nghiệp', 'chức vụ', 'vai trò', 'danh hiệu', 'biệt danh', 'ngoại hiệu',
  'trực thuộc', 'phe phái', 'thế lực', 'tổ chức', 'cấp bậc', 'cảnh giới', 'thực lực',
  'ngoại hình', 'diện mạo', 'vóc dáng', 'màu tóc', 'màu mắt', 'trang phục', 'y phục', 'cách ăn mặc',
  'tính cách', 'tính nết', 'phong cách', 'vũ khí', 'trang bị', 'vật sở hữu', 'vật phẩm', 'vật phẩm liên quan',
  'năng lực', 'năng lực & sở trường', 'kỹ năng', 'thiên phú', 'sở trường', 'ma pháp', 'phép thuật', 'cách chiến đấu',
  'lai lịch', 'lai lịch & quá khứ', 'tiểu sử', 'quá khứ', 'lịch sử', 'tổng quan', 'giới thiệu', 'hồ sơ cơ bản',
  'mối quan hệ', 'quan hệ', 'đồng đội', 'đồng minh', 'kẻ thù', 'thái độ',
  'sở thích', 'thích', 'chán ghét', 'ghét', 'điểm yếu', 'bí mật', 'mục tiêu', 'động cơ',
  'câu nói', 'câu nói tiêu biểu', 'câu cửa miệng', 'giọng điệu', 'cách nói chuyện', 'lời nói & cử chỉ', 'thói quen',
  'vị trí', 'địa lý', 'địa lý & môi trường', 'địa hình', 'khí hậu', 'môi trường', 'kiến trúc', 'địa danh',
  'đặc sản', 'tài nguyên', 'dân số', 'quân đồn trú', 'lãnh chúa', 'thủ lĩnh', 'trụ sở', 'căn cứ', 'tôn chỉ',
  'quy tắc', 'quy tắc vận hành', 'đặc tính', 'đặc điểm', 'hiệu quả', 'tác dụng phụ', 'chất liệu', 'mức độ nguy hiểm', 'tập tính',
  'ghi chú', 'ghi chú bổ sung', 'lưu ý', 'mô tả', 'khác', 'giai thoại', 'giai thoại & chi tiết',
]);

const ATTRIBUTE_FIELD_EN_RE = /^(?:age|gender|sex|height|weight|race|role|class|title|aliases?|affiliation|appearance|outfit|clothing|personality|weapons?|equipment|abilities|skills|background|history|relationships?|likes|dislikes|weakness|secrets?|quotes?|speech|tone|location|terrain|climate|notes?|trivia|overview|description|profile)$/i;
const NAME_STARTER_LABEL_RE = /^(?:姓名|全名|本名|真名|名字|名称|角色名?|人物名?|代号|称呼|họ tên|tên|tên đầy đủ|tên thật|tên nhân vật|mật danh|xưng hô|name|fullname)$/i;

function normalizeSubjectToken(str) {
  return trimQuotes(toNfc(str).replace(/\*\*|`/g, '').trim())
    .replace(/\s+/g, '')
    .toLowerCase();
}

function normalizeWholeTitleToken(str) {
  return trimQuotes(toNfc(str).replace(/\*\*|`/g, '').trim())
    .toLowerCase()
    .replace(/(?:^|\s+)(?:và|cùng|với)(?=\s+|$)/gi, '&')
    .replace(/\s+/g, '')
    .replace(/[&＆与和、·]/g, '&');
}

function cleanFieldLabel(raw) {
  return trimQuotes(
    toNfc(raw)
      .replace(/\*\*|`/g, '')
      .replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, '')
      .replace(/[:：]\s*$/, '')
      .trim()
  ).replace(/\s+/g, ' ').trim();
}

function isAttributeFieldLabel(raw) {
  const clean = cleanFieldLabel(raw);
  if (!clean) return false;
  const lower = clean.toLowerCase();
  const compact = lower.replace(/\s+/g, '');
  return ATTRIBUTE_FIELD_NAMES.has(clean) ||
    ATTRIBUTE_FIELD_NAMES.has(lower) ||
    ATTRIBUTE_FIELD_NAMES.has(compact) ||
    ATTRIBUTE_FIELD_EN_RE.test(compact);
}

function isNameStarterLabel(raw) {
  const clean = cleanFieldLabel(raw);
  if (!clean) return false;
  return NAME_STARTER_LABEL_RE.test(clean) || NAME_STARTER_LABEL_RE.test(clean.replace(/\s+/g, ''));
}

function trimPairedOuterQuotes(str) {
  let s = String(str || '').trim();
  const pairs = [
    ['「', '」'], ['『', '』'], ['【', '】'], ['〖', '〗'], ['《', '》'],
    ['“', '”'], ['（', '）'], ['(', ')'], ['[', ']'], ['"', '"'], ["'", "'"],
  ];
  let changed = true;
  while (changed && s.length >= 2) {
    changed = false;
    for (const [open, close] of pairs) {
      if (s.startsWith(open) && s.endsWith(close)) {
        const inner = s.slice(open.length, s.length - close.length);
        if (open === close || !inner.includes(close)) {
          s = inner.trim();
          changed = true;
          break;
        }
      }
    }
  }
  return s;
}

function matchSubjectHeader(rawHeader, targetNorms, allowParenAlias = false) {
  const stripped = String(rawHeader || '')
    .replace(/\*\*|`/g, '')
    .replace(/^\s*\(?[0-9一二三四五六七八九十百]+\)?[.、)）]\s*/, '')
    .replace(/[:：]\s*$/, '')
    .trim();
  if (!stripped || isAttributeFieldLabel(stripped) || isNameStarterLabel(stripped)) {
    return { matched: false };
  }

  const parsed = parseEntryTitle(stripped);
  const base = (parsed.display || stripped).trim();
  if (!base || isAttributeFieldLabel(base) || isNameStarterLabel(base)) {
    return { matched: false };
  }

  const primarySet = new Set();
  const parenSet = new Set();

  // Trích xuất danh hiệu/mật danh trong ngoặc kép làm định danh chính
  for (const m of base.matchAll(/[「『“"]([^」』”"\n]{1,48})[」』”"]/g)) {
    for (const part of m[1].split(/[\/｜|、,，]/)) {
      const tok = normalizeSubjectToken(part);
      if (tok) primarySet.add(tok);
    }
  }

  // Trích xuất phần bổ sung trong ngoặc đơn làm định danh phụ
  for (const m of base.matchAll(/[（(]([^）)\n]{1,60})[）)]/g)) {
    for (const part of m[1].split(/[\/｜|、,，]/)) {
      const tok = normalizeSubjectToken(part);
      if (tok) parenSet.add(tok);
    }
  }

  const core = base
    .replace(/[「『“"][^」』”"\n]{1,48}[」』”"]/g, ' ')
    .replace(/[（(][^）)\n]{1,60}[）)]/g, ' ')
    .trim();

  const coreParts = (core || base).split(/\s*[\/｜|]\s*/).map(s => s.trim()).filter(Boolean);
  for (const part of coreParts) {
    const tok = normalizeSubjectToken(part);
    if (tok) primarySet.add(tok);
    if (part.includes('·')) {
      const segs = part.split('·').map(s => s.trim()).filter(Boolean);
      if (segs.length >= 2) {
        if (/^(?:npc|人物|角色|配角|女主|男主|明细|档案|nhân vật|vai phụ|nữ chính|nam chính|hồ sơ)$/i.test(segs[0])) {
          const tail = normalizeSubjectToken(segs[segs.length - 1]);
          if (tail) primarySet.add(tail);
        } else {
          const lead = normalizeSubjectToken(segs[0]);
          if (lead) primarySet.add(lead);
        }
      }
    }
  }

  const subTitle = trimPairedOuterQuotes(base) || base;
  const shortTitle = trimPairedOuterQuotes(coreParts[0] || subTitle) || subTitle;

  if (targetNorms.some(t => primarySet.has(t))) {
    return { matched: true, priority: 1, subTitle, shortTitle };
  }
  if (allowParenAlias && targetNorms.some(t => parenSet.has(t))) {
    return { matched: true, priority: 2, subTitle, shortTitle };
  }
  return { matched: false };
}

/**
 * Tách riêng đoạn mô tả của nhân vật/địa điểm được bấm trong Entry gộp mà không cần gọi AI.
 * Nếu là Entry đơn, bấm vào tiêu đề tổng, hoặc văn xuôi liền mạch không thể tách an toàn thì trả về { matched: false }.
 */
export function extractSubEntrySlice(cleanedText, targetAlias, entryTitle = '', options = {}) {
  const noMatch = { matched: false, sliceText: '', subTitle: '', shortTitle: '' };
  const body = String(cleanedText || '').replace(/\r\n?/g, '\n').trim();
  const rawAlias = trimQuotes(String(targetAlias || '').trim());
  if (!body || !rawAlias) return noMatch;

  const targetNorm = normalizeSubjectToken(rawAlias);
  if (!targetNorm) return noMatch;

  const targetNorms = [targetNorm];
  const honorifics = Array.isArray(options.honorificSuffixes) ? options.honorificSuffixes : [];
  for (const sfx of honorifics) {
    const cleanSfx = normalizeSubjectToken(sfx);
    if (cleanSfx && targetNorm.length > cleanSfx.length && targetNorm.endsWith(cleanSfx)) {
      targetNorms.push(targetNorm.slice(0, -cleanSfx.length));
    }
  }

  // Nếu từ được bấm trùng tiêu đề tổng của Entry gộp thì hiển thị toàn bộ Entry
  const wholeTitles = [entryTitle, options.entryDisplay, options.entryFullName]
    .map(t => String(t || '').trim())
    .filter(Boolean);
  const wholeNorms = new Set(wholeTitles.map(normalizeWholeTitleToken).filter(Boolean));
  for (const wt of wholeTitles) {
    const parsed = parseEntryTitle(wt);
    if (parsed.display) wholeNorms.add(normalizeWholeTitleToken(parsed.display));
  }
  if (wholeNorms.has(normalizeWholeTitleToken(rawAlias))) {
    return noMatch;
  }

  const isWholeBanner = candidate => wholeNorms.has(normalizeWholeTitleToken(candidate));

  const lines = body.split('\n');
  const meta = [];
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      meta.push({ raw, trimmed, fenced: true, empty: false });
      continue;
    }
    if (inFence) {
      meta.push({ raw, trimmed, fenced: true, empty: false });
      continue;
    }
    if (!trimmed) {
      meta.push({ raw, trimmed: '', fenced: false, empty: true });
      continue;
    }

    const info = {
      raw,
      trimmed,
      fenced: false,
      empty: false,
      isHr: /^(?:-{3,}|[═=]{3,})$/.test(trimmed),
      mdHeading: null,      // { level, head } (rank = level 1..6)
      bracketHeading: null, // { head }         (rank = 7)
      colonHeading: null,   // { head }         (rank = 8)
      listItem: null,       // { indent, rest, entityHead, isAttrBullet, nameValue }
      nameRecord: null,     // { nameValue }
    };

    if (!info.isHr) {
      const md = /^(#{1,6})\s+(.+)$/.exec(trimmed);
      if (md) {
        const head = md[2].trim();
        if (!isAttributeFieldLabel(head) && !isNameStarterLabel(head)) {
          info.mdHeading = { level: md[1].length, head };
        }
      }

      if (!info.mdHeading) {
        const br = /^(?:【([^】]{1,48})】|〖([^〗]{1,48})〗|\[([^\]\n]{1,60})\])$/.exec(trimmed);
        if (br) {
          const head = (br[1] || br[2] || br[3] || '').trim();
          if (!isAttributeFieldLabel(head) && !isNameStarterLabel(head)) {
            info.bracketHeading = { head };
          }
        }
      }

      if (!info.mdHeading && !info.bracketHeading) {
        const li = /^(\s*)(?:[-*•]|\d+[.、)])\s+(.+)$/.exec(raw);
        if (li) {
          const indent = li[1].replace(/\t/g, '  ').length;
          const rest = li[2].trim();
          let entityHead = null;
          let isAttrBullet = false;
          let nameValue = null;

          const nameStarter = /^\*{0,2}(?:姓名|全名|本名|真名|名字|名称|角色名?|人物名?|代号|称呼|họ tên|tên|tên đầy đủ|tên thật|tên nhân vật|mật danh|xưng hô|name|fullname)\*{0,2}\s*[:：]\s*(.+)$/i.exec(rest);
          if (nameStarter) {
            nameValue = nameStarter[1].split(/[；;，,\n]/)[0].trim();
            isAttrBullet = true;
          } else {
            const attrCheck = /^\*{0,2}([^*:：\n]{1,32})\*{0,2}\s*[:：]/.exec(rest);
            if (attrCheck && isAttributeFieldLabel(attrCheck[1])) {
              isAttrBullet = true;
            }
          }

          if (!isAttrBullet) {
            const kv = /^(\*\*[^*\n]{1,60}\*\*|[^:：。！？.!?\n]{1,60}?)\s*(?:[:：]|\s+[—\-]{1,2}\s+)\s*(.+)$/.exec(rest);
            if (kv) {
              const candidate = kv[1].trim();
              if (!isAttributeFieldLabel(candidate) && !isNameStarterLabel(candidate)) {
                entityHead = candidate;
              }
            } else {
              const boldLead = /^\*\*([^*\n]{1,60})\*\*(?:\s+.+)?$/.exec(rest);
              if (boldLead && !isAttributeFieldLabel(boldLead[1]) && !isNameStarterLabel(boldLead[1])) {
                entityHead = boldLead[1].trim();
              }
            }
          }

          info.listItem = { indent, rest, entityHead, isAttrBullet, nameValue };
          if (nameValue) info.nameRecord = { nameValue };
        } else if (!trimmed.startsWith('>')) {
          const plainName = /^\*{0,2}(?:姓名|全名|本名|真名|名字|名称|角色名?|人物名?|代号|称呼|họ tên|tên|tên đầy đủ|tên thật|tên nhân vật|mật danh|xưng hô|name|fullname)\*{0,2}\s*[:：]\s*(.+)$/i.exec(trimmed);
          if (plainName) {
            info.nameRecord = { nameValue: plainName[1].split(/[；;，,\n]/)[0].trim() };
          } else {
            const col = /^(\*\*[^*\n]{1,60}\*\*|[^:：。！？，；.!?,;\n]{1,56})[:：]$/.exec(trimmed) ||
              /^\*\*([^*\n]{1,60})\*\*$/.exec(trimmed);
            if (col) {
              const head = col[1].trim();
              if (!isAttributeFieldLabel(head) && !isNameStarterLabel(head)) {
                info.colonHeading = { head };
              }
            }
          }
        }
      }
    }

    meta.push(info);
  }

  const lineRank = idx => {
    const m = meta[idx];
    if (!m || m.fenced || m.empty) return 99;
    if (m.isHr) return 0;
    if (m.mdHeading) return m.mdHeading.level; // 1..6
    if (m.bracketHeading) return 7;
    if (m.colonHeading) return 8;
    return 99;
  };

  const finalizeSlice = (startIdx, endIdx, matchObj) => {
    let s = startIdx;
    let e = endIdx;
    while (s < e && meta[s].empty) s++;
    while (e > s && meta[e - 1].empty) e--;
    if (e <= s) return null;
    const sliceText = lines.slice(s, e).join('\n').trim();
    if (!sliceText) return null;
    // Phải loại trừ ít nhất 20 ký tự của mục anh em khác để tránh gắn thanh tách mục thừa cho Entry đơn
    if (body.length - sliceText.length < 20) return null;
    return {
      matched: true,
      sliceText,
      subTitle: matchObj.subTitle || rawAlias,
      shortTitle: matchObj.shortTitle || matchObj.subTitle || rawAlias,
    };
  };

  const pickBestSection = (candidates, rankFn) => {
    if (!candidates.length) return null;
    let best = null;
    for (const cand of candidates) {
      if (isWholeBanner(cand.head)) continue;
      const m = matchSubjectHeader(cand.head, targetNorms, true);
      if (!m.matched) continue;
      if (!best || m.priority < best.match.priority) {
        best = { cand, match: m };
        if (m.priority === 1) break;
      }
    }
    if (!best) return null;
    const start = best.cand.index;
    const myRank = rankFn(best.cand);
    let end = meta.length;
    for (let k = start + 1; k < meta.length; k++) {
      const r = lineRank(k);
      if (r <= myRank) {
        end = k;
        break;
      }
    }
    return finalizeSlice(start, end, best.match);
  };

  // Chiến lược A: Phân mục bằng tiêu đề Markdown (# Wade / ### Trà Cức)
  const mdCandidates = [];
  for (let i = 0; i < meta.length; i++) {
    if (meta[i].mdHeading) mdCandidates.push({ index: i, ...meta[i].mdHeading });
  }
  const mdHit = pickBestSection(mdCandidates, c => c.level);
  if (mdHit) return mdHit;

  // Chiến lược B: Phân mục bằng ngoặc vuông ([Mục A] / [Mục B])
  const bracketCandidates = [];
  for (let i = 0; i < meta.length; i++) {
    if (meta[i].bracketHeading) bracketCandidates.push({ index: i, ...meta[i].bracketHeading });
  }
  const bracketHit = pickBestSection(bracketCandidates, () => 7);
  if (bracketHit) return bracketHit;

  // Chiến lược C: Tiêu đề mục con độc lập kết thúc bằng dấu hai chấm
  const colonCandidates = [];
  for (let i = 0; i < meta.length; i++) {
    if (meta[i].colonHeading) colonCandidates.push({ index: i, ...meta[i].colonHeading });
  }
  const colonHit = pickBestSection(colonCandidates, () => 8);
  if (colonHit) return colonHit;

  // Chiến lược D: Khối nhân vật dạng danh sách gạch đầu dòng và mục từ vựng một dòng
  const bulletEntities = [];
  for (let i = 0; i < meta.length; i++) {
    const li = meta[i].listItem;
    if (li && li.entityHead && !isWholeBanner(li.entityHead)) {
      bulletEntities.push({ index: i, indent: li.indent, head: li.entityHead });
    }
  }
  if (bulletEntities.length >= 2) {
    let bestBullet = null;
    for (const b of bulletEntities) {
      let end = meta.length;
      for (let k = b.index + 1; k < meta.length; k++) {
        const mk = meta[k];
        if (mk.fenced || mk.empty) continue;
        if (lineRank(k) <= 8) {
          end = k;
          break;
        }
        if (mk.listItem && mk.listItem.indent <= b.indent && !mk.listItem.isAttrBullet) {
          end = k;
          break;
        }
      }
      let nonEmptyCount = 0;
      for (let k = b.index; k < end; k++) {
        if (!meta[k].empty) nonEmptyCount++;
      }
      // Với mục một dòng, phần trong ngoặc đơn thường là ghi chú sở hữu nên chỉ bật khớp biệt danh ngoặc cho khối nhiều dòng
      const allowParen = nonEmptyCount >= 2;
      const m = matchSubjectHeader(b.head, targetNorms, allowParen);
      if (!m.matched) continue;
      if (!bestBullet || m.priority < bestBullet.match.priority) {
        bestBullet = { start: b.index, end, match: m };
        if (m.priority === 1) break;
      }
    }
    if (bestBullet) {
      const hit = finalizeSlice(bestBullet.start, bestBullet.end, bestBullet.match);
      if (hit) return hit;
    }
  }

  // Chiến lược E: Nhiều khối hồ sơ liên tiếp bắt đầu bằng 'Họ tên: ...' / 'Tên: ...'
  const nameRecords = [];
  for (let i = 0; i < meta.length; i++) {
    if (meta[i].nameRecord && meta[i].nameRecord.nameValue) {
      nameRecords.push({ index: i, head: meta[i].nameRecord.nameValue });
    }
  }
  if (nameRecords.length >= 2) {
    for (let r = 0; r < nameRecords.length; r++) {
      const rec = nameRecords[r];
      const m = matchSubjectHeader(rec.head, targetNorms, true);
      if (!m.matched) continue;
      const nextRecIndex = r + 1 < nameRecords.length ? nameRecords[r + 1].index : meta.length;
      let end = nextRecIndex;
      for (let k = rec.index + 1; k < nextRecIndex; k++) {
        if (lineRank(k) <= 8) {
          end = k;
          break;
        }
      }
      const hit = finalizeSlice(rec.index, end, m);
      if (hit) return hit;
    }
  }

  return noMatch;
}

/* ==================== So sánh phiên bản & Bộ tổng hợp Tổng quan thế giới ==================== */

export function compareSemver(verA, verB) {
  const parse = v => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(String(v || '').trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const a = parse(verA);
  const b = parse(verB);
  if (!a || !b) return 0;
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return 1;
    if (a[i] < b[i]) return -1;
  }
  return 0;
}

export const WORLDVIEW_CATEGORIES = Object.freeze([
  { key: 'world', label: 'Bối cảnh & Quy tắc thế giới', shortLabel: 'Thế giới' },
  { key: 'geography', label: 'Địa lý & Địa điểm', shortLabel: 'Địa lý' },
  { key: 'faction', label: 'Thế lực & Tổ chức', shortLabel: 'Thế lực' },
  { key: 'character', label: 'Nhân vật', shortLabel: 'Nhân vật' },
  { key: 'species_item', label: 'Chủng tộc & Vật phẩm', shortLabel: 'Chủng tộc' },
  { key: 'other', label: 'Thiết lập khác', shortLabel: 'Khác' },
]);

const ROLEPLAY_META_LINE_RE = /(?:禁止扮演|禁止代替|不要代写|不要替.+?(?:说话|发言|决定|行动)|每次回复(?:必须|需)|输出格式要求|状态栏渲染|严格遵守以下规则|作为AI|扮演注意事项|OOC[:：]|思维链|cấm đóng vai|cấm viết thay|không nói thay|không quyết định thay|mỗi phản hồi phải|định dạng đầu ra|hiển thị bảng trạng thái|tuân thủ nghiêm ngặt|với tư cách(?:\s+là)?\s+(?:một\s+)?(?:trí tuệ nhân tạo|trợ lý ai|mô hình ai)|lưu ý nhập vai)/i;
const ROLEPLAY_META_LINE_CS_RE = /(?:với tư cách(?:\s+là)?\s+AI\b|\bAs an AI\b)/;
const EXTRA_SYSTEM_TITLE_RE = /(?:文风|写作要求|叙事规范|字数限制|回复格式|视角规范|人称要求|防OOC|指令|提示词|văn phong|yêu cầu viết|quy tắc kể chuyện|giới hạn từ|định dạng phản hồi|góc nhìn|chống ooc|chỉ thị|prompt|guideline|instruction)/i;

function stripRoleplayMetaLines(text) {
  const lines = String(text || '').split('\n');
  const kept = [];
  for (const line of lines) {
    const trimmed = line.trim();
    const metaLineMax = /[\u4e00-\u9fff]/.test(trimmed) ? 160 : 320;
    if (trimmed && (ROLEPLAY_META_LINE_RE.test(trimmed) || ROLEPLAY_META_LINE_CS_RE.test(trimmed)) && trimmed.length < metaLineMax) {
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Chấm điểm đặc trưng cục bộ để phân loại từng Entry vào 1 trong 6 nhóm thế giới quan
 */
export function classifyLoreEntry(entry, cleanedText = '') {
  const cat = String(entry?.category || '').trim();
  const title = String(entry?.display || entry?.fullName || '').trim();
  const body = String(cleanedText || entry?.content || '').slice(0, 1800);

  const scores = {
    world: 0,
    geography: 0,
    faction: 0,
    character: 0,
    species_item: 0,
  };

  // 1. Tiền tố phân loại rõ ràng trong tiêu đề (song ngữ Trung + Việt + Anh)
  if (cat) {
    if (/^(?:人物|角色|女主|男主|配角|核心人物|主要人物|重要人物|nhân vật|nhân vật chính|nhân vật phụ|nữ chính|nam chính|vai phụ|npc)$/i.test(cat)) scores.character += 9;
    else if (/^(?:地点|地区|区域|场景|地图|地名|建筑|据点|地理|địa điểm|khu vực|địa danh|địa lý|bản đồ|căn cứ|công trình|region)$/i.test(cat)) scores.geography += 9;
    else if (/^(?:势力|组织|阵营|宗门|家族|门派|国家|城邦|教会|公会|军团|thế lực|tổ chức|phe phái|tông môn|gia tộc|môn phái|quốc gia|thành bang|giáo hội|hội|quân đoàn)$/i.test(cat)) scores.faction += 9;
    else if (/^(?:世界观|背景|历史|纪元|法则|体系|事件|传闻|thế giới quan|thế giới|bối cảnh|lịch sử|kỷ nguyên|quy tắc|hệ thống|sự kiện|tin đồn)$/i.test(cat)) scores.world += 9;
    else if (/^(?:种族|怪物|魔物|生物|龙种|灵兽|物品|道具|武器|装备|法宝|奇物|材料|技能|能力|魔法|功法|招式|神通|chủng tộc|quái vật|ma vật|sinh vật|vật phẩm|đạo cụ|vũ khí|trang bị|kỹ năng|năng lực|ma pháp|phép thuật)$/i.test(cat)) scores.species_item += 9;
  }

  // 2. Từ khóa trong tiêu đề Entry (song ngữ Trung + Việt)
  if (/(?:NPC|人物|角色|明细|档案|圣女|魔王|魔将|先生|小姐|骑士|长老|队长|nhân vật|hồ sơ|thánh nữ|ma vương|ma tướng|hiệp sĩ|trưởng lão|đội trưởng)/i.test(title)) {
    if (/[&＆、]/.test(title) && /(?:魔将|众|团|会|组|七|十二|四|ma tướng|hội|đoàn|nhóm)/i.test(title)) scores.faction += 5;
    else scores.character += 5;
  }
  if (/(?:地理|地图|大陆|王国|帝国|城|镇|村|街|港|岛|山脉|森林|峡谷|边境|迷宫|遗迹|学院|圣殿|禁域|林苑|水岸|岩埠|熔炉|夜巷|địa lý|bản đồ|lục địa|vương quốc|đế quốc|thành phố|thị trấn|ngôi làng|khu phố|con phố|phố cổ|bến cảng|hải cảng|hòn đảo|quần đảo|bán đảo|đảo quốc|dãy núi|khu rừng|hẻm núi|biên giới|mê cung|di tích|học viện|thánh điện|cấm địa)/i.test(title)) {
    scores.geography += 6;
  }
  if (/(?:教会|教廷|公会|协会|军团|骑士团|议会|议事团|家族|宗门|门派|集团|公司|部门|联盟|阵营|组织|giáo hội|giáo đình|công hội|bang hội|mật hội|hội kín|hội đồng|hiệp hội|quân đoàn|hiệp sĩ đoàn|nghị hội|gia tộc|tông môn|môn phái|tập đoàn|công ty|liên minh|phe phái|tổ chức|thế lực)/i.test(title)) {
    scores.faction += 6;
  }
  if (/(?:世界观|背景|总纲|历史|编年|纪元|创世|法则|体系|规则|凋零|侵蚀|灾厄|天灾|常识|日历|货币|thế giới quan|bối cảnh|lịch sử|biên niên|kỷ nguyên|sáng thế|quy luật|hệ thống sức mạnh|thiên tai|lịch pháp|tiền tệ)/i.test(title)) {
    scores.world += 6;
  }
  if (/(?:种族|魔族|龙族|精灵|兽人|血族|魔物|怪物|生态|武器|圣物|奇物|遗物|药剂|道具|装备|技能|魔法|术式|chủng tộc|ma tộc|long tộc|tinh linh|thú nhân|huyết tộc|ma vật|quái vật|vũ khí|thánh vật|kỳ vật|di vật|dược tề|đạo cụ|trang bị|kỹ năng|ma pháp|phép thuật)/i.test(title)) {
    scores.species_item += 5;
  }

  // 3. Trường cấu trúc nội dung & đặc trưng ngữ nghĩa (mỗi khớp +2, tối đa +8 mỗi nhóm)
  const addBodyScore = (key, patterns) => {
    let gained = 0;
    for (const re of patterns) {
      if (re.test(body)) {
        gained += 2;
        if (gained >= 8) break;
      }
    }
    scores[key] += gained;
  };

  addBodyScore('character', [
    /(?:^|\n)\s*[-*•]?\s*\*{0,2}(?:性别|年龄|身高|生日|外貌|外貌特征|性格|性格特点|衣着|穿搭|喜好|厌恶|口癖|说话方式|人际关系|giới tính|tuổi|chiều cao|ngày sinh|ngoại hình|tính cách|trang phục|sở thích|chán ghét|câu cửa miệng|mối quan hệ)\*{0,2}\s*[:：】\]]/im,
    /(?:发色|瞳色|黑发|银发|金发|白发|褐瞳|红瞳|蓝瞳|金瞳|身穿|常穿|tóc đen|tóc bạc|tóc vàng|tóc trắng|mắt nâu|mắt đỏ|mắt xanh|mắt vàng|thường mặc)/i,
    /(?:[【\[](?:外貌特征|性格特点|人际关系|言谈举止|代表台词|Ngoại hình|Tính cách|Mối quan hệ|Lời nói & Cử chỉ|Câu nói tiêu biểu)[】\]])/i,
    /(?:他对|她对|性格.{1,12}，|出身于|xuất thân từ|tính tình)/i,
  ]);

  addBodyScore('geography', [
    /(?:^|\n)\s*[-*•]?\s*\*{0,2}(?:位置|地理位置|地形|气候|地标|代表街区|缓冲区|特产|建筑|区域划分|交通|vị trí|địa hình|khí hậu|địa danh|khu phố|vùng đệm|đặc sản|kiến trúc|giao thông)\*{0,2}\s*[:：】\]]/im,
    /(?:位于.{1,20}(?:大陆|北部|南部|东部|西部|中部|边境|深处|海岸|山麓)|nằm ở.{1,24}(?:lục địa|phía bắc|phía nam|phía đông|phía tây|biên giới|bờ biển|chân núi))/i,
    /(?:毗邻|接壤|坐落于|栖息地|驻军|人口|giáp ranh|tọa lạc tại|quân đồn trú|dân số)/i,
  ]);

  addBodyScore('faction', [
    /(?:^|\n)\s*[-*•]?\s*\*{0,2}(?:首领|领袖|最高统帅|教皇|会长|团长|总部|据点|下辖|编制|成员|宗旨|教义|敌对|盟友|thủ lĩnh|lãnh đạo|giáo hoàng|hội trưởng|đoàn trưởng|trụ sở|căn cứ|trực thuộc|thành viên|tôn chỉ|giáo lý|đồng minh|kẻ thù)\*{0,2}\s*[:：】\]]/im,
    /(?:由.{1,16}(?:统辖|管辖|建立|率领|组成)|do.{1,24}(?:lãnh đạo|thành lập|cai quản|đứng đầu))/i,
    /(?:下设|核心成员|派系|势力范围|thành viên cốt cán|phạm vi thế lực)/i,
  ]);

  addBodyScore('world', [
    /(?:^|\n)\s*[-*•]?\s*\*{0,2}(?:历史背景|世界背景|时代背景|力量体系|等级划分|运作规则|核心法则|社会结构|bối cảnh lịch sử|bối cảnh thế giới|bối cảnh thời đại|hệ thống sức mạnh|phân cấp|quy tắc vận hành|quy luật cốt lõi|cấu trúc xã hội)\*{0,2}\s*[:：】\]]/im,
    /(?:千年前|百年前|纪元|神战|工业革命|古老传说|世界法则|ngàn năm trước|trăm năm trước|kỷ nguyên|thần chiến|truyền thuyết cổ|quy luật thế giới)/i,
    /(?:侵蚀|污染|狂化|净化手段|序列|魔力|灵力|异能|ăn mòn|ô nhiễm|cuồng hóa|thanh tẩy|ma lực|linh lực|dị năng)/i,
  ]);

  addBodyScore('species_item', [
    /(?:^|\n)\s*[-*•]?\s*\*{0,2}(?:材质|效果|副作用|持有者|产地|危险度|警戒度|习性|吐息|弱点|种族特征|寿命|chất liệu|hiệu quả|tác dụng phụ|người sở hữu|xuất xứ|mức độ nguy hiểm|tập tính|điểm yếu|đặc điểm chủng tộc|tuổi thọ)\*{0,2}\s*[:：】\]]/im,
    /(?:栖息在|群居|肉食|草食|佩戴后|服用后|施展时|sinh sống tại|sống theo bầy|ăn thịt|ăn cỏ|khi đeo|khi uống|khi thi triển)/i,
  ]);

  if (entry?.strategyType === 'constant' && scores.world > 0) {
    scores.world += 1;
  }

  let bestKey = 'other';
  let bestScore = 0;
  // Phân định thứ tự ưu tiên khi điểm bằng nhau
  for (const key of ['character', 'geography', 'faction', 'species_item', 'world']) {
    if (scores[key] > bestScore) {
      bestScore = scores[key];
      bestKey = key;
    }
  }
  return bestScore >= 2 ? bestKey : 'other';
}

function stripInlineMarkdown(line) {
  return String(line || '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[-*•>]\s+/, '')
    .replace(/^\d+[.、)]\s*/, '')
    .trim();
}

function clipAtPunctuation(text, maxChars = 98) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  const hasCjk = /[\u4e00-\u9fff]/.test(s);
  const limit = hasCjk ? maxChars : Math.max(maxChars, 185);
  if (s.length <= limit) return s;
  const windowStr = s.slice(0, limit);
  const punctIdx = Math.max(
    windowStr.lastIndexOf('。'),
    windowStr.lastIndexOf('；'),
    windowStr.lastIndexOf('！'),
    windowStr.lastIndexOf('？'),
    windowStr.lastIndexOf('. '),
    windowStr.lastIndexOf('; '),
    windowStr.lastIndexOf('! '),
    windowStr.lastIndexOf('? '),
    windowStr.endsWith('.') ? windowStr.length - 1 : -1
  );
  if (punctIdx >= Math.floor(limit * 0.45)) {
    return windowStr.slice(0, punctIdx + 1).trim();
  }
  const commaIdx = Math.max(windowStr.lastIndexOf('，'), windowStr.lastIndexOf(','));
  if (commaIdx >= Math.floor(limit * 0.58)) {
    return `${windowStr.slice(0, commaIdx).trim()}...`;
  }
  if (!hasCjk) {
    const spaceIdx = windowStr.lastIndexOf(' ');
    if (spaceIdx >= Math.floor(limit * 0.65)) {
      return `${windowStr.slice(0, spaceIdx).trim()}...`;
    }
  }
  return `${windowStr.slice(0, limit - 1).trim()}...`;
}

/**
 * Trích xuất tóm tắt ngắn 1-2 câu cho từng Entry không dùng AI (hỗ trợ cả đoạn văn lẫn danh sách gạch đầu dòng)
 */
export function extractBriefSummary(cleanedText, entryTitle = '') {
  const withoutFences = String(cleanedText || '').replace(/```[\s\S]*?```/g, '').trim();
  if (!withoutFences) return 'Chưa có mô tả văn bản nào để trích xuất.';

  const normTitle = String(entryTitle || '').replace(/\s+/g, '').toLowerCase();
  const rawLines = withoutFences.split('\n');
  const points = [];
  let leadSection = '';

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed || /^-{3,}$/.test(trimmed)) continue;

    // Kiểm tra dòng tiêu đề `# ...`, `[...]`, `【...】` hoặc đầu mục kết thúc bằng dấu hai chấm
    const headingMatch = /^(?:#{1,6}\s+(.+)|【(.+)】|\[([^\]\n]{1,56})\]|([^:：。！？.!?\n]{2,48})[:：])$/.exec(trimmed);
    if (headingMatch) {
      const hText = stripInlineMarkdown(headingMatch[1] || headingMatch[2] || headingMatch[3] || headingMatch[4] || '');
      const normH = hText.replace(/\s+/g, '').toLowerCase();
      // Ghi lại phần bổ sung trong ngoặc nếu tiêu đề dài hơn tên Entry
      const maxLeadLen = /[\u4e00-\u9fff]/.test(hText) ? 22 : 44;
      if (normH && normH !== normTitle && !leadSection && !points.length && hText.length <= maxLeadLen) {
        leadSection = hText;
      }
      continue;
    }

    const plain = stripInlineMarkdown(trimmed);
    if (!plain) continue;
    if (plain.replace(/\s+/g, '').toLowerCase() === normTitle) continue;

    points.push(plain);
    const joinedLen = points.join('; ').length;
    const stopLen = /[\u4e00-\u9fff]/.test(plain) ? 115 : 220;
    if (points.length >= 3 || joinedLen >= stopLen) break;
  }

  if (!points.length) {
    return leadSection || 'Chưa có mô tả văn bản nào để trích xuất.';
  }

  // Nếu dòng đầu đã đủ dài làm đoạn mô tả thì cắt gọn dòng đầu; ngược lại ghép 2-3 ý đầu tiên
  let combined = '';
  const firstMinLen = /[\u4e00-\u9fff]/.test(points[0]) ? 42 : 90;
  if (points[0].length >= firstMinLen) {
    combined = points[0];
  } else {
    combined = points.slice(0, 3).join('; ');
  }

  if (leadSection && !combined.startsWith(leadSection) && !leadSection.includes(entryTitle)) {
    combined = `${leadSection}: ${combined}`;
  }

  return clipAtPunctuation(combined, 102);
}

/**
 * Tổng hợp toàn bộ Entry trong kho thành bản Rút gọn và Chi tiết theo 6 nhóm (cục bộ, không gọi AI)
 */
export function buildWorldviewSummary(entries, options = {}) {
  const userName = options.userName || 'Bạn';
  const charName = options.charName || 'Nhân vật';

  const buckets = new Map();
  for (const c of WORLDVIEW_CATEGORIES) {
    buckets.set(c.key, {
      key: c.key,
      label: c.label,
      shortLabel: c.shortLabel,
      items: [],
    });
  }

  let includedCount = 0;
  let excludedSystemCount = 0;

  for (const entry of entries || []) {
    if (!entry) continue;
    // Tự động loại bỏ Entry thuần mã/khởi tạo và Entry chỉ thị hệ thống
    if (entry.autoMuted || EXTRA_SYSTEM_TITLE_RE.test(entry.fullName) || EXTRA_SYSTEM_TITLE_RE.test(entry.display)) {
      excludedSystemCount++;
      continue;
    }

    const prepared = prepareEntryContent(entry.content, {
      userName,
      charName,
      cleanPromptNoise: true,
    });
    const cleanBody = stripRoleplayMetaLines(prepared.text);
    if (!cleanBody || cleanBody.length < 3) {
      excludedSystemCount++;
      continue;
    }

    const categoryKey = classifyLoreEntry(entry, cleanBody);
    const brief = extractBriefSummary(cleanBody, entry.title);
    const keywords = [...new Set([...(entry.parts || []).slice(1), ...(entry.aliases || []), ...(entry.derivedAliases || [])])]
      .filter(w => w && w !== entry.title && w !== entry.display)
      .slice(0, 5);

    const item = {
      id: entry.id,
      title: entry.title || entry.display,
      fullName: entry.fullName,
      bookName: entry.bookName,
      originCategory: entry.category || '',
      strategyType: entry.strategyType,
      categoryKey,
      keywords,
      brief,
      detailText: cleanBody,
    };

    (buckets.get(categoryKey) || buckets.get('other')).items.push(item);
    includedCount++;
  }

  const categories = WORLDVIEW_CATEGORIES
    .map(c => buckets.get(c.key))
    .filter(group => group.items.length > 0);

  return {
    cardName: charName,
    totalEntries: (entries || []).length,
    includedCount,
    excludedSystemCount,
    categories,
  };
}

/**
 * Xuất Tổng quan thế giới sang Markdown sạch (hỗ trợ bản rút gọn brief và bản chi tiết detailed)
 */
export function formatWorldviewMarkdown(summary, mode = 'brief') {
  if (!summary || !Array.isArray(summary.categories) || !summary.categories.length) {
    return '# Tổng quan thế giới\n\nHiện chưa có Entry Worldbook nào để tổng hợp.';
  }
  const isDetailed = mode === 'detailed';
  const lines = [
    `# ${summary.cardName || 'Thẻ nhân vật hiện tại'} - Tổng quan thế giới (${isDetailed ? 'Bản chi tiết' : 'Bản rút gọn'})`,
    '',
    `> Tổng hợp tự động cục bộ: gồm ${summary.includedCount} Entry thiết lập, chia thành ${summary.categories.length} nhóm (đã tự động bỏ qua ${summary.excludedSystemCount} Entry hệ thống/khởi tạo).`,
    '',
  ];

  for (const cat of summary.categories) {
    lines.push(`## ${cat.label} (${cat.items.length})`, '');
    for (const item of cat.items) {
      const kwSuffix = item.keywords.length ? ` (Từ khóa: ${item.keywords.slice(0, 4).join(' / ')})` : '';
      if (!isDetailed) {
        lines.push(`- **${item.title}**${kwSuffix}: ${item.brief}`);
      } else {
        lines.push(`### ${item.title}${kwSuffix}`, '', item.detailText, '');
      }
    }
    lines.push('');
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
