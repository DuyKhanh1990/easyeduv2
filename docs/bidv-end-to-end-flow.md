# Luồng BIDV từ tạo QR đến gạch nợ

**Phạm vi:** Luồng thanh toán hóa đơn qua Virtual Account/VietQR đang chạy qua
`easyeduv2.easyedu.vn` và được định tuyến đến trung tâm sở hữu cấu hình BIDV.
Tài liệu mô tả code hiện tại cùng kết quả kiểm tra production ngày 09/12/2026.

## 1. Sơ đồ tổng thể

```text
Nhân viên mở QR tại Mona
  → Mona tạo/lấy Virtual Account (VA) của hóa đơn hoặc đợt
  → QR trỏ tới VA; nội dung chuyển khoản chứa mã VA

Ứng dụng ngân hàng của khách
  → BIDV gọi POST /api/bidv/getbill trên easyeduv2
  → easyeduv2 kiểm tra IP BIDV, tra service_id trong registry
  → easyeduv2 forward request có chữ ký tới Mona
  → Mona kiểm tra chữ ký nghiệp vụ, tra hóa đơn và trả thông tin bill
  → easyeduv2 trả nguyên kết quả cho BIDV

Khách xác nhận chuyển khoản
  → BIDV gọi POST /api/bidv/paybill trên easyeduv2
  → easyeduv2 kiểm tra IP BIDV, tra service_id và forward tới Mona
  → Mona kiểm tra chữ ký, giao dịch, VA và số tiền
  → Mona cập nhật hóa đơn/đợt thanh toán, ghi sổ và trả kết quả
  → easyeduv2 trả nguyên kết quả cho BIDV
```

QR được quét **chỉ kích hoạt GETBILL để truy vấn hóa đơn**. Chỉ sau khi ngân
hàng hoàn tất thanh toán BIDV mới gửi PAYBILL để thông báo và gạch nợ.

## 2. Địa chỉ và IP theo chiều kết nối

### BIDV gọi vào đối tác

- Domain callback dùng chung: `https://easyeduv2.easyedu.vn`
- GETBILL: `POST /api/bidv/getbill`
- PAYBILL: `POST /api/bidv/paybill`
- Port công khai: `443`
- Chỉ cho phép IP nguồn BIDV đã cung cấp:
  - `203.201.56.254`
  - `203.201.58.254`
  - `203.201.59.254`
  - `203.201.59.251`
  - `203.201.59.252`

Hai callback đều kiểm tra cùng allowlist. Không thêm IP nội bộ như `10.42.x.x`
hoặc `172.16.0.220` vào allowlist.

### Đối tác gọi BIDV

BIDV yêu cầu phía đối tác cung cấp/đăng ký thông tin IP gọi ra:

- `203.201.56.114`
- `203.201.58.114`
- `203.201.59.114`
- Domain đích: `openapi.bidv.com.vn`
- Port đích: `443`

Đây là chiều **hệ thống đối tác → BIDV**, không phải IP nguồn cần cho phép ở
callback GETBILL/PAYBILL. Việc dùng đúng IP egress phải được cấu hình tại hạ
tầng mạng; middleware ứng dụng không thể gán IP public egress.

## 3. Cấu hình theo cấp hệ thống và cơ sở

### Cấu hình hệ thống

Super Admin quản lý cấu hình BIDV dùng chung tại `/api/system-settings/bidv`,
bao gồm môi trường UAT/Production, client ID/secret, khóa đối xứng, chứng thư
công khai, private key và timeout/retry. Các trường bí mật được mã hóa khi lưu;
API đọc thông thường chỉ trả trạng thái đã có và giá trị che một phần.

Môi trường trong code:

- UAT: `https://bidv.net:9303/bidvorg/service`
- Production: `https://openapi.bidv.com.vn/bidv/service`

OAuth client-credentials hiện được dùng trong chức năng kiểm tra kết nối hệ
thống. Một số hàm OpenAPI như tạo VA, inquiry và reconciliation trong
`bidv.service.ts` vẫn là phần chưa triển khai; chúng không nằm trên đường xử lý
callback GETBILL/PAYBILL mô tả ở đây.

### Cấu hình từng cơ sở

Mỗi cơ sở cấu hình `serviceId`, `secretCode`, `merchantId`, `vaPrefix`, tài khoản
nhận và tên chủ tài khoản. `secretCode` và `merchantId` được mã hóa trong DB.
Khi lưu cấu hình có `serviceId`, hệ thống đăng ký/cập nhật tuyến `serviceId →
centerId + centerUrl` ở shared gateway.

`serviceId` dùng để chọn cấu hình cơ sở; `customer_id` từ BIDV được ghép với
`vaPrefix` để tìm VA. Ví dụ dạng logic: `VA code = vaPrefix + customer_id`.

## 4. Tạo VA và nội dung QR

Endpoint nội bộ có xác thực `/api/bidv/virtual-account` hỗ trợ:

