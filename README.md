# SMART INTERACTION — Tương tác số thông minh (MVP)

Nền tảng web cho người tổ chức tạo hoạt động tương tác (trắc nghiệm,
khảo sát, bình chọn, hỏi đáp, điểm danh QR) và người tham gia quét mã QR
hoặc nhập mã để tham gia, không cần cài ứng dụng.

Nhóm: Cao Duy Anh, Nguyễn Quyết Sơn, Nguyễn Thị Thu Hiên, Đỗ Duy Phước,
Tạ Tiến Đạt — Cao đẳng TT&MMT K16C, Trường CĐ Kỹ thuật – Công nghệ Vĩnh Phúc.

## Công nghệ

- Backend: Node.js + Express
- Frontend: HTML/CSS/JS thuần trong `public/` (không cần build)
- Database: MongoDB Atlas qua `MONGODB_URI` (driver `mongodb` chính thức).
  Chưa có `MONGODB_URI` thì tự chạy bằng bộ nhớ tạm (mất dữ liệu khi restart).
- QR: thư viện `qrcode`; biểu đồ: Chart.js qua CDN.

## Chạy local

```bash
npm install
npm start
# Mo http://localhost:3000
```

Biến môi trường (không bắt buộc khi chạy thử):

| Biến | Mô tả |
| --- | --- |
| `PORT` | Cổng chạy (mặc định 3000; Render tự cấp) |
| `MONGODB_URI` | Connection string MongoDB Atlas, dạng `mongodb+srv://<user>:<password>@<cluster>/?...`. Không có = dùng bộ nhớ tạm |
| `JWT_SECRET` | Khóa ký token đăng nhập. Không có = tự sinh mỗi lần khởi động |

## API chính

- `GET /api/health` — kiểm tra server (trả 200)
- `POST /api/auth/register`, `POST /api/auth/login` — tài khoản admin
- `GET/POST/PUT/DELETE /api/activities` — CRUD hoạt động (cần đăng nhập)
- `GET/POST /api/activities/:id/questions` — câu hỏi
- `GET /api/activities/:id/qr` — ảnh PNG mã QR của link tham gia
- `GET /api/join/:code` — xem hoạt động theo mã (không cần đăng nhập)
- `POST /api/activities/:id/responses` — nộp đáp án (chặn nộp trùng 1 trình duyệt)
- `GET /api/activities/:id/results` — thống kê kết quả (admin)
- `POST/GET /api/activities/:id/attendance` — điểm danh

## Deploy Render

Push code lên nhánh `main`, Render service `duan_qr` tự deploy lại.
Vào tab Environment của service thêm `MONGODB_URI` (MongoDB Atlas) và
`JWT_SECRET`. File `render.yaml` ở gốc repo mô tả cấu hình service.
