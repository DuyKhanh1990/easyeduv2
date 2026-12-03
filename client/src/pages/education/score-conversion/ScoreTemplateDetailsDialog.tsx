import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { ScoreConversionTemplate } from "@shared/score-conversion";
import type { ScoreSheetTemplate } from "@shared/score-sheet-template";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiRequest } from "@/lib/queryClient";

type EvaluationSubCriterion = {
  id: string;
  name: string;
  parentId?: string | null;
  itemType?: "heading" | "criterion" | null;
};

type EvaluationCriterion = {
  id: string;
  name: string;
  subCriteria?: EvaluationSubCriterion[];
};

export type ScoreTemplateDetailsSelection =
  | { kind: "conversion"; template: ScoreConversionTemplate }
  | { kind: "score-sheet"; template: ScoreSheetTemplate };

type ScoreTemplateDetailsDialogProps = {
  selection: ScoreTemplateDetailsSelection | null;
  conversionTemplates: ScoreConversionTemplate[];
  onOpenChange: (open: boolean) => void;
};

const formatNumber = (value: number) => value.toLocaleString("vi-VN", { maximumFractionDigits: 4 });

function InfoItem({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm font-medium">{children}</dd>
    </div>
  );
}

function ruleLabel(method: "sum" | "average" | "custom" | undefined) {
  if (method === "sum") return "Cộng điểm";
  if (method === "custom") return "Công thức tùy chỉnh";
  return "Trung bình";
}

