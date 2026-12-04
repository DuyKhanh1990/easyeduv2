---
name: Multi-installment parent and child invoice model
description: The parent record groups child invoices; each child is the financial record.
---

Với hóa đơn nhiều đợt, hóa đơn cha chỉ giữ liên kết/thông tin nhóm và không tham gia nghiệp vụ; không dùng cha làm nguồn quyết định trạng thái, thu/chi, quỹ hay số tiền. Mỗi hóa đơn con là một hóa đơn độc lập về tài chính và là mục người dùng thao tác. Trạng thái, thu/chi, quỹ và số tiền của một đợt được xác định theo chính hóa đơn con đó, không gộp với hoặc tự động áp dụng sang đợt khác; phê duyệt phiếu quỹ cũng độc lập với trạng thái hóa đơn. Chỉ xóa dòng chưa thanh toán khi có ít nhất hai đợt chưa thanh toán; tiền của đợt bị xóa được dồn vào đợt chưa thanh toán phía trước. Nếu chỉ còn một đợt chưa thanh toán nhưng các đợt khác đã thanh toán thì không cho xóa. Khi toàn nhóm chỉ còn đúng một đợt tổng cộng và đợt đó chưa thanh toán, xóa đợt cuối phải xóa luôn hóa đơn cha ẩn; trạng thái hóa đơn cha không được dùng làm điều kiện chặn.

**Why:** Người dùng xác nhận hóa đơn cha chỉ để liên kết các hóa đơn con, không tham gia nghiệp vụ; mỗi đợt con được xử lý độc lập. Nghiệp vụ xóa cũng thao tác từ từng dòng con, dồn tiền về đợt chưa thanh toán phía trước, và không dùng trạng thái cha làm điều kiện chặn.

**How to apply:** Mọi thao tác thu/chi/quỹ theo đúng ID và số tiền của hóa đơn con; không gán, đọc hoặc cập nhật nghiệp vụ trên cha thay cho con. Giữ trạng thái quỹ riêng khỏi trạng thái hóa đơn. Hiển thị thao tác xóa trên từng dòng con khi quyền và điều kiện trạng thái/đợt nhận tiền cho phép. Khi chỉ còn một đợt tổng cộng, xóa hóa đơn ẩn theo trạng thái của chính đợt cuối; bỏ qua trạng thái cha. Khi dồn tiền, tìm đợt chưa thanh toán đứng trước dòng bị xóa, không chọn đợt cuối một cách cố định.