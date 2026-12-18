# Xác thực OTP, khôi phục mật khẩu và thanh toán ngân hàng demo (16/12/2026)

Tài liệu mô tả OTP qua email khi đăng ký/đăng nhập/khôi phục mật khẩu và thanh toán `BANK_DEMO` qua ngân hàng **giả lập** TechBank Sandbox. OTP và quyền đặt lại mật khẩu chỉ giữ trong bộ nhớ; không đổi schema và không migration `db.json`.

## 1. OTP đăng ký / đăng nhập

**Module:** `server/otp.cjs`.

- Phiên OTP chỉ nằm trong bộ nhớ, giống phiên đăng nhập. Không ghi `db.json`, không đi qua `store.transact`, mất khi restart.
- Mã gồm 6 chữ số, sinh bằng `crypto.randomInt`. Server chỉ lưu `sha256(challengeId:code)` và so sánh bằng `timingSafeEqual`.
- Mặc định:
  - Mã hết hạn sau 5 phút.
  - Sai 5 lần thì khóa phiên; muốn tiếp tục phải gửi lại mã.
  - Gửi lại mã phải chờ 30 giây; tối đa 3 lần.
  - Gửi lại thì mã cũ mất hiệu lực. Tạo phiên mới cho cùng email và mục đích thì phiên cũ bị hủy.
- Bấm xác nhận hai lần với cùng mã thì nhận lại đúng kết quả lần đầu; không tạo trùng tài khoản hay phiên.
- `createApp(store)` dùng hộp thư demo: in mã ra console server; chỉ ở `--test-mode` (hoặc `OTP_DEV_OUTBOX=1`) mới mở `GET /__dev/outbox`.
- `npm run server` gửi OTP email đăng ký/đăng nhập qua Gmail API bằng OAuth 2.0. Nếu gửi thất bại, request báo lỗi và không kích hoạt mã mới. OTP phone của ngân hàng demo vẫn là mô phỏng nội bộ, không gửi SMS thật.
- Sau khi OTP đăng nhập thành công, tài khoản không phải admin nhận cookie `techmobile_remember` 30 ngày (`HttpOnly`, `SameSite=None; Secure` trên HTTPS production). Cookie chỉ lưu token ngẫu nhiên; server chỉ lưu SHA-256 digest trong bộ nhớ, không ghi token vào database. Cookie hết hạn, bị xóa hoặc server restart thì lần đăng nhập kế tiếp yêu cầu OTP.
- Cookie chỉ được dùng để bỏ qua OTP cho đúng user và role đã xác thực. Admin luôn phải OTP trong server đang chạy, kể cả khi `OTP_LOGIN=off`, và không bao giờ được cấp cookie ghi nhớ; chế độ `createApp(store)` mặc định tắt OTP vẫn giữ nguyên cho fixture/test cũ.
- Đăng nhập frontend gửi cookie credentials. CORS chỉ cho credentialed requests từ origin được khai báo trong `CORS_ORIGIN`; khi wildcard ở môi trường phát triển, chỉ origin loopback được phép credentials.

**Các endpoint:**

| Endpoint | Ghi chú |
|---|---|
| `POST /auth/register/start` | Chuẩn hóa và kiểm tra dữ liệu, báo trùng email/username **trước khi** gửi mã. Mật khẩu được băm ngay ở bước này |
| `POST /auth/register/verify` | Tạo tài khoản trong transaction với mã thao tác `register-otp:<challengeId>`; kiểm trùng lại để chống race; ghi `emailVerifiedAt` |
| `POST /auth/register` (cũ) | Khi bật OTP đăng ký thì trả 410, để không có đường tạo tài khoản bỏ qua bước xác thực email |
| `POST /auth/login` | Sai mật khẩu thì 401, không gửi mã. Cookie ghi nhớ hợp lệ bỏ OTP cho user không phải admin; Admin luôn đi qua OTP trong server |
| `POST /auth/login/verify` | Kiểm tra lại tài khoản có bị khóa không rồi mới tạo phiên; OTP thành công cấp cookie ghi nhớ 30 ngày cho user không phải admin |
| `POST /auth/otp/resend` | `{ challengeId, purpose: 'register' \| 'login' \| 'password-reset' }`; khôi phục mật khẩu chờ 60 giây giữa các lần gửi |

