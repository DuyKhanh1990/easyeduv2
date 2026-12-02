import { format, isValid, parseISO } from "date-fns";
import type {
  SessionInfo,
  TeacherSalaryDetailRow,
} from "@/hooks/use-teacher-salary";
import {
  calculateSessionSalary,
  calculateTotalSalary,
} from "@/hooks/use-teacher-salary";
import type {
  SalaryRange,
  TeacherSalaryPackage,
} from "@/hooks/use-teacher-salary-packages";

export type TeacherSalaryPayslipRow = TeacherSalaryDetailRow & { rowKey: string };

type PayslipLine = {
  date: string;
  time: string;
  className: string;
  quantity: string;
  unitPrice: string;
  amount: number;
  note: string;
};

type PayslipMetrics = {
  classes: number;
  sessions: number;
  hours: number;
  students: number;
  showSessions: boolean;
  showHours: boolean;
  showStudents: boolean;
};

type PayslipData = {
  teacher: TeacherSalaryPayslipRow;
  teacherRoles: string;
  locations: string;
  period: string;
  lines: PayslipLine[];
  metrics: PayslipMetrics;
  totalSalary: number;
};

type ExportTeacherSalaryPayslipOptions = {
  rows: TeacherSalaryPayslipRow[];
  rowPackages: Record<string, string>;
  sessionPackages: Record<string, string>;
  packageMap: Map<string, TeacherSalaryPackage>;
  salaryTableName?: string;
  startDate?: string;
  endDate?: string;
  centerName?: string;
  logoUrl?: string | null;
};

type RoleRate = {
  role: string;
  unitPrice: string | null;
  ranges: SalaryRange[] | null;
};

const RANGE_BASED_TYPES = new Set(["tong-so-gio", "tong-so-buoi"]);

export function getSelectedTeacherSalaryPayslipRows(
  rows: TeacherSalaryPayslipRow[],
  selectedRowKeys: string[],
  selectedTeacherIds: string[],
): TeacherSalaryPayslipRow[] {
  if (selectedTeacherIds.length !== 1 || selectedRowKeys.length === 0) return [];
  const selected = new Set(selectedRowKeys);
  return rows.filter(
    (row) => row.teacherId === selectedTeacherIds[0] && selected.has(row.rowKey),
  );
}

function roleRatesForPackage(pkg: TeacherSalaryPackage): RoleRate[] {
  if (Array.isArray(pkg.roleRates) && pkg.roleRates.length > 0) {
    return pkg.roleRates as RoleRate[];
  }
  return [{
    role: pkg.role,
    unitPrice: pkg.unitPrice,
    ranges: pkg.ranges as SalaryRange[] | null,
  }];
}

function roleRateForSession(
  pkg: TeacherSalaryPackage,
  session: SessionInfo,
): RoleRate | undefined {
  const rates = roleRatesForPackage(pkg);
  if (session.roleName) {
    return rates.find((rate) => rate.role === session.roleName);
  }
  return rates.length === 1 ? rates[0] : undefined;
}

function formatDecimal(value: number): string {
  return Number.isInteger(value)
    ? String(value)
    : value.toLocaleString("vi-VN", { maximumFractionDigits: 2 });
}

function formatVnd(value: number): string {
  return `${Math.round(value).toLocaleString("vi-VN")} đ`;
}

