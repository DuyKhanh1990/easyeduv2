---
name: Manual fund transaction and transfer creation
description: Manual income, expense, and fund-transfer vouchers and their balance rules.
---

Phiếu nhập/xuất quỹ có hai cách tạo: tạo thủ công tại `/fund-transactions`, hoặc xác nhận hóa đơn trên `/invoices` và chọn quỹ. Tạo phiếu nhập chọn hóa đơn Thu chưa được gắn vào phiếu nhập khác; tạo phiếu xuất chọn hóa đơn Chi chưa được gắn vào phiếu xuất khác. Mặc định người nhận/nộp là người đang tạo phiếu nhưng có thể đổi. Với hóa đơn nhiều đợt, thao tác theo từng hóa đơn con, không theo hóa đơn cha.

Phiếu chuyển quỹ lưu quỹ gốc và quỹ nhận trên cùng một giao dịch; số tiền nhận luôn bằng số tiền chuyển. Phiếu chờ xác nhận chưa đổi số dư. Khi xác nhận, kiểm tra lại số dư quỹ gốc trong giao dịch database rồi trừ quỹ gốc và cộng cùng số tiền vào quỹ nhận. Không cho xác nhận nếu số dư quỹ nào sau thao tác bị âm. Chuyển ngược về chờ xác nhận chỉ được phép nếu việc bỏ khoản ghi có ở quỹ nhận không làm số dư âm.

**Why:** Người dùng chốt hai luồng tạo nhập/xuất, số tiền nhận luôn bằng số tiền chuyển, và yêu cầu số dư quỹ gốc không được âm.

**How to apply:** Tái sử dụng các trường và quy tắc nghiệp vụ của form chỉnh sửa khi tạo phiếu nhập/xuất mới, nhưng khởi tạo dữ liệu trống và mặc định người nhận/nộp theo người tạo. Chỉ cho chọn hóa đơn phù hợp loại và chưa được gắn vào phiếu cùng loại; với nhiều đợt, kiểm tra từng hóa đơn con. Chuyển quỹ phải cập nhật hai quỹ nguyên tử, hiển thị số dư khả dụng, khóa và kiểm tra số dư mới nhất ở server khi xác nhận.