**Cấu hình:** `createApp(store, options)` mặc định **tắt** OTP, để test và fixture cũ giữ nguyên hành vi. `npm run server` bật theo biến môi trường:

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `OTP_REGISTER` | `1` | Bật OTP khi đăng ký |
| `OTP_LOGIN` | `all` | `off` \| `customer` \| `all` |
| `OTP_TTL` | `300` | Thời gian sống của mã (giây) |
| `OTP_RESEND_COOLDOWN` | `30` | Thời gian chờ gửi lại (giây) |
| `OTP_LOG` | `1` | In mã ra console |
| `OTP_DEV_OUTBOX` | `0` | Mở hộp thư `/__dev/outbox` |
| `GMAIL_OAUTH_CLIENT_ID` | — | OAuth client ID từ Google Cloud; bắt buộc khi bật OTP đăng ký/đăng nhập hoặc Admin OTP |
| `GMAIL_OAUTH_CLIENT_SECRET` | — | OAuth client secret; giữ bí mật |
| `GMAIL_OAUTH_REFRESH_TOKEN` | — | Refresh token có scope `gmail.send`; giữ bí mật |
| `GMAIL_ACCOUNT_EMAIL` | — | Gmail đã cấp OAuth và được dùng làm địa chỉ gửi OTP |

Không ghi các biến bí mật vào Git. Gmail API sử dụng HTTPS, không cần domain riêng; OAuth consent screen ở chế độ Testing có thể làm refresh token hết hạn sau 7 ngày. Cấu hình Render được hướng dẫn tại [`RENDER_DEPLOY.md`](./RENDER_DEPLOY.md).

## 2. Quên mật khẩu

- Trang đăng nhập có liên kết tới `/forgot-password`.
- `POST /auth/password-reset/start` luôn trả cùng thông báo và cấu trúc phản hồi, không trả email đã che hoặc thông tin tài khoản. Nếu email không tồn tại, challenge giả không gắn user được tạo nhưng không gửi thư; vì vậy API không xác nhận email nào có tài khoản.
- OTP khôi phục dùng Gmail API/OAuth hiện có, hết hạn sau 5 phút, tối đa 5 lần nhập sai, chờ 60 giây khi gửi lại; mã cũ mất hiệu lực khi gửi lại. OTP được hash trong bộ nhớ và không dùng lại được sau xác thực.
- `POST /auth/password-reset/verify` chỉ sau OTP hợp lệ mới cấp quyền đặt lại mật khẩu ngẫu nhiên, có hạn 10 phút; server chỉ lưu hash quyền này.
- `POST /auth/password-reset/complete` bắt buộc quyền hợp lệ, kiểm tra mật khẩu mới/nhập lại ở backend, hash bằng scrypt rồi lưu qua transaction. Quyền chỉ dùng một lần; các phiên đăng nhập đang hoạt động của user bị thu hồi.
- OTP chưa đúng, hết hạn, gửi lại quá sớm, thiếu quyền đặt lại hoặc dùng lại quyền đều bị backend từ chối. Frontend chỉ chuyển sang bước nhập mật khẩu sau xác thực thành công.

## 3. Mật khẩu và hồ sơ

- `server/passwords.cjs` băm mật khẩu bằng scrypt có salt (không thêm dependency).
- Mật khẩu demo cũ dạng chữ thường vẫn đăng nhập được, và được băm lại ở lần đăng nhập thành công đầu tiên khi chạy `npm run server`. Tùy chọn này là `upgradeLegacyPasswords` và tắt trong `createApp` mặc định, vì test yêu cầu thao tác đăng nhập không ghi dữ liệu.
- API `/users` không trả trường `password` cho bất kỳ vai trò nào, kể cả admin.
  - Admin sửa tài khoản mà để trống mật khẩu thì mật khẩu được giữ nguyên.
  - Đặt mật khẩu mới thì luôn được băm.
