import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MASCOT_COUNT } from '../engine.js';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const read = file => fs.readFileSync(path.join(rootDir, file), 'utf8');
const { version } = JSON.parse(read('manifest.json'));
const mascots = Array.from({ length: MASCOT_COUNT }, (_, index) => {
  const file = path.join(rootDir, 'assets', 'mascots', 'mascot-' + (index + 1) + '.webp');
  return 'data:image/webp;base64,' + fs.readFileSync(file).toString('base64');
});

// Chỉ gộp import/export cục bộ cho trang xem trước offline. SillyTavern vẫn nạp trực tiếp ES module gốc.
function inlineModule(file) {
  return read(file)
    .replace(/^import\s*\{[^}]*\}\s*from\s*['"]\.\/(?:engine|orb)\.js['"];?[ \t]*$/gm, '')
    .replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|class)\b)/gm, '')
    .replace(/\bimport\.meta\.url\b/g, 'document.baseURI')
    .replace(/<\/script/gi, '<\\/script');
}

function installMockHost(localVersion) {
  const listeners = new Map();
  const eventSource = {
    on(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, new Set());
      listeners.get(evt).add(fn);
    },
    once(evt, fn) {
      const wrap = (...args) => { eventSource.removeListener(evt, wrap); fn(...args); };
      eventSource.on(evt, wrap);
    },
    removeListener(evt, fn) {
      listeners.get(evt)?.delete(fn);
    },
    emit(evt, ...args) {
      for (const fn of [...(listeners.get(evt) || [])]) fn(...args);
    },
  };

  const primary = 'Tuyển tập Quỷ Bí & Cảng Sao';
  const secondary = 'Nhật ký Hải trình';
  const chatBook = 'Thư từ Cảng Sương & Đoàn Khảo Sát Quần Đảo Phương Bắc lần thứ 7 - 2026-12-20@10h17m35s601ms';
  const globalBook = 'Thư viện Cảng Sao';
  const mockBooks = {
    [primary]: {
      entries: {
        '101': {
          uid: 101, comment: '[Nhân vật chính] Klein Moretti / Kẻ Khờ',
          key: ['Ngài Hội Tarot', '/^klein$/i'], constant: true,
          content: '<% const seq = 9; %>\n<!-- Ghi chú chỉ hiện ở bản gốc -->\n<character_profile>\n<appearance>Tóc đen, mắt nâu, thường mặc lễ phục đen cùng mũ phớt lụa nửa cao, phong thái ôn hòa và điềm tĩnh.</appearance>\n<background>Xuất thân từ đội Kẻ Gác Đêm tại Thành phố Tingen, triệu tập Hội Tarot trên màn sương xám và giữ liên lạc với Thành Bạch Ngân tận Vùng Đất Thần Bỏ Rơi.</background>\n</character_profile>\n\n[Thói quen & Chi tiết]\n- Coi trọng gia đình và đồng đội, có thói quen chiêm bốc kiểm tra rủi ro trước khi hành động.\n- Yêu thích ẩm thực và nhớ rất rõ từng khoản chi tiêu.',
        },
        '102': {
          uid: 102, comment: '[Địa điểm] Thành phố Tingen', key: ['Tingen', 'Phố Thủy Tiên'], constant: false,
          content: 'Thành phố quan trọng thuộc quận Ahowa, Vương quốc Loen, có hai trường đại học và bến cảng nội địa sầm uất.\n\n- **Khu phố tiêu biểu**: Phố Thủy Tiên, Phố Thập Tự Sắt, Phố Zouteland\n- **Nhân vật liên quan**: Klein từng bắt đầu hành trình Phi Phàm Giả tại đây.',
        },
        '103': {
          uid: 103, comment: 'REGION | Thành Bạch Ngân', key: ['Hội Đồng Sáu Người'], constant: false,
          content: 'Thành bang cô lập nằm giữa Vùng Đất Thần Bỏ Rơi, nơi cư dân kiên cường sinh tồn hàng ngàn năm giữa đêm vĩnh hằng và sấm sét.\n\n> Kẻ giơ cao ngọn đuốc trong bóng tối cuối cùng sẽ thấy lời hồi đáp từ trên màn sương xám.',
        },
        '104': {
          uid: 104, comment: 'CL-01 | Trà Cức', key: ['Rồng Trà Cức', 'Rừng Xanh Phía Nam'], constant: true,
          content: '### Trà Cức (Long Nữ Trà Cức)\nCô gái rồng sống sâu trong Rừng Xanh Phía Nam. Ngày thường lúc nào cũng ngái ngủ, nếu bị đánh thức giữa giấc trưa đôi khi sẽ phì ra tia lửa nhỏ từ chóp mũi.\n\n1. Sở thích: Tắm nắng buổi chiều, trà ngọt và bánh điểm tâm\n2. Lưu ý: Đừng chạm vào sừng rồng lúc cô ấy đang ngủ.',
        },
        '105': {
          uid: 105, comment: '[Nhân vật] Roland (Hoàng tử Thành Xám)', key: ['Roland'], constant: false,
          content: 'Lãnh chúa của một thị trấn biên thùy, say mê dùng máy hơi nước và kiến thức hóa học để cải cách công nghiệp lãnh địa.',
        },
        '901': {
          uid: 901, comment: '[InitVar] Khởi tạo biến', key: ['Thời gian', 'Trạng thái'], constant: true,
          content: '{"Thế giới":{"Thời gian":"Hoàng hôn","Trạng thái":"Yên bình"}}',
        },
        '902': {
          uid: 902, comment: 'Quy tắc hệ thống', key: ['Quy tắc'], constant: true,
          content: 'Cấm nói thay {{user}} hoặc tự ý quyết định thay người chơi.',
        },
        '903': {
          uid: 903, comment: '[Địa điểm] Bến Đò Cũ', key: ['Bến đò'], disable: true,
          content: 'Một bến đò cũ bên ngoài Thành Bạch Ngân, đã ngừng thông thuyền từ lâu.',
        },
      },
    },
    [secondary]: {
      entries: {
        '201': {
          uid: 201, comment: '[Thế giới quan] Kỷ Nguyên Triều Sương', key: ['Triều Sương'], constant: true,
          content: 'Một trăm năm trước, Triều Sương dâng lên từ mặt biển đã cắt đứt tuyến hàng hải phương Bắc. Nay chỉ vào những đêm trăng khuyết, hải lộ giữa các ngọn hải đăng mới tạm thời hiện ra.',
        },
        '202': {
          uid: 202, comment: '[Thế lực] Hội Hải Đăng', key: ['Người Giữ Đèn'], constant: true,
          content: 'Hội Hải Đăng gồm những Người Giữ Đèn từ mười hai hòn đảo, có nhiệm vụ thắp sáng hải lộ trong các chuyến đi biển đêm.\n- Trụ sở: Bờ Đông Cảng Sao\n- Đồng minh: Thành Bạch Ngân',
        },
        '203': {
          uid: 203, comment: '[Vật phẩm] La Bàn Nguyệt Tướng', key: ['La bàn bạc'], constant: false,
          content: JSON.stringify({ name: 'La Bàn Nguyệt Tướng', description: 'Chiếc la bàn bằng bạc chỉ hiện hải lộ an toàn dưới ánh trăng.', equipment: { 'Chất liệu': 'Bạc thiên thạch và đồng thanh', 'Người sở hữu': 'Hội Hải Đăng' } }, null, 2),
        },
        '204': {
          uid: 204, comment: 'Mẩu giấy gấp góc', key: ['Mẩu giấy'], constant: false,
          content: 'Mặt sau tờ giấy chỉ vỏn vẹn hai dòng chữ.\n\n> Trước khi trời sáng, đừng quên ấm trà trên bàn.',
        },
        '205': {
          uid: 205, comment: '[Nhân vật] Tuyển tập Chấp Sự Hải Trình Đêm', key: ['Wade', 'Mammon'], constant: false,
          content: '- Wade "Cú Đêm": Chấp sự tình báo\n\nNgoại hình: Tóc ngắn màu xám bạc, trên vai luôn có một con quạ đưa tin đậu yên.\n\nTính cách: Trầm ổn, ít nói, nắm giữ mạng lưới mật thư ở Cảng Sương.\n\n- Mammon "Cân Vàng": Tổng quản sổ sách\n\nNgoại hình: Tóc vàng ngắn, luôn mang theo một bàn tính cũ và đồng hồ quả quýt.\n\nTính cách: Luôn nở nụ cười niềm nở, tinh thông thương mại viễn dương.',
        },
      },
    },
    [chatBook]: {
      entries: {
        '106': {
          uid: 106, comment: '[Nhân vật] Roland (Fixer Thư Viện)', key: ['Roland', 'Hắc Tĩnh Mặc'], constant: false,
          content: 'Tự nhận là một Fixer bậc 9 bình thường, luôn mặc bộ vest đen chỉnh tề trò chuyện cùng {{user}} về những giai thoại kỳ bí nơi Đô Thị.',
        },
      },
    },
    [globalBook]: {
      entries: {
        '301': {
          uid: 301, comment: '[Địa điểm] Thư viện Cảng Sao', key: ['Thư viện'], constant: true,
          content: 'Một thư viện cổ xây ven biển, tầng cao nhất lưu giữ nhật ký hải trình do các hạm đội viễn dương mang về.',
        },
      },
    },
  };
  const storageKey = 'wblp.preview.settings.v1';
  let settings = {};
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) settings = saved;
  } catch { /* Một số trình duyệt chặn localStorage trên trang file:, vẫn có thể trải nghiệm phiên hiện tại. */ }

  const mockContext = {
    name1: 'Lữ khách',
    name2: 'Thư từ Cảng Sương',
    characterId: 0,
    characters: [{
      name: 'Thư từ Cảng Sương', avatar: 'sandbox_card.png',
      data: { extensions: { world: primary } },
    }],
    chat: [...document.querySelectorAll('#chat .mes')].map(floor => ({
      is_user: floor.getAttribute('is_user') === 'true',
      mes: floor.querySelector('.mes_text').textContent,
    })),
    chatMetadata: { world_info: chatBook },
    worldInfo: { charLore: [{ name: 'sandbox_card.png', extraBooks: [secondary] }], globalSelect: [globalBook] },
    extensionSettings: settings,
    eventSource,
    event_types: {
      APP_READY: 'app_ready', CHAT_CHANGED: 'chat_id_changed',
      GENERATION_STARTED: 'generation_started', GENERATION_ENDED: 'generation_ended',
      GENERATION_STOPPED: 'generation_stopped', STREAM_TOKEN_RECEIVED: 'stream_token_received',
      CHARACTER_MESSAGE_RENDERED: 'character_message_rendered', MESSAGE_RECEIVED: 'message_received',
      WORLDINFO_UPDATED: 'worldinfo_updated',
    },
    saveSettingsDebounced() {
      try { localStorage.setItem(storageKey, JSON.stringify(mockContext.extensionSettings)); } catch {}
    },
    getRequestHeaders() { return {}; },
  };

  window.SillyTavern = { getContext: () => mockContext };
  window.__SANDBOX_BOOKS__ = mockBooks;
  window.__SANDBOX_HAS_UPDATE__ = false;

  // Chỉ mô phỏng phản hồi của SillyTavern trong trang xem trước. Mọi yêu cầu đều chạy cục bộ.
  const pendingVersion = localVersion.replace(/\d+$/, part => String(Number(part) + 1));
  let hash = '225f359a8010e1881db4d4024ae521f0c6282a0a';
  window.fetch = async (url, opts = {}) => {
    const u = String(url);
    const json = (value, status = 200) => ({ ok: status === 200, status, async json() { return value; } });
    if (u.includes('/api/worldinfo/get')) {
      const body = JSON.parse(opts.body || '{}');
      return json(mockBooks[body.name] || { entries: {} });
    }
    if (u.includes('/api/extensions/discover')) {
      return json([{ type: 'local', name: 'third-party/st-worldbook-lore-popup' }]);
    }
    if (u.includes('/api/extensions/version')) {
      return json({
        currentBranchName: 'main', currentCommitHash: hash,
        isUpToDate: !window.__SANDBOX_HAS_UPDATE__,
        remoteUrl: 'https://github.com/qizhanxingyue/st-worldbook-lore-popup.git',
      });
    }
    if (u.includes('manifest.json')) {
      return json({ version: window.__SANDBOX_HAS_UPDATE__ ? pendingVersion : localVersion });
    }
    if (u.includes('/api/extensions/update')) {
      window.__SANDBOX_HAS_UPDATE__ = false;
      hash = '9a8b7c6';
      return json({ shortCommitHash: hash, isUpToDate: true });
    }
    return json({}, 404);
  };
}