function ConversionDetails({ template }: { template: ScoreConversionTemplate }) {
  const threshold = template.overallRule.passThreshold;

  return (
    <div className="space-y-4">
      <section className="rounded-lg border bg-white p-4">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <InfoItem label="Tên loại bài kiểm tra">{template.typeName}</InfoItem>
          <InfoItem label="Loại cấu hình">{template.typeKey}</InfoItem>
          <InfoItem label="Cách tính điểm tổng">{ruleLabel(template.overallRule.method)}</InfoItem>
          {template.overallRule.method === "custom" && (
            <InfoItem label="Công thức tổng">{template.overallRule.formula || "Chưa nhập"}</InfoItem>
          )}
          {threshold.enabled && (
            <InfoItem label="Ngưỡng đạt">
              {formatNumber(threshold.minScore)} trở lên
              {" · "}
              {threshold.scoreSource === "overallRawScore" ? "điểm thô" : "điểm quy đổi"}
            </InfoItem>
          )}
        </dl>
      </section>

      {template.sections.map((section) => (
        <section key={section.id} className="space-y-3 rounded-lg border bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{section.name}</h3>
            <Badge variant="outline">{section.mappings.length} khoảng quy đổi</Badge>
          </div>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <InfoItem label="Thang điểm thô">
              {formatNumber(section.rawMinScore)}–{formatNumber(section.rawMaxScore)} {section.rawUnit}
            </InfoItem>
            <InfoItem label="Bước điểm thô">{formatNumber(section.rawStep)}</InfoItem>
            <InfoItem label="Thang điểm quy đổi">
              {formatNumber(section.convertedMinScore)}–{formatNumber(section.convertedMaxScore)} {section.convertedUnit}
            </InfoItem>
            <InfoItem label="Bước điểm quy đổi">{formatNumber(section.convertedStep)}</InfoItem>
          </dl>

          {section.mappings.length > 0 ? (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full min-w-[520px] text-left text-sm">
                <thead className="bg-muted/60 text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Điểm thô từ</th>
                    <th className="px-3 py-2 font-medium">Điểm thô đến</th>
                    <th className="px-3 py-2 font-medium">Điểm nội bộ</th>
                    <th className="px-3 py-2 font-medium">Điểm quy đổi</th>
                  </tr>
                </thead>
                <tbody>
                  {section.mappings.map((mapping) => (
                    <tr key={mapping.id} className="border-t">
                      <td className="px-3 py-2">{formatNumber(mapping.rawFrom)}</td>
                      <td className="px-3 py-2">{formatNumber(mapping.rawTo)}</td>
                      <td className="px-3 py-2">{formatNumber(mapping.internalScore)}</td>
                      <td className="px-3 py-2 font-medium">{formatNumber(mapping.convertedScore)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Chưa có khoảng quy đổi.</p>
          )}
        </section>
      ))}

      {template.overallRule.gradeBands.length > 0 && (
        <section className="rounded-lg border bg-white p-4">
          <h3 className="mb-3 font-semibold">Các ngưỡng xếp loại</h3>
          <div className="flex flex-wrap gap-2">
            {template.overallRule.gradeBands.map((band) => (
              <Badge key={band.id} variant="outline">
                {band.label}: {formatNumber(band.minScore)}–{formatNumber(band.maxScore)}
              </Badge>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function ScoreSheetDetails({
  template,
  conversionTemplates,
}: {
  template: ScoreSheetTemplate;
  conversionTemplates: ScoreConversionTemplate[];
}) {
  const conversion = conversionTemplates.find((item) => item.id === template.scoreConversionTemplateId);
  const overallRule = template.overallRule ?? conversion?.overallRule;
  const threshold = template.passThreshold ?? conversion?.overallRule.passThreshold;
  const criteriaQuery = useQuery<EvaluationCriterion[]>({
    queryKey: ["/api/evaluation-criteria"],
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/evaluation-criteria");
      return response.json();
    },
    enabled: template.evaluationCriteriaIds.length > 0,
  });
  const criteriaById = new Map(
    (criteriaQuery.data ?? []).map((criterion): [string, EvaluationCriterion] => [criterion.id, criterion]),
  );

  return (
    <div className="space-y-4">
      <section className="rounded-lg border bg-white p-4">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <InfoItem label="Mã bảng điểm">{template.code}</InfoItem>
          <InfoItem label="Tên bảng điểm">{template.name}</InfoItem>
          <InfoItem label="Bảng quy đổi">{conversion?.typeName ?? (template.scoreConversionTemplateId ? "Không tìm thấy" : "Không áp dụng")}</InfoItem>
          <InfoItem label="Số lần thi">{template.attemptCount}</InfoItem>
          <InfoItem label="Cách lấy kết quả">{template.scoringPolicy === "highest" ? "Điểm cao nhất" : "Lần thi mới nhất"}</InfoItem>
          <InfoItem label="Hạn chấm">
            {template.scoreDeadlineOffsetMinutes === 0
              ? "Không đặt hạn"
              : `${formatNumber(template.scoreDeadlineOffsetMinutes)} phút sau buổi thi`}
          </InfoItem>
          <InfoItem label="Công thức điểm tổng">
            {overallRule ? `${ruleLabel(overallRule.method)}${overallRule.method === "custom" ? ` · ${overallRule.formula}` : ""}` : "Theo điểm từng kỹ năng"}
          </InfoItem>
          {threshold?.enabled && (
            <InfoItem label="Ngưỡng đạt">
              {formatNumber(threshold.minScore)} trở lên
              {" · "}
              {threshold.scoreSource === "overallRawScore" ? "điểm thô" : "điểm quy đổi"}
            </InfoItem>
          )}
        </dl>
      </section>

      <section className="space-y-3 rounded-lg border bg-white p-4">
        <h3 className="font-semibold">Kỹ năng và phần thi</h3>
        {template.skills.length ? template.skills.map((skill) => {
          const section = conversion?.sections.find((item) => item.id === skill.sectionId);
          return (
            <div key={skill.id ?? skill.sectionId ?? skill.name} className="space-y-3 rounded-md border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full" style={{ backgroundColor: skill.color }} />
                  <h4 className="font-medium">{skill.name}</h4>
                </div>
                <Badge variant="outline">
                  {section ? `Liên kết: ${section.name}` : `Điểm thô tối đa: ${formatNumber(skill.rawMaxScore)}`}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                Công thức phần: {ruleLabel(skill.partFormula.method)}
                {skill.partFormula.method === "custom" && ` · ${skill.partFormula.formula}`}
              </p>
              {skill.parts.length ? (
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full min-w-[420px] text-left text-sm">
                    <thead className="bg-muted/60 text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 font-medium">Part</th>
                        <th className="px-3 py-2 font-medium">Điểm thô tối đa</th>
                      </tr>
                    </thead>
                    <tbody>
                      {skill.parts.map((part) => (
                        <tr key={part.id} className="border-t">
                          <td className="px-3 py-2">{part.name}</td>
                          <td className="px-3 py-2">{formatNumber(part.rawMaxScore)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">Không chia part.</p>
              )}
            </div>
          );
        }) : (
          <p className="text-sm text-muted-foreground">Chưa có kỹ năng.</p>
        )}
      </section>

      {(template.gradeBands?.length ?? 0) > 0 && (
        <section className="rounded-lg border bg-white p-4">
          <h3 className="mb-3 font-semibold">Các ngưỡng xếp loại</h3>
          <div className="flex flex-wrap gap-2">
            {template.gradeBands?.map((band) => (
              <Badge key={band.id} variant="outline">
                {band.label}: {formatNumber(band.minScore)}–{formatNumber(band.maxScore)}
              </Badge>
            ))}
          </div>
        </section>
      )}

      <section className="rounded-lg border bg-white p-4">
        <h3 className="mb-3 font-semibold">Tiêu chí đánh giá</h3>
        {template.evaluationCriteriaIds.length === 0 ? (
          <p className="text-sm text-muted-foreground">Không chọn tiêu chí đánh giá.</p>
        ) : criteriaQuery.isLoading ? (
          <p className="text-sm text-muted-foreground">Đang tải tiêu chí...</p>
        ) : (
          <ul className="space-y-2">
            {template.evaluationCriteriaIds.map((id) => (
              <li key={id} className="rounded-md border p-3">
                <p className="font-medium">{criteriaById.get(id)?.name ?? `Tiêu chí không còn tồn tại (${id})`}</p>
                {criteriaById.get(id)?.subCriteria?.length ? (
                  <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-muted-foreground">
                    {criteriaById.get(id)?.subCriteria?.map((criterion) => (
                      <li key={criterion.id}>{criterion.name}</li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function ScoreTemplateDetailsDialog({
  selection,
  conversionTemplates,
  onOpenChange,
}: ScoreTemplateDetailsDialogProps) {
  return (
    <Dialog open={Boolean(selection)} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-5xl overflow-y-auto bg-slate-100">
        <DialogHeader>
          <DialogTitle>
            {selection?.kind === "conversion"
              ? `Xem bảng điểm quy đổi: ${selection.template.typeName}`
              : selection?.kind === "score-sheet"
                ? `Xem bảng điểm mẫu: ${selection.template.name}`
                : "Xem chi tiết bảng điểm"}
          </DialogTitle>
          <DialogDescription>Thông tin đã lưu, ở chế độ chỉ xem.</DialogDescription>
        </DialogHeader>
        {selection?.kind === "conversion" && <ConversionDetails template={selection.template} />}
        {selection?.kind === "score-sheet" && (
          <ScoreSheetDetails template={selection.template} conversionTemplates={conversionTemplates} />
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Đóng
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
