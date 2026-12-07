export { db } from "../db";

export {
  eq, sql, and, inArray, arrayOverlaps, asc, desc, or, ilike, gte, lte, isNull, isNotNull,
} from "drizzle-orm";

export { format, parseISO } from "date-fns";

export {
  users, locations, staff, students, departments, roles,
  systemSettings,
  departmentsRelations, rolesRelations,
  crmPipelineGroups, crmRelationships, crmRejectReasons, crmCustomerSources, crmSchools,
  crmRequiredFields, crmCustomFields, crmRegistrationFormFields,
  courses, courseLocations, courseFeePackages,
  coursePrograms,
  courseProgramContents,
  staffAssignments, studentLocations,
  shiftTemplates, teacherAvailability, teacherAvailabilityWindows,
  classes, classSessions, studentClasses, studentSessions,
  freeClassRegistrations, freeClassDayAssignments,
  classSessionExclusions, classSessionTeacherAssignments,
  sessionContents, studentSessionContents,
  invoices, invoiceItems, invoicePaymentSchedule, invoiceSessionAllocations, invoiceCommissions, studentComments,
  tuitionPackageChangeRequests, tuitionPackageChangeOperations, tuitionPackageSessionAdjustments,
  studentWalletTransactions, attendanceFeeRules,
  teacherBookingBatches, teacherBookingSlots, teacherBookingClassSeries,
  invoicePrintTemplates,
  financeTransactionCategories, financePromotions, financeVouchers, financeVoucherUsages, financeFunds, financeFundTransactions,
  rolePermissions,
  questions,
  exams,
  examSections,
  examSectionQuestions,
  examQuestionGroups,
  examSubmissions,
  assessmentAuditLogs,
  studentRelationshipHistory,
  studentNotificationChannels,
} from "@shared/schema";

export type {
  User,
  Location,
  Staff, InsertStaff,
  Student, InsertStudent, StudentResponse,
  Department, InsertDepartment, Role, InsertRole, DepartmentWithRoles,
  CrmPipelineGroup, InsertCrmPipelineGroup,
  CrmRelationship, InsertCrmRelationship,
  CrmRejectReason, InsertCrmRejectReason,
  CrmCustomerSource, InsertCrmCustomerSource,
  CrmSchool, InsertCrmSchool,
  CrmCustomField, InsertCrmCustomField,
  Course, CourseWithLocations, InsertCourse, CourseFeePackage, InsertCourseFeePackage,
  CourseProgram, CourseProgramContent,
  ShiftTemplate, InsertShiftTemplate,
  TeacherAvailability, InsertTeacherAvailability,
  TeacherAvailabilityWindow, InsertTeacherAvailabilityWindow,
  Class, ClassSession,
  SessionContent, InsertSessionContent,
  StudentSessionContent, InsertStudentSessionContent,
  StudentComment, InsertStudentComment,
  FinanceTransactionCategory, InsertFinanceTransactionCategory,
  FinancePromotion, InsertFinancePromotion,
  FinanceVoucher, InsertFinanceVoucher,
  Invoice, InvoiceItem, InvoicePaymentSchedule,
  RolePermission,
  Question, InsertQuestion,
  InvoicePrintTemplateRow, InsertInvoicePrintTemplate,
  Exam, InsertExam,
  ExamSection, InsertExamSection,
  ExamQuestionGroup, InsertExamQuestionGroup,
  ExamSectionQuestion, InsertExamSectionQuestion,
  AssessmentAuditLog, InsertAssessmentAuditLog,
} from "@shared/schema";

export const getDayName = (dateStr: string): string => {
  const days = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
  return days[new Date(dateStr).getDay()];
};
