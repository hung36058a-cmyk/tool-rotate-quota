# Tool Rotate Quota

Router chạy cục bộ trên Windows. Dashboard và popup dùng chung giao diện tại [127.0.0.1:8787](http://127.0.0.1:8787).

## Cài hoặc cập nhật

1. Chạy **Cap-nhat-Router.cmd** trong thư mục dự án khi router đã xử lý xong các lệnh. Tệp này biên dịch QuotaWatch, thay lối tắt khởi động cùng Windows và mở lại router. Dữ liệu provider nằm trong `data/config.json`.
2. Thoát hẳn Claude Desktop bằng **Quit** rồi mở lại để nạp MCP mới. Trong **Điều khiển**, bấm **Quét lại** để xem các cấu hình. Bấm **Kết nối lại MCP** để thêm hoặc sửa mục ai-quota-router. Router sao lưu tệp trước khi sửa. Khởi động lại Claude nếu có thay đổi.
3. Nếu cần khởi động router thủ công, chạy **start.bat**. Bấm **−** để thu nhỏ popup. Nhấp đúp biểu tượng Quota Router trong khay hệ thống để mở lại.

## Chuyển việc từ Claude Desktop bằng Ctrl+Enter

1. Mở **Chi tiết** và xếp provider bằng ↑ ↓. Trong **Điều khiển → Chọn model**, chọn **Theo thứ tự** hoặc ghim một model. Bật khóa nguồn nếu muốn dừng ngay khi nguồn đó lỗi.
2. Trong Claude Desktop, bấm vào ô soạn thảo và đợi popup báo sẵn sàng. Nhập yêu cầu rồi nhấn **Ctrl+Enter**. Lần đầu kiểm tra nội dung, chọn cuộc chat và xác nhận. Phím Enter thường vẫn gửi thẳng cho Claude.
3. Xem toàn văn trên popup. QuotaWatch chỉ đặt lại tóm tắt khi xác định được đúng ô nhập và nội dung chưa đổi. Mặc định bấm Enter để gửi tóm tắt. Tùy chọn tự gửi chỉ có hiệu lực trong phiên QuotaWatch. Khi không xác định được ô chat, dùng hộp sao chép.
4. Mở **Ctrl + Enter · Trí nhớ** để sửa ghi chú, xem lại nội dung hay nhập ngữ cảnh Claude qua router_sync_context. Bản tóm tắt từ Claude tùy thuộc vào thông tin Claude có thể cung cấp. Tệp đính kèm không tự được chuyển. Mã [QR:…] nhận diện cuộc chat, nếu không thấy mã, hãy chọn bộ nhớ trong hộp duyệt.

Yêu cầu và ngữ cảnh được gửi tới nguồn ngoài đã chọn, kể cả nguồn tiếp theo nếu cho phép đổi nguồn. Không đưa bí mật vào nội dung gửi. Trí nhớ và kết quả được lưu dạng văn bản tại data/chat-memory và data/outputs. Xóa bộ nhớ không xóa các tệp kết quả đã lưu riêng.

## Điều khiển

- **Chọn model** liệt kê provider, các model đã cấu hình và model trong bộ nhớ đệm Codex. Khi CLI không báo tên model, giao diện ghi mặc định của nguồn. Chọn model cụ thể để ghim cho các lệnh sau. Chọn **Tự động** để bỏ ghim.
- **Đang bật** cho biết dashboard kết nối được router. **MCP đang kết nối** cho biết tiến trình MCP vừa gửi tín hiệu. **✓** xác nhận một lệnh hoàn tất, kèm giờ, nguồn và model. **✕** báo lỗi.
- Token của phiên được cộng từ các lượt có số liệu kể từ khi router khởi động. Ký hiệu **≈** chỉ số ước tính. Dấu **—** cho biết chưa có số liệu.
- **Gửi thẳng qua router** gửi nội dung vừa nhập tới nguồn ngoài. Mỗi lệnh độc lập. Router không tự đọc các đoạn chat Claude.
- Chat trong Claude Desktop vẫn có thể dùng quota chính. Có thể dán hướng dẫn trong `CLAUDE_DESKTOP_PROMPT.md` vào Project Instructions để yêu cầu Claude gọi công cụ. Mặc định router chặn tự chuyển sang nguồn được đánh dấu dự phòng chính và không yêu cầu Claude trả lời thay khi các nguồn ngoài lỗi.

## Chi tiết

Bấm **Thêm provider** hoặc **✎** để sửa. Mỗi dòng trong ô dán nhanh là một API key. Sau khi lưu, có thể mở lại provider để tải danh sách model từ API. Dùng **↑ ↓** để đổi thứ tự ưu tiên. Nút **⚡** sẽ gửi một lệnh thử có thể tốn quota.

## Cách bật Adapter cho gói Pro (Gemini AI Pro & ChatGPT Plus/Pro)

Đăng nhập CLI của nhà cung cấp trước khi dùng.

- **Gói Google / Gemini AI Pro:** Cài `@google/gemini-cli`, chạy `gemini` trong terminal để đăng nhập tài khoản Google → lên Dashboard bật mục **Gemini CLI (Gói Google / AI Pro)** và bấm **⚡ Test**.
- **Gói ChatGPT Plus / Pro:** Cài `@openai/codex`, chạy `codex login` để đăng nhập tài khoản ChatGPT → lên Dashboard bật mục **Codex CLI (Gói ChatGPT Plus / Pro)** và bấm **⚡ Test**.

---

## Cách cắm thêm Claude Code (tuỳ chọn)

Mở PowerShell trong thư mục code của bạn và chạy:

```powershell
$env:ANTHROPIC_BASE_URL="http://127.0.0.1:8787"
$env:ANTHROPIC_API_KEY="local-quota-router"
claude
```

Với cấu hình này, hãy kiểm tra dấu ✓ và nguồn Proxy Anthropic sau khi gửi lệnh. Các lệnh yêu cầu gọi công cụ cần provider API tương thích.