- `PUT /auth/profile`: đổi email hoặc mật khẩu phải gửi kèm `currentPassword` đúng. Đổi email thì đặt lại `emailVerifiedAt = null`.

## 4. Thanh toán `BANK_DEMO` qua TechBank Sandbox

TechBank Sandbox là ngân hàng **hư cấu**, ghi rõ "NGÂN HÀNG GIẢ LẬP". Không dùng tên, logo hay giao diện của ngân hàng thật, và chỉ nhận các tài khoản trong `server/sandbox-bank.seed.json`. Trang thanh toán luôn hiện cảnh báo không nhập thông tin ngân hàng thật.

**Phương thức `BANK` (chuyển khoản thủ công) giữ nguyên quy tắc cũ:** staff đánh dấu thủ công. `BANK_DEMO` là phương thức riêng; chủ dự án duyệt ngoại lệ "cổng thanh toán demo" cho riêng phương thức này.

**Luồng:**

```
Checkout (BANK_DEMO) → place: đơn pending, unpaid
  → POST /payments/intents {orderId}          số tiền lấy từ order.totalPrice ở server
  → /pay/:intentId (PaymentSandbox.jsx)
     1. POST /sandbox-bank/intents/:id/login   → bankToken riêng (header X-Sandbox-Bank-Token)
     2. POST .../confirm                       kiểm tra số dư + kiểm tra đơn → gửi OTP tới SĐT
     3. POST .../verify {otp}                  trừ tiền → callback ký HMAC về cửa hàng
  → recordGatewayPayment trong store.transact (mã thao tác bank-callback:<transactionRef>)
```

**Trạng thái giao dịch:** `created → authenticated → otp_sent → succeeded | failed | expired | cancelled | refunded`.

**Quy tắc chống lỗi và xung đột:**

- **Giao dịch:**
  - Mỗi đơn có tối đa một giao dịch thành công.
  - Mở hai tab thì dùng lại giao dịch đang còn hiệu lực.
  - Giao dịch hết hạn sau 15 phút; phiên ngân hàng hết hạn sau 10 phút.
- **Đăng nhập và OTP ngân hàng:**
  - Sai mật khẩu ngân hàng 5 lần thì tạm khóa 15 phút.
  - OTP thanh toán sống 2 phút; sai 3 lần thì giao dịch chuyển `failed`.
  - Bấm xác nhận hai lần không trừ tiền hai lần: có cờ `processing` đặt trước mọi `await`.
  - Lỗi ngân hàng **không dùng 401**, và trang ngân hàng dùng axios client riêng, nên khách không bị đăng xuất khỏi cửa hàng.
- **Callback:**
  - Phải có chữ ký HMAC hợp lệ (`SANDBOX_BANK_SECRET`; nếu không đặt thì sinh ngẫu nhiên mỗi lần chạy).
  - Phải khớp đơn, số tiền và trạng thái. Callback lặp lại chỉ ghi nhận một lần.
  - `recordGatewayPayment` không nằm trong `command()`, nên không gọi được qua `/commands/:action`.
- **Hủy đơn và hoàn tiền:**
  - Đơn bị hủy giữa chừng: cửa hàng từ chối, ngân hàng tự hoàn tiền, giao dịch chuyển `refunded`, đơn giữ `unpaid`.
  - Hủy đơn qua `/commands/cancel` thì các giao dịch đang mở của đơn đó bị hủy theo.
- **Nghiệp vụ đơn hàng:**
  - Đơn `BANK_DEMO` chưa thanh toán thì không chuyển `confirmed → shipping` được; nút "Giao hàng" bị khóa.
  - Staff không đổi tay trạng thái thanh toán của `BANK_DEMO`.
  - Khách không tự hủy đơn đã thanh toán. Staff hủy đơn `BANK_DEMO` đã trả thì đơn được ghi `refundStatus: 'pending'` để hoàn tiền thủ công.
- **Báo cáo:** `paymentHistory.action = 'sandbox-bank-demo-payment'`, nên `reports.cjs` gắn cờ `demo` cho khoản này.
- **Dữ liệu ngân hàng:** số dư, phiên và giao dịch của ngân hàng demo nằm trong bộ nhớ và reset khi restart. Trạng thái paid của đơn thì được lưu trong `db.json`.

