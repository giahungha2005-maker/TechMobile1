# Deploy TechMobile1 lên Render

Blueprint [`render.yaml`](../render.yaml) tạo hai dịch vụ: API Node.js và giao diện Vite. Cả hai để `autoDeploy: false`; không tự deploy sau khi push.

## Trước khi tạo dịch vụ

1. Tạo tài khoản Resend, xác minh sender/domain và tạo API key. Không đưa API key vào Git.
2. Trong Render, chọn **New > Blueprint**, kết nối repository `giahungha2005-maker/TechMobile1`, branch `main`, rồi tạo dịch vụ từ `render.yaml`.
3. Điền các biến được Render yêu cầu:
   - API: `DEMO_ADMIN_EMAIL`, `DEMO_ADMIN_PASSWORD` (tối thiểu 8 ký tự), `OTP_FROM_EMAIL`, `RESEND_API_KEY`.
   - Email sender phải được Resend xác minh. Dùng email admin riêng có thể nhận OTP.
4. Deploy API trước rồi Static Site. Nếu URL Render khác `techmobile1-api.onrender.com` hoặc `techmobile1-web.onrender.com`, cập nhật `VITE_API_URL` ở Static Site và `CORS_ORIGIN` ở API cho đúng URL HTTPS, sau đó deploy lại cả hai.

## Dữ liệu demo và giới hạn

`npm run prepare:demo-db` đọc `db.json` nhưng chỉ tạo `db.demo.json`; không sửa nguồn. Bản seed chỉ giữ catalog, coupon và số máy đang available, gán IMEI demo mới, bỏ users/orders/reviews/warranty/claim/nhật ký/giá vốn/phiếu nhập, rồi tạo một tài khoản admin có mật khẩu băm. API chạy với `DB_FILE=db.demo.json`.

Render Free không đảm bảo lưu file JSON giữa các lần restart/redeploy; dữ liệu đăng ký, đơn và thay đổi quản trị có thể mất. Build/deploy mới tạo lại seed từ `db.json`. Đây phù hợp cho demo, không phải lưu trữ dữ liệu thật. Muốn dữ liệu bền vững cần dịch vụ lưu trữ bền vững và kế hoạch backup riêng.

Email OTP đăng ký/đăng nhập dùng Resend. OTP ngân hàng demo là mô phỏng nội bộ, không gửi SMS thật. `BANK` vẫn được xác nhận thủ công; chỉ callback HMAC của `BANK_DEMO` đánh dấu đã thanh toán.