function bindPreview() {
  const byId = id => document.getElementById(id);
  const ctx = window.SillyTavern.getContext();
  const api = window.WorldbookLorePopup;
  const status = byId('bench-output');
  byId('btn-sim-dir').addEventListener('click', () => api.openDirectory());
  byId('btn-sim-wv').addEventListener('click', () => api.openWorldview('brief'));
  byId('btn-sim-upd').addEventListener('click', async () => {
    window.__SANDBOX_HAS_UPDATE__ = true;
    await api.checkUpdate();
    status.textContent = 'Đã bật mô phỏng bản mới, hãy vào Cài đặt để trải nghiệm quy trình cập nhật.';
  });
  const stream = byId('btn-sim-stream');
  stream.addEventListener('click', () => {
    if (stream.disabled) return;
    stream.disabled = true;
    const id = ctx.chat.length;
    const floor = { is_user: false, mes: '' };
    ctx.chat.push(floor);
    const message = document.createElement('div');
    message.className = 'mes streaming';
    message.setAttribute('mesid', String(id));
    message.setAttribute('is_user', 'false');
    const author = document.createElement('div');
    author.className = 'mes-author';
    author.textContent = 'Người kể chuyện';
    const content = document.createElement('div');
    content.className = 'mes_text';
    const p = document.createElement('p');
    content.appendChild(p);
    message.append(author, content);
    byId('mes_stop').hidden = false;
    ctx.eventSource.emit('generation_started');
    byId('chat').appendChild(message);
    const chunks = ['Màn sương xám chậm rãi tan đi. ', 'Kẻ Khờ phóng tầm mắt về phía Thành phố Tingen, ', 'rồi lật mở cuốn hồ sơ ghi chép về Thành Bạch Ngân và Trà Cức. ', 'Kẹp giữa trang giấy là một bức thư từ Hội Hải Đăng.'];
    const timer = setInterval(() => {
      if (chunks.length) {
        floor.mes += chunks.shift();
        p.textContent = floor.mes;
        return;
      }
      clearInterval(timer);
      message.classList.remove('streaming');
      byId('mes_stop').hidden = true;
      stream.disabled = false;
      ctx.eventSource.emit('generation_ended');
    }, 380);
  });
  const bench = byId('btn-sim-1000');
  bench.addEventListener('click', async () => {
    bench.disabled = true;
    try {
      const book = window.__SANDBOX_BOOKS__[ctx.characters[0].data.extensions.world];
      for (let i = 1; i <= 1000; i++) {
        book.entries['bench_' + i] = {
          uid: 10000 + i,
          comment: '[Tập kiểm thử tải - Tiêu đề cực dài số ' + i + ' dùng để đo hiệu năng cây tiền tố AliasTrie] Đặc phái viên Cảng Sao số ' + i,
          key: ['Đặc phái viên ' + i, 'Trạm quan trắc số ' + i],
          constant: i % 3 === 0, disable: false,
          content: 'Đây là Entry Worldbook kiểm thử tải số ' + i + '. Địa điểm liên quan: Thành phố Tingen, Thành Bạch Ngân.',
        };
      }
      const start = performance.now();
      await api.reload();
      const elapsed = (performance.now() - start).toFixed(1);
      const stats = api.getStats();
      status.textContent = 'Đã nạp ' + stats.totalEntries + ' Entry, ' + stats.keywordCount + ' từ khóa, thời gian tải lại ' + elapsed + ' ms.';
    } finally {
      bench.disabled = false;
    }
  });

  // Mô phỏng ngăn kéo mở rộng gốc của SillyTavern, hỗ trợ điều khiển bàn phím.
  const drawer = byId('extensions_settings2');
  const header = drawer.querySelector('.inline-drawer-toggle');
  if (header) {
    header.tabIndex = 0;
    header.setAttribute('role', 'button');
    header.setAttribute('aria-expanded', 'true');
    header.addEventListener('click', () => {
      const panel = drawer.querySelector('.inline-drawer-content');
      if (!panel) return;
      panel.hidden = !panel.hidden;
      header.setAttribute('aria-expanded', String(!panel.hidden));
    });
    header.addEventListener('keydown', ev => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      header.click();
    });
  }
}

