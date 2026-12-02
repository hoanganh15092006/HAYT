# HAYT — YT Pro Suite (Chrome Extension Manifest V3)

Tiện ích mở rộng trình duyệt Chrome (**Manifest V3**) mang lại trọn bộ trải nghiệm YouTube cao cấp trên cả `youtube.com` và `music.youtube.com`.

## Tính năng nổi bật
- **Xem không quảng cáo & Ẩn gạ mua gói**: Lọc sạch dữ liệu quảng cáo từ `ytInitialPlayerResponse`, `ytInitialData`, `/youtubei/v1/*`, tự gỡ popup anti-adblock và ẩn các banner/hộp thoại mời chào (`ytd-mealbar-promo-renderer`).
- **Phát nền & Không tự dừng (Background Play / NonStop)**: Giữ nhạc/video phát liên tục khi chuyển tab hoặc thu nhỏ trình duyệt; tự động gia hạn trạng thái hoạt động và xác nhận hộp thoại *"Video đã tạm dừng. Tiếp tục xem?"*.
- **Cửa sổ nổi Picture-in-Picture (PiP)**: Tích hợp nút PiP trực tiếp ngay trên thanh điều khiển góc dưới phải của trình phát YouTube, hỗ trợ phím tắt nhanh `Alt + P` hoặc bấm mở từ Popup.
- **Tự động khoá độ phân giải cao (Auto HD / 2K / 4K)**: Tự động chọn mức chất lượng tối đa có sẵn theo cấu hình (`1080p`, `1440p`, `4K` hoặc `Max`) ngay khi mở video.
- **Tốc độ phát nhanh & Khuếch đại âm lượng đến 200%**: Chỉnh nhanh tốc độ `1x` – `3x` và tăng âm lượng vượt mức 100% bằng Web Audio `GainNode` cho các video thu âm nhỏ.
- **Hẹn giờ ngủ (Sleep Timer)**: Tự động tạm dừng phát trên YouTube sau `15 / 30 / 45 / 60 phút`.

## Cấu trúc thư mục
```text
├── manifest.json            # Cấu hình Chrome Extension Manifest V3
├── background.js            # Service Worker quản lý bộ đếm & hẹn giờ ngủ (chrome.alarms)
├── icons/                   # Bộ biểu tượng 16x16, 48x48, 128x128
├── scripts/
│   ├── main-engine.js       # Nhân xử lý MAIN world (AdBlock payload, PiP, NonStop, Auto-HD, Audio)
│   └── isolated-bridge.js   # Cầu nối đồng bộ cấu hình thời gian thực
├── styles/
│   └── pro-cosmetic.css     # Bộ lọc giao diện CSS & huy hiệu PRO
└── popup/
    ├── popup.html           # Giao diện bảng điều khiển
    ├── popup.css
    └── popup.js
```

## Hướng dẫn cài đặt

1. Tải mã nguồn về máy (Clone hoặc bấm **Code -> Download ZIP** rồi giải nén):
   ```bash
   git clone https://github.com/hoanganh15092006/HAYT.git
   ```
2. Mở trình duyệt **Google Chrome** (hoặc Edge / Brave / Cốc Cốc), truy cập `chrome://extensions/`.
3. Bật công tắc **Developer mode** (*Chế độ dành cho nhà phát triển*) ở góc trên bên phải.
4. Nhấn nút **Load unpacked** (*Tải tiện ích đã giải nén*) và chọn thư mục vừa tải về.
5. Mở hoặc tải lại (`F5`) tab **YouTube** để trải nghiệm!
