---
name: flow-batch-video
description: Create multi-scene video scripts and send them automatically to the "Claude to Flow" Chrome extension for batch video generation on Google Flow (Veo). Use when the user wants to tạo video hàng loạt, soạn kịch bản video, gửi cảnh sang Flow, batch video Flow/Veo, or mentions SHOT_XXX scenes.
---

# Flow Batch Video — Soạn kịch bản & gửi sang extension tạo video hàng loạt

Quy trình tự động: người dùng đưa ý tưởng → soạn N scene prompts chuẩn Veo → gửi vào
cầu nối `flow-bridge` (localhost:8765) → Chrome extension "Claude to Flow" tự nhận và
điền lần lượt từng cảnh vào Google Flow để tạo video. Nhãn cảnh SHOT_001..N khớp tool
Flow Downloader V2 (file tải về `SHOT_XXX_4K.mp4`).

## Bước 1 — Thu thập yêu cầu (hỏi gọn trong MỘT tin nhắn)

Những gì đã có trong yêu cầu thì khỏi hỏi lại; thiếu thì hỏi 1 lần, chấp nhận trả lời ngắn:
1. **Ý tưởng video** (bắt buộc)
2. **Nền tảng + thời lượng** (TikTok 30s / quảng cáo / Short 60s...) → suy số cảnh theo bảng
   cadence trong `references/scene-writing.md` (mỗi cảnh Veo ≈ 5–8s); người dùng nói thẳng
   số cảnh thì dùng số đó (mặc định 10). Kèm nhắc: chỉnh tỉ lệ khung trong settings composer
   của Flow (9:16 dọc / 16:9 ngang) — extension không đổi được.
3. **Tông/vibe** (năng động, sang trọng, ấm áp...) + **CTA cuối video** nếu là quảng cáo
4. **Phong cách đạo diễn** (tùy chọn — có nêu tên thì đọc `references/director-styles.md`,
   chọn ĐÚNG 1 lens)
5. **Ràng buộc cứng** (logo, màu thương hiệu, cấm gì...)
6. **Tự chạy luôn?** (autoStart — mặc định KHÔNG: người dùng tự bấm ▶ trong popup)

## Bước 2 — Viết scene prompts

**ĐỌC `references/scene-writing.md` trước khi viết** — quy tắc đầy đủ nằm ở đó.
Nhân vật/bối cảnh/sản phẩm xuất hiện ≥2 cảnh → lập hồ sơ theo `references/continuity-sheet.md`
và cho người dùng duyệt anchor TRƯỚC khi viết cảnh. Tóm tắt bắt buộc:
- **Chốt Visual Theme trước** (bảng màu, ánh sáng, ống kính, chất phim, ngôn ngữ chuyển động)
  và lặp lại nó trong MỌI prompt — nhất quán giữa các cảnh quan trọng hơn từng cảnh đẹp riêng.
- Mỗi cảnh: **tiếng Anh**, 40–80 từ, theo công thức: camera → chủ thể cụ thể → MỘT hành động
  chính → môi trường phản ứng nhẹ → **End with [điểm kết]** → Visual Theme → "No text, no
  watermark, no extra people".
- An toàn AI-video: 1 hành động + 1 hành vi camera + 1 chuyển động môi trường / cảnh.
- **Continuity anchor**: nhân vật/bối cảnh lặp lại → copy NGUYÊN VĂN cùng cụm mô tả vào mọi
  cảnh (Flow không nhớ cảnh trước; cấm "the same man", "continuing from...").
- Các cảnh theo mạch kể chuyện (Hook → Build → Payoff → CTA...), mỗi cảnh có chức năng rõ.
- KHÔNG đánh số trong nội dung prompt (extension tự gắn nhãn SHOT_XXX).

## Bước 3 — Gửi sang extension (thử theo ĐÚNG thứ tự này)

