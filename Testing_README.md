# Kiểm thử tự động E2E (pytest + Selenium)

Bộ test kiểm tra hành trình khách hàng và hai tiêu chí bảo mật:

1. **Đăng ký / đăng nhập xác thực bằng OTP gửi qua email.**
2. **Thanh toán qua ngân hàng giả lập TechBank Sandbox**: đăng nhập ngân hàng → nhận OTP → xác nhận thanh toán.

## 1. Yêu cầu môi trường

- Python 3.8 trở lên, pip.
- Google Chrome (Selenium 4 tự tải ChromeDriver phù hợp).
- Node.js và thư viện dự án đã cài (`npm install`).

```txt
pip install -r requirements-test.txt
```

## 2. Chạy server ở chế độ kiểm thử

Mở hai terminal tại thư mục dự án:

```txt
npm run server:test
npm run dev
```

`npm run server:test` (tức `node server/index.cjs --test-mode`):

- Sao chép `db.json` sang `.test-data/db.test.json` **mỗi lần khởi động** và chỉ ghi vào bản sao. `db.json` thật không bị thay đổi.
- Bật hộp thư OTP demo `GET /__dev/outbox` để pytest đọc mã thật đã gửi. Không đoán mã, không dùng mã cố định.
- Rút ngắn thời gian chờ "Gửi lại mã" còn 2 giây.
- Số dư các tài khoản ngân hàng demo được reset về giá trị trong `server/sandbox-bank.seed.json`.

Không chạy `npm run server` cùng lúc vì cả hai đều dùng cổng 3000. Chế độ thường **không** mở hộp thư OTP; mã chỉ được in ra console của server.

## 3. Chạy kiểm thử

```txt
pytest -v test_customer_order_journey.py
```

Biến môi trường tùy chọn: `TM_BASE_URL` (mặc định `http://localhost:5173`), `TM_API_URL` (mặc định `http://127.0.0.1:3000`), `TM_HEADLESS=1` (chạy Chrome ẩn).

Nếu chưa chạy server kiểm thử, pytest dừng ngay và in hướng dẫn.

## 4. Các ca kiểm thử

| Test | Nội dung |
|---|---|
| `test_customer_purchase_with_otp_bank_payment_staff_delivery_and_second_order_cancel` | Hành trình đầy đủ: khách vãng lai bị chuyển về đăng nhập → đăng ký có OTP (nhập sai một lần) → đăng nhập có OTP → đặt đơn và thanh toán qua ngân hàng demo → hóa đơn hiện mã giao dịch → staff (đăng nhập có OTP) xác nhận và giao hàng, select thanh toán bị khóa → khách nhận hàng, đánh giá, đổi mật khẩu (bắt buộc nhập mật khẩu hiện tại) → kiểm tra hết hàng, so sánh, đặt từ wishlist bằng chuyển khoản thủ công và hủy đơn |
| `test_register_otp_resend_invalidates_old_code_and_back_keeps_form` | "Quay lại" giữ dữ liệu form; mã của phiên cũ và mã trước khi gửi lại đều bị từ chối |
| `test_register_duplicate_email_is_rejected_before_sending_otp` | Email trùng bị chặn ở bước 1, không gửi OTP |
| `test_login_requires_password_then_otp_and_locks_after_five_wrong_codes` | Sai mật khẩu không gửi OTP; chưa nhập OTP thì chưa có token; sai 5 lần thì khóa (mã đúng cũng bị từ chối); gửi lại mã thì đăng nhập được |
| `test_bank_payment_errors_do_not_log_out_and_retry_succeeds` | Sai mật khẩu ngân hàng không làm khách bị đăng xuất khỏi cửa hàng; tài khoản bị khóa; không đủ số dư; sai OTP 3 lần thì giao dịch thất bại; "Thanh toán lại" tạo giao dịch mới và thành công |
| `test_unpaid_bank_demo_order_cannot_ship_until_customer_pays` | Hủy giao dịch thì đơn vẫn "Chưa thanh toán"; staff xác nhận được nhưng không giao được; khách bấm "Thanh toán ngay" xong thì staff giao được |

Tài khoản dùng trong test:

- Khách hàng được tạo mới cho mỗi lần chạy (email `...@example.test`), nên chạy lại nhiều lần không bị trùng.
- Nhân viên: `staff` / `123123` (từ `db.json`).
- Ngân hàng giả lập:
  - `demo_bank` / `bank123`: đủ tiền.
  - `demo_poor` / `bank123`: thiếu tiền.
  - `demo_locked` / `bank123`: đã bị khóa.

## 5. Kiểm thử Node (không cần trình duyệt)

```txt
npm test
```

Bao gồm `tests/auth-otp.test.cjs` và `tests/payment.test.cjs`. Hai file này dùng đồng hồ giả để kiểm tra mã hết hạn, gửi lại mã, khóa sau nhiều lần sai, callback giả chữ ký hoặc sai số tiền, callback lặp lại, và hoàn tiền khi đơn bị hủy giữa chừng.
