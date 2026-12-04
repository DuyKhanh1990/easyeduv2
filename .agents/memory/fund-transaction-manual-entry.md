---
name: Manual fund transaction creation
description: Desired workflow for creating income/expense fund vouchers manually from the fund page.
---

Phiếu nhập/xuất quỹ có hai cách tạo: tạo thủ công tại `/fund-transactions`, hoặc xác nhận hóa đơn trên `/invoices` và chọn quỹ. Tạo phiếu nhập chọn hóa đơn Thu chưa được gắn vào phiếu nhập khác; tạo phiếu xuất chọn hóa đơn Chi chưa được gắn vào phiếu xuất khác. Mặc định người nhận/nộp là người đang tạo phiếu nhưng có thể đổi. Với hóa đơn nhiều đợt, thao tác theo từng hóa đơn con, không theo hóa đơn cha. Phiếu chuyển quỹ chưa triển khai cho đến khi người dùng cung cấp logic.

**Why:** Người dùng xác nhận hai luồng tạo phiếu và phân biệt rõ nghiệp vụ nhập quỹ, xuất quỹ; nghiệp vụ chuyển quỹ sẽ được định nghĩa riêng sau.

**How to apply:** Tái sử dụng các trường và quy tắc nghiệp vụ của form chỉnh sửa khi tạo mới, nhưng khởi tạo dữ liệu trống và mặc định người nhận/nộp theo người tạo. Chỉ cho chọn hóa đơn phù hợp loại và chưa được gắn vào phiếu cùng loại; với nhiều đợt, kiểm tra từng hóa đơn con. Không tự suy diễn quy tắc chuyển quỹ.