function html(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatDate(value: string): string {
  const parsed = parseISO(value);
  return isValid(parsed) ? format(parsed, "dd/MM/yyyy") : value;
}

function formatPeriod(startDate?: string, salaryTableName?: string): string {
  if (startDate) {
    const parsed = parseISO(startDate);
    if (isValid(parsed)) {
      return `Tháng ${format(parsed, "M")} năm ${format(parsed, "yyyy")}`;
    }
  }
  return salaryTableName || "";
}

function isCounted(session: SessionInfo): boolean {
  return session.attendanceCoefficient !== null && session.attendanceCoefficient !== undefined
    || session.isEligible;
}

function getCountedHours(session: SessionInfo): number {
  const coefficient = session.attendanceCoefficient;
  if (coefficient !== null && coefficient !== undefined) {
    return session.durationHours * coefficient;
  }
  return session.isEligible ? session.durationHours : 0;
}

function sessionDateTime(sessions: SessionInfo[]): { date: string; time: string } {
  const dates = [...new Set(sessions.map((session) => formatDate(session.sessionDate)))];
  const times = [...new Set(sessions.map((session) =>
    `${session.startTime.slice(0, 5)}–${session.endTime.slice(0, 5)}`,
  ))];
  return {
    date: dates.join(", "),
    time: times.join(", "),
  };
}

function unitPriceForSession(pkg: TeacherSalaryPackage, session: SessionInfo): string {
  const rate = roleRateForSession(pkg, session);
  if (!rate) return "—";
  const numericRate = Number(rate.unitPrice || 0);
  if (pkg.type === "theo-gio") return `${numericRate.toLocaleString("vi-VN")} đ/h`;
  if (pkg.type === "theo-buoi") return `${numericRate.toLocaleString("vi-VN")} đ/b`;
  if (pkg.type === "theo-so-hv") {
    const ranges = rate.ranges;
    const rangeRate = ranges?.length
      ? ranges.find((range) => session.attendedCount >= range.from && session.attendedCount <= range.to)?.price ?? 0
      : numericRate;
    return `${Number(rangeRate).toLocaleString("vi-VN")} đ/hv`;
  }
  return "Theo khoảng";
}

function sessionQuantity(pkg: TeacherSalaryPackage, session: SessionInfo): string {
  if (pkg.type === "theo-gio") return `${formatDecimal(getCountedHours(session))}h`;
  if (pkg.type === "theo-buoi") return `${session.isEligible || (session.attendanceCoefficient ?? 0) > 0 ? 1 : 0}b`;
  if (pkg.type === "theo-so-hv") return `${session.attendedCount}hv`;
  if (pkg.type === "tong-so-gio") return `${formatDecimal(getCountedHours(session))}h`;
  if (pkg.type === "tong-so-buoi") {
    return `${session.isEligible || (session.attendanceCoefficient ?? 0) > 0 ? 1 : 0}b`;
  }
  return "—";
}

function sessionNote(session: SessionInfo): string {
  const coefficient = session.attendanceCoefficient;
  return coefficient !== null && coefficient !== undefined && coefficient !== 1
    ? `Hệ số ${formatDecimal(coefficient)}`
    : "—";
}

function linesForRow(
  row: TeacherSalaryPayslipRow,
  rowPackage: TeacherSalaryPackage | undefined,
  sessionPackages: Record<string, string>,
  packageMap: Map<string, TeacherSalaryPackage>,
): PayslipLine[] {
  const countedSessions = row.sessions.filter(isCounted);
  if (!rowPackage) {
    const unassignedLine = (sessions: SessionInfo[]): PayslipLine => {
      const { date, time } = sessionDateTime(sessions);
      return {
        date: date || "—",
        time: time || "—",
        className: row.className,
        quantity: "—",
        unitPrice: "—",
        amount: 0,
        note: "Chưa gắn gói lương",
      };
    };
    return countedSessions.length
      ? countedSessions.map((session) => unassignedLine([session]))
      : [unassignedLine([])];
  }

  if (RANGE_BASED_TYPES.has(rowPackage.type)) {
    const applicableSessions = countedSessions.filter((session) =>
      Boolean(roleRateForSession(rowPackage, session)),
    );
    const quantity = rowPackage.type === "tong-so-gio"
      ? applicableSessions.reduce((sum, session) => sum + getCountedHours(session), 0)
      : applicableSessions.reduce(
        (sum, session) => sum + (session.isEligible || (session.attendanceCoefficient ?? 0) > 0 ? 1 : 0),
        0,
      );
    const { date, time } = sessionDateTime(applicableSessions);
    return [{
      date: date || "—",
      time: time || "—",
      className: row.className,
      quantity: `${formatDecimal(quantity)}${rowPackage.type === "tong-so-gio" ? "h" : "b"}`,
      unitPrice: "Theo khoảng",
      amount: calculateTotalSalary(row, rowPackage),
      note: applicableSessions.length > 0
        ? "Tính theo tổng và mức gói"
        : "Không có buổi đủ điều kiện tính lương",
    }];
  }

  if (countedSessions.length === 0) {
    return [{
      date: "—",
      time: "—",
      className: row.className,
      quantity: "—",
      unitPrice: "—",
      amount: 0,
      note: "Không có buổi đủ điều kiện tính lương",
    }];
  }

  return countedSessions.map((session) => {
    const overrideId = sessionPackages[`${row.teacherId}::${session.sessionId}`];
    const effectivePackage = overrideId ? packageMap.get(overrideId) : rowPackage;
    const amount = effectivePackage
      ? calculateSessionSalary(session, effectivePackage) ?? 0
      : 0;
    const { date, time } = sessionDateTime([session]);
    return {
      date,
      time,
      className: row.className,
      quantity: effectivePackage ? sessionQuantity(effectivePackage, session) : "—",
      unitPrice: effectivePackage ? unitPriceForSession(effectivePackage, session) : "—",
      amount,
      note: effectivePackage ? sessionNote(session) : "Chưa gắn gói lương",
    };
  });
}

function metricsForRows(
  rows: TeacherSalaryPayslipRow[],
  rowPackages: Record<string, string>,
  sessionPackages: Record<string, string>,
  packageMap: Map<string, TeacherSalaryPackage>,
): PayslipMetrics {
  let sessions = 0;
  let hours = 0;
  let students = 0;
  let showSessions = false;
  let showHours = false;
  let showStudents = false;

  for (const row of rows) {
    const rowPackage = packageMap.get(rowPackages[row.rowKey] ?? "");
    if (!rowPackage) continue;

    const baseIsRangeBased = RANGE_BASED_TYPES.has(rowPackage.type);
    for (const session of row.sessions) {
      const overrideId = sessionPackages[`${row.teacherId}::${session.sessionId}`];
      const effectivePackage = !baseIsRangeBased && overrideId
        ? packageMap.get(overrideId) ?? rowPackage
        : rowPackage;
      if (!roleRateForSession(effectivePackage, session)) continue;
      const type = effectivePackage.type;
      if (type === "theo-gio" || type === "tong-so-gio") {
        showHours = true;
        hours += getCountedHours(session);
      } else if (type === "theo-buoi" || type === "tong-so-buoi") {
        showSessions = true;
        if (session.isEligible || (session.attendanceCoefficient ?? 0) > 0) sessions += 1;
      } else if (type === "theo-so-hv") {
        showStudents = true;
        if (isCounted(session)) students += session.attendedCount;
      }
    }
  }

  return {
    classes: new Set(rows.map((row) => row.classId)).size,
    sessions,
    hours,
    students,
    showSessions,
    showHours,
    showStudents,
  };
}

function buildPayslipData(options: ExportTeacherSalaryPayslipOptions): PayslipData {
  const {
    rows,
    rowPackages,
    sessionPackages,
    packageMap,
    startDate,
    salaryTableName,
  } = options;
  const teacher = rows[0];
  const lines = rows.flatMap((row) => {
    const rowPackage = packageMap.get(rowPackages[row.rowKey] ?? "");
    return linesForRow(row, rowPackage, sessionPackages, packageMap);
  });
  return {
    teacher,
    teacherRoles: [...new Set(rows.map((row) => row.role).filter(Boolean))].join(", ") || "—",
    locations: [...new Set(rows.map((row) => row.locationName).filter(Boolean))].join(", ") || "—",
    period: formatPeriod(startDate, salaryTableName),
    lines,
    metrics: metricsForRows(rows, rowPackages, sessionPackages, packageMap),
    totalSalary: lines.reduce((sum, line) => sum + line.amount, 0),
  };
}

function renderMetrics(metrics: PayslipMetrics): string {
  const cards = [
    { label: "Tổng số lớp", value: String(metrics.classes), unit: "lớp", show: true },
    { label: "Tổng số buổi dạy", value: String(metrics.sessions), unit: "buổi", show: metrics.showSessions },
    { label: "Tổng số giờ dạy", value: formatDecimal(metrics.hours), unit: "giờ", show: metrics.showHours },
    { label: "Tổng số học viên", value: String(metrics.students), unit: "hv", show: metrics.showStudents },
  ].filter((card) => card.show);

  return cards.map((card) => `
    <div class="metric">
      <div class="metric-label">${card.label}</div>
      <div class="metric-value">${card.value}<small>${card.unit}</small></div>
    </div>
  `).join("");
}

export function buildTeacherSalaryPayslipHtml(options: ExportTeacherSalaryPayslipOptions): string {
  if (options.rows.length === 0) throw new Error("Chưa chọn dòng lương để xuất phiếu.");
  const data = buildPayslipData(options);
  const { teacher, teacherRoles, locations, period, lines, metrics, totalSalary } = data;
  const logo = options.logoUrl
    ? `<img class="logo" src="${html(options.logoUrl)}" alt="Logo trung tâm" />`
    : `<div class="logo-fallback">EDU</div>`;
  const tableRows = lines.map((line, index) => `
    <tr>
      <td class="center">${index + 1}</td>
      <td>${html(line.date)}</td>
      <td>${html(line.time)}</td>
      <td>${html(line.className)}</td>
      <td class="center">${html(line.quantity)}</td>
      <td class="right">${html(line.unitPrice)}</td>
      <td class="right">${html(formatVnd(line.amount))}</td>
      <td>${html(line.note)}</td>
    </tr>
  `).join("");
  const currentDate = format(new Date(), "dd/MM/yyyy");

  return `<!doctype html>
  <html lang="vi">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>Phiếu xác nhận lương đứng lớp - ${html(teacher.teacherName)}</title>
      <style>
        @page { size: A4 portrait; margin: 12mm; }
        * { box-sizing: border-box; }
        body { margin: 0; color: #142a4f; background: #eef4fc; font-family: Arial, Roboto, sans-serif; }
        .toolbar { display: flex; justify-content: flex-end; gap: 8px; max-width: 210mm; margin: 16px auto 8px; }
        .toolbar button { border: 0; border-radius: 6px; padding: 9px 14px; color: #fff; background: #1761a8; cursor: pointer; font-weight: 700; }
        .toolbar .close { color: #24334a; background: #fff; border: 1px solid #c5d2e4; }
        .page { width: 210mm; min-height: 270mm; margin: 0 auto 24px; padding: 12mm; background: #fff; box-shadow: 0 8px 32px #18365d22; }
        .brand { display: flex; align-items: center; gap: 12px; border-bottom: 2px solid #1b5a9d; padding-bottom: 9px; }
        .logo { width: 50px; height: 50px; object-fit: contain; }
        .logo-fallback { display: grid; width: 50px; height: 50px; place-items: center; border-radius: 50%; background: #e7f0ff; color: #13569a; font-weight: 800; }
        .center-name { font-size: 15px; font-weight: 800; text-transform: uppercase; }
        .brand-note { margin-top: 3px; color: #4f6380; font-size: 11px; font-style: italic; }
        h1 { margin: 14px 0 4px; text-align: center; color: #123f7c; font-size: 19px; }
        .period { margin-bottom: 14px; text-align: center; color: #214f86; font-size: 14px; font-weight: 700; }
        .teacher-info { display: grid; grid-template-columns: 1fr 1fr; gap: 7px 20px; padding: 10px 14px; border: 1px solid #9bb8dc; border-radius: 7px; background: #edf4ff; font-size: 12px; }
        .teacher-info strong { display: inline-block; min-width: 82px; }
        .metrics { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 12px 0; }
        .metric { padding: 8px; border: 1px solid #c6d8ef; border-radius: 7px; background: #f2f7ff; text-align: center; }
        .metric-label { color: #526983; font-size: 10px; }
        .metric-value { margin-top: 3px; color: #12487f; font-size: 18px; font-weight: 800; }
        .metric-value small { margin-left: 4px; font-size: 10px; font-weight: 600; }
        table { width: 100%; border-collapse: collapse; font-size: 10px; }
        thead { color: #fff; background: #15579e; }
        th, td { border: 1px solid #a9bfd9; padding: 6px 5px; vertical-align: top; }
        th { text-align: left; font-weight: 700; }
        tbody tr:nth-child(even) { background: #f5f8fc; }
        .center { text-align: center; }
        .right { text-align: right; white-space: nowrap; }
        .total-row { background: #dceaff !important; font-weight: 800; }
        .unit-note { margin-top: 6px; color: #596d86; font-size: 9px; }
        .grand-total { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 14px; padding: 12px 16px; border: 1px solid #91b5e3; border-radius: 8px; background: #e5f0ff; }
        .grand-total span { font-weight: 800; text-transform: uppercase; }
        .grand-total strong { color: #123f7c; font-size: 22px; }
        .sign-date { margin: 18px 0 28px; text-align: right; font-size: 11px; font-style: italic; }
        .signatures { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; }
        .signature { min-height: 80px; border-top: 1px solid #9bb3d1; padding-top: 8px; text-align: center; }
        .signature strong { display: block; font-size: 11px; }
        .signature em { display: block; margin-top: 4px; color: #61748c; font-size: 9px; }
        .signature .name { margin-top: 42px; font-size: 10px; }
        @media (max-width: 800px) {
          .toolbar, .page { width: 100%; }
          .page { min-height: auto; padding: 18px; overflow-x: auto; }
          table { min-width: 760px; }
        }
        @media print {
          body { background: #fff; }
          .toolbar { display: none; }
          .page { width: auto; min-height: auto; margin: 0; padding: 0; box-shadow: none; }
          tr, .teacher-info, .metrics, .grand-total, .signatures { break-inside: avoid; }
          th { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
          .teacher-info, .metric, .grand-total, .total-row, tbody tr:nth-child(even) { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
        }
      </style>
    </head>
    <body>
      <div class="toolbar">
        <button class="close" onclick="window.close()">Đóng</button>
        <button onclick="window.print()">In / Lưu PDF</button>
      </div>
      <main class="page">
        <div class="brand">
          ${logo}
          <div>
            <div class="center-name">${html(options.centerName || "Trung tâm giáo dục")}</div>
            <div class="brand-note">Phiếu xác nhận lương đứng lớp</div>
          </div>
        </div>
        <h1>PHIẾU XÁC NHẬN LƯƠNG ĐỨNG LỚP</h1>
        <div class="period">${html(period)}</div>
        <section class="teacher-info">
          <div><strong>Họ và tên:</strong> ${html(teacher.teacherName)}</div>
          <div><strong>Bộ môn:</strong> ${html(teacherRoles)}</div>
          <div><strong>Mã giáo viên:</strong> ${html(teacher.teacherCode || "—")}</div>
          <div><strong>Chi nhánh:</strong> ${html(locations)}</div>
          <div class="table-name"><strong>Bảng lương:</strong> ${html(options.salaryTableName || "—")}</div>
        </section>
        <section class="metrics">${renderMetrics(metrics)}</section>
        <table>
          <thead>
            <tr>
              <th class="center">STT</th>
              <th>Ngày dạy</th>
              <th>Thời gian</th>
              <th>Lớp</th>
              <th class="center">Số lượng</th>
              <th class="right">Đơn giá</th>
              <th class="right">Thành tiền</th>
              <th>Ghi chú</th>
            </tr>
          </thead>
          <tbody>
            ${tableRows}
            <tr class="total-row">
              <td colspan="4" class="center">Tổng cộng</td>
              <td class="center">${[
                metrics.showHours ? `${formatDecimal(metrics.hours)}h` : "",
                metrics.showSessions ? `${metrics.sessions}b` : "",
                metrics.showStudents ? `${metrics.students}hv` : "",
              ].filter(Boolean).map(html).join(" · ") || "—"}</td>
              <td></td>
              <td class="right">${html(formatVnd(totalSalary))}</td>
              <td></td>
            </tr>
          </tbody>
        </table>
        <div class="unit-note">h: giờ · b: buổi · hv: học viên</div>
        <div class="grand-total">
          <span>Tổng tiền được nhận</span>
          <strong>${html(formatVnd(totalSalary))}</strong>
        </div>
        <div class="sign-date">Ngày ${html(format(new Date(), "dd"))} tháng ${html(format(new Date(), "MM"))} năm ${html(format(new Date(), "yyyy"))}</div>
        <section class="signatures">
          <div class="signature">
            <strong>GIÁO VIÊN</strong>
            <em>(Ký và ghi rõ họ tên)</em>
            <div class="name">${html(teacher.teacherName)}</div>
          </div>
          <div class="signature">
            <strong>ĐẠI DIỆN TRUNG TÂM</strong>
            <em>(Ký và ghi rõ họ tên)</em>
          </div>
        </section>
      </main>
    </body>
  </html>`;
}

export function printTeacherSalaryPayslip(options: ExportTeacherSalaryPayslipOptions): boolean {
  const printWindow = window.open("", "_blank");
  if (!printWindow) return false;

  let hasPrinted = false;
  const printOnce = () => {
    if (hasPrinted || printWindow.closed) return;
    hasPrinted = true;
    printWindow.print();
  };
  printWindow.document.open();
  printWindow.document.write(buildTeacherSalaryPayslipHtml(options));
  printWindow.document.close();
  printWindow.onload = () => {
    printWindow.setTimeout(printOnce, 250);
  };
  printWindow.setTimeout(printOnce, 1000);
  return true;
}
