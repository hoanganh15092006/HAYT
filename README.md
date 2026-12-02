# HAYT — YT Pro Lite v3.0 (Player-Only Ultra-Light Edition)

Tiện ích Chrome (**Manifest V3**) siêu nhẹ chuyên biệt **chỉ xử lý bên trong khung phát video (`#movie_player`)**, không can thiệp vào luồng mạng hay giao diện xung quanh trang YouTube để đạt độ mượt 100% như trình duyệt gốc.

## Vì sao v3.0 Lite hoàn toàn không gây lag?
1. **Không chặn mạng (`0` lỗi `ERR_BLOCKED_BY_CLIENT`)**: YouTube có cơ chế tự làm trễ/giật khung hình khi phát hiện trình chặn mạng chặn `/pagead/` hoặc `/api/stats/ads`. Bản v3.0 không dùng luật chặn mạng nên YouTube không bao giờ kích hoạt chế độ phạt hiệu năng.
2. **Không hook `JSON.parse`, `fetch` hay biến toàn cục**: Không chạm vào quá trình tải dữ liệu Polymer, bình luận hay cuộn trang của YouTube; nạp ở chế độ `document_idle`.
3. **Chỉ tác động lên đúng `#movie_player` (~10KB tổng dung lượng)**: CSS không dùng `:has()`, không ẩn hay tính toán lại bố cục các thẻ quảng cáo ngoài trang chủ/thanh bên.

## Tính năng tích hợp
- **Bỏ qua tức thì quảng cáo trong khung chiếu video (`#movie_player`)**: Tự tắt tiếng quảng cáo, tua kịch kim và bấm nút Skip trong tích tắc.
- **Phát nền & Nghe nhạc không tự dừng (NonStop)** trên `youtube.com` và `music.youtube.com`.
- **Cửa sổ nổi Picture-in-Picture (PiP)**: Nút trên thanh phát video hoặc phím tắt `Alt + P`.
- **Tự chọn độ phân giải cao (`1080p / 2K / 4K`)**, chỉnh tốc độ phát (`1x` – `3x`), khuếch đại âm lượng đến `200%` và **Hẹn giờ ngủ**.

## Lưu ý quan trọng khi cài đặt (`chrome://extensions/`)
- Hãy **gỡ hoặc tắt tất cả các extension chặn quảng cáo YouTube khác** (kể cả bản thử nghiệm cũ ở thư mục `addblock` ngoài nếu bạn từng nạp) vì bật 2 trình chặn cùng lúc trên YouTube sẽ gây xung đột và bị YouTube phạt làm chậm trang!
- Bấm nút **Reload (⟳)** trên thẻ **YT Pro Lite** trong `chrome://extensions/` rồi nhấn `Ctrl + F5` trên tab YouTube.
