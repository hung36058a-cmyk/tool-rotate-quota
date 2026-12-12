# Tool Rotate Quota

Công cụ điều phối model AI chạy local trên Windows (không cần cài `node_modules`), giúp bạn:
- Giữ **Claude Desktop** làm cái vỏ quen thuộc (giao diện đẹp, chat tiếng Việt, gửi ảnh, giữ trí nhớ).
- Tự động đẩy phần suy nghĩ & sinh output qua kho **nhiều API key bên thứ 3** (Gemini API, DeepSeek, OpenRouter, OpenAI, Groq, v.v.) và **CLI chính chủ của các gói Pro** (Gemini CLI cho gói Google/AI Pro, Codex CLI cho gói ChatGPT Plus/Pro).
- Tài khoản **Claude chính luôn ưu tiên sau cùng** (chỉ dùng khi tất cả nguồn ngoài hết hạn mức / đang cooldown, hoặc khi bạn chủ động bấm nút chuyển).
- Có **Web Dashboard real-time** (`http://127.0.0.1:8787`) để nhìn ngay đang dùng bên nào, xem live stream, **đổi nguồn giữa chừng trong 1 click** không lỗi, và chạy **2–5 agent song song**.
- Mở sẵn **cổng Anthropic Proxy (`/v1/messages`)** dùng chung lõi nếu sau này bạn muốn cắm **Claude Code** (tiêu tốn 0% quota acc chính).

---

## Cách dùng nhanh (3 bước)

### Bước 1: Mở Router & dán API Key
1. Nhấp đúp file **`start.bat`** (hoặc chạy `node src/server.mjs`).
2. Trình duyệt tự mở Dashboard tại `http://127.0.0.1:8787`.
3. Ở từng nhà cung cấp (Gemini API, DeepSeek, OpenRouter...), bấm **✎ Sửa** → dán hàng loạt API Key vào ô **"Dán nhanh nhiều API Key cùng lúc"** (mỗi dòng 1 key) → bấm **Lưu** → bấm **⚡ Test** để kiểm tra kết nối.
4. Bấm mũi tên **↑ ↓** để sắp xếp thứ tự ưu tiên từ trên xuống dưới.

### Bước 2: Cắm vào Claude Desktop (chỉ làm 1 lần)
1. Nhấp đúp file **`setup-claude-desktop.bat`** để tự động thêm `ai-quota-router` vào `%APPDATA%\Claude\claude_desktop_config.json` (tự tạo bản sao lưu file cũ).
2. Thoát hẳn **Claude Desktop** (chuột phải icon Claude ở góc phải thanh Taskbar → **Quit**) rồi mở lại.
   > *Mẹo:* Sau này kể cả bạn quên chạy `start.bat`, khi mở Claude Desktop, MCP sẽ tự động bật Router chạy ngầm và mở sẵn Dashboard ở `http://127.0.0.1:8787`.

### Bước 3: Dán System Prompt vào Claude Desktop
Mở file **`CLAUDE_DESKTOP_PROMPT.md`**, copy đoạn hướng dẫn và dán vào **Project Instructions** của Claude Desktop. Từ giờ mọi câu hỏi sẽ tự động chạy qua kho API của bạn!

---

## Cách bật Adapter cho gói Pro (Gemini AI Pro & ChatGPT Plus/Pro)

Để tận dụng gói Pro một cách an toàn (không hack cookie, không lo khoá acc), bạn đăng nhập qua CLI chính chủ của hãng 1 lần:

- **Gói Google / Gemini AI Pro:** Cài `@google/gemini-cli`, chạy `gemini` trong terminal để đăng nhập tài khoản Google → lên Dashboard bật mục **Gemini CLI (Gói Google / AI Pro)** và bấm **⚡ Test**.
- **Gói ChatGPT Plus / Pro:** Cài `@openai/codex`, chạy `codex login` để đăng nhập tài khoản ChatGPT → lên Dashboard bật mục **Codex CLI (Gói ChatGPT Plus / Pro)** và bấm **⚡ Test**.

---

## Cách cắm thêm Claude Code (tuỳ chọn — 0% quota acc chính)

Mở PowerShell trong thư mục code của bạn và chạy:

```powershell
$env:ANTHROPIC_BASE_URL="http://127.0.0.1:8787"
$env:ANTHROPIC_API_KEY="local-quota-router"
claude
```

Toàn bộ request từ Claude Code sẽ đi qua chung Waterfall Router + Dashboard này (có hỗ trợ `tool_use` và tự lọc `thinking` block khi chuyển model giữa chừng).