- `invoiceId`: một VA riêng cho hóa đơn, tạo lười khi mở QR lần đầu.
- `scheduleId`: một VA riêng cho đợt thanh toán.
- `studentId`: VA học viên kiểu cũ để tương thích dữ liệu/luồng cũ.

VA hóa đơn và VA đợt dùng sequence để tạo hậu tố số; VA đã tạo được dùng lại.
Mã VA, hóa đơn/đợt và cơ sở được lưu để callback tìm đúng chứng từ.

QR VietQR được tạo từ mã ngân hàng BIDV và mã VA. Nội dung chuyển khoản cũng
chứa mã VA để BIDV gửi lại trong `customer_id`; số tiền và tên người nhận được
đưa vào URL QR khi có cấu hình. Tài khoản chuyên thu lưu trong cấu hình là thông
tin nội bộ BIDV, không thay thế mã VA trong nội dung đối soát callback.

## 5. Bảo vệ IP tại ingress và ứng dụng

Ứng dụng Express bật `trust proxy` một hop. Middleware production lấy
`req.ip` (fallback `req.socket.remoteAddress`), chuẩn hóa IPv4-mapped IPv6 rồi
so sánh với đúng năm IP BIDV ở trên. Request ngoài danh sách trả HTTP `403`,
`result_code: "403"`.
Trong môi trường không phải production, middleware bỏ qua allowlist để phục vụ
phát triển; hành vi này không áp dụng cho production.

Nguyên nhân sự cố trước đây là Service ingress-nginx trên k3s dùng
`externalTrafficPolicy: Cluster`, khiến địa chỉ nguồn bị SNAT thành IP nội bộ
trước khi tới ứng dụng. Hạ tầng đã đổi sang `externalTrafficPolicy: Local` để
giữ IP nguồn và chuyển qua `X-Forwarded-For`.

Log production sau thay đổi xác nhận:

- `remote` của socket: `10.42.0.8` (địa chỉ kết nối nội bộ ingress → app).
- `req.ip`, `X-Forwarded-For`, `X-Real-IP`: `203.201.56.254`.
- IP được middleware kiểm tra là IP công khai BIDV, không phải IP nội bộ.

Nếu có 403, đối chiếu `[BIDV_DEBUG]` và `[BIDV_IP_ALLOWLIST] Rejected request`.
Không mở rộng allowlist bằng IP private; kiểm tra `externalTrafficPolicy`,
header proxy và `trust proxy`/`req.ip` trước.

## 6. Định tuyến từ easyeduv2 tới trung tâm

Shared gateway tra `gateway_registry` theo provider `bidv` và `service_id`.

- Nếu registry trỏ tới chính instance hiện tại, gateway gọi handler tại chỗ.
- Nếu registry trỏ tới trung tâm khác, gateway forward nguyên body tới
  `/api/bidv/getbill` hoặc `/api/bidv/paybill` của trung tâm đó.

Request nội bộ được ký HMAC-SHA256 bằng `BIDV_GATEWAY_SHARED_SECRET`; chữ ký
gắn với timestamp, method, path và body. Timestamp chỉ được chấp nhận trong cửa
sổ 5 phút. Mona xác minh chữ ký trước khi nhận request như trusted forward.
Header nguồn đơn lẻ không đủ để xác thực. Sau xác thực gateway, Mona vẫn chạy
kiểm tra checksum BIDV và toàn bộ nghiệp vụ hóa đơn.

`BIDV_SHARED_GATEWAY_URL` chọn host shared gateway; nếu không đặt, code mặc định
`https://easyeduv2.easyedu.vn`. Mỗi trung tâm phải có cấu hình BIDV riêng và
shared secret khớp với gateway để nhận forward đã ký.

## 7. GETBILL — tra cứu hóa đơn

1. BIDV gửi `service_id`, `customer_id`, `checksum` tới GETBILL.
2. easyeduv2 kiểm tra IP BIDV trước khi tra registry.
3. Gateway định tuyến theo `service_id` và chuyển request sang Mona nếu đó là
   trung tâm sở hữu tuyến.
4. Handler Mona tra `bidv_location_configs` theo `service_id`, giải mã
   `secretCode`, ghép `vaPrefix + customer_id` và kiểm tra checksum.
5. Hệ thống tìm VA rồi trả bill theo loại VA:
   - VA hóa đơn: trả hóa đơn còn phải thu.
   - VA đợt: trả đúng đợt chưa thanh toán.
   - VA học viên kiểu cũ: tìm các hóa đơn chưa thanh toán của học viên.
6. Response gồm `result_code`, `customer_id`, `bill_id`, `total_amount` và danh
   sách bill theo kỳ; gateway chuyển nguyên response về BIDV.

Checksum GETBILL trong code:

```text
Base64(HMAC_SHA256(key=secretCode,
                   message=secretCode + "|" + service_id + "|" + customer_id))
```

GETBILL hiện không còn ngoại lệ cho IP ngoài allowlist chỉ vì request có
checksum. IP và checksum là hai lớp kiểm tra riêng.

## 8. PAYBILL — nhận tiền và gạch nợ

