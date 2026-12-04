---
name: Manual fund transaction and transfer creation
description: Manual income, expense, and fund-transfer vouchers and their balance rules.
---

Phiếu nhập/xuất quỹ có hai cách tạo: tạo thủ công tại `/fund-transactions`, hoặc xác nhận hóa đơn trên `/invoices` và chọn quỹ. Tạo phiếu nhập chọn hóa đơn Thu chưa được gắn vào phiếu nhập khác; tạo phiếu xuất chọn hóa đơn Chi chưa được gắn vào phiếu xuất khác. Mặc định người nhận/nộp là người đang tạo phiếu nhưng có thể đổi. Với hóa đơn nhiều đợt, thao tác theo từng hóa đơn con, không theo hóa đơn cha.

Phiếu chuyển quỹ lưu quỹ gốc và quỹ nhận trên cùng một giao dịch; số tiền nhận luôn bằng số tiền chuyển. Hiển thị thành hai dòng cùng mã phiếu trong hai quỹ, nhưng cả hai là hai phía của cùng một bản ghi. Dòng nhận chỉ xem và không tự chuyển trạng thái; trạng thái theo dòng xuất. Phiếu chờ xác nhận chưa đổi số dư, được sửa hoặc xóa từ một trong hai phía; sửa cập nhật cả hai phía và xóa làm mất cả hai dòng. Phiếu đã xác nhận không được sửa/xóa. Khi xác nhận, kiểm tra lại số dư quỹ gốc trong giao dịch database rồi trừ quỹ gốc và cộng cùng số tiền vào quỹ nhận. Không cho xác nhận nếu số dư quỹ nào sau thao tác bị âm. Chuyển ngược về chờ xác nhận chỉ được phép nếu việc bỏ khoản ghi có ở quỹ nhận không làm số dư âm.

Bản in phiếu quỹ dùng bố cục chứng từ A4 nền trắng, chữ đen; có thông tin cơ sở, mã phiếu, dữ liệu chứng từ, số tiền bằng chữ và vị trí ký tên. Phiếu Nhập/Xuất hiển thị một trường “Quỹ” theo dialog, không thêm “Từ quỹ” hoặc “Sang quỹ”; chỉ phiếu Chuyển quỹ có hai trường đó và dùng “Tên phiếu”. Chỉ hiển thị dữ liệu của dialog, không suy diễn trường nghiệp vụ. Bản in không dùng đường kẻ ngang chia từng dòng; nút in chỉ in chứng từ, không in giao diện hoặc màu trang.

**Why:** Người dùng chốt hai luồng tạo nhập/xuất, số tiền nhận luôn bằng số tiền chuyển, số dư không âm, cách hiển thị/sửa/xóa hai phía và bản in đơn sắc; sau khi xem bản mẫu thực tế đã yêu cầu đối chiếu trường in với dialog, không tự suy diễn và bỏ đường kẻ thừa.

**How to apply:** Tái sử dụng các trường và quy tắc nghiệp vụ của form chỉnh sửa khi tạo phiếu nhập/xuất mới, nhưng khởi tạo dữ liệu trống và mặc định người nhận/nộp theo người tạo. Chỉ cho chọn hóa đơn phù hợp loại và chưa được gắn vào phiếu cùng loại; với nhiều đợt, kiểm tra từng hóa đơn con. Chuyển quỹ phải cập nhật hai quỹ nguyên tử, hiển thị số dư khả dụng, khóa và kiểm tra số dư mới nhất ở server khi xác nhận. Giữ một mã/bản ghi chuẩn cho transfer; không tạo hai giao dịch độc lập chỉ để hiển thị hai phía. Khi làm mẫu xem/in, đối chiếu từng trường với dialog cùng loại; không tái sử dụng nhãn nguồn/đích cho phiếu nhập/xuất hoặc thêm đường kẻ không cần thiết.
