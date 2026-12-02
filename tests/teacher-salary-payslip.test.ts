import { describe, expect, it } from "vitest";
import {
  buildTeacherSalaryPayslipHtml,
  getSelectedTeacherSalaryPayslipRows,
  type TeacherSalaryPayslipRow,
} from "../client/src/pages/hrm/teacher-salary-detail/teacher-salary-payslip";

const row = (
  rowKey: string,
  teacherId: string,
  classId: string,
  className: string,
): TeacherSalaryPayslipRow => ({
  rowKey,
  teacherId,
  teacherName: teacherId === "teacher-1" ? "Nguyễn Minh Anh" : "Giáo viên khác",
  teacherCode: teacherId === "teacher-1" ? "GV001" : "GV002",
  locationId: "location-1",
  locationName: "Cơ sở chính",
  classId,
  className,
  courseId: null,
  role: "Giáo viên",
  sessions: [{
    sessionId: `session-${rowKey}`,
    sessionDate: "2026-11-02",
    roleName: "Giáo viên",
    startTime: "18:00",
    endTime: "20:00",
    durationHours: 2,
    attendedCount: 10,
    isEligible: true,
    attendanceCoefficient: null,
    checkInAt: null,
    checkOutAt: null,
  }],
  sessionDates: ["2026-11-02"],
});

describe("teacher salary payslip selection", () => {
  const rows = [
    row("teacher-1::class-1", "teacher-1", "class-1", "Toán 6A"),
    row("teacher-1::class-2", "teacher-1", "class-2", "Toán 7B"),
    row("teacher-2::class-3", "teacher-2", "class-3", "Toán 8A"),
  ];

  it("requires one teacher filter and exports only checked rows for that teacher", () => {
    expect(getSelectedTeacherSalaryPayslipRows(rows, ["teacher-1::class-1"], [])).toEqual([]);
    expect(getSelectedTeacherSalaryPayslipRows(
      rows,
      ["teacher-1::class-1", "teacher-2::class-3"],
      ["teacher-1", "teacher-2"],
    )).toEqual([]);
    expect(getSelectedTeacherSalaryPayslipRows(
      rows,
      ["teacher-1::class-1", "teacher-1::class-2", "teacher-2::class-3"],
      ["teacher-1"],
    )).toEqual(rows.slice(0, 2));
  });

  it("prints hourly quantities, selected classes, and matching salary totals", () => {
    const selectedRows = getSelectedTeacherSalaryPayslipRows(
      rows,
      ["teacher-1::class-1"],
      ["teacher-1"],
    );
    const html = buildTeacherSalaryPayslipHtml({
      rows: selectedRows,
      rowPackages: { "teacher-1::class-1": "hourly" },
      sessionPackages: {},
      packageMap: new Map([["hourly", {
        id: "hourly",
        name: "Theo giờ",
        type: "theo-gio",
        role: "Giáo viên",
        unitPrice: "100000",
        ranges: null,
        roleRates: [],
      } as any]]),
      salaryTableName: "Lương tháng 11",
      startDate: "2026-11-01",
    });

    expect(html).toContain("Toán 6A");
    expect(html).not.toContain("Toán 7B");
    expect(html).toContain("2h");
    expect(html).toContain("200.000 đ");
    expect(html).toContain("h: giờ · b: buổi · hv: học viên");
    expect(html).toContain('font-family: "Times New Roman", Times, serif');
    expect(html).toContain("@page { margin: 12mm; }");
    expect(html).not.toContain("A4 portrait");
    expect(html).toContain("background-color: #fff !important");
    expect(html).not.toContain('class="brand"');
    expect(html).not.toContain("Bộ môn:");
    expect(html).not.toContain("Mã giáo viên:");
    expect(html).not.toContain("Bảng lương:");
    expect(html).not.toContain("<th>Ghi chú</th>");
  });

  it("uses lesson and student units for matching salary types", () => {
    const selectedRows = rows.slice(0, 1);
    const sessionPackage = (id: string, type: string, unitPrice: string) => ({
      id,
      name: type,
      type,
      role: "Giáo viên",
      unitPrice,
      ranges: null,
      roleRates: [],
    }) as any;

    const lessonHtml = buildTeacherSalaryPayslipHtml({
      rows: selectedRows,
      rowPackages: { "teacher-1::class-1": "lesson" },
      sessionPackages: {},
      packageMap: new Map([["lesson", sessionPackage("lesson", "theo-buoi", "100000")]]),
      startDate: "2026-11-01",
    });
    expect(lessonHtml).toContain("1b");
    expect(lessonHtml).toContain("Tổng số buổi dạy");

    const studentHtml = buildTeacherSalaryPayslipHtml({
      rows: selectedRows,
      rowPackages: { "teacher-1::class-1": "student" },
      sessionPackages: {},
      packageMap: new Map([["student", sessionPackage("student", "theo-so-hv", "20000")]]),
      startDate: "2026-11-01",
    });
    expect(studentHtml).toContain("10hv");
    expect(studentHtml).toContain("Tổng số học viên có lương");
    expect(studentHtml).toContain("200.000 đ");
  });

  it("omits zero-pay detail rows and counts only paid classes and sessions", () => {
    const paidRow = {
      ...rows[0],
      sessions: [
        rows[0].sessions[0],
        {
          ...rows[0].sessions[0],
          sessionId: "zero-students",
          sessionDate: "2026-11-03",
          attendedCount: 0,
        },
      ],
    };
    const zeroPayRow = {
      ...rows[1],
      className: "Lớp không có lương",
      sessions: [{
        ...rows[1].sessions[0],
        attendedCount: 0,
      }],
    };
    const html = buildTeacherSalaryPayslipHtml({
      rows: [paidRow, zeroPayRow],
      rowPackages: {
        "teacher-1::class-1": "student",
        "teacher-1::class-2": "student",
      },
      sessionPackages: {},
      packageMap: new Map([["student", {
        id: "student",
        name: "Theo học viên",
        type: "theo-so-hv",
        role: "Giáo viên",
        unitPrice: "20000",
        ranges: null,
        roleRates: [],
      } as any]]),
    });

    expect(html).not.toContain("Lớp không có lương");
    expect(html.match(/<tr>/g)).toHaveLength(2);
    expect(html).toContain('<div class="metric-value">1<small>lớp</small></div>');
    expect(html).toContain('<div class="metric-value">10<small>hv</small></div>');
    expect(html).toContain("Tổng số học viên có lương");
    expect(html).not.toContain("Tổng số giờ có lương");
    expect(html).toContain("200.000 đ");
  });

  it("keeps total-range compensation as a single exact class amount", () => {
    const html = buildTeacherSalaryPayslipHtml({
      rows: rows.slice(0, 1),
      rowPackages: { "teacher-1::class-1": "range" },
      sessionPackages: {},
      packageMap: new Map([["range", {
        id: "range",
        name: "Tổng giờ theo mức",
        type: "tong-so-gio",
        role: "Giáo viên",
        unitPrice: null,
        ranges: [{ from: 0, to: 3, price: 300000 }],
        roleRates: [],
      } as any]]),
      startDate: "2026-11-01",
    });

    expect(html).toContain("2h");
    expect(html).toContain("Theo khoảng");
    expect(html).toContain("300.000 đ");
  });

  it("does not apply a package rate to a different session role", () => {
    const mismatchedRoleRow = {
      ...rows[0],
      sessions: [{ ...rows[0].sessions[0], roleName: "Trợ giảng" }],
    };
    const html = buildTeacherSalaryPayslipHtml({
      rows: [mismatchedRoleRow],
      rowPackages: { "teacher-1::class-1": "hourly" },
      sessionPackages: {},
      packageMap: new Map([["hourly", {
        id: "hourly",
        name: "Theo giờ",
        type: "theo-gio",
        role: "Giáo viên",
        unitPrice: "100000",
        ranges: null,
        roleRates: [{ role: "Giáo viên", unitPrice: "100000", ranges: null }],
      } as any]]),
    });

    expect(html).toContain("—");
    expect(html).not.toContain("Tổng số giờ dạy");
    expect(html).toContain("0 đ");
  });
});