## 5. Thanh toán `BANK_SEPAY` bằng SePay/VietQR

`BANK_SEPAY` là phương thức thật độc lập với `BANK` và `BANK_DEMO`.

- Checkout tạo đơn với `paymentStatus='unpaid'`.
- Backend tạo mã thanh toán `TM<orderId>` và URL ảnh VietQR động theo số tiền server của đơn.
- QR không xác nhận thanh toán. Chỉ webhook SePay hợp lệ mới đổi đơn sang `paid`.
- Chỉ admin/staff có quyền quản trị; họ không thể đổi thủ công `BANK_SEPAY`.
- Đơn chưa paid không được chuyển sang giao hàng.
- Khách không thể tự hủy đơn đã paid; staff hủy và ghi `refundStatus='pending'`.

### Biến môi trường

Không hardcode secret hoặc thông tin nhận tiền trong source:

| Biến | Bắt buộc | Ý nghĩa |
|---|---|---|
| `SEPAY_ENABLED` | Có | `1` để bật `BANK_SEPAY` |
| `SEPAY_WEBHOOK_SECRET` | Có | Secret HMAC của webhook |
| `SEPAY_ACCOUNT_NUMBER` | Có | Số tài khoản nhận |
| `SEPAY_BANK_CODE` | Có | Mã ngân hàng cho VietQR |
| `SEPAY_ACCOUNT_NAME` | Không | Tên chủ tài khoản hiển thị |
| `SEPAY_STORE_NAME` | Không | Tên cửa hàng hiển thị trong QR |
| `SEPAY_PAYMENT_PREFIX` | Không | Tiền tố mã đơn, mặc định `TM` |
| `SEPAY_QR_TEMPLATE` | Không | Template VietQR, mặc định `compact` |

Đăng ký webhook công khai:

```text
POST https://<domain-techmobile>/webhooks/sepay
```

Server yêu cầu header `X-SePay-Signature` dạng `sha256=<hex>` và `X-SePay-Timestamp`. Chữ ký được xác minh trên `timestamp + "." + raw JSON body`.

Webhook chỉ ghi paid khi:

- chữ ký hợp lệ;
- `transferType='in'`;
- `accountNumber` khớp tài khoản cấu hình;
- mã thanh toán trích ra đúng `TM<orderId>`;
- `transferAmount` bằng đúng `order.totalPrice`;
- mã giao dịch `id` hoặc `referenceCode` tồn tại.

Các payload trùng `id` SePay được ghi một lần bằng transaction log `inventoryOperations`. Replay hoặc retry không ghi payment history thêm lần nữa.

## 6. Kiểm thử

- `npm test`: `tests/auth-otp.test.cjs`, `tests/forgot-password.test.cjs` và `tests/payment.test.cjs`, cùng toàn bộ test cũ.
- `npm run server:test` + `npm run dev` + `pytest -v`: xem `Testing_README.md`.

## 7. Hạn chế còn lại

- `npm test`: `tests/auth-otp.test.cjs`, `tests/forgot-password.test.cjs` và `tests/payment.test.cjs`, cùng toàn bộ test cũ.
- `npm run server:test` + `npm run dev` + `pytest -v`: xem `Testing_README.md`.

## 6. Hạn chế còn lại

- **OTP:** OTP email của `npm run server` được gửi qua Gmail API; cần OAuth client và refresh token. OTP ngân hàng demo không gửi SMS thật và mã được ghi vào log server.
- **Phạm vi phiên:** phiên OTP, phiên đăng nhập và dữ liệu ngân hàng demo mất khi restart server.
- **Hoàn tiền:** `refundStatus: 'pending'` chỉ là ghi nhận; chưa có màn hình xử lý hoàn tiền.
- **Giới hạn tần suất:** chưa có rate limit theo IP cho đăng nhập/đăng ký/khôi phục; OTP giới hạn theo challenge và ngân hàng demo giới hạn theo tài khoản. Cần rate limit theo IP/email nếu mở dịch vụ công khai rộng rãi.