const html = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Tra Cứu Worldbook - Xem trước offline</title>
<style>
:root {color-scheme:dark}
body {
  margin:0; color:#dce2ee; background-color:#101322;
  background-image:radial-gradient(ellipse at 75% 3%,#3538676b,transparent 56%),radial-gradient(ellipse at 10% 88%,#25364559,transparent 62%);
  background-attachment:fixed;
  font:15px/1.7 system-ui,-apple-system,"Segoe UI","Roboto","Noto Sans","Be Vietnam Pro","PingFang SC","Microsoft YaHei",sans-serif;
  --sb-ink:#e6c891; --sb-muted:#abb6cd; --sb-stroke:#8d9cc734;
  --sb-serif:"Noto Serif","Merriweather","Georgia","Times New Roman","Songti SC","Noto Serif SC","STSong","SimSun",serif;
}
.sb-page,.sb-page *,.sb-page *::before,.sb-page *::after {box-sizing:border-box;min-width:0}
.sb-page [hidden]{display:none!important}
.sb-page {margin:auto;width:min(100%,1110px);padding:20px clamp(15px,4vw,48px) 50px;overflow-wrap:anywhere}
.sb-page button,.sb-page .menu_button {
  color:inherit;font:inherit;min-height:40px;background:#282f49;border:1px solid #8499c644;
  border-radius:6px;cursor:pointer;padding:6px 14px;font-size:14px;
  transition:background .15s,border-color .15s;
}
.sb-page button:not(:disabled):hover,.sb-page .menu_button:hover {border-color:#e8c59199;background:#393f56}
.sb-page button:focus-visible,.sb-page .inline-drawer-toggle:focus-visible {outline:2px solid #edc489;outline-offset:3px}
.sb-page button:disabled {opacity:.55;cursor:wait}
.sb-banner {display:flex;justify-content:space-between;align-items:center;gap:10px;min-height:44px;color:var(--sb-muted);font-size:13px;border-bottom:1px solid var(--sb-stroke);padding-bottom:15px}
.sb-banner>div {display:flex;align-items:center;gap:10px}
.sb-banner svg {width:31px;height:31px;flex:none;color:var(--sb-ink)}
.sb-banner strong {letter-spacing:.02em;color:#eee7d8;font-size:16px}
.sb-intro {position:relative;isolation:isolate;padding:36px 0}
.sb-intro h1 {margin:0;font-family:var(--sb-serif);line-height:1.3;font-size:clamp(28px,4vw,42px);letter-spacing:.02em;color:#f2dfb8}
.sb-intro p {margin:11px 0 20px;color:#b9c1d8;font-size:14px}
.sb-actions {display:flex;flex-wrap:wrap;gap:10px}
.sb-actions button {min-height:43px;padding-inline:22px}
.sb-actions #btn-sim-dir {background:linear-gradient(130deg,#ecd2a5,#dfb771);border-color:#e7c58a;color:#241e20;font-weight:650}
.sb-actions #btn-sim-dir:hover {background:#efd6a8}
.sb-orbits {position:absolute;right:0;top:8px;width:45%;max-height:100%;color:#e2c086;z-index:-1;pointer-events:none}
.sb-layout {display:grid;grid-template-columns:minmax(0,1fr) minmax(300px,33%);align-items:start;gap:18px}
.sb-panel {background:linear-gradient(132deg,#212841,#181d31);border:1px solid var(--sb-stroke);border-radius:12px;padding:18px 22px;box-shadow:inset 0 1px 0 #e5cd9a0c}
.sb-panel h2 {display:flex;align-items:center;gap:10px;font-size:17px;letter-spacing:.02em;color:#efe0c4;margin:0 0 10px;font-family:var(--sb-serif)}
.sb-panel h2:before {content:"";height:8px;width:8px;transform:rotate(45deg);border:1px solid #e1c281;box-shadow:inset 0 0 0 2px #22293e;background:#e1c281}
.sb-chat h2 {border-bottom:1px solid var(--sb-stroke);padding-bottom:14px;margin-bottom:0}
.sb-chat .mes {padding:16px 0}
.sb-chat .mes:last-child {padding-bottom:5px}
.sb-chat .mes+.mes {border-top:1px dashed var(--sb-stroke)}
.sb-chat .mes-author {margin:0 0 6px;color:var(--sb-ink);font-weight:600;font-size:13px;letter-spacing:.03em}
.sb-chat .user-mes .mes-author {color:#95bded}
.sb-chat .user-mes .mes_text {color:#c2cde4}
.sb-chat .mes_text {line-height:1.95}
.sb-chat .mes_text p {margin:0}
.sb-chat .mes_text p+p {margin-top:.55em}
.sb-page #mes_stop {color:var(--sb-muted);font:12px/1.35 system-ui,sans-serif;margin-left:auto;letter-spacing:0}
.sb-page aside {display:grid;gap:16px}
.sb-tools {display:flex;flex-wrap:wrap;gap:8px}
.sb-tools button {font-size:13px;padding:7px 9px;flex:1 1 auto;white-space:nowrap}
.sb-notes {font-size:13px;line-height:1.8;color:var(--sb-muted);margin:8px 0 14px}
.sb-page #bench-output:not(:empty) {display:block;margin-top:12px;color:#b9ddcb;font-size:13px}
.sb-page .inline-drawer-header {display:flex;align-items:center;gap:7px;justify-content:space-between;cursor:pointer;font-size:14px;min-height:40px}
.sb-page .inline-drawer-header:after {content:"";width:7px;height:7px;flex:none;border:solid #ccae77;border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}
.sb-page .inline-drawer-header[aria-expanded="false"]:after {transform:rotate(-45deg)}
.sb-page .inline-drawer-content {padding-block:6px}
@media(max-width:860px){
  .sb-layout {grid-template-columns:1fr}
  .sb-intro {padding:28px 0}
  .sb-orbits {opacity:.46}
}
@media(max-width:600px){
  .sb-page {padding-top:max(10px,env(safe-area-inset-top));padding-bottom:max(56px,env(safe-area-inset-bottom))}
  .sb-banner {padding-bottom:10px}
  .sb-banner strong {font-size:14px}
  .sb-banner>div {gap:7px}
  .sb-banner svg {width:25px}
  .sb-intro {padding:23px 0}
  .sb-intro p {margin:10px 0 15px}
  .sb-orbits {width:40%;top:0;opacity:.22}
  .sb-actions {gap:8px}
  .sb-actions button {flex:1;padding:7px 5px}
  .sb-panel {padding:14px 16px}
  .sb-chat .mes {padding:13px 0}
  .sb-chat .mes_text {font-size:14px}
}
</style>
<style id="wblp-ext-css">
${read('style.css')}
</style>
</head>
<body>
<div class="sb-page">
  <div class="sb-banner" id="top-bar">
    <div>
      <svg viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">
        <path d="M2 9q9 0 16 6 7-6 16-6v17q-9 0-16 6-7-6-16-6zM18 15v17M6 6q6 0 9 3M30 6q-6 0-9 3"/>
        <path fill="currentColor" d="M18 1l1 3 3 1-3 1-1 3-1-3-3-1 3-1z" stroke="none"/>
      </svg>
      <strong>Tra Cứu Worldbook</strong>
    </div>
    <span>Xem trước offline - v${version}</span>
  </div>
  <div class="sb-intro">
    <svg class="sb-orbits" viewBox="0 0 470 216" fill="none" aria-hidden="true">
      <defs>
        <radialGradient id="sb-halo"><stop stop-color="#ebbc6e" stop-opacity=".26"/><stop offset="1" stop-color="#ebbc6e" stop-opacity="0"/></radialGradient>
        <path id="sb-star" d="M0-9L1.7-1.7 8 0 1.7 1.7 0 9 -1.7 1.7 -8 0 -1.7-1.7Z" fill="currentColor"/>
        <pattern id="sb-ticks" width="95" height="54" patternUnits="userSpaceOnUse"><circle cx="4" cy="21" r="1" fill="#f6e8c8"/><circle cx="44" cy="9" r=".8" fill="#b3cdea"/><circle cx="77" cy="43" r="1.2" fill="#b3cdea"/></pattern>
      </defs>
      <rect width="470" height="216" fill="url(#sb-ticks)" opacity=".55"/>
      <circle cx="274" cy="105" r="107" fill="url(#sb-halo)"/>
      <g stroke="currentColor" stroke-width=".9">
        <circle cx="274" cy="105" r="89" opacity=".45"/>
        <circle cx="274" cy="105" r="83" stroke-dasharray="1 6" stroke-width="4" opacity=".54"/>
        <circle cx="274" cy="105" r="63" opacity=".6"/>
        <path d="M274 5V205M175 105H373M211 42L337 168M211 168L337 42" opacity=".48"/>
        <ellipse cx="245" cy="107" rx="219" ry="43" transform="rotate(-17 245 107)" opacity=".55"/>
        <path d="M42 138L101 65 158 92 205 48M337 168L408 126 450 168" opacity=".44"/>
      </g>
      <g fill="currentColor">
        <path d="M295 67a43 43 0 1 0 21 50 35 35 0 1 1-21-50z" opacity=".92"/>
        <use href="#sb-star" x="101" y="65"/><use href="#sb-star" x="158" y="92"/><use href="#sb-star" x="408" y="126"/>
        <use href="#sb-star" x="274" y="16"/><use href="#sb-star" x="274" y="194"/>
        <use href="#sb-star" x="299" y="93"/><use href="#sb-star" x="359" y="105"/>
        <circle cx="43" cy="138" r="2.5"/><circle cx="205" cy="48" r="2"/><circle cx="450" cy="168" r="2.5"/>
      </g>
    </svg>
    <h1>Thư từ Cảng Sương</h1>
    <p>Bấm vào các từ được gạch chân trong khung chat để tra cứu thiết lập, hoặc bấm nút linh vật nổi để mở Danh mục.</p>
    <div class="sb-actions">
      <button type="button" id="btn-sim-dir">Mở Danh mục</button>
      <button type="button" id="btn-sim-wv">Tổng quan thế giới</button>
    </div>
  </div>
  <div class="sb-layout">
    <main class="sb-panel sb-chat">
      <h2>Hội thoại mẫu <span id="mes_stop" hidden>Đang tạo chữ, tạm hoãn gạch chân</span></h2>
      <div id="chat">
        <div class="mes user-mes" mesid="0" is_user="true">
          <div class="mes-author">Lữ khách</div>
          <div class="mes_text"><p>Tôi tìm đến bến cảng theo địa chỉ trên thư. Kẻ Khờ bảo con tàu đi Thành Bạch Ngân sẽ nhổ neo tối nay sao?</p></div>
        </div>
        <div class="mes" mesid="1" is_user="false">
          <div class="mes-author">Người kể chuyện</div>
          <div class="mes_text">
            <p>Tiếng chuông Thành phố Tingen vừa dứt, mười hai ngọn đèn dẫn đường bật sáng trong màn sương mỏng. Trên quầy đè cuốn sổ tay của <strong>Klein</strong>, giữa trang giấy kẹp một bản đồ Thành Bạch Ngân.</p>
            <p>Người Giữ Đèn khẽ đẩy chiếc La Bàn Nguyệt Tướng về phía bạn. "Đợi Triều Sương rút rồi hãy đi. Chuyến tàu tối nay, ngay cả Hội Hải Đăng cũng chẳng dám đảm bảo đâu."</p>
          </div>
        </div>
        <div class="mes" mesid="2" is_user="false">
          <div class="mes-author">Người kể chuyện</div>
          <div class="mes_text"><p>Trà Cức ngẩng đầu lên từ quầy bar. Cô lật mở Mẩu giấy gấp góc, chỉ vào chữ ký rồi mỉm cười. "Roland ư? Ở đây có tận hai người tên Roland, bạn tìm ai? Nếu hỏi về sổ sách hải trình thì tiện đường ghé gặp Wade hoặc Mammon nhé."</p></div>
        </div>
      </div>
    </main>
    <aside>
      <div class="sb-panel">
        <h2>Thao tác nút nổi</h2>
        <p class="sb-notes">Kéo thả để tự động bám mép màn hình. Nhấn giữ nửa giây ở mép để thu gọn hoặc mở rộng. Nếu lỡ ẩn, bạn có thể bật lại ở bảng cài đặt bên dưới.</p>
        <div id="extensions_settings2"></div>
      </div>
      <div class="sb-panel">
        <h2>Thao tác mô phỏng</h2>
        <p class="sb-notes">Chỉ dùng dữ liệu mẫu ngay trên trang này; mô phỏng cập nhật sẽ không tải tệp thật.</p>
        <div class="sb-tools">
          <button type="button" id="btn-sim-upd">Mô phỏng bản mới</button>
          <button type="button" id="btn-sim-stream">Phản hồi streaming</button>
          <button type="button" id="btn-sim-1000">Kiểm thử 1.000 Entry</button>
        </div>
        <span id="bench-output" role="status"></span>
      </div>
    </aside>
  </div>
</div>
<script>
window.__WBLP_PREVIEW_MASCOTS__ = ${JSON.stringify(mascots)};
(${installMockHost})(${JSON.stringify(version)});
</script>
<script>
(() => {
  'use strict';
${inlineModule('engine.js')}

${inlineModule('orb.js')}

${inlineModule('index.js')}

  onActivate();
})();
</script>
<script>
(${bindPreview})();
</script>
</body>
</html>
`;

const outPath = path.join(rootDir, 'preview.html');
fs.writeFileSync(outPath, html, 'utf8');
console.log('Đã tạo trang xem trước offline: ' + outPath);
