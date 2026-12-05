import "./_group.css";
import { Check, FileText, Sparkles, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

export function TwoPane() {
  return (
    <main className="ai-import-mockup flex min-h-screen items-center justify-center bg-slate-950/90 p-3 text-foreground">
      <section className="flex h-[94vh] w-[95vw] max-w-[1500px] flex-col overflow-hidden rounded-xl border bg-background shadow-2xl">
        <header className="flex shrink-0 items-center justify-between border-b px-6 py-4">
          <h1 className="text-base font-semibold">Tải lên câu hỏi</h1>
          <X className="h-4 w-4 text-muted-foreground" />
        </header>
        <div className="grid shrink-0 grid-cols-2 gap-2 border-b px-6 py-3">
          <button className="rounded-md bg-muted/50 px-3 py-2 text-sm text-muted-foreground">Tải theo mẫu</button>
          <button className="flex items-center justify-center gap-2 rounded-md bg-violet-50 px-3 py-2 text-sm font-medium text-violet-700">
            <Sparkles className="h-4 w-4" /> Nhận diện bằng AI
          </button>
        </div>
        <div className="grid min-h-0 flex-1 gap-5 p-5 lg:grid-cols-[270px_minmax(0,1fr)] lg:p-6">
          <aside className="flex min-h-0 flex-col gap-4 overflow-y-auto">
            <div className="rounded-lg border border-violet-200 bg-violet-50/70 p-4">
              <div className="flex items-start gap-3">
                <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-violet-600" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-violet-900">Nhận diện bằng AI</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Kiểm tra nội dung AI trích xuất trước khi nhập vào ngân hàng câu hỏi.
                  </p>
                </div>
              </div>
            </div>
            <div className="rounded-lg border bg-background p-4">
              <div className="flex items-start gap-3">
                <FileText className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" />
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-semibold">English Test.pdf</p>
                  <p className="mt-1 text-xs text-muted-foreground">139.1 KB</p>
                </div>
                <Check className="h-4 w-4 shrink-0 text-emerald-600" />
              </div>
              <div className="mt-4 space-y-2 border-t pt-3 text-xs">
                <div className="flex justify-between gap-2"><span className="text-muted-foreground">Đã nhận diện</span><strong>11 câu</strong></div>
                <div className="flex justify-between gap-2"><span className="text-muted-foreground">Trắc nghiệm</span><strong>10 câu</strong></div>
                <div className="flex justify-between gap-2"><span className="text-muted-foreground">Câu hỏi nối</span><strong>1 câu</strong></div>
              </div>
              <Button variant="outline" size="sm" className="mt-4 w-full">Đổi file</Button>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              Kiểm tra kỹ đáp án và các cặp nối trước khi lưu.
            </div>
            <p className="px-1 text-[11px] leading-relaxed text-muted-foreground">
              File được gửi đến AI đang cấu hình để xử lý, không lưu file gốc. Hình minh họa cần được đính kèm lại sau khi nhập.
            </p>
          </aside>

          <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border bg-muted/20">
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-background px-4 py-3">
              <div>
                <h2 className="text-sm font-semibold">Câu hỏi nhận diện được</h2>
                <p className="text-xs text-muted-foreground">Sửa từng câu ngay tại đây trước khi lưu.</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">11 câu đã chọn</span>
                <Button variant="outline" size="sm">Bỏ chọn tất cả</Button>
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
              <article className="rounded-lg border bg-background p-4 shadow-sm">
                <div className="mb-4 flex items-start gap-3">
                  <Checkbox checked className="mt-1" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">Câu 1</span>
                      <Badge variant="outline" className="text-[10px]">Trắc nghiệm một đáp án</Badge>
                    </div>
                  </div>
                  <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground"><Trash2 className="h-4 w-4" /></Button>
                </div>
                <div className="space-y-4 pl-7">
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_150px]">
                    <div className="space-y-1">
                      <Label className="text-xs">Loại câu hỏi</Label>
                      <Select defaultValue="single_choice">
                        <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="single_choice">Trắc nghiệm một đáp án</SelectItem></SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Điểm</Label>
                      <Input defaultValue="1" className="h-9" />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Nội dung câu hỏi</Label>
                    <Textarea defaultValue="By the time we arrived at the station, the train _________." rows={2} />
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <Label className="text-xs">Các lựa chọn</Label>
                      <Button variant="outline" size="sm" className="h-7 text-xs">Thêm lựa chọn</Button>
                    </div>
                    {[
                      ["A", "already left"],
                      ["B", "has already left"],
                      ["C", "had already left"],
                      ["D", "was already leaving"],
                    ].map(([letter, text]) => (
                      <div key={letter} className="flex items-center gap-2">
                        <Badge variant="secondary" className="w-8 justify-center">{letter}</Badge>
                        <Input defaultValue={text} className="h-8" />
                        <X className="h-4 w-4 shrink-0 text-muted-foreground" />
                      </div>
                    ))}
                    <div className="space-y-1 pt-1">
                      <Label className="text-xs">Đáp án đúng</Label>
                      <Input defaultValue="C" className="h-8" />
                    </div>
                  </div>
                </div>
              </article>
              <article className="rounded-lg border bg-background p-4 shadow-sm">
                <div className="flex items-start gap-3">
                  <Checkbox checked className="mt-1" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">Câu 11</span>
                      <Badge variant="outline" className="text-[10px]">Câu hỏi nối</Badge>
                    </div>
                    <p className="mt-2 text-sm">Connect each item in Column A with the most appropriate ending in Column B.</p>
                    <p className="mt-2 text-xs text-muted-foreground">6 cặp nối · kiểm tra đáp án đã ghép</p>
                  </div>
                  <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground"><Trash2 className="h-4 w-4" /></Button>
                </div>
              </article>
            </div>

            <footer className="flex shrink-0 items-center justify-between gap-3 border-t bg-background px-4 py-3">
              <p className="text-xs text-muted-foreground">Đang xem 1 trong 11 câu</p>
              <div className="flex gap-2">
                <Button variant="outline">Hủy</Button>
                <Button className="bg-violet-600 hover:bg-violet-700">Nhập 11 câu</Button>
              </div>
            </footer>
          </section>
        </div>
      </section>
    </main>
  );
}
