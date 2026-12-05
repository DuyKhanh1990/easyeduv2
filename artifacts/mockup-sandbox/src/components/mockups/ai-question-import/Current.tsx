import "./_group.css";
import { FileText, Sparkles, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

export function Current() {
  return (
    <main className="ai-import-mockup flex min-h-screen items-center justify-center bg-slate-950/90 p-4 text-foreground">
      <section className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border bg-background shadow-2xl">
        <header className="flex items-center justify-between border-b px-6 py-4">
          <h1 className="text-base font-semibold">Tải lên câu hỏi</h1>
          <X className="h-4 w-4 text-muted-foreground" />
        </header>
        <div className="space-y-4 overflow-y-auto p-6 pt-4">
          <div className="grid grid-cols-2 gap-2 rounded-lg bg-muted/50 p-1">
            <button className="rounded-md px-3 py-2 text-sm text-muted-foreground">Tải theo mẫu</button>
            <button className="flex items-center justify-center gap-2 rounded-md bg-background px-3 py-2 text-sm font-medium text-violet-700 shadow-sm">
              <Sparkles className="h-4 w-4" /> Nhận diện bằng AI
            </button>
          </div>
          <div className="rounded-lg border border-violet-200 bg-violet-50/70 p-4">
            <div className="flex items-start gap-3">
              <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-violet-600" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-violet-900">Nhận diện câu hỏi bằng AI</p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Tải ảnh, PDF hoặc Word có sẵn. AI sẽ tự tách câu và nhận diện loại câu hỏi; bạn có thể sửa từng câu trước khi nhập.
                </p>
                <p className="text-[11px] text-muted-foreground">
                  File được gửi tới AI đang cấu hình để xử lý; hệ thống không lưu file gốc. Hình minh họa không tự gắn vào câu đã nhập. Giới hạn 15 MB.
                </p>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3 rounded-lg border bg-background p-3">
            <FileText className="h-5 w-5 shrink-0 text-blue-600" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">English Test.pdf</p>
              <p className="text-xs text-muted-foreground">139.1 KB · 11 câu được nhận diện</p>
            </div>
            <X className="h-4 w-4 text-muted-foreground" />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-semibold">Kiểm tra câu hỏi nhận diện được</p>
              <p className="text-xs text-muted-foreground">Có thể sửa nội dung và loại câu trước khi lưu.</p>
            </div>
            <Button variant="outline" size="sm">Bỏ chọn tất cả</Button>
          </div>
          <div className="max-h-[45vh] space-y-3 overflow-y-auto pr-1">
            <section className="rounded-lg border bg-background p-3">
              <div className="mb-3 flex items-start gap-2">
                <Checkbox checked />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-muted-foreground">Câu 5</span>
                    <Badge variant="outline" className="text-[10px]">Điền vào chỗ trống</Badge>
                  </div>
                </div>
                <Trash2 className="h-4 w-4 text-muted-foreground" />
              </div>
              <div className="space-y-3 pl-6">
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_220px]">
                  <div className="space-y-1">
                    <Label className="text-xs">Loại câu hỏi</Label>
                    <Select defaultValue="fill_blank">
                      <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="fill_blank">Điền vào chỗ trống</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Điểm</Label>
                    <Input defaultValue="1" className="h-9" />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Nội dung câu hỏi</Label>
                  <Textarea defaultValue="She is looking forward to _________ her grandparents during the summer holiday." rows={3} />
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs">Chỗ trống và đáp án chấp nhận</Label>
                    <Button variant="outline" size="sm" className="h-7 text-xs">Thêm chỗ trống</Button>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-[64px_1fr_72px_auto]">
                    <Input defaultValue="1" className="h-8" />
                    <Input defaultValue="visiting" className="h-8" />
                    <Input defaultValue="1" className="h-8" />
                    <X className="mt-2 h-4 w-4 text-muted-foreground" />
                  </div>
                </div>
              </div>
            </section>
          </div>
          <footer className="flex items-center justify-between gap-3 border-t pt-3">
            <p className="text-xs text-muted-foreground">11 câu đã chọn</p>
            <div className="flex gap-2">
              <Button variant="outline">Hủy</Button>
              <Button className="bg-violet-600 hover:bg-violet-700">Nhập 11 câu</Button>
            </div>
          </footer>
        </div>
      </section>
    </main>
  );
}
