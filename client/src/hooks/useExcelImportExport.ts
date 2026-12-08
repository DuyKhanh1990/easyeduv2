import { useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";
import { getAuthHeaders } from "@/lib/queryClient";
import {
  mapStudentImportRows,
  resolveStudentImportCredentials,
  matchStudentImportLocation,
  isStudentPhoneHeader,
  normalizeStudentImportPhone,
  STUDENT_EXPORT_HEADERS,
  STUDENT_UPLOAD_HEADERS,
} from "@/lib/student-import-columns";

interface ExcelOptions {
  students: any[];
  staff: any[];
  locations: any[];
  sortedRelationships: any[];
  crmSources: any[];
  crmReasons: any[];
  createStudent: any;
}

export interface ImportErrorRow {
  row: number;
  name: string;
  reason: string;
  rawData: any[];
  errorColumns: number[];
}

export interface ImportResult {
  successCount: number;
  unchangedCount?: number;
  totalRows: number;
  errorRows: ImportErrorRow[];
  classAssignmentSummary?: {
    assigned: number;
    studentsAssigned: number;
    classesProcessed: number;
    classesCreated: number;
    error?: string;
  };
}

export interface ImportOptions {
  allowDuplicatePhone: boolean;
  allowDuplicateEmail: boolean;
}

export function useExcelImportExport({
  students,
  staff,
  locations,
  sortedRelationships,
  crmSources,
  crmReasons,
  createStudent,
}: ExcelOptions) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [isImporting, setIsImporting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  const loadExcelJS = async () => {
    if (!(window as any).ExcelJS) {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js";
      document.head.appendChild(script);
      await new Promise((resolve, reject) => {
        script.onload = resolve;
        script.onerror = reject;
      });
    }
    return (window as any).ExcelJS;
  };

  const exportToExcel = async () => {
    if (!students || students.length === 0) {
      toast({ title: "Thông báo", description: "Không có dữ liệu để xuất." });
      return;
    }

    const headers = [...STUDENT_EXPORT_HEADERS];

    try {
      const ExcelJS = await loadExcelJS();
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet("Danh_Sach_Hoc_Vien");

      const headerRow = worksheet.addRow(headers);
      headerRow.font = { bold: true };

      students.forEach((student) => {
        worksheet.addRow([
          student.code,
          student.fullName,
          student.location?.name || "",
          student.type || "Học viên",
          student.gender || "",
          student.phone || "",
          student.dateOfBirth ? new Date(student.dateOfBirth).toLocaleDateString("vi-VN") : "",
          student.email || "",
          student.parentName || "",
          student.parentPhone || "",
          student.parentName2 || "",
          student.parentPhone2 || "",
          student.parentName3 || "",
          student.parentPhone3 || "",
          Array.isArray(student.pipelineStage) ? student.pipelineStage.join("; ") : (student.pipelineStage || "Lead"),
          student.source || "",
          student.rejectReason || "",
          (student.salesByList || []).map((s: any) => s.fullName).join("; "),
          (student.managedByList || []).map((s: any) => s.fullName).join("; "),
          (student.teacherList || []).map((s: any) => s.fullName).join("; "),
          student.classCode || "",
          student.address || "",
          student.socialLink || "",
          student.academicLevel || "",
          student.note || "",
        ]);
      });

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `danh_sach_hoc_vien_${new Date().toISOString().split("T")[0]}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      toast({ title: "Thành công", description: "Đã tải xuống danh sách học viên." });
    } catch (error) {
      toast({ title: "Lỗi", description: "Không thể xuất dữ liệu. Vui lòng thử lại.", variant: "destructive" });
    }
  };

  const buildDropdownValidations = (
    workbook: any,
    worksheet: any,
    startRow: number,
    endRow: number,
  ) => {
    const listSheet = workbook.addWorksheet("DanhMuc");
    listSheet.state = "hidden";

    const cleanList = (values: unknown[], replaceCommas = true) => Array.from(new Set(
      values
        .map((value) => String(value ?? "").trim())
        .filter(Boolean)
        .map((value) => replaceCommas ? value.replace(/,/g, " ") : value),
    ));
    const cleanName = (name: string) => (name ? name.replace(/,/g, " ").trim() : "");

    const saleNames = staff?.filter((s: any) => s.assignments?.some((a: any) =>
      a.role?.name?.toLowerCase().includes("sale") || a.department?.name?.toLowerCase().includes("kinh doanh")
    )).map((s: any) => cleanName(s.fullName)).filter(Boolean) || [];
    const managerNames = staff?.filter((s: any) => s.assignments?.some((a: any) =>
      a.role?.name?.toLowerCase().includes("quản lý") || a.role?.name?.toLowerCase().includes("manager") || a.role?.name?.toLowerCase().includes("tp kinh doanh")
    )).map((s: any) => cleanName(s.fullName)).filter(Boolean) || [];
    const teacherNames = staff?.filter((s: any) => s.assignments?.some((a: any) =>
      a.role?.name?.toLowerCase().includes("giáo viên") || a.role?.name?.toLowerCase().includes("teacher")
    )).map((s: any) => cleanName(s.fullName)).filter(Boolean) || [];

    const allStaffNames = cleanList(staff?.map((s: any) => cleanName(s.fullName)) || []);
    const finalSaleNames = saleNames.length > 0 ? cleanList(saleNames) : allStaffNames;
    const finalManagerNames = managerNames.length > 0 ? cleanList(managerNames) : allStaffNames;
    const finalTeacherNames = teacherNames.length > 0 ? cleanList(teacherNames) : allStaffNames;

    const lists: Array<{
      column: string;
      name: string;
      label: string;
      values: string[];
      inputColumn: string;
      optional?: boolean;
    }> = [
      {
        column: "A",
        name: "StudentImportLocations",
        label: "Cơ sở",
        values: cleanList(locations?.map((l: any) => l.name) || ["Cơ sở chính"], false),
        inputColumn: "C",
      },
      {
        column: "B",
        name: "StudentImportTypes",
        label: "Phân loại",
        values: ["Học viên", "Phụ huynh"],
        inputColumn: "D",
      },
      {
        column: "C",
        name: "StudentImportRelationships",
        label: "Mối quan hệ",
        values: cleanList(sortedRelationships?.filter((r: any) => !r.isParentGroup).map((r: any) => r.name) || ["Lead", "Học thử"]),
        inputColumn: "Q",
      },
      {
        column: "D",
        name: "StudentImportSources",
        label: "Nguồn",
        values: cleanList(crmSources?.map((s: any) => s.name) || ["Facebook", "Google"]),
        inputColumn: "R",
      },
      {
        column: "E",
        name: "StudentImportRejectReasons",
        label: "Lý do từ chối",
        values: cleanList(crmReasons?.map((r: any) => r.reason) || ["Không có nhu cầu"]),
        inputColumn: "S",
      },
      {
        column: "F",
        name: "StudentImportSales",
        label: "Sale",
        values: finalSaleNames,
        inputColumn: "T",
        optional: true,
      },
      {
        column: "G",
        name: "StudentImportManagers",
        label: "Quản lý",
        values: finalManagerNames,
        inputColumn: "U",
        optional: true,
      },
      {
        column: "H",
        name: "StudentImportTeachers",
        label: "Giáo viên",
        values: finalTeacherNames,
        inputColumn: "V",
        optional: true,
      },
      {
        column: "I",
        name: "StudentImportGenders",
        label: "Giới tính",
        values: ["Nam", "Nữ"],
        inputColumn: "E",
      },
    ];

    lists.forEach((list) => {
      listSheet.getCell(`${list.column}1`).value = list.label;
      const values = list.values.length ? list.values : [""];
      values.forEach((value, index) => {
        listSheet.getCell(`${list.column}${index + 2}`).value = value;
      });

      const lastRow = values.length + 1;
      workbook.definedNames.add(
        `${listSheet.name}!$${list.column}$2:$${list.column}$${lastRow}`,
        list.name,
      );

      if (list.optional && list.values.length === 0) return;
      worksheet.dataValidations.add(
        `${list.inputColumn}${startRow}:${list.inputColumn}${endRow}`,
        {
          type: "list",
          allowBlank: true,
          formulae: [list.name],
        },
      );
    });
  };

  const downloadSample = async () => {
    try {
      const ExcelJS = await loadExcelJS();
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet("Mau_Nhap_Hoc_Vien");

      const headers = [...STUDENT_UPLOAD_HEADERS];

      const headerRow = worksheet.addRow(headers);
      headerRow.height = 25;

      headerRow.eachCell((cell: any) => {
        cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF4F81BD" } };
        cell.alignment = { vertical: "middle", horizontal: "center" };
        cell.border = {
          top: { style: "thin" }, left: { style: "thin" },
          bottom: { style: "thin" }, right: { style: "thin" },
        };
      });

      [2, 4, 17].forEach((index) => {
        const cell = headerRow.getCell(index);
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFF00" } };
        cell.font = { bold: true, color: { argb: "FF000000" } };
      });

      worksheet.columns = headers.map((h, i) => ({
        header: h, key: h, width: i === 1 ? 30 : 20,
      }));
      headers.forEach((header, index) => {
        if (isStudentPhoneHeader(header)) worksheet.getColumn(index + 1).numFmt = "@";
      });

      // ExcelJS expands validation ranges into per-cell entries when importing;
      // keep the template generous without making large imports unnecessarily heavy.
      buildDropdownValidations(workbook, worksheet, 2, 10000);

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "file_mau_nhap_lieu_hoc_vien.xlsx";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      toast({ title: "Thành công", description: "Đã tải xuống file mẫu Excel." });
    } catch (error) {
      toast({ title: "Lỗi", description: "Không thể tạo file mẫu. Vui lòng thử lại.", variant: "destructive" });
    }
  };

  const downloadSupplementSample = async () => {
    try {
      const ExcelJS = await loadExcelJS();
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet("Bo_Sung_Hoc_Vien");
      const headers = [
        "Mã",
        "Họ và tên",
        "Tài khoản",
        "Mật khẩu",
        "SĐT",
        "Ngày sinh",
        "Địa chỉ",
        "Nguồn",
        "Lý do từ chối",
        "Trình độ",
        "Ghi chú",
      ];
      const headerRow = worksheet.addRow(headers);
      headerRow.height = 25;
      headerRow.eachCell((cell: any) => {
        cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF4F81BD" } };
        cell.alignment = { vertical: "middle", horizontal: "center" };
        cell.border = {
          top: { style: "thin" }, left: { style: "thin" },
          bottom: { style: "thin" }, right: { style: "thin" },
        };
      });
      worksheet.columns = headers.map((header, index) => ({
        header,
        key: header,
        width: index === 1 || index === 6 ? 28 : index === 10 ? 32 : 20,
      }));
      [1, 3, 4, 5].forEach((columnIndex) => {
        worksheet.getColumn(columnIndex).numFmt = "@";
      });
      worksheet.getColumn(6).numFmt = "dd/mm/yyyy";
      worksheet.views = [{ state: "frozen", ySplit: 1 }];

      const sourceNames = crmSources?.map((source: any) => source.name).filter(Boolean) || [];
      const reasonNames = crmReasons?.map((reason: any) => reason.reason).filter(Boolean) || [];
      const makeListFormula = (values: string[], fallback: string) =>
        `"${(values.length ? values : [fallback]).map((value) => String(value).replace(/,/g, " ")).join(",")}"`;

      const pageSize = 500;
      const firstPageResponse = await fetch(`/api/students?limit=${pageSize}&offset=0`, {
        credentials: "include",
        headers: getAuthHeaders(),
      });
      if (!firstPageResponse.ok) throw new Error("Không tải được danh sách học viên.");
      const firstPage = await firstPageResponse.json();
      const existingStudents = [...(firstPage.students || [])];
      const total = Number(firstPage.total) || existingStudents.length;
      if (total > 50000) throw new Error("Danh sách vượt quá 50.000 học viên.");
      const offsets = [];
      for (let offset = pageSize; offset < total; offset += pageSize) offsets.push(offset);
      const remainingPages = await Promise.all(offsets.map(async (offset) => {
        const response = await fetch(`/api/students?limit=${pageSize}&offset=${offset}`, {
          credentials: "include",
          headers: getAuthHeaders(),
        });
        if (!response.ok) throw new Error("Không tải đủ danh sách học viên.");
        const page = await response.json();
        return page.students || [];
      }));
      const allStudents = existingStudents.concat(...remainingPages);
      allStudents.forEach((student: any) => {
        const row = worksheet.addRow([student.code || "", student.fullName || ""]);
        row.getCell(1).numFmt = "@";
        row.getCell(1).protection = { locked: true };
        row.getCell(2).protection = { locked: true };
      });
      const validationLastRow = allStudents.length + 1;
      for (let row = 2; row <= validationLastRow; row++) {
        worksheet.getCell(`H${row}`).dataValidation = {
          type: "list",
          allowBlank: true,
          formulae: [makeListFormula(sourceNames, "Facebook,Google")],
        };
        worksheet.getCell(`I${row}`).dataValidation = {
          type: "list",
          allowBlank: true,
          formulae: [makeListFormula(reasonNames, "Không có nhu cầu")],
        };
      }

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "file_mau_bo_sung_thong_tin_hoc_vien.xlsx";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast({ title: "Thành công", description: "Đã tải xuống file mẫu bổ sung." });
    } catch {
      toast({ title: "Lỗi", description: "Không thể tạo file mẫu bổ sung. Vui lòng thử lại.", variant: "destructive" });
    }
  };

  const downloadErrorFile = async (errorRows: ImportErrorRow[]) => {
    if (errorRows.length === 0) return;
    try {
      const ExcelJS = await loadExcelJS();
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet("Danh_Sach_Loi");

      const headers = [...STUDENT_UPLOAD_HEADERS, "Lý do lỗi"];

      const headerRow = worksheet.addRow(headers);
      headerRow.height = 25;
      headerRow.eachCell((cell: any) => {
        cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF4F81BD" } };
        cell.alignment = { vertical: "middle", horizontal: "center" };
        cell.border = {
          top: { style: "thin" }, left: { style: "thin" },
          bottom: { style: "thin" }, right: { style: "thin" },
        };
      });
      const lastHeaderCell = headerRow.getCell(headers.length);
      lastHeaderCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFCC0000" } };
      lastHeaderCell.font = { bold: true, color: { argb: "FFFFFFFF" } };

      worksheet.columns = headers.map((h, i) => ({
        key: h,
        width: i === 1 ? 30 : i === headers.length - 1 ? 40 : 20,
      }));

      errorRows.forEach((errRow) => {
        const rawData = errRow.rawData || [];
        const errorCols = new Set((errRow.errorColumns || []).map((index) => {
          if (index === 24) return 5;
          if (index === 25) return 6;
          if (index === 26) return 4;
          return index >= 4 && index < 24 ? index + 3 : index;
        }));
        const uploadRow = [
          ...rawData.slice(0, 4),
          rawData[26] ?? "",
          rawData[24] ?? "",
          rawData[25] ?? "",
          ...rawData.slice(4, 24),
        ];
        const rowValues = [...uploadRow, errRow.reason];
        const dataRow = worksheet.addRow(rowValues);
        dataRow.eachCell({ includeEmpty: true }, (cell: any, colNumber: number) => {
          const dataColIndex = colNumber - 1;
          const isLastCol = colNumber === headers.length;
          const isErrorCol = isLastCol || errorCols.has(dataColIndex);

          if (isLastCol) {
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFE0E0" } };
            cell.font = { color: { argb: "FFCC0000" }, bold: true };
          } else if (isErrorCol) {
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFE0E0" } };
            cell.font = { color: { argb: "FFCC0000" } };
          } else {
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFFFF" } };
          }
          cell.border = {
            top: { style: "thin", color: { argb: isErrorCol ? "FFFF9999" : "FFD0D0D0" } },
            left: { style: "thin", color: { argb: isErrorCol ? "FFFF9999" : "FFD0D0D0" } },
            bottom: { style: "thin", color: { argb: isErrorCol ? "FFFF9999" : "FFD0D0D0" } },
            right: { style: "thin", color: { argb: isErrorCol ? "FFFF9999" : "FFD0D0D0" } },
          };
        });
      });

      buildDropdownValidations(workbook, worksheet, 2, errorRows.length + 1);

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `danh_sach_loi_nhap_${new Date().toISOString().split("T")[0]}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      toast({ title: "Thành công", description: `Đã tải xuống file lỗi (${errorRows.length} dòng).` });
    } catch (error) {
      toast({ title: "Lỗi", description: "Không thể tạo file lỗi. Vui lòng thử lại.", variant: "destructive" });
    }
  };

  const handleImport = async (
    importFile: File,
    importLocation: string | undefined,
    options: ImportOptions = { allowDuplicatePhone: false, allowDuplicateEmail: false }
  ): Promise<ImportResult> => {
    if (!importFile) {
      toast({ title: "Lỗi", description: "Vui lòng chọn file Excel.", variant: "destructive" });
      return { successCount: 0, totalRows: 0, errorRows: [] };
    }

    setIsImporting(true);
    setUploadProgress(10);

    const existingPhones = new Set(
      (students || []).map((s: any) => s.phone).filter(Boolean).map((p: string) => p.trim())
    );
    const existingEmails = new Set(
      (students || []).map((s: any) => s.email).filter(Boolean).map((e: string) => e.trim().toLowerCase())
    );

    try {
      const ExcelJS = (await import("exceljs")).default;
      const workbook = new ExcelJS.Workbook();
      const arrayBuffer = await importFile.arrayBuffer();
      await workbook.xlsx.load(arrayBuffer);
      const worksheet = workbook.getWorksheet(1);

      if (!worksheet) throw new Error("Không tìm thấy worksheet trong file.");

      const rows: any[][] = [];
      const phoneColumnNumbers = new Set<number>();
      worksheet.getRow(1).eachCell((cell, columnNumber) => {
        if (isStudentPhoneHeader(cell.value)) phoneColumnNumbers.add(columnNumber);
      });
      worksheet.eachRow((row) => {
        const values = Array.isArray(row.values) ? row.values : [];
        const rowData = values.slice(1);
        const processedRow = rowData.map((cell, index) => {
          let value = cell;
          if (cell && typeof cell === "object") {
            if ("result" in cell) value = cell.result;
            else if ("richText" in cell) value = (cell as any).richText.map((rt: any) => rt.text).join("");
            else if ("text" in cell) value = (cell as any).text;
          }
          const columnNumber = index + 1;
          return phoneColumnNumbers.has(columnNumber)
            ? normalizeStudentImportPhone(value, row.getCell(columnNumber).numFmt)
            : value;
        });
        rows.push(processedRow);
      });

      const supplementHeaders = [
        "Mã", "Họ và tên", "Tài khoản", "Mật khẩu", "SĐT", "Ngày sinh",
        "Địa chỉ", "Nguồn", "Lý do từ chối", "Trình độ", "Ghi chú",
      ];
      if (supplementHeaders.every((header, index) => String(rows[0]?.[index] || "").trim() === header)) {
        const studentPages = await fetch("/api/students?limit=500&offset=0", {
          credentials: "include",
          headers: getAuthHeaders(),
        });
        if (!studentPages.ok) throw new Error("Không tải được danh sách học viên để đối chiếu.");
        const firstPage = await studentPages.json();
        const allStudents = [...(firstPage.students || [])];
        const totalStudents = Number(firstPage.total) || allStudents.length;
        if (totalStudents > 50000) throw new Error("Danh sách vượt quá 50.000 học viên.");
        const offsets: number[] = [];
        for (let offset = 500; offset < totalStudents; offset += 500) offsets.push(offset);
        const otherPages = await Promise.all(offsets.map(async (offset) => {
          const response = await fetch(`/api/students?limit=500&offset=${offset}`, {
            credentials: "include",
            headers: getAuthHeaders(),
          });
          if (!response.ok) throw new Error("Không tải đủ danh sách học viên để đối chiếu.");
          return (await response.json()).students || [];
        }));
        allStudents.push(...otherPages.flat());
        const byCode = new Map<string, any[]>();
        for (const student of allStudents) {
          const code = String(student.code || "").trim().toLowerCase();
          if (code) byCode.set(code, [...(byCode.get(code) || []), student]);
        }

        const supplementRows = rows.slice(1).map((row, index) => ({ row, index }))
          .filter(({ row }) => row.some((value) => value !== null && value !== undefined && String(value).trim() !== ""));
        const errorRows: ImportErrorRow[] = [];
        const batchRows: any[] = [];
        const processedCodes = new Set<string>();
        const readText = (value: any) => value === null || value === undefined ? "" : String(value).trim();
        const readDate = (value: any): string => {
          if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
          if (typeof value === "number" && Number.isFinite(value)) {
            const excelDate = new Date(Math.round((value - 25569) * 86400 * 1000));
            if (!Number.isNaN(excelDate.getTime())) return excelDate.toISOString().slice(0, 10);
          }
          const text = readText(value);
          const localDate = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
          if (localDate) return `${localDate[3]}-${localDate[2].padStart(2, "0")}-${localDate[1].padStart(2, "0")}`;
          const parsed = new Date(text);
          if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
          throw new Error("Ngày sinh không đúng định dạng.");
        };
        for (const { row, index } of supplementRows) {
          const code = readText(row[0]);
          const name = readText(row[1]);
          try {
            if (!code) throw new Error("Thiếu mã học viên để đối chiếu.");
            if (processedCodes.has(code.toLowerCase())) throw new Error("Mã học viên bị lặp trong file.");
            processedCodes.add(code.toLowerCase());
            const matches = byCode.get(code.toLowerCase()) || [];
            if (matches.length !== 1) throw new Error(matches.length ? "Mã học viên bị trùng." : "Không tìm thấy mã học viên trên hệ thống.");

            const updates: Record<string, any> = {};
            const addText = (cellIndex: number, field: string) => {
              const value = readText(row[cellIndex]);
              if (value) updates[field] = value;
            };
            addText(2, "username");
            addText(3, "password");
            addText(4, "phone");
            if (readText(row[5])) updates.dateOfBirth = readDate(row[5]);
            addText(6, "address");
            addText(7, "source");
            addText(8, "rejectReason");
            addText(9, "academicLevel");
            addText(10, "note");
            if (updates.source && crmSources?.length && !crmSources.some((source: any) => source.name === updates.source)) {
              throw new Error(`Nguồn "${updates.source}" không có trong danh sách.`);
            }
            if (updates.rejectReason && crmReasons?.length && !crmReasons.some((reason: any) => reason.reason === updates.rejectReason)) {
              throw new Error(`Lý do từ chối "${updates.rejectReason}" không có trong danh sách.`);
            }
            batchRows.push({ row: index + 2, studentId: matches[0].id, code, name, updates, rawData: row });
          } catch (error: any) {
            errorRows.push({ row: index + 2, name, reason: error?.message || "Không thể cập nhật học viên.", rawData: row, errorColumns: [] });
          }
        }
        setUploadProgress(35);
        const totalRows = supplementRows.length;
        const formData = new FormData();
        formData.append("file", importFile, importFile.name);
        formData.append("payload", JSON.stringify({ rows: batchRows, totalRows, preErrors: errorRows }));
        const response = await fetch("/api/students/import-supplement", {
          method: "POST",
          credentials: "include",
          headers: getAuthHeaders(),
          body: formData,
        });
        const result = await response.json().catch(() => null);
        if (!response.ok) throw new Error(result?.message || "Không thể nhập file bổ sung.");
        errorRows.push(...(result?.errorRows || []));
        await queryClient.invalidateQueries({ queryKey: ["/api/students"] });
        await queryClient.invalidateQueries({ queryKey: ["/api/customers/activity-logs"] });
        setUploadProgress(100);
        return {
          successCount: Number(result?.successCount) || 0,
          unchangedCount: Number(result?.unchangedCount) || 0,
          totalRows,
          errorRows,
        };
      }

      const dataRows = mapStudentImportRows(rows);
      setUploadProgress(20);

      const classAssignments: { studentId: string; classCode: string; locationId: string }[] = [];
      let classAssignmentSummary: ImportResult["classAssignmentSummary"];
      let successCount = 0;
      const errorRows: ImportErrorRow[] = [];
      const pendingCreates: {
        index: number;
        row: any[];
        studentData: any;
        classCodes: string[];
        rowLocationId: string;
      }[] = [];

      for (let i = 0; i < dataRows.length; i++) {
        const row = dataRows[i];
        if (!row || row.length < 2 || !row[1]) continue;

        const validationErrors: string[] = [];
        const errorColumns: number[] = [];

        // Phân loại is required; internal indexes stay independent of file column positions.
        const rawType = row[3] ? String(row[3]).trim() : "";
        if (!rawType) {
          validationErrors.push("Thiếu cột D (Phân loại): bắt buộc nhập");
          errorColumns.push(3);
        } else if (rawType !== "Học viên" && rawType !== "Phụ huynh") {
          validationErrors.push(`Cột D (Phân loại) không hợp lệ: "${rawType}". Chỉ chấp nhận "Học viên" hoặc "Phụ huynh"`);
          errorColumns.push(3);
        }

        const rawGender = row[26] == null ? "" : String(row[26]).trim();
        const normalizedGender = rawGender.toLocaleLowerCase("vi");
        let gender = "";
        if (normalizedGender === "nam") {
          gender = "Nam";
        } else if (normalizedGender === "nữ" || normalizedGender === "nu") {
          gender = "Nữ";
        } else if (rawGender) {
          validationErrors.push(`Cột E (Giới tính) không hợp lệ: "${rawGender}". Chỉ chấp nhận "Nam" hoặc "Nữ"`);
          errorColumns.push(26);
        }

        // Mối quan hệ is required and resolved from the stable internal row index.
        const rawRelationship = row[13] ? String(row[13]).trim() : "";
        const matchedRelationship = sortedRelationships?.find((r: any) => !r.isParentGroup && r.name === rawRelationship);
        if (!rawRelationship) {
          validationErrors.push("Thiếu Mối quan hệ: bắt buộc nhập");
          errorColumns.push(13);
        } else if (!matchedRelationship) {
          const validNames = sortedRelationships?.filter((r: any) => !r.isParentGroup).map((r: any) => r.name).join(", ") || "";
          validationErrors.push(`Mối quan hệ không hợp lệ: "${rawRelationship}". Các giá trị hợp lệ: ${validNames}`);
          errorColumns.push(13);
        }

        // Validate col C: Cơ sở (if provided by text, must match a known location)
        let rowLocationId = importLocation || "";
        if (!rowLocationId && row[2]) {
          const locName = String(row[2]).trim();
          const locationMatch = matchStudentImportLocation(locName, locations || []);
          if (locationMatch.location) {
            rowLocationId = locationMatch.location.id;
          } else {
            const validLocs = locations?.map((l: any) => `"${l.name}"`).join("; ") || "";
            const reason = locationMatch.ambiguous
              ? "khớp với nhiều cơ sở sau khi chuẩn hóa; hãy nhập chính xác tên cơ sở"
              : "không hợp lệ";
            validationErrors.push(`Cột C (Cơ sở) ${reason}: "${locName}". Các giá trị hợp lệ: ${validLocs}`);
            errorColumns.push(2);
          }
        }
        if (!rowLocationId && !row[2]) {
          validationErrors.push("Thiếu cột C (Cơ sở): cần nhập ở dialog hoặc cột Cơ sở trong file");
          errorColumns.push(2);
        }

        // Nguồn is optional, but if provided must match a known source.
        if (row[14]) {
          const rawSource = String(row[14]).trim();
          const matchedSource = crmSources?.find((s: any) => s.name === rawSource);
          if (!matchedSource) {
            const validSources = crmSources?.map((s: any) => s.name).join(", ") || "";
            validationErrors.push(`Nguồn không hợp lệ: "${rawSource}". Các giá trị hợp lệ: ${validSources || "chưa có dữ liệu"}`);
            errorColumns.push(14);
          }
        }

        // Check phone duplicates (unless allowed).
        if (!options.allowDuplicatePhone && row[4]) {
          const phone = String(row[4]).trim();
          if (phone && existingPhones.has(phone)) {
            validationErrors.push(`SĐT bị trùng: "${phone}" đã tồn tại trong hệ thống`);
            errorColumns.push(4);
          }
        }

        // Check email duplicates (unless allowed).
        if (!options.allowDuplicateEmail && row[6]) {
          const email = String(row[6]).trim().toLowerCase();
          if (email && existingEmails.has(email)) {
            validationErrors.push(`Email bị trùng: "${String(row[6]).trim()}" đã tồn tại trong hệ thống`);
            errorColumns.push(6);
          }
        }

        if (validationErrors.length > 0) {
          errorRows.push({ row: i + 2, name: String(row[1] || ""), reason: validationErrors.join(" | "), rawData: row, errorColumns });
          continue;
        }

        const { username: importedUsername, password: importedPassword } =
          resolveStudentImportCredentials(row[0], row[24], row[25]);

        const studentData: any = {
          __activityLogSource: "excel_import",
          fullName: String(row[1] || ""),
          type: rawType === "Phụ huynh" ? "Phụ huynh" : "Học viên",
          gender: gender || undefined,
          locationIds: [rowLocationId],
          phone: row[4] ? String(row[4]) : undefined,
          email: row[6] ? String(row[6]) : undefined,
          parentName: row[7] ? String(row[7]) : undefined,
          parentPhone: row[8] ? String(row[8]) : undefined,
          parentName2: row[9] ? String(row[9]) : undefined,
          parentPhone2: row[10] ? String(row[10]) : undefined,
          parentName3: row[11] ? String(row[11]) : undefined,
          parentPhone3: row[12] ? String(row[12]) : undefined,
          pipelineStage: [rawRelationship],
          relationshipIds: matchedRelationship ? [matchedRelationship.id] : [],
          source: row[14] ? String(row[14]) : undefined,
          rejectReason: row[15] ? String(row[15]) : undefined,
          address: row[20] ? String(row[20]) : undefined,
          socialLink: row[21] ? String(row[21]) : undefined,
          academicLevel: row[22] ? String(row[22]) : undefined,
          note: row[23] ? String(row[23]) : undefined,
          password: importedPassword,
        };

        if (importedUsername) studentData.username = importedUsername;

        const saleNamesRow = row[16] ? String(row[16]).split(";").map((s: string) => s.trim()) : [];
        const managerNamesRow = row[17] ? String(row[17]).split(";").map((s: string) => s.trim()) : [];
        const teacherNamesRow = row[18] ? String(row[18]).split(";").map((s: string) => s.trim()) : [];

        if (saleNamesRow.length > 0) studentData.salesByIds = staff?.filter((s: any) => saleNamesRow.includes(s.fullName)).map((s: any) => s.id);
        if (managerNamesRow.length > 0) studentData.managedByIds = staff?.filter((s: any) => managerNamesRow.includes(s.fullName)).map((s: any) => s.id);
        if (teacherNamesRow.length > 0) studentData.teacherIds = staff?.filter((s: any) => teacherNamesRow.includes(s.fullName)).map((s: any) => s.id);

        if (row[5]) {
          try {
            const dob = new Date(row[5] as any);
            if (!isNaN(dob.getTime())) studentData.dateOfBirth = dob.toISOString().split("T")[0];
          } catch (e) {}
        }

        if (row[0]) {
          const codeStr = String(row[0]).trim();
          studentData.code = codeStr;
          studentData.username = importedUsername || codeStr;
        }

        const classCodes = [...new Set(
          (row[19] ? String(row[19]) : "")
            .split("/")
            .map((code: string) => code.trim())
            .filter(Boolean)
        )];

        pendingCreates.push({ index: i, row, studentData, classCodes, rowLocationId });

        setUploadProgress(Math.round(20 + ((i + 1) / dataRows.length) * 75));
      }

      if (pendingCreates.length > 0) {
        const limitResponse = await fetch("/api/system-settings/student-limit", {
          credentials: "include",
          headers: getAuthHeaders(),
        });
        if (!limitResponse.ok) throw new Error("Không thể kiểm tra giới hạn tài khoản Học viên/Phụ huynh.");
        const limitInfo = await limitResponse.json() as { limit: number | null; activeStudentCount: number; mode: "hrm" | "student" };
        if (limitInfo.mode === "student" && limitInfo.limit && limitInfo.activeStudentCount + pendingCreates.length > limitInfo.limit) {
          const projectedCount = limitInfo.activeStudentCount + pendingCreates.length;
          const reason = `Vượt quá giới hạn đăng ký ${projectedCount} tài khoản Học viên/Phụ huynh (giới hạn ${limitInfo.limit}). Không có hồ sơ mới nào được nhập. Vui lòng liên hệ để mở rộng giới hạn.`;
          for (const item of pendingCreates) {
            errorRows.push({
              row: item.index + 2,
              name: item.studentData.fullName,
              reason,
              rawData: item.row,
              errorColumns: [],
            });
          }
        } else {
          for (let createIndex = 0; createIndex < pendingCreates.length; createIndex++) {
            const { index, row, studentData, classCodes, rowLocationId } = pendingCreates[createIndex];
            try {
              const created = await createStudent.mutateAsync(studentData);
              successCount++;
              if (classCodes.length > 0 && created?.id) {
                for (const classCode of classCodes) {
                  classAssignments.push({ studentId: created.id, classCode, locationId: rowLocationId });
                }
              }
            } catch (err: any) {
              let reason = err?.message || "Lỗi không xác định";
              const apiErrorCols: number[] = [];
              try {
                const jsonStart = reason.indexOf("{");
                if (jsonStart !== -1) {
                  const parsed = JSON.parse(reason.substring(jsonStart));
                  if (parsed?.message) reason = parsed.message;
                }
              } catch (_) {}

              const reasonLower = reason.toLowerCase();
              if (reasonLower.includes("username") || reasonLower.includes("tài khoản")) {
                apiErrorCols.push(studentData.username && studentData.username !== String(row[0] ?? "").trim() ? 24 : 0);
              } else if (reasonLower.includes("mã học viên") || reasonLower.includes("code")) {
                apiErrorCols.push(0);
              }
              if (reasonLower.includes("phone") || reasonLower.includes("số điện thoại") || reasonLower.includes("sdt")) apiErrorCols.push(4);
              if (reasonLower.includes("email")) apiErrorCols.push(6);
              errorRows.push({ row: index + 2, name: studentData.fullName, reason, rawData: row, errorColumns: apiErrorCols });
            }
            setUploadProgress(Math.round(75 + ((createIndex + 1) / pendingCreates.length) * 20));
          }
        }
      }

      if (classAssignments.length > 0) {
        setUploadProgress(96);
        try {
          const response = await fetch("/api/students/import-class-assign", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...getAuthHeaders() },
            body: JSON.stringify(classAssignments),
          });
          const payload = await response.json().catch(() => null);
          if (!response.ok || payload?.success !== true) {
            throw new Error(payload?.message || "Không thể tạo lớp hoặc gán học viên vào lớp.");
          }
          classAssignmentSummary = {
            assigned: Number(payload.assigned) || 0,
            studentsAssigned: Number(payload.studentsAssigned) || 0,
            classesProcessed: Number(payload.classesProcessed) || 0,
            classesCreated: Number(payload.classesCreated) || 0,
          };
          if (classAssignmentSummary.assigned !== classAssignments.length) {
            classAssignmentSummary.error =
              `Chỉ hoàn tất ${classAssignmentSummary.assigned}/${classAssignments.length} lượt gán học viên vào lớp.`;
          }
        } catch (error: any) {
          classAssignmentSummary = {
            assigned: 0,
            studentsAssigned: 0,
            classesProcessed: 0,
            classesCreated: 0,
            error: error?.message || "Không thể tạo lớp hoặc gán học viên vào lớp.",
          };
        }

        if (classAssignmentSummary.assigned > 0) {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["/api/classes"] }),
            queryClient.invalidateQueries({ queryKey: ["/api/students/class-tabs"] }),
          ]);
        }
      }

      if (successCount > 0) {
        await queryClient.invalidateQueries({ queryKey: ["/api/students"] });
      }

      setUploadProgress(100);
      if (classAssignmentSummary?.error) {
        toast({
          title: "Học viên đã nhập nhưng gán lớp chưa hoàn tất",
          description: classAssignmentSummary.error,
          variant: "destructive",
        });
      }
      const totalRows = dataRows.filter((row) => row && row.length >= 2 && row[1]).length;
      try {
        const auditForm = new FormData();
        auditForm.append("file", importFile, importFile.name);
        auditForm.append("summary", JSON.stringify({
          locationId: importLocation || "",
          locationName: locations?.find((location: any) => location.id === importLocation)?.name || "",
          successCount,
          totalRows,
          errorCount: errorRows.length,
          classAssignments: classAssignmentSummary || null,
          allowDuplicatePhone: Boolean(options.allowDuplicatePhone),
          allowDuplicateEmail: Boolean(options.allowDuplicateEmail),
        }));
        const auditResponse = await fetch("/api/customers/activity-logs/import", {
          method: "POST",
          credentials: "include",
          headers: getAuthHeaders(),
          body: auditForm,
        });
        if (!auditResponse.ok) {
          const responseBody = await auditResponse.json().catch(() => null);
          throw new Error(responseBody?.message || "Không lưu được file gốc vào nhật ký.");
        }
        await queryClient.invalidateQueries({ queryKey: ["/api/customers/activity-logs"] });
      } catch (auditError: any) {
        toast({
          title: "Đã nhập xong nhưng chưa lưu được nhật ký file gốc",
          description: `${auditError?.message || "Không lưu được file gốc."} Kết quả nhập học viên vẫn được giữ.`,
          variant: "destructive",
        });
      }
      return {
        successCount,
        totalRows,
        errorRows,
        ...(classAssignmentSummary ? { classAssignmentSummary } : {}),
      };
    } catch (error: any) {
      toast({
        title: "Lỗi nhập dữ liệu",
        description: error.message || "Vui lòng kiểm tra định dạng file Excel (.xlsx).",
        variant: "destructive",
      });
      return { successCount: 0, totalRows: 0, errorRows: [] };
    } finally {
      setIsImporting(false);
      setUploadProgress(0);
    }
  };

  return { exportToExcel, downloadSample, downloadSupplementSample, handleImport, isImporting, uploadProgress, downloadErrorFile };
}
