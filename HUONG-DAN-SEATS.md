# ChatGPT Business — 3 seats (tài khoản đăng nhập)

Tool chạy seat qua **codex CLI** (không dùng API key, vì seat là tài khoản email được add vào
Business). Mỗi seat có một `CODEX_HOME` riêng, mỗi cái một `auth.json` riêng.

## Thư mục auth từng seat

```
data\codex-seats\
  seat-1\   auth.json (đã copy từ tài khoản đang đăng nhập sẵn)
  seat-2\   cần đăng nhập
  seat-3\   cần đăng nhập
```

## Đăng nhập 3 account

Chạy `login-seats.cmd` (double-click). Nó lần lượt mở trình duyệt cho Seat 1 → 2 → 3.

- Đăng nhập **đúng email** của seat đó, xong đóng tab.
- Nếu trình duyệt tự đăng nhập account cũ, bấm **Log out** trên trang chatgpt.com trước khi
  đăng nhập account mới.

Seat 1 đã có auth sẵn (account đang đăng nhập ở `~/.codex`). Nếu muốn đổi account cho Seat 1,
chạy `login-seats.cmd` và đăng nhập lại — nó ghi đè.

## Kiểm tra từng seat

```
node live-check.mjs seat-1
node live-check.mjs seat-2
node live-check.mjs seat-3
```

Mỗi lệnh gửi 1 prompt nhỏ qua seat đó và in kết quả. Ra `TEXT="OK"` là seat sống.

## Cấu hình xoay + anti-ban

Nằm trong `data\config.json`, provider `ChatGPT Business (3 seats)`:

| Trường | Ý nghĩa | Giá trị hiện tại |
|---|---|---|
| `rotation.mode` | `round-robin` xoay đều mỗi request / `time` giữ 1 seat theo giây / `requests` giữ 1 seat theo số lượt | `round-robin` |
| `antiBan.enabled` | bật giãn nhịp | `true` |
| `antiBan.minIntervalMs` / `maxIntervalMs` | nghỉ ngẫu nhiên trong khoảng này trước mỗi request (ms) | 4000 – 9000 |
| `antiBan.maxRpm` | tối đa request/phút cho **mỗi seat** | 15 |

Seat đang dùng được đặt lên đầu, 2 seat còn lại nằm sau làm failover khi seat đầu lỗi
(rate limit / hết quota / chưa đăng nhập).

## Lưu ý

- Anti-ban chỉ **giãn nhịp + hãm RPM** để giảm xác suất bị ban do spam. Không phải chống ban
  tuyệt đối.
- Nếu muốn tắt hẳn, đặt `antiBan.enabled = false` trong `data\config.json`.
