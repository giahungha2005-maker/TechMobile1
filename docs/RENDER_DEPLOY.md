# Deploy TechMobile1 lên Render

Blueprint [`render.yaml`](../render.yaml) tạo một dịch vụ Node.js duy nhất: build giao diện Vite và phục vụ cả frontend lẫn API cùng origin. API được gọi dưới tiền tố `/api`, giúp cookie ghi nhớ đăng nhập hoạt động ổn định hơn trên Safari/iPhone. `autoDeployTrigger: 'off'`; dịch vụ không tự deploy sau khi push.

## Trước khi tạo dịch vụ

1. Tạo Google Cloud project và bật **Gmail API**. Cấu hình OAuth consent screen, thêm Gmail gửi OTP làm test user, rồi tạo OAuth client kiểu Web application với redirect URI `https://developers.google.com/oauthplayground`.
2. Mở [Google OAuth Playground](https://developers.google.com/oauthplayground), vào cài đặt (biểu tượng bánh răng), chọn dùng OAuth credentials riêng và nhập Client ID/Client Secret. Ở Step 1 cấp scope `https://www.googleapis.com/auth/gmail.send` cho đúng Gmail gửi OTP; ở Step 2 đổi authorization code lấy token và sao chép `refresh_token`.
3. Trong Render, chọn **New > Blueprint**, kết nối repository `giahungha2005-maker/TechMobile1`, branch `main`, rồi tạo dịch vụ từ `render.yaml`.
4. Điền các biến được Render yêu cầu cho dịch vụ `techmobile1-api`: `DEMO_ADMIN_EMAIL`, `DEMO_ADMIN_PASSWORD` (tối thiểu 8 ký tự), `GMAIL_ACCOUNT_EMAIL`, `GMAIL_OAUTH_CLIENT_ID`, `GMAIL_OAUTH_CLIENT_SECRET`, `GMAIL_OAUTH_REFRESH_TOKEN`.
   - `GMAIL_ACCOUNT_EMAIL` phải là tài khoản Gmail đã cấp OAuth; email admin nên là hộp thư có thể nhận OTP.
5. Deploy dịch vụ `techmobile1-api` từ commit mới nhất trên `main`. Dịch vụ này build frontend với `VITE_API_URL=/api`, sau đó phục vụ ứng dụng tại `https://techmobile1-api.onrender.com`. Sau khi xác minh URL mới hoạt động, dùng URL này trên điện thoại; Static Site cũ `techmobile1-web.onrender.com` vẫn là origin khác và không được dùng để kiểm tra cookie ghi nhớ. Blueprint không tự deploy sau khi push.

Nếu đang có Static Site `techmobile1-web` từ cấu hình cũ, đừng xóa nó trước khi xác minh dịch vụ gộp hoạt động. Chỉ cần chuyển sang URL của dịch vụ gộp; sau đó có thể tắt Static Site cũ trong Render.

OAuth client secret và refresh token là bí mật: chỉ nhập trực tiếp vào biến môi trường Render, không đưa vào Git hoặc chat. Với OAuth consent screen ở trạng thái Testing, Google có thể làm refresh token hết hạn sau 7 ngày; khi đó cần cấp lại token. Việc mở ứng dụng OAuth cho người dùng ngoài danh sách test có thể yêu cầu Google xác minh ứng dụng.

## Dữ liệu demo và giới hạn

`npm run prepare:demo-db` đọc `db.json` nhưng chỉ tạo `db.demo.json`; không sửa nguồn. Bản seed chỉ giữ catalog, coupon và số máy đang available, gán IMEI demo mới, bỏ users/orders/reviews/warranty/claim/nhật ký/giá vốn/phiếu nhập, rồi tạo một tài khoản admin có mật khẩu băm. API chạy với `DB_FILE=db.demo.json`.

Render Free không đảm bảo lưu file JSON giữa các lần restart/redeploy; dữ liệu đăng ký, đơn và thay đổi quản trị có thể mất. Build/deploy mới tạo lại seed từ `db.json`. Đây phù hợp cho demo, không phải lưu trữ dữ liệu thật. Muốn dữ liệu bền vững cần dịch vụ lưu trữ bền vững và kế hoạch backup riêng.

Email OTP đăng ký/đăng nhập dùng Gmail API qua HTTPS (không cần mua domain và không dùng SMTP). Gmail có giới hạn gửi; đây là cấu hình phù hợp demo, không cam kết gửi khối lượng lớn. OTP ngân hàng demo là mô phỏng nội bộ, không gửi SMS thật. `BANK` vẫn được xác nhận thủ công; chỉ callback HMAC của `BANK_DEMO` đánh dấu đã thanh toán.
