import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

import {
  EXTENSION_ID,
  EXTENSION_VERSION,
  MASCOT_COUNT,
  MASCOT_NAMES,
  DEFAULT_SETTINGS,
  mergeSettings,
  normalizeRawEntry,
  buildLoreDatabase,
  prepareEntryContent,
  extractSubEntrySlice,
  parseEntryTitle,
  classifyLoreEntry,
  detectCodeOrSystemEntry,
  extractBriefSummary,
  compareSemver,
  buildWorldviewSummary,
  formatWorldviewMarkdown,
  foldVietnamese,
  createSearchMatcher,
} from '../engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const source = relative => fs.readFileSync(path.join(rootDir, relative), 'utf8');

console.log('=== 1. Manifest, 12 mascot WebP, preview offline & tương thích cài đặt cũ ===');
{
  const manifest = JSON.parse(source('manifest.json'));
  assert.equal(manifest.version, EXTENSION_VERSION);
  assert.equal(EXTENSION_ID, 'st-worldbook-lore-popup');
  assert.deepEqual(manifest.hooks, {
    install: 'onInstall', activate: 'onActivate', enable: 'onEnable', disable: 'onDisable', clean: 'onClean',
  });
  const script = source(manifest.js);
  for (const name of Object.values(manifest.hooks)) {
    assert.match(script, new RegExp('export\\s+(?:async\\s+)?function\\s+' + name + '\\s*\\('));
  }
  const css = source(manifest.css);
  assert.match(css, /#wblp-overlay/);
  assert.match(css, /#wblp-orb-root/);

  const preview = source('preview.html');
  const scripts = [...preview.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0);
  for (const [, code] of scripts) new Script(code, { filename: 'preview.html' });
  assert.equal(MASCOT_COUNT, 12);
  assert.equal(MASCOT_NAMES.length, 12);
  const files = new Set();
  for (let n = 1; n <= MASCOT_COUNT; n++) {
    const asset = fs.readFileSync(path.join(rootDir, 'assets', 'mascots', 'mascot-' + n + '.webp'));
    assert.equal(asset.toString('ascii', 0, 4), 'RIFF');
    assert.equal(asset.toString('ascii', 8, 12), 'WEBP');
    assert.equal(asset.readUInt32LE(4) + 8, asset.length);
    const encoded = asset.toString('base64');
    assert.ok(preview.includes('data:image/webp;base64,' + encoded), 'Trang preview thiếu linh vật ' + n + ', hãy chạy node tests/build-preview.mjs trước');
    files.add(encoded);
  }
  assert.equal(files.size, MASCOT_COUNT, 'Phải có đủ 12 ảnh linh vật khác nhau');

  const oldProfile = {
    entryOverrides: { '主书::4': 'off', '聊天书::0': 'on' },
    extraAliasesText: '茶棘 = 棘茶龙',
    excludedWordsText: '时间,状态',
  };
  const legacy = { sources: { charPrimary: false }, cardProfiles: { hero: oldProfile }, custom: 42 };
  const migrated = mergeSettings(legacy);
  assert.deepEqual(migrated.cardProfiles, legacy.cardProfiles);
  assert.equal(migrated.sources.charPrimary, false);
  assert.equal(migrated.sources.chatBook, true);
  assert.equal(migrated.custom, 42);
  const orbDefaults = { mascotId: 1, mascotRandom: false, orbEnabled: true, orbSize: 'medium', orbX: 1, orbY: 0.7, orbTucked: false };
  for (const [key, value] of Object.entries(orbDefaults)) {
    assert.equal(migrated[key], value);
    assert.equal(mergeSettings({ [key]: null })[key], value);
  }
  const saved = { mascotId: 12, mascotRandom: true, orbEnabled: false, orbSize: 'small', orbX: 0, orbY: 0, orbTucked: true };
  for (const [key, value] of Object.entries(saved)) assert.equal(mergeSettings(saved)[key], value);
  for (const mascotId of [0, 13, 1.5, '12', NaN]) assert.equal(mergeSettings({ mascotId }).mascotId, 1);
  const clamped = mergeSettings({ orbSize: 'invalid', orbX: -8, orbY: 2, orbTucked: 'false' });
  assert.equal(clamped.orbSize, 'medium');
  assert.equal(clamped.orbX, 0);
  assert.equal(clamped.orbY, 1);
  assert.equal(clamped.orbTucked, false);
  assert.equal(mergeSettings({ orbY: Infinity }).orbY, 0.7);
  assert.notEqual(mergeSettings(DEFAULT_SETTINGS).cardProfiles, DEFAULT_SETTINGS.cardProfiles);
  console.log('PASS: Manifest, cú pháp script, 12 WebP và tương thích cấu hình đều đạt.');
}

// Script gốc đơn thẻ không phát hành kèm kho mã. Nếu có bản gốc có thể đối chiếu thêm qua biến môi trường.
if (process.env.WBLP_ORIGINAL_DIR) {
  const origDir = process.env.WBLP_ORIGINAL_DIR;
  const origJs = path.join(origDir, 'lore-popup.js');
  const origJson = path.join(origDir, 'lore-popup.json');
  assert.ok(fs.existsSync(origJs), 'Tệp lore-popup.js gốc phải tồn tại');
  assert.ok(fs.existsSync(origJson), 'Tệp lore-popup.json gốc phải tồn tại');
  assert.equal(fs.statSync(origJs).size, 70203, 'Kích thước byte của lore-popup.js gốc không thay đổi');
  assert.equal(fs.statSync(origJson).size, 538, 'Kích thước byte của lore-popup.json gốc không thay đổi');
  console.log('PASS: 原版单卡脚本文件大小核验通过。');
}

console.log('\n=== 2. Phân tích tiêu đề, 3 cấu trúc Worldbook & tự động tắt Entry hệ thống ===');
{
  assert.deepEqual(parseEntryTitle('CL-01｜茶棘'), {
    fullName: 'CL-01｜茶棘',
    category: 'CL-01',
    display: '茶棘',
  });
  assert.deepEqual(parseEntryTitle('[核心人物] 克莱恩·莫雷蒂 / 愚者'), {
    fullName: '[核心人物] 克莱恩·莫雷蒂 / 愚者',
    category: '核心人物',
    display: '克莱恩·莫雷蒂 / 愚者',
  });

  // 1) Cấu trúc ST gốc /api/worldinfo/get (gồm đèn lam Constant)
  const stNative = normalizeRawEntry({
    uid: 1,
    comment: '[核心人物] 克莱恩·莫雷蒂 / 愚者',
    key: ['世界先生', '/^klein$/i', '你'],
    constant: true,
    disable: false,
    content: '<% const a = 1; %>\n<appearance>黑发褐瞳</appearance>\n你好，{{user}}。',
  }, '主世界书', 0);

  // 2) Cấu trúc Tavern Helper WorldbookEntry (đèn lục Selective)
  const thEntry = normalizeRawEntry({
    uid: 2,
    name: 'CL-01｜茶棘',
    enabled: true,
    strategy: { type: 'selective', keys: ['棘茶龙'] },
    content: '苍翠林苑的龙娘。',
  }, '主世界书', 1);

  // 3) Cấu trúc V2 character_book (kiểm thử từ dài chồng lấn)
  const cbEntry = normalizeRawEntry({
    id: 3,
    comment: '禁忌黑龙',
    keys: ['黑龙'],
    enabled: true,
    constant: false,
    content: '港外黑曜禁域的古龙。',
  }, '内置书', 2);

  // 4) Entry khởi tạo biến JSON thuần (thu thập nhưng mặc định tự tắt tiếng)
  const initVarEntry = normalizeRawEntry({
    uid: 99,
    comment: '[InitVar] 初始化变量',
    key: ['时间', '状态'],
    constant: true,
    disable: false,
    content: '{"时间":"清晨","状态":"正常"}',
  }, '主世界书', 3);

  // 5) Entry kiểm thử ranh giới từ tiếng Anh
  const enEntry = normalizeRawEntry({
    uid: 100,
    comment: 'AI',
    key: ['AI'],
    constant: false,
    disable: false,
    content: '人工智能系统。',
  }, '主世界书', 4);

  const db = buildLoreDatabase([stNative, thEntry, cbEntry, initVarEntry, enEntry], {
    minAliasLength: 2,
  }, 'char::test');

  assert.equal(db.stats.totalEntries, 5, 'Mọi Entry đang bật (gồm Constant, Selective và InitVar) phải được nạp đầy đủ');
  assert.equal(db.stats.activeEntries, 4, '4 Entry nội dung đọc phải bật gạch chân mặc định');
  assert.equal(db.stats.mutedEntries, 1, 'Entry thuần mã [InitVar] phải tự động tắt tiếng');

  assert.ok(db.aliasIndex.has('克莱恩'), 'Phải tự rút gọn phần đầu trước dấu · thành tên ngắn');
  assert.ok(db.aliasIndex.has('愚者'), 'Phải tự tách biệt danh theo dấu /');
  assert.ok(db.aliasIndex.has('世界先生'), 'Phải tự trích xuất từ khóa Keys của Worldbook');
  assert.ok(!db.aliasIndex.has('/^klein$/i'), 'Từ khóa dạng Regex không được dùng làm từ khóa gạch chân');
  assert.ok(!db.aliasIndex.has('你'), 'Từ ngắn hơn độ dài tối thiểu phải được lọc bỏ');
  assert.ok(!db.aliasIndex.has('时间'), 'Từ khóa của Entry InitVar đã tắt tiếng không được gạch chân trong chat');

  // Kiểm thử bật gạch chân thủ công cho Entry bị tự tắt tiếng
  const dbForced = buildLoreDatabase([initVarEntry], {
    cardProfiles: {
      'char::test': {
        entryOverrides: { [initVarEntry.id]: 'on' },
      },
    },
  }, 'char::test');
  assert.equal(dbForced.stats.activeEntries, 1, 'Khi bật thủ công trong Danh mục phải khôi phục gạch chân ngay');

  // Kiểm thử ưu tiên từ dài nhất và ranh giới từ tiếng Anh
  const sample = '禁忌黑龙与黑龙掠过天际，MAIN系统里的AI正在回应克莱恩与棘茶龙，时间悄然流逝。';
  const hits = db.trie.scan(sample).map(h => h.alias);
  assert.deepEqual(hits, ['禁忌黑龙', '黑龙', 'AI', '克莱恩', '棘茶龙'], 'Phải ưu tiên từ dài nhất, không cắt nhầm AI trong MAIN và không gạch chân từ bị tắt tiếng');

  // Kiểm thử lọc nhiễu EJS/XML và thay thế macro
  const cleaned = prepareEntryContent(stNative.content, {
    userName: '旅行者',
    charName: '愚者',
    cleanPromptNoise: true,
  });
  assert.ok(!cleaned.text.includes('<%'), 'Chế độ Đọc sạch phải loại bỏ khối script EJS');
  assert.ok(cleaned.text.includes('[Ngoại hình]') || cleaned.text.includes('**Ngoại hình**: 黑发褐瞳'), 'Thẻ XML cần chuyển thành nhãn tiếng Việt dễ đọc');
  assert.ok(cleaned.text.includes('你好，旅行者。'), 'Macro {{user}} phải được thay thế chính xác');
  assert.equal(cleaned.hasCleanedDiff, true, 'Khi có script/thẻ bị lọc phải đánh dấu hasCleanedDiff = true');
  const rawOnly = '<% const marker = 1; %><!-- 只含脚本和注释 -->';
  const hidden = prepareEntryContent(rawOnly);
  assert.equal(hidden.text, '', 'Chế độ Đọc sạch không được tự hiện lại script gốc sau khi lọc');
  assert.equal(hidden.hasCleanedDiff, true, 'Entry thuần script phải giữ tùy chọn xem bản gốc thủ công');
  assert.equal(hidden.rawText, rawOnly);
  assert.equal(prepareEntryContent(rawOnly, { cleanPromptNoise: false }).text, rawOnly);

  console.log('PASS: Chuẩn hóa Entry, tự tắt Entry hệ thống, khớp AliasTrie và lọc sạch nội dung đều đạt.');
}

console.log('\n=== 3. Kiểm thử hiệu năng 1.000 Entry + 100 tin nhắn (~50.000 ký tự) ===');
{
  const rawList = [];
  for (let i = 1; i <= 1000; i++) {
    rawList.push(normalizeRawEntry({
      uid: i,
      comment: `【第${i}卷·超长世界书条目标题压力测试用于检验当存在五十个字以上的标题时匹配算法是否退化】星港档案角色${i}号`,
      key: [`角色别名${i}号`, `专属据点${i}区`],
      constant: i % 2 === 0,
      disable: false,
      content: `这是第 ${i} 号角色的详细世界书档案设定内容。`,
    }, '千条压测世界书', i));
  }

  const tBuild0 = performance.now();
  const db = buildLoreDatabase(rawList, {}, 'char::bench');
  const buildMs = performance.now() - tBuild0;

  // Tạo 100 tin nhắn (~50.000 ký tự) xen kẽ từ khóa
  const floors = [];
  for (let f = 0; f < 100; f++) {
    floors.push(
      `第${f + 1}层叙事：夜色渐深，远处传来了汽笛与海浪拍击石岸的回响。` +
      `星港档案角色${(f * 7) % 1000 + 1}号穿过了长长的走廊，在专属据点${(f * 13) % 1000 + 1}区门口停下脚步，` +
      `与早已等候在此的角色别名${(f * 19) % 1000 + 1}号交换了刚刚截获的密信。` +
      '周围的灯火在夜风中微微摇曳，石板路上映出修长的影子，一切都显得平静而暗流涌动。'.repeat(11)
    );
  }
  const totalChars = floors.reduce((sum, s) => sum + s.length, 0);

  // Thời gian quét bằng AliasTrie mới
  const tTrie0 = performance.now();
  let trieHitCount = 0;
  for (const text of floors) {
    trieHitCount += db.trie.scan(text).length;
  }
  const trieScanMs = performance.now() - tTrie0;

  // So sánh với thuật toán quét slice O(N * maxAliasLen) cũ trên cùng tập dữ liệu
  const legacyMap = db.aliasIndex;
  let maxLen = 0;
  for (const k of legacyMap.keys()) {
    if (k.length > maxLen) maxLen = k.length;
  }
  const tLegacy0 = performance.now();
  let legacyHitCount = 0;
  for (const text of floors) {
    let i = 0;
    while (i < text.length) {
      const max = Math.min(maxLen, text.length - i);
      let hitEnd = -1;
      for (let len = max; len >= 2; len--) {
        if (legacyMap.has(text.slice(i, i + len))) {
          hitEnd = i + len;
          break;
        }
      }
      if (hitEnd !== -1) {
        legacyHitCount++;
        i = hitEnd;
      } else {
        i++;
      }
    }
  }
  const legacyScanMs = performance.now() - tLegacy0;

  assert.equal(db.stats.totalEntries, 1000);
  assert.ok(totalChars >= 50_000);
  assert.ok(trieHitCount >= 200);
  assert.equal(trieHitCount, legacyHitCount, 'Số vị trí khớp của AliasTrie phải trùng khớp 100% với thuật toán cũ');
  console.log(`Quy mô từ điển: ${db.stats.totalEntries} Entry / ${db.stats.keywordCount} từ khóa (từ dài nhất ${maxLen} ký tự)`);
  console.log(`Nội dung test: 100 tin nhắn, tổng ${totalChars} ký tự, khớp ${trieHitCount} vị trí từ khóa`);
  console.log(`Thời gian dựng AliasTrie: ${buildMs.toFixed(2)} ms`);
  console.log(`Thời gian quét toàn bộ bằng AliasTrie mới: ${trieScanMs.toFixed(2)} ms`);
  console.log(`Thời gian quét vòng lặp slice cũ: ${legacyScanMs.toFixed(2)} ms (nhanh hơn ~${(legacyScanMs / Math.max(0.1, trieScanMs)).toFixed(1)} lần)`);
  assert.ok(trieScanMs < 80, 'Quét 50.000 ký tự với 3.000+ từ khóa phải hoàn thành dưới 80ms');
}

console.log('\n=== 4. Phân loại Worldview cục bộ (song ngữ) & xuất Markdown ===');
{
  assert.equal(compareSemver('1.1.0', '1.0.1'), 1);
  assert.equal(compareSemver('1.1.0', '1.1.0'), 0);
  assert.equal(compareSemver('1.0.9', '1.1.0'), -1);

  const sampleRaw = [
    normalizeRawEntry({
      uid: 1,
      comment: '低语凋零与世界法则',
      key: ['低语凋零'],
      constant: true,
      content: '千年前神战遗留的异常侵蚀力量体系，魔族无净化手段，一旦狂化破坏力极强。',
    }, '主书', 0),
    normalizeRawEntry({
      uid: 2,
      comment: '魔界地理',
      key: ['人魔边境', '极夜城'],
      constant: false,
      content: '人魔边境:\n- 位置: 大陆中南部，人类疆域与魔界之间\n- 地形: 荒原/枯林/旧战场废墟\n- 缓冲区: 近年因低语凋零威胁设立',
    }, '主书', 1),
    normalizeRawEntry({
      uid: 3,
      comment: '圣火教会',
      key: ['教会外务部'],
      constant: false,
      content: '- 首领：当代教皇\n- 总部：圣光大圣堂\n- 下辖：裁判所与教会外务部，统辖北方诸国教区。',
    }, '主书', 2),
    normalizeRawEntry({
      uid: 4,
      comment: '【彼方】NPC明细·洛迦',
      key: ['洛迦'],
      constant: false,
      content: '- 身份：魔界边防将军\n- 外貌：银发金瞳，常穿深黑军礼服\n- 性格：冷峻果决，行事干脆利落。\n禁止代替{{user}}说话或替玩家做决定。',
    }, '聊天书', 3),
    normalizeRawEntry({
      uid: 5,
      comment: '[InitVar] 变量初始化',
      key: ['时间'],
      constant: true,
      content: '{"时间":"黄昏"}',
    }, '主书', 4),
    normalizeRawEntry({
      uid: 6,
      comment: '系统规则',
      key: ['规则'],
      constant: true,
      content: '每次回复必须保持第三人称叙事，禁止扮演玩家。',
    }, '主书', 5),
  ];

  const db = buildLoreDatabase(sampleRaw, {}, 'char::wv');
  const summary = buildWorldviewSummary(db.entries, { userName: '旅人', charName: '圣者卡' });

  assert.equal(summary.includedCount, 4, 'Phải giữ lại 4 Entry thế giới quan thực tế');
  assert.equal(summary.excludedSystemCount, 2, 'Phải tự loại 2 Entry hệ thống [InitVar] và quy tắc');

  const byCat = Object.fromEntries(summary.categories.map(c => [c.key, c.items]));
  assert.ok(byCat.world?.some(i => i.title.includes('低语凋零')), 'Hệ thống sức mạnh/bối cảnh phải vào nhóm world');
  assert.ok(byCat.geography?.some(i => i.title === '魔界地理'), 'Entry địa lý dạng danh sách phải vào nhóm geography');
  assert.ok(byCat.faction?.some(i => i.title === '圣火教会'), 'Entry giáo hội phải vào nhóm faction');
  assert.ok(byCat.character?.some(i => i.title.includes('洛迦')), 'Entry hồ sơ NPC phải vào nhóm character');

  const geoItem = byCat.geography.find(i => i.title === '魔界地理');
  assert.ok(geoItem.brief.includes('位置') && geoItem.brief.includes('地形'), 'Danh sách gạch đầu dòng phải tự ghép ý chính thành tóm tắt ngắn');

  const charItem = byCat.character.find(i => i.title.includes('洛迦'));
  assert.ok(!charItem.detailText.includes('禁止代替'), 'Bản Chi tiết phải tự lọc bỏ dòng chỉ thị nhập vai lẫn ở cuối');

  const mdBrief = formatWorldviewMarkdown(summary, 'brief');
  const mdDetail = formatWorldviewMarkdown(summary, 'detailed');
  assert.ok(mdBrief.includes('Bản rút gọn') && mdBrief.includes('## Địa lý & Địa điểm'), 'Cấu trúc Markdown bản rút gọn phải đầy đủ');
  assert.ok(mdDetail.includes('Bản chi tiết') && mdDetail.includes('### 魔界地理'), 'Cấu trúc Markdown bản chi tiết phải đầy đủ');

  console.log('PASS: Phân loại Worldview, trích tóm tắt, lọc dòng meta và xuất Markdown đều đạt.');
}

console.log('\n=== 5. Kiểm thử hồi quy JSON hồ sơ nhân vật vs Bảng trạng thái / Quyền kể chuyện ===');
{
  const gravityCardEntries = [
    normalizeRawEntry({
      uid: 10,
      comment: '沈知夏',
      key: ['沈知夏'],
      constant: true,
      content: JSON.stringify({
        姓名: '沈知夏',
        年龄: 26,
        身份: '室内建筑设计师',
        性格: ['温柔细腻', '占有欲强'],
        外貌: { 发型: '微卷黑长发', 穿搭: '米色针织开衫' },
        背景: '从小在邻院长大，一直把照顾陆予安当作生活重心。',
      }),
    }, '重力系姐姐', 0),
    normalizeRawEntry({
      uid: 11,
      comment: '何小满',
      key: ['何小满', '小满'],
      constant: false,
      content: JSON.stringify({
        姓名: '何小满',
        性格: '活泼直率的工作室实习生，说话快言快语。',
      }),
    }, '重力系姐姐', 1),
    normalizeRawEntry({
      uid: 12,
      comment: '世界观',
      key: ['世界观'],
      constant: true,
      content: JSON.stringify({
        时代背景: '现代南方滨海都市日常，围绕老城区街巷与设计工作室展开的人际故事。',
        主要舞台: ['老城梧桐巷', '知夏建筑事务所'],
      }),
    }, '重力系姐姐', 2),
    normalizeRawEntry({
      uid: 13,
      comment: '玩家设定与叙事权限',
      key: [],
      constant: true,
      content: '陆予安的言行与心理活动属于玩家叙事权限，AI严禁代写玩家的台词与决定。',
    }, '重力系姐姐', 3),
    normalizeRawEntry({
      uid: 14,
      comment: '沈知夏状态栏',
      key: [],
      constant: true,
      content: '每次回复末尾按指定格式输出当前时间、地点与沈知夏情绪值状态栏。',
    }, '重力系姐姐', 4),
    normalizeRawEntry({
      uid: 15,
      comment: '初始状态数据',
      key: [],
      constant: true,
      content: '{"好感度": 50, "心情": "平静", "回合": 1}',
    }, '重力系姐姐', 5),
  ];

  const db = buildLoreDatabase(gravityCardEntries, {}, 'char::gravity');
  const mapByTitle = Object.fromEntries(db.entries.map(e => [e.display, e]));

  assert.equal(mapByTitle['沈知夏'].linkActive, true, 'Entry JSON nữ chính phải bật gạch chân mặc định');
  assert.equal(mapByTitle['何小满'].linkActive, true, 'Entry JSON nhân vật phụ phải bật gạch chân mặc định');
  assert.equal(mapByTitle['世界观'].linkActive, true, 'Entry JSON thế giới quan phải bật gạch chân mặc định');

  assert.equal(mapByTitle['玩家设定与叙事权限'].linkActive, false, 'Entry quy tắc quyền kể chuyện phải tự tắt tiếng');
  assert.equal(mapByTitle['沈知夏状态栏'].linkActive, false, 'Entry bảng trạng thái kèm tên nhân vật phải tự tắt tiếng');
  assert.equal(mapByTitle['初始状态数据'].linkActive, false, 'Bảng JSON thuần số trạng thái phải tự tắt tiếng');

  // Kiểm tra định dạng đọc sạch cho Entry JSON
  const readable = prepareEntryContent(mapByTitle['沈知夏'].content, { cleanPromptNoise: true });
  assert.ok(!readable.text.startsWith('{'), 'Chế độ Đọc sạch phải chuyển JSON sang văn bản dễ đọc thay vì dấu ngoặc nhọn thô');
  assert.ok(readable.text.includes('**姓名**: 沈知夏') && readable.text.includes('[外貌]'), 'Cần chứa trường định dạng chuẩn quốc tế và tiêu đề mục con [...]');
  assert.equal(readable.hasCleanedDiff, true, 'Phải giữ khả năng chuyển sang xem JSON gốc');

  // Kiểm tra thu thập & phân loại Worldview cho thẻ nhân vật JSON
  const wv = buildWorldviewSummary(db.entries, { charName: '重力系姐姐' });
  assert.equal(wv.includedCount, 3, 'Cả 3 Entry JSON nội dung phải được đưa vào Tổng quan thế giới');
  assert.equal(wv.excludedSystemCount, 3, 'Cả 3 Entry quy tắc/trạng thái/biến số phải tự bị loại');
  const byCat = Object.fromEntries(wv.categories.map(c => [c.key, c.items]));
  assert.ok(byCat.character?.some(i => i.title === '沈知夏'), 'Nhân vật dạng JSON phải vào đúng nhóm character');
  assert.ok(byCat.world?.some(i => i.title === '世界观'), 'Thế giới quan dạng JSON phải vào đúng nhóm world');

  console.log('PASS: Đọc sạch JSON và tự tắt Entry trạng thái/quyền kể chuyện đều đạt.');
}

console.log('\n=== 6. Kiểm thử tách lát mục con trong Entry gộp & cơ chế an toàn ===');
{
  // 1) Entry gộp danh sách nhân vật nhiều đoạn
  const demonLordsText = [
    '【魔王与七魔将】',
    '',
    '性别: 魔王与七魔将中,除贝尔为女性外,其余均为男性.',
    '',
    '- 凯洛斯: 魔族之王,统治魔王城与魔王军',
    '',
    '「宁在地狱为王,不在天堂为奴.」',
    '',
    '外貌: 黑色及腰长发,血红瞳,苍白皮肤;身材高大精悍',
    '',
    '武器: 失乐园.六枚悬浮于身后的菱形黑晶,可随意志分解重组为任何形态',
    '',
    '七魔将:',
    '',
    '- 维德「嫉妒」：情报统领',
    '',
    '「以黑暗而隐秘的爱,毁了你的生命.」',
    '',
    '外貌: 银紫渐变短发,深紫色眼睛.右臂缠绕符文绷带,肩上常栖一只诅咒乌鸦',
    '',
    '装束: 深灰色无袖高领劲装,灰黑渐变披风下摆呈撕裂状;无声长靴',
    '',
    '性格: 阴鸷寡言,知道的永远比说出来的多,开口时往往有目的',
    '',
    '武器: 剜心双匕.一对扭曲的暗紫色骨刃,取自魔龙椎骨',
    '',
    '- 玛门「贪婪」：外交总管兼财务总管',
    '',
    '「我什么都抵挡得住,除了诱惑.」',
    '',
    '外貌: 如熔金落日般的耀眼柔顺短发,笑面迎人',
  ].join('\n');

  const wadeSlice = extractSubEntrySlice(demonLordsText, '维德', '魔王&七魔将');
  assert.equal(wadeSlice.matched, true, 'Bấm vào nhân vật đơn trong Entry gộp phải tách riêng thành công');
  assert.equal(wadeSlice.subTitle, '维德「嫉妒」');
  assert.equal(wadeSlice.shortTitle, '维德');
  assert.ok(wadeSlice.sliceText.includes('情报统领') && wadeSlice.sliceText.includes('剜心双匕'), 'Lát cắt phải giữ đầy đủ mọi đoạn mô tả của nhân vật mục tiêu');
  assert.ok(!wadeSlice.sliceText.includes('凯洛斯') && !wadeSlice.sliceText.includes('玛门'), 'Lát cắt không được lẫn nội dung của nhân vật khác');

  const epithetSlice = extractSubEntrySlice(demonLordsText, '嫉妒', '魔王&七魔将');
  assert.equal(epithetSlice.matched, true, 'Bấm vào mật danh nhân vật cũng phải định vị đúng lát cắt');
  assert.equal(epithetSlice.sliceText, wadeSlice.sliceText);

  const honorificSlice = extractSubEntrySlice(demonLordsText, '维德大人', '魔王&七魔将', {
    honorificSuffixes: ['大人', '先生'],
  });
  assert.equal(honorificSlice.matched, true, 'Từ khóa kèm hậu tố xưng hô phải tách hậu tố và khớp đúng lát cắt');
  assert.equal(honorificSlice.shortTitle, '维德');

  const kairosSlice = extractSubEntrySlice(demonLordsText, '凯洛斯', '魔王&七魔将');
  assert.equal(kairosSlice.matched, true, 'Bấm vào nhân vật đầu tiên phải tách đúng đoạn tương ứng');
  assert.ok(kairosSlice.sliceText.includes('失乐园') && !kairosSlice.sliceText.includes('七魔将:'), 'Lát cắt phải dừng gọn trước tiêu đề phân nhóm tiếp theo');

  assert.equal(extractSubEntrySlice(demonLordsText, '魔王&七魔将', '魔王&七魔将').matched, false, 'Bấm vào tiêu đề tổng của Entry gộp phải hiển thị toàn bộ');
  assert.equal(extractSubEntrySlice(demonLordsText, '魔王与七魔将', '魔王&七魔将').matched, false, 'Bấm vào tiêu đề đồng nghĩa phải hiển thị toàn bộ');
  assert.equal(extractSubEntrySlice(demonLordsText, '失乐园', '魔王&七魔将').matched, false, 'Bấm vào từ khóa không phải tiêu đề con (như vũ khí) phải fallback sang hiển thị toàn bộ');

  // 2) Entry địa lý kết hợp mục con dấu hai chấm và danh sách một dòng
  const demonGeoText = [
    '- 渡鸦谷(维德): 多雾峡谷,情报网络中枢',
    '- 金沙城(玛门): 商路交汇,魔界最大的贸易枢纽',
    '- 烬原(洛迦): 靠近人魔边境的平原,军事前线',
    '- 领地之间有商路连通,偶有摩擦与争端',
    '',
    '迷途林:',
    '- 环绕极夜城外围的大片密林,树冠高大遮天',
    '- 栖息各类野兽;低语凋零侵蚀时,野兽可能异变为魔物',
    '',
    '人魔边境:',
    '- 位置: 大陆中南部,人类疆域与魔界之间',
    '- 地形: 荒原/枯林/旧战场废墟',
    '- 无人区: 缓冲区外围,低语凋零频繁爆发,驻军损耗极大',
    '',
    '与低语凋零:',
    '- 魔族无净化手段,且狂化后破坏力远超人类',
  ].join('\n');

  const borderSlice = extractSubEntrySlice(demonGeoText, '人魔边境', '魔界地理');
  assert.equal(borderSlice.matched, true, 'Bấm vào mục con dấu hai chấm phải trích đủ các ý con bên dưới');
  assert.ok(borderSlice.sliceText.includes('大陆中南部') && borderSlice.sliceText.includes('无人区:'), 'Ý con có dấu hai chấm bên trong không được làm ngắt nhầm mục hiện tại');
  assert.ok(!borderSlice.sliceText.includes('迷途林') && !borderSlice.sliceText.includes('与低语凋零:'), 'Không được lẫn mục liền kề trước hoặc sau');

  const citySlice = extractSubEntrySlice(demonGeoText, '金沙城', '魔界地理');
  assert.equal(citySlice.matched, true, 'Bấm vào địa danh dạng một dòng phải tách riêng đúng dòng đó');
  assert.equal(citySlice.sliceText, '- 金沙城(玛门): 商路交汇,魔界最大的贸易枢纽');
  assert.equal(extractSubEntrySlice(demonGeoText, '玛门', '魔界地理').matched, false, 'Tên trong ngoặc của mục địa điểm một dòng không được nhận nhầm thành mục nhân vật');

  // 3) Tách lát Entry gộp JSON và các khối 'Họ tên: ...' liên tiếp
  const multiNpcJson = prepareEntryContent(JSON.stringify({
    何小满: { 身份: '工作室实习生', 性格: '活泼直率，说话快言快语' },
    周桂芬: { 身份: '老城区社区阿姨', 性格: '热心肠，熟悉街坊邻里' },
  }), { cleanPromptNoise: true });
  const jsonSlice = extractSubEntrySlice(multiNpcJson.text, '周桂芬', '街坊配角合集');
  assert.equal(jsonSlice.matched, true, 'Entry gộp JSON sau khi định dạng phải tách đúng từng nhân vật');
  assert.ok(jsonSlice.sliceText.includes('老城区社区阿姨') && !jsonSlice.sliceText.includes('何小满'));

  const nameBlocks = '姓名：老杰克\n身份：东门铁匠\n性格：沉默寡言\n\n姓名：小汤姆\n身份：钟楼学徒\n性格：机灵胆小';
  const tomSlice = extractSubEntrySlice(nameBlocks, '小汤姆', '东门NPC');
  assert.equal(tomSlice.matched, true, 'Các khối hồ sơ liên tiếp bắt đầu bằng nhãn tên phải tách đúng nhân vật mục tiêu');
  assert.ok(tomSlice.sliceText.includes('钟楼学徒') && !tomSlice.sliceText.includes('老杰克'));

  // 4) Fallback an toàn cho Entry đơn và văn xuôi liền mạch
  const singleChar = '### 茶棘（棘茶龙娘）\n栖息在苍翠林苑深处的龙娘，喜欢午后晒太阳与甜茶点心。';
  assert.equal(extractSubEntrySlice(singleChar, '茶棘', '茶棘').matched, false);
  assert.equal(extractSubEntrySlice(singleChar, '棘茶龙娘', '茶棘').matched, false, 'Entry đơn mở qua biệt danh không được gắn thanh tách lát thừa');

  const unsegmentedProse = '老杰克与小汤姆常年一起守在雾港东门岗亭，老杰克嗜酒却眼力极准，小汤姆则负责在雾潮升起时敲响铜钟示警。';
  assert.equal(extractSubEntrySlice(unsegmentedProse, '小汤姆', '东门岗亭守卫').matched, false, 'Văn xuôi liền mạch không phân mục phải fallback sang tô sáng toàn văn');

  console.log('PASS: Tách lát mục con, nhận diện biệt danh và fallback văn xuôi đều đạt.');
}

console.log('\n=== 7. Kiểm thử khóa streaming chống treo (dryRun / quiet / quét bổ sung) ===');
{
  const indexSrc = source('index.js');
  assert.ok(!/state\.streaming\s*=\s*true/.test(indexSrc), 'Cấm dùng khóa boolean streaming không có thời hạn dễ bị kẹt bởi dryRun');
  assert.ok(!/getElementById\(['"]mes_stop['"]\)/.test(indexSrc), 'isHostStreaming không được phụ thuộc nút #mes_stop vốn chưa ẩn ngay lúc generation_ended');
  assert.match(indexSrc, /dryRun\s*===\s*true\s*\|\|\s*type\s*===\s*['"]quiet['"]/, 'generation_started phải bỏ qua dryRun và quiet');
  assert.match(indexSrc, /STREAM_TOKEN_RECEIVED\s*\|\|\s*['"]stream_token_received['"]/, 'Phải lắng nghe sự kiện stream_token_received để gia hạn khóa ngắn hạn');
  assert.match(indexSrc, /MESSAGE_RECEIVED\s*\|\|\s*['"]message_received['"]/, 'Phải lắng nghe message_received để quét ngay và quét bổ sung');
  assert.match(indexSrc, /schedulePostRenderScan\(/, 'Kết thúc tạo chữ và render tin nhắn phải đi qua cùng luồng schedulePostRenderScan');
  console.log('PASS: Cơ chế thuê ngắn hạn streaming và quét bổ sung sau render đều đạt.');
}

console.log('\n=== 8. Kiểm thử tương thích Tiếng Việt (ranh giới dấu, JSON, phân loại Worldview, tách lát, cắt tóm tắt) ===');
{
  const viEntries = [
    normalizeRawEntry({
      uid: 1,
      comment: '[Nhân vật] An',
      key: ['An', 'ng'],
      constant: true,
      content: JSON.stringify({
        'Họ tên': 'Nguyễn Minh An',
        'Giới tính': 'Nữ',
        'Ngoại hình': 'Tóc đen dài, mắt nâu ấm áp, thường mặc áo khoác màu be.',
        'Tính cách': 'Điềm tĩnh và sâu sắc.',
      }),
    }, 'Worldbook Việt', 0),
    normalizeRawEntry({
      uid: 2,
      comment: '[Địa điểm] Thành phố Cảng Sương',
      key: ['Cảng Sương'],
      constant: false,
      content: 'Thành phố ven biển nổi tiếng với những ngọn hải đăng cổ kính. Nằm ở phía bắc lục địa, khí hậu quanh năm ẩm ướt và thường xuyên có sương mù dày đặc vào sáng sớm. Đây là trung tâm giao thương sầm uất bậc nhất vùng biển Bắc.',
    }, 'Worldbook Việt', 1),
    normalizeRawEntry({
      uid: 3,
      comment: '[Thế lực] Hội Hải Đăng',
      key: ['Hội Hải Đăng'],
      constant: true,
      content: '- Thủ lĩnh: Trưởng lão Hải Đăng\n- Trụ sở: Bờ Đông Cảng Sương\n- Tôn chỉ: Thắp sáng hải lộ trong đêm tối.',
    }, 'Worldbook Việt', 2),
    normalizeRawEntry({
      uid: 4,
      comment: 'Bảng trạng thái nhân vật',
      key: ['Trạng thái'],
      constant: true,
      content: 'Mỗi phản hồi phải xuất bảng trạng thái hiện tại ở cuối tin nhắn.',
    }, 'Worldbook Việt', 3),
  ];

  const dbVi = buildLoreDatabase(viEntries, DEFAULT_SETTINGS, 'vi_card');
  assert.equal(dbVi.stats.activeEntries, 3, '3 Entry tiếng Việt (kể cả JSON có dấu) phải được bật gạch chân');
  assert.equal(dbVi.stats.mutedEntries, 1, 'Entry Bảng trạng thái tiếng Việt phải tự động tắt tiếng');

  const viText = 'Trên bàn gỗ từng đặt một chiếc la bàn, nhưng An vừa mang nó tới Cảng Sương.';
  const viHits = dbVi.trie.scan(viText).map(m => m.alias);
  assert.deepEqual(viHits, ['An', 'Cảng Sương'], 'Không được cắt nhầm từ khóa bên trong từ tiếng Việt có dấu (bàn/từng)');

  const wvVi = buildWorldviewSummary(dbVi.entries, { userName: 'Lữ khách', charName: 'Cảng Sương' });
  const viByCat = Object.fromEntries(wvVi.categories.map(c => [c.key, c.items]));
  assert.ok(viByCat.character?.some(i => i.title === 'An'), 'Entry JSON nhân vật tiếng Việt phải vào nhóm character');
  assert.ok(viByCat.geography?.some(i => i.title.includes('Cảng Sương')), 'Entry địa điểm tiếng Việt phải vào nhóm geography');
  assert.ok(viByCat.faction?.some(i => i.title.includes('Hội Hải Đăng')), 'Entry thế lực tiếng Việt phải vào nhóm faction');
  const portItem = viByCat.geography.find(i => i.title.includes('Cảng Sương'));
  assert.ok(portItem.brief.length > 98, 'Tóm tắt tiếng Việt không bị cắt cụt ở ngưỡng 98 ký tự của chữ Hán');
  assert.ok(portItem.brief.endsWith('.'), 'Tóm tắt tiếng Việt phải ngắt gọn tại dấu chấm câu quốc tế');

  const viGroup = [
    '- Wade "Cú Đêm": Chấp sự tình báo',
    'Ngoại hình: Tóc ngắn màu xám bạc, trên vai có một con quạ đưa tin.',
    'Tính cách: Trầm ổn, ít nói.',
    '',
    '- Mammon "Cân Vàng": Tổng quản sổ sách',
    'Ngoại hình: Tóc vàng ngắn, mang theo bàn tính cũ.',
    'Tính cách: Niềm nở, tinh thông thương mại.',
  ].join('\n');
  const sliceVi = extractSubEntrySlice(viGroup, 'Wade', 'Chấp sự');
  assert.equal(sliceVi.matched, true, 'Tách lát mục con tiếng Việt phải nhận diện đúng Wade');
  assert.ok(sliceVi.sliceText.includes('quạ đưa tin') && !sliceVi.sliceText.includes('Mammon'), 'Lát cắt tiếng Việt không được lẫn sang nhân vật khác');

  const viNameBlocks = 'Họ tên: Lão Jack\nThân phận: Thợ rèn cổng Đông\nTính cách: Ít nói\n\nHọ tên: Tiểu Tom\nThân phận: Học việc tháp chuông\nTính cách: Nhanh nhẹn';
  const viTomSlice = extractSubEntrySlice(viNameBlocks, 'Tiểu Tom', 'NPC Cổng Đông');
  assert.equal(viTomSlice.matched, true, 'Khối hồ sơ liên tiếp dùng nhãn Họ tên tiếng Việt phải tách đúng nhân vật');
  assert.ok(viTomSlice.sliceText.includes('tháp chuông') && !viTomSlice.sliceText.includes('Lão Jack'), 'Lát cắt Họ tên tiếng Việt không được lẫn nhân vật trước');

  // 6) Khớp không phân biệt hoa/thường + chuẩn hóa Unicode NFC/NFD
  const viCaseDb = buildLoreDatabase([
    normalizeRawEntry({ uid: 601, comment: 'Bạch Ngân Thành', key: ['ma pháp', 'Hiệp Sĩ', 'ba'], content: 'Thành phố cổ.' }, 'BookVi', 0),
    normalizeRawEntry({ uid: 602, comment: 'Thế giới', key: ['Thế giới'], content: 'Mô tả thế giới.' }, 'BookVi', 1),
  ], { honorificSuffixes: 'đại nhân, tiên sinh' }, 'char::vi-case');
  assert.equal(viCaseDb.trie.scan('bạch ngân thành').length, 1, 'Phải khớp từ khóa tiếng Việt không phân biệt chữ thường');
  assert.equal(viCaseDb.trie.scan('Ma pháp cổ đại').length, 1, 'Phải khớp từ khóa viết hoa đầu câu');
  assert.equal(viCaseDb.trie.scan('hiệp sĩ và HIỆP SĨ').length, 2, 'Phải khớp cả chữ thường và IN HOA');
  assert.equal(viCaseDb.trie.scan('Thế giới'.normalize('NFD')).length, 1, 'Từ khóa NFC phải khớp văn bản NFD');
  assert.equal(viCaseDb.trie.scan('bạn'.normalize('NFD')).length, 0, 'Từ khóa ngắn không được cắt đôi chữ có dấu dạng NFD');
  assert.ok(viCaseDb.aliasIndex.has('Hiệp Sĩ đại nhân'), 'Phải mở rộng hậu tố xưng hô tiếng Việt có dấu cách');

  // 7) Tách tiền tố phân loại tiếng Việt nhiều từ & phân loại Worldview
  assert.deepEqual(parseEntryTitle('Nhân vật: Alice'), { fullName: 'Nhân vật: Alice', category: 'Nhân vật', display: 'Alice' });
  assert.deepEqual(parseEntryTitle('Địa điểm: Xưởng Đá Ngầm'), { fullName: 'Địa điểm: Xưởng Đá Ngầm', category: 'Địa điểm', display: 'Xưởng Đá Ngầm' });
  assert.deepEqual(parseEntryTitle('Thế lực - Bình Minh'), { fullName: 'Thế lực - Bình Minh', category: 'Thế lực', display: 'Bình Minh' });
  assert.deepEqual(parseEntryTitle('NHÂN VẬT: Carol'), { fullName: 'NHÂN VẬT: Carol', category: 'NHÂN VẬT', display: 'Carol' });
  assert.deepEqual(parseEntryTitle('[Bối cảnh thế giới] Đại Lục'), { fullName: '[Bối cảnh thế giới] Đại Lục', category: 'Bối cảnh thế giới', display: 'Đại Lục' });
  const geoParsed = normalizeRawEntry({ uid: 603, comment: 'Địa điểm: Xưởng Đá Ngầm', key: ['Xưởng Đá Ngầm'], content: 'Khu hầm bí mật dưới lòng đất.' }, 'BookVi', 2);
  assert.equal(classifyLoreEntry(geoParsed, geoParsed.content), 'geography', 'Tiền tố Địa điểm: phải phân loại vào geography');

  // 8) Tách mục con không bị cắt cụt bởi nhãn thuộc tính tiếng Việt nhiều từ & hỗ trợ tiêu đề/ngoặc dài
  const flatVi = [
    '- **Alice**: Nữ pháp sư tháp ngà.',
    '- Giới tính: Nữ',
    '- Ngoại hình: Tóc bạc dài, mắt xanh lục.',
    '- Năng lực & Sở trường: Ma pháp băng.',
    '- **Bob**: Hiệp sĩ canh cổng.',
    '- Giới tính: Nam',
  ].join('\n');
  const flatSlice = extractSubEntrySlice(flatVi, 'Alice', 'Danh sách nhân vật');
  assert.equal(flatSlice.matched, true);
  assert.ok(flatSlice.sliceText.includes('Ngoại hình') && flatSlice.sliceText.includes('Năng lực & Sở trường'), 'Không được cắt mất thuộc tính nhiều từ của Alice');

  const bracketVi = '[Alice]\nNữ pháp sư.\n[Ngoại hình]\nTóc bạc.\n[Tính cách]\nLạnh lùng.\n\n[Bob]\nHiệp sĩ.\n[Ngoại hình]\nCao lớn.';
  const bracketSlice = extractSubEntrySlice(bracketVi, 'Alice', 'Danh sách');
  assert.equal(bracketSlice.matched, true);
  assert.ok(bracketSlice.sliceText.includes('[Ngoại hình]') && bracketSlice.sliceText.includes('[Tính cách]'), 'Không được cắt mất mục thuộc tính ngoặc vuông tiếng Việt');

  const longSubVi = '### Wade (Đội Trưởng Vệ Binh Hoàng Gia Phương Bắc)\nChiến binh kỳ cựu.\n### Alice (Pháp Sư Tinh Quyển Cấp Cao)\nPháp sư bảo vệ tháp.';
  assert.equal(extractSubEntrySlice(longSubVi, 'Đội Trưởng Vệ Binh Hoàng Gia Phương Bắc', 'Nhân vật').matched, true, 'Phải hỗ trợ biệt danh ngoặc đơn tiếng Việt dài hơn 28 ký tự');

  // 9) Thẻ XML tiếng Việt có dấu cách & ngưỡng độ dài lọc meta tiếng Việt
  const xmlVi = prepareEntryContent('<Ngoại hình>\nTóc đen\n</Ngoại hình>', { cleanPromptNoise: true });
  assert.equal(xmlVi.text, '[Ngoại hình]\nTóc đen', 'Thẻ XML tiếng Việt có dấu cách phải được chuyển thành [Ngoại hình]');
  const longMetaVi = 'Quy tắc hệ thống: ' + 'Cấm viết thay cho người chơi trong mọi hoàn cảnh. '.repeat(25) + 'Mỗi phản hồi phải giữ góc nhìn kể chuyện ngôi thứ ba và bọc trong khối mã.';
  assert.equal(detectCodeOrSystemEntry('Ghi chú chung', 'Ghi chú chung', longMetaVi).autoMuted, true, 'Entry chỉ thị tiếng Việt >1200 ký tự vẫn phải tự tắt');

  // 10) Kiểm thử hồi quy đối chiếu đặc thù Trung vs Việt (7 lỗi)
  const viStatusJson = JSON.stringify({ 'Độ thiện cảm': 50, 'Tâm trạng': 'Bình tĩnh', 'Vị trí': 'Phòng khách', 'Trạng thái': 'Bình thường', 'Lượt': 1 });
  assert.equal(detectCodeOrSystemEntry('Dữ liệu ban đầu', 'Dữ liệu ban đầu', viStatusJson).autoMuted, true, 'JSON biến trạng thái tiếng Việt ngắn phải tự tắt tiếng như bản Trung');

  const viLoreAi = normalizeRawEntry({ uid: 604, comment: 'Alice', key: ['Alice'], content: 'Alice là một pháp sư.\nDù bước vào thánh điện với tư cách ai đi nữa, cũng đều phải hạ vũ khí.' }, 'BookVi', 3);
  const wvAi = buildWorldviewSummary([viLoreAi]);
  assert.ok(wvAi.categories[0]?.items[0]?.detailText.includes('với tư cách ai đi nữa'), 'Không được xóa nhầm câu văn lore chứa đại từ "ai"');

  assert.notEqual(classifyLoreEntry(normalizeRawEntry({ uid: 605, comment: 'Cơ hội cuối cùng', key: [], content: 'Truyền thuyết cổ ngàn năm trước.' }, 'BookVi', 4), 'Truyền thuyết cổ ngàn năm trước.'), 'faction', '"Cơ hội" không được phân loại nhầm vào faction');
  assert.notEqual(classifyLoreEntry(normalizeRawEntry({ uid: 606, comment: 'Phản đảo nguyên tố', key: [], content: 'Kỹ năng ma pháp khi thi triển.' }, 'BookVi', 5), 'Kỹ năng ma pháp khi thi triển.'), 'geography', '"Phản đảo" không được phân loại nhầm vào geography');

  const viWholeMerged = 'Lời mở đầu: Đây là đoạn giới thiệu ngắn về hệ thống ma tộc làm bối cảnh chung.\n\n[Ma Vương và Thất Ma Tướng]\n- Wade: Chỉ huy tình báo.\n- Mammon: Tổng quản ngoại giao.';
  assert.equal(extractSubEntrySlice(viWholeMerged, 'Ma Vương và Thất Ma Tướng', 'Ma Vương & Thất Ma Tướng').matched, false, 'Từ nối "và" ở tiêu đề tổng phải tương đương "&"');

  const viSentColon = 'Cô vào sảnh. Trước mắt là cảnh tượng:\nMột ngọn đèn cổ đang cháy.';
  assert.ok(extractBriefSummary(viSentColon, 'Sảnh').includes('; Một ngọn đèn cổ'), 'Câu tiếng Việt có dấu chấm trước dấu hai chấm không được nhận nhầm thành tiêu đề mục');

  const viJsonInline = prepareEntryContent(JSON.stringify({ name: 'Thẩm Tri Hạ', background: 'Từ nhỏ lớn lên ở khu phố cũ ven biển, luôn âm thầm chăm sóc Lục Dư An như người thân ruột thịt.' }), { cleanPromptNoise: true });
  assert.ok(viJsonInline.text.includes('- **Lai lịch & Quá khứ**: Từ nhỏ lớn lên'), 'Câu mô tả JSON 1 dòng tiếng Việt (<130 ký tự) phải giữ gọn trên 1 dòng');

  // 11) Kiểm thử hồi quy tương đương trải nghiệm UX (3 mục)
  assert.equal(foldVietnamese('Thành Bạch Ngân - Địa điểm'), 'thanh bach ngan - dia diem');
  const mUnaccented = createSearchMatcher('bach ngan');
  assert.equal(mUnaccented('Thành Bạch Ngân'), true, 'Tìm không dấu "bach ngan" phải khớp "Thành Bạch Ngân"');
  assert.equal(createSearchMatcher('tra cuc')('CL-01 | Trà Cức'), true, 'Tìm không dấu "tra cuc" phải khớp "Trà Cức"');
  assert.equal(createSearchMatcher('dia diem')('Địa điểm: Cảng Sương'), true, 'Tìm không dấu "dia diem" phải khớp "Địa điểm"');
  const mAccented = createSearchMatcher('Bạch Ngân');
  assert.equal(mAccented('Thành Bạch Ngân'), true, 'Tìm có dấu phải khớp đúng từ có dấu');
  assert.equal(mAccented('Thành Bách Ngạn'), false, 'Tìm có dấu không được khớp nhầm từ khác dấu');

  const uxWesternDb = buildLoreDatabase([
    normalizeRawEntry({ uid: 701, comment: '[Nhân vật chính] Klein Moretti / Kẻ Khờ', key: ['Ngài Hội Tarot'], constant: true, content: 'Ngoại hình: Tóc đen, mắt nâu.' }, 'BookUX', 0),
    normalizeRawEntry({ uid: 702, comment: '[Nhân vật] Lord Vader', key: [], constant: false, content: 'Ngoại hình: Giáp đen.' }, 'BookUX', 1),
    normalizeRawEntry({ uid: 703, comment: '[Nhân vật] Trà Cức', key: [], constant: false, content: 'Tính cách: Ngái ngủ.' }, 'BookUX', 2),
    normalizeRawEntry({ uid: 704, comment: '[Địa điểm] Silver City', key: [], constant: false, content: 'Thành phố cổ.' }, 'BookUX', 3),
  ], DEFAULT_SETTINGS, 'char::ux-western');
  assert.ok(uxWesternDb.aliasIndex.has('Klein'), 'Tên nhân vật phương Tây "Klein Moretti" phải tự tách tên rút gọn "Klein"');
  assert.equal(uxWesternDb.trie.scan('Cuốn sổ tay của Klein đặt trên bàn.').map(m => m.alias).includes('Klein'), true, 'AliasTrie phải gạch chân được "Klein" tự tách');
  assert.equal(uxWesternDb.aliasIndex.has('Lord'), false, 'Không được tách danh xưng "Lord" thành tên rút gọn');
  assert.equal(uxWesternDb.aliasIndex.has('Trà'), false, 'Không được tách chữ đầu "Trà" từ tên Việt có dấu "Trà Cức"');
  assert.equal(uxWesternDb.aliasIndex.has('Silver'), false, 'Không được tách từ đầu cho Entry địa điểm "Silver City"');

  console.log('PASS: Ranh giới từ có dấu tiếng Việt, JSON tiếng Việt, phân loại Worldview, cắt tóm tắt, tách lát và trải nghiệm UX đều đạt.');
}