1. Sau khi khách thanh toán, BIDV gửi `service_id`, `customer_id`, `trans_id`,
   `amount`, `checksum` và tùy chọn `bill_id`, ngày giờ/người gửi.
2. easyeduv2 kiểm tra cùng allowlist IP, tra registry và forward nguyên body tới
   Mona bằng request HMAC nội bộ.
3. Handler Mona giải mã `secretCode`, dựng VA và xác minh checksum:

```text
Base64(HMAC_SHA256(key=secretCode,
                   message=secretCode + "|" + trans_id + "|" + amount))
```

4. Nghiệp vụ tra VA, kiểm tra giao dịch lặp và xác nhận số tiền:
   - VA hóa đơn: hóa đơn lấy từ `invoiceId` gắn với VA; số tiền phải bằng số
     tiền còn phải thu. `bill_id` sai lệch được log cảnh báo nhưng không thay
     đổi nguồn ánh xạ VA.
   - VA đợt: số tiền phải khớp đúng đợt; hệ thống gạch đợt và tính lại trạng
     thái hóa đơn cha.
   - VA học viên cũ: tìm hóa đơn phù hợp theo học viên, mã bill và số tiền.
5. Khi hợp lệ, hệ thống cập nhật trạng thái đã thanh toán, ghi `trans_id` để
   chống xử lý lặp, tạo mã phiếu thu/đối soát, cập nhật lịch thanh toán và ghi
   giao dịch ví học phí khi áp dụng. Thông báo và cập nhật realtime chạy sau
   commit; lỗi thông báo không làm đảo ngược kết quả thanh toán.
6. Mona trả `result_code: "000"` khi xử lý thành công; easyeduv2 trả response
   đó về BIDV.

## 9. Mã kết quả thường gặp

| Mã | Ý nghĩa |
|---|---|
| `000` | Thành công |
| `001` | Thiếu tham số bắt buộc/checksum |
| `004` | Checksum không hợp lệ |
| `006` | Service ID không đúng hoặc không có tuyến |
| `011` | Không tìm thấy khách hàng/VA |
| `012` | Không có hóa đơn cần thanh toán hoặc đã trả |
| `021` | Không tìm thấy hóa đơn |
| `022` | Số tiền không khớp |
| `023` | Giao dịch lặp hoặc hóa đơn/đợt đã gạch nợ |
| `031` | Lỗi hệ thống, cấu hình hoặc forward |
| HTTP `403` | IP callback không nằm trong allowlist |

HTTP status và `result_code` là hai lớp khác nhau: callback hợp lệ có thể trả
HTTP 200 với mã nghiệp vụ khác `000`.

## 10. Đọc log để xác nhận

### Log easyeduv2

- `[BIDV_DEBUG]`: kiểm tra `ip`, `xff`, `xreal`; `ip` cần là một trong năm IP
  BIDV được phép.
- `[BIDV_IP_ALLOWLIST] Rejected request`: request bị chặn trước khi tra tuyến.
- `[BIDV_GW] ... getbill/paybill ... center=... status=200`: gateway đã tìm
  đúng trung tâm và nhận response.
- `POST /api/bidv/getbill` hoặc `POST /api/bidv/paybill`: xem HTTP status và
  response `result_code`.

### Log Mona

- `[BIDV_GETBILL]`: cấu hình service, VA, checksum và hóa đơn được truy vấn.
- `[BIDV_PAYBILL]`: checksum, VA, số tiền, giao dịch và mã kết quả xử lý.
- `[BIDV_GW] ... trusted forward`: request đến từ shared gateway và đã xác
  thực chữ ký nội bộ.

### Lần kiểm thử đã xác nhận

Log production ngày 09/12/2026 cho thấy ingress socket vẫn có IP nội bộ
`10.42.0.8`, nhưng `req.ip`, `X-Forwarded-For` và `X-Real-IP` là
`203.201.56.254`. GETBILL và PAYBILL đều được định tuyến tới Mona, trả HTTP
200 và `result_code: "000"`. Điều này xác nhận IP allowlist và callback forwarding
đang hoạt động với cấu hình ingress `externalTrafficPolicy: Local`.

## 11. Phạm vi triển khai

Với topology callback hiện tại, thay đổi IP allowlist và shared routing cần có
trên service của `easyeduv2.easyedu.vn` đang nhận `/api/bidv/*`. Không cần sửa
riêng cấu hình IP BIDV ở Mona để gateway forward; Mona vẫn cần cấu hình cơ sở,
`service_id` và shared secret hợp lệ.

Nếu deploy thay đổi code, dùng pipeline GitLab → Harbor → Argo của dự án.
Restart workflow Replit chỉ restart môi trường phát triển, không triển khai
production. Không có thay đổi schema/database trong phần luồng này.

Đối soát file giao dịch theo ngày là luồng riêng, được mô tả tại
[`bidv-reconciliation-phase-0.md`](./bidv-reconciliation-phase-0.md); nó không
được gọi như một phần của callback GETBILL/PAYBILL.
