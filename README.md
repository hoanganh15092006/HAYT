# HAYT — YT Pro Suite v2.0 (Ultra-Light Zero-Lag Edition)

Tiện ích mở rộng trình duyệt Chrome (**Manifest V3**) mang lại trọn bộ trải nghiệm YouTube cao cấp trên cả `youtube.com` và `music.youtube.com` với kiến trúc **Zero-Lag (~0% CPU, không quét DOM)**.

## Kiến trúc hiệu năng v2.0 (Ultra-Light)
- **Tầng mạng C++ gốc (`declarativeNetRequest`)**: Chặn trực tiếp các luồng telemetry quảng cáo (`/api/stats/ads`, `/ptracking`, `/pagead/adview`) ngay trong nhân C++ của Chrome (0ms JS) mà không chạm vào bẫy kiểm tra anti-adblock.
- **Lọc dữ liệu trực tiếp `O(1)` không đệ quy**: Xoá thẳng các nhánh `adPlacements`, `playerAds`, `adSlots` và các thẻ tài trợ theo đường dẫn cố định (không dùng đệ quy sâu, không cấp phát `Object.keys` / `WeakSet`, không gây dừng khung hình do Garbage Collector).
- **0% CPU khi cuộn & xem video**: Loại bỏ hoàn toàn `MutationObserver` toàn trang (`subtree: true`). Chỉ theo dõi thuộc tính `class` trên duy nhất thẻ `#movie_player` và lắng nghe sự kiện gốc `iron-overlay-opened` / `yt-navigate-finish`.
- **Service Worker tự ngủ 0MB RAM**: Lưu bộ đếm theo phiên trên `chrome.storage.session` và gom lô báo cáo (batch 3 giây), cho phép background worker ngủ hoàn toàn khi xem video.

## Tính năng nổi bật
- **Xem không quảng cáo & Ẩn gạ mua gói**: Lọc sạch dữ liệu quảng cáo từ `ytInitialPlayerResponse`, `ytInitialData`, `/youtubei/v1/*`, tự gỡ popup anti-adblock và ẩn các banner/hộp thoại mời chào (`ytd-mealbar-promo-renderer`).
- **Phát nền & Không tự dừng (Background Play / NonStop)**: Giữ nhạc/video phát liên tục khi chuyển tab hoặc thu nhỏ trình duyệt; tự động gia hạn trạng thái hoạt động và xác nhận hộp thoại *"Video đã tạm dừng. Tiếp tục xem?"*.
- **Cửa sổ nổi Picture-in-Picture (PiP)**: Nút PiP trực tiếp trên thanh điều khiển góc dưới phải của trình phát YouTube, phím tắt nhanh `Alt + P` hoặc bật từ Popup.
- **Tự động khoá độ phân giải cao (Auto HD / 2K / 4K)**: Tự chọn chất lượng tối đa sẵn có (`1080p`, `1440p`, `4K` hoặc `Max`) ngay khi mở video.
- **Tốc độ phát nhanh (`1x` – `3x`) & Khuếch đại âm lượng đến `200%`** (khởi tạo lười `AudioContext` chỉ khi nâng trên `100%`).
- **Hẹn giờ ngủ (Sleep Timer)**: Tự động tạm dừng phát sau `15 / 30 / 45 / 60 phút`.

## Hướng dẫn cài đặt
1. Tải mã nguồn về máy:
   ```bash
   git clone https://github.com/hoanganh15092006/HAYT.git
   ```
2. Mở trình duyệt **Google Chrome** (hoặc Edge / Brave / Cốc Cốc), truy cập `chrome://extensions/`.
3. Bật **Developer mode** (*Chế độ dành cho nhà phát triển*) ở góc trên bên phải.
4. Nhấn **Load unpacked** (*Tải tiện ích đã giải nén*) — hoặc nếu đã cài bản cũ thì chỉ cần bấm nút **Reload (⟳)** trên thẻ tiện ích!
