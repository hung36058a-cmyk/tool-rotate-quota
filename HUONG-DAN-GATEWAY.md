# Quota Router cho Claude Desktop và Claude Code

## Cách dùng

Trên máy đã chọn hồ sơ Gateway, mở bằng `Claude-Desktop-Gateway.cmd` để đợi router tại 127.0.0.1:8787 sẵn sàng trước khi mở Claude. Nếu Claude đang mở và vẫn hiện lỗi cũ, bấm **Check again**. Lệnh `Claude-Desktop-Gateway.cmd --check` chỉ kiểm tra đường dẫn ứng dụng và khởi động hoặc kiểm tra router, không gửi tin nhắn.

Trong Claude Desktop, chọn hồ sơ Claude-Desktop-Gateway rồi gửi bằng Enter. Xem [bảng điều khiển](http://127.0.0.1:8787/) để đối chiếu giờ, nguồn và model ở lượt vừa hoàn tất. Dòng MCP chỉ cho biết kết nối công cụ. Khi model hiển thị trong Claude khác với popup, popup ghi model provider trả về theo thiết lập của router. Số token đầu vào bằng 0 có thể do thiếu dữ liệu. Không quy đổi thành tỷ lệ tiết kiệm.

Nếu tab Claude thiếu dung lượng tạo workspace, dùng Code → This computer → No folder để chat. Tính năng cần máy ảo có thể bị gián đoạn.

## Cài hoặc cập nhật

- Chạy Cai-Gateway.cmd bằng tài khoản Windows đang dùng Claude khi router rảnh. Tệp này lưu bản thống kê phiên cũ trong data, khởi động lại router cũ nếu cần và chạy Bat-Gateway-CLI.cmd. Khi thêm cấu hình CLI cho các dự án, trình cài sao lưu settings.json cạnh bản gốc và dừng nếu phát hiện cấu hình xung đột. Mở phiên CLI mới sau khi cài.
- Muốn dùng riêng một phiên CLI, mở Claude-Code-Gateway.cmd từ thư mục làm việc. Máy cần có Node và claude trong PATH. Trình mở dùng địa chỉ 127.0.0.1:8787 và chuỗi giữ chỗ cục bộ. Không thay chuỗi này bằng khóa FableAI.
- Để nhập lại Desktop, mở Developer → Configure Third-Party Inference → Select configuration → Import configuration và chọn Claude-Desktop-Gateway.json. Chọn Test connection rồi Apply Changes và Relaunch now. Hồ sơ cũ vẫn có thể chọn lại.
- Hồ sơ Gateway dùng không gian riêng. Lịch sử tài khoản Claude cũ không được tự sao chép. Remote Control từ điện thoại không khả dụng trong chế độ này.

## Kiểm tra đường đi

Trong phiên mới, gửi một câu thử không chứa thông tin riêng. Tìm lượt Proxy Anthropic và tên provider trong popup. Với bản máy chủ mới, /api/ping trả gatewayExternalOnly bằng true. Cả JSON và SSE trên /v1/messages đều bỏ qua nguồn đánh dấu dự phòng chính, kể cả khi thay đổi chế độ MCP. Nếu không còn nguồn phù hợp, Gateway trả lỗi. Lệnh cần gọi công cụ chỉ dùng adapter API hỗ trợ công cụ. Khóa provider, thứ tự và lựa chọn model vẫn do router quản lý.

Gateway gửi nội dung hội thoại, ngữ cảnh và kết quả công cụ cần thiết cho provider. Chỉ dùng với nguồn tin cậy và giữ router trên loopback. Tệp cấu hình CLI là mặc định cho người dùng, các phiên đang chạy, cấu hình ghi đè hoặc dịch vụ đám mây có thể dùng đường khác.

Để kiểm thử riêng phần Gateway, chạy `node --test test/gateway.test.mjs`. Kiểm thử sử dụng dữ liệu giả trên máy.
## Dùng Gateway song song với Claude Pro

Ở đầu mục Điều khiển, chọn một trong ba chế độ.

- **Hybrid** mặc định dùng Gateway. Khi lượt xử lý thất bại, popup đề nghị chuyển sang Pro. Nếu chọn tiếp tục, mở **Chuyển ngữ cảnh** để kiểm tra bản nháp rồi sao chép và dán vào Pro. Không tự gửi tin sang tài khoản khác.
- **Gateway Only** dùng nguồn ngoài và không đề nghị Pro khi lỗi.
- **Claude Pro ↗** mở https://claude.ai/new trong trình duyệt. Kiểm tra đúng tài khoản Pro. Ô soạn tin trong popup chuyển sang tạo bản nháp. Phiên Desktop và Code đang mở vẫn dùng Gateway.

Trong **Chuyển ngữ cảnh**, chọn một lượt gần đây hoặc bộ nhớ rồi nhấn **Thêm vào bản nháp**. Lịch sử router chỉ cung cấp trích đoạn tối đa 180 ký tự yêu cầu và 600 ký tự phản hồi mỗi lượt. Bộ nhớ đã lưu cung cấp ghi chú, tóm tắt và hai lượt gần nhất. Kiểm tra thông tin riêng trước khi sao chép. Để chuyển ngược lại từ Pro, dán tóm tắt vào ô và chọn **Lưu bộ nhớ mới** hoặc sao chép sang Desktop. Không tự đọc tài khoản Pro, lịch sử web hoặc hạn mức còn lại.

Với máy chủ cũ, chế độ lưu theo trình duyệt. Khi phiên máy chủ mới chạy, chế độ được lưu chung cho dashboard và popup. Lần đầu máy chủ mới mặc định chọn Hybrid. Cách chọn provider và model được giữ độc lập với ba chế độ trên.