**3a. ƯU TIÊN — MCP tool `send_scenes_to_flow`** (server "flow-bridge"): nếu tool này có
trong danh sách tool khả dụng, GỌI NÓ với `{ prompts: [...], delaySeconds?, autoStart? }`.
Đây là đường duy nhất chắc chắn hoạt động trong Claude Desktop — MCP chạy ngay trên máy
người dùng. QUAN TRỌNG: sandbox chạy code của Claude KHÔNG truy cập được localhost của
máy người dùng, nên đừng thử script trước.

**3b. Fallback khi KHÔNG có tool MCP nhưng đang chạy trong môi trường local thật**
(ví dụ Claude Code trên máy người dùng): ghi prompts ra file JSON array rồi chạy:

```bash
python scripts/send_to_flow.py --file scenes.json [--delay 90] [--autostart]
```

**3c. Fallback cuối** (không có tool, không có môi trường local — ví dụ claude.ai web):
xuất JSON array trong code block và hướng dẫn người dùng: mở popup extension → dán vào ô
→ bấm "➕ Tạo hàng đợi từ kết quả dán".

Thành công (3a/3b) → báo người dùng: *"Đã gửi N cảnh. Mở Chrome (profile có extension),
icon extension hiện badge N — bấm popup rồi ▶ Chạy"* (nếu autoStart thì tự chạy, chỉ cần
Chrome mở + tab Flow đã đăng nhập).

## Bước 4 — Xác nhận đã nhận

Kiểm tra qua MCP tool `flow_bridge_status` (hoặc `python scripts/send_to_flow.py --status`):
- `pending: null` + `lastAck` = id vừa gửi → extension ĐÃ nhận, báo thành công.
- `pending` còn nguyên sau >40 giây → extension chưa poll: nhắc người dùng mở Chrome có extension, hoặc bấm nút 📥 trong popup.

## Bước 5 — Sửa cảnh hỏng (khi người dùng quay lại báo kết quả)

- **Cảnh Flow báo "Không thành công"** (lỗi server ngẫu nhiên): bảo bấm retry ⟳ trên card
  của Flow hoặc 🔁 Thử lại lỗi trong popup — KHÔNG cần viết lại prompt.
- **Video ra sai/xấu/như slideshow**: chẩn theo mục 7 của `references/scene-writing.md`
  (chồng hành động / thiếu "End with" / mất Visual Theme / anchor bị đổi chữ...), viết lại
  ĐÚNG NHỮNG CẢNH đó (giữ nguyên Visual Theme + anchor), rồi gửi batch mới chỉ gồm các cảnh
  sửa — nhắc người dùng: batch mới sẽ THAY hàng đợi cũ trong popup (các cảnh tốt đã tạo xong
  trên Flow không bị ảnh hưởng).

## Xử lý sự cố

| Triệu chứng | Cách xử lý |
|---|---|
| Script báo không kết nối được :8765 | Bridge chưa chạy. Nó tự khởi động cùng Claude Desktop (đã đăng ký MCP trong claude_desktop_config.json); hoặc chạy tay: `node D:\SetupC\WWW\ExtentionVideo\bridge\flow-bridge.js` |
| Extension không nhận sau 40s | Chrome chưa mở / extension chưa bật "Tự nhận" trong Options / bấm 📥 trong popup |
| Cảnh báo lỗi "Nút Generate bị khóa" trong popup | Trên Flow: đóng panel "Tác nhân", chọn chế độ Video + model Veo trong settings composer, kiểm tra còn tín dụng |
| Video ra sai/xấu/như slideshow | Chẩn theo mục 7 của `references/scene-writing.md` (chồng hành động, thiếu điểm kết, mất Visual Theme...) rồi viết lại cảnh đó và gửi lại |

## Bối cảnh kỹ thuật (chỉ đọc khi cần)

Extension nguồn: `D:\SetupC\WWW\ExtentionVideo\extension` (load unpacked, Chrome).
Extension điền prompt vào Flow bằng trusted input (chrome.debugger) — banner vàng
"đang debug" hiện thoáng qua mỗi cảnh là bình thường. Delay giữa 2 cảnh tối thiểu 30
giây. Queue bền qua restart; cảnh lỗi bấm 🔁 Thử lại trong popup.
