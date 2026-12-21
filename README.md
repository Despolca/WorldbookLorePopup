# Tra Cứu Worldbook (Worldbook Lore Popup)

Tiện ích mở rộng (third-party extension) cho SillyTavern (yêu cầu tối thiểu v1.18.0), tự động đọc toàn bộ Entry trong Worldbook hiện tại (Worldbook chính, phụ, chat, toàn cục và `character_book` tích hợp trong thẻ nhân vật), gạch chân các từ khóa ngay trong khung chat để bấm xem popup hồ sơ tức thì mà không cần rời khỏi cuộc trò chuyện.

Phiên bản Việt hóa này hỗ trợ đầy đủ **song ngữ Việt + Trung + Anh**: hoạt động trơn tru trên cả thẻ nhân vật/Worldbook tiếng Việt lẫn tiếng Trung, đã xử lý ranh giới từ có dấu tiếng Việt, tối ưu font hiển thị và bố cục di động.

## Tính năng chính

- **Đọc Worldbook hai kênh**: Tự động dùng `TavernHelper.getWorldbook` khi có Tavern Helper, và tự chuyển sang API `/api/worldinfo/get` gốc của SillyTavern cùng `character_book` tích hợp khi chưa cài Tavern Helper.
- **Gạch chân từ khóa tốc độ cao (AliasTrie)**: Dùng cây tiền tố UTF-16 ưu tiên khớp từ dài nhất, hỗ trợ ranh giới từ chuẩn Unicode cho tiếng Việt có dấu (không cắt nhầm từ khóa giữa từ), không gây giật lag kể cả với 1.000+ Entry và lịch sử chat dài.
- **Tự động tắt tiếng Entry hệ thống**: Tự nhận diện và ẩn gạch chân các Entry bảng trạng thái (Status bar), khởi tạo biến (`InitVar`, `MVU`), chỉ thị nhập vai, chống OOC hoặc script EJS/comment thuần túy (hỗ trợ cả tiếng Việt, tiếng Trung và tiếng Anh).
- **Chế độ Đọc sạch & Tách riêng mục con**:
  - Tự ẩn thẻ nhiễu, khối EJS/comment và trình bày đẹp mắt các Entry dạng JSON hoặc XML.
  - Tự động tách riêng phần mô tả của nhân vật/địa điểm mục tiêu khi bấm vào từ khóa nằm trong một Entry gộp nhiều mục, kèm nút chuyển nhanh sang xem toàn bộ.
- **Tổng quan thế giới (Worldview) cục bộ không dùng AI**: Tự động phân loại toàn bộ Entry thành 6 nhóm (Bối cảnh & Quy tắc thế giới, Địa lý & Địa điểm, Thế lực & Tổ chức, Nhân vật, Chủng tộc & Vật phẩm, Thiết lập khác), có bản Rút gọn / Chi tiết và nút sao chép Markdown.
- **Nút nổi linh vật (12 mẫu) & 3 giao diện đọc**: Kéo thả tự do, nhấn giữ nửa giây ở mép màn hình để thu gọn/mở rộng; hỗ trợ 3 giao diện đọc (Giấy da cổ thư, Hắc diệu thạch đêm, Giấy sớm ban mai) và 3 kiểu gạch chân (Nét đứt, Nét mảnh, Viên thuốc).

## Cài đặt vào SillyTavern

1. Giải nén thư mục extension vào thư mục extension bên thứ ba của SillyTavern:
   - Cài cho người dùng hiện tại: `data/<tên-người-dùng>/extensions/st-worldbook-lore-popup/`
   - Hoặc cài toàn cục: `public/scripts/extensions/third-party/st-worldbook-lore-popup/`
2. Tải lại trang SillyTavern.
3. Mở mục **Extensions** -> **Tra Cứu Worldbook** hoặc bấm vào nút linh vật nổi ở cạnh màn hình để mở bảng chính.

## Cấu trúc thư mục

```text
st-worldbook-lore-popup/
├── manifest.json              # Khai báo extension cho SillyTavern
├── capability-contract.json   # Khai báo quyền và cơ chế dự phòng API
├── engine.js                  # Lõi xử lý dữ liệu, AliasTrie, phân loại, cắt lát (Zero-DOM)
├── index.js                   # Giao diện popup, danh mục, tổng quan thế giới, quét DOM chat
├── orb.js                     # Nút linh vật nổi có thể kéo thả & thu gọn mép màn hình
├── style.css                  # Giao diện 3 theme, font tiếng Việt & responsive di động
├── preview.html               # Trang xem trước offline (tự động build từ tests/build-preview.mjs)
├── README.md                  # Tài liệu hướng dẫn này
├── assets/
│   └── mascots/               # 12 ảnh linh vật WebP nền trong suốt + README.md
└── tests/
    ├── build-preview.mjs      # Script tạo trang xem trước offline preview.html
    └── verify.mjs             # Bộ kiểm thử tự động Node.js (8 nhóm test)
```

## Xem trước offline & Kiểm thử

- Mở trực tiếp `preview.html` bằng trình duyệt bất kỳ để trải nghiệm giao diện, thử 3 theme, 12 linh vật, mô phỏng phản hồi streaming và kiểm tra hiệu năng 1.000 Entry.
- Sau khi chỉnh sửa mã nguồn, chạy 2 lệnh sau bằng Node.js (v18+):

```bash
node tests/build-preview.mjs
node tests/verify.mjs
```
