import { useState, useEffect, useCallback, useId, useRef } from "react";
import type { MutableRefObject } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import { Extension, Node, getMarkRange, mergeAttributes, type Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import Placeholder from "@tiptap/extension-placeholder";
import Youtube from "@tiptap/extension-youtube";
import Link from "@tiptap/extension-link";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyle, FontFamily, FontSize } from "@tiptap/extension-text-style";
import { Color } from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import Underline from "@tiptap/extension-underline";
import {
  Bold, Italic, Underline as UnderlineIcon, Strikethrough,
  AlignLeft, AlignCenter, AlignRight, AlignJustify,
  List, ListOrdered, ImageIcon, Paperclip, Link as LinkIcon,
  Baseline, Highlighter, Table2, Plus, Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { getAuthHeaders } from "@/lib/queryClient";
import { TableKit } from "@tiptap/extension-table";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { CellSelection } from "@tiptap/pm/tables";
import {
  Popover, PopoverContent, PopoverTrigger,
} from "@/components/ui/popover";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

const VideoExtension = Node.create({
  name: "video",
  group: "block",
  atom: true,
  addAttributes() {
    return {
      src: { default: null },
      controls: { default: true },
      style: { default: "max-width:100%;border-radius:6px;margin:6px 0" },
    };
  },
  parseHTML() {
    return [{ tag: "video[src]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["video", mergeAttributes({ controls: true, style: "max-width:480px;width:100%;border-radius:6px;margin:6px 0;display:block" }, HTMLAttributes)];
  },
});

const AudioExtension = Node.create({
  name: "audio",
  group: "block",
  atom: true,
  addAttributes() {
    return {
      src: { default: null },
      controls: { default: true },
      style: { default: "width:100%;margin:6px 0" },
    };
  },
  parseHTML() {
    return [{ tag: "audio[src]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["audio", mergeAttributes({ controls: true, style: "width:100%;margin:6px 0" }, HTMLAttributes)];
  },
});

async function uploadFilesApi(files: File[]): Promise<{ name: string; url: string; mimetype?: string }[]> {
  const formData = new FormData();
  files.forEach((f) => formData.append("files", f));
  const res = await fetch("/api/upload", { method: "POST", body: formData, headers: getAuthHeaders(), credentials: "include" });
  if (!res.ok) throw new Error("Tải file thất bại");
  const data = await res.json();
  return data.files as { name: string; url: string; mimetype?: string }[];
}

function isImageUrl(url: string) {
  return /\.(jpg|jpeg|png|gif|webp|svg|bmp)(\?.*)?$/i.test(url);
}
function isVideoUrl(url: string) {
  return /\.(mp4|webm|ogg|mov)(\?.*)?$/i.test(url);
}
function isAudioUrl(url: string) {
  return /\.(mp3|wav|ogg|aac|m4a)(\?.*)?$/i.test(url);
}
function getYoutubeId(url: string): string | null {
  const m = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([^&\s?#]+)/);
  return m ? m[1] : null;
}

export function legacyToHtml(value: string): string {
  if (!value) return "";
  if (value.trim().startsWith("<")) return value;
  const lines = value.split("\n");
  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return "<p></p>";
      if (isImageUrl(trimmed)) return `<img src="${trimmed}" />`;
      if (isVideoUrl(trimmed))
        return `<video src="${trimmed}" controls style="max-width:480px;width:100%;border-radius:6px;margin:6px 0;display:block"></video>`;
      if (isAudioUrl(trimmed))
        return `<audio src="${trimmed}" controls style="width:100%;margin:6px 0"></audio>`;
      const ytId = getYoutubeId(trimmed);
      if (ytId)
        return `<div data-youtube-video><iframe src="https://www.youtube.com/embed/${ytId}" frameborder="0" allowfullscreen style="width:100%;aspect-ratio:16/9;border-radius:6px;margin:6px 0"></iframe></div>`;
      return `<p>${trimmed}</p>`;
    })
    .join("");
}

const TEXT_COLORS = [
  { label: "Mặc định", value: "" },
  { label: "Đen", value: "#000000" },
  { label: "Xám đậm", value: "#374151" },
  { label: "Xám", value: "#6B7280" },
  { label: "Đỏ", value: "#EF4444" },
  { label: "Cam", value: "#F97316" },
  { label: "Vàng", value: "#CA8A04" },
  { label: "Xanh lá", value: "#16A34A" },
  { label: "Xanh dương", value: "#2563EB" },
  { label: "Tím", value: "#9333EA" },
  { label: "Hồng", value: "#EC4899" },
  { label: "Trắng", value: "#FFFFFF" },
];

const HIGHLIGHT_COLORS = [
  { label: "Bỏ nền", value: "" },
  { label: "Vàng", value: "#FEF08A" },
  { label: "Xanh lá nhạt", value: "#BBF7D0" },
  { label: "Xanh dương nhạt", value: "#BAE6FD" },
  { label: "Hồng nhạt", value: "#FBCFE8" },
  { label: "Tím nhạt", value: "#E9D5FF" },
  { label: "Cam nhạt", value: "#FED7AA" },
  { label: "Đỏ nhạt", value: "#FECACA" },
  { label: "Xám nhạt", value: "#E5E7EB" },
];

interface ToolbarBtnProps {
  active?: boolean;
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}
function ToolbarBtn({ active, title, onClick, children }: ToolbarBtnProps) {
  return (
    <button
      type="button"
      title={title}
      onMouseDown={(e) => { e.preventDefault(); onClick(); }}
      className={cn(
        "p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors",
        active && "bg-muted text-foreground"
      )}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <div className="w-px h-4 bg-border mx-0.5 self-center" />;
}

interface ColorSwatchProps {
  colors: { label: string; value: string }[];
  onSelect: (val: string) => void;
  onClose: () => void;
}
function ColorSwatches({ colors, onSelect, onClose }: ColorSwatchProps) {
  return (
    <div className="grid grid-cols-6 gap-1 p-2">
      {colors.map((c) => (
        <button
          key={c.value || "none"}
          type="button"
          title={c.label}
          onClick={() => { onSelect(c.value); onClose(); }}
          className={cn(
            "w-6 h-6 rounded border border-border hover:scale-110 transition-transform",
            c.value === "" && "bg-white dark:bg-zinc-800 text-[10px] text-muted-foreground flex items-center justify-center"
          )}
          style={c.value ? { backgroundColor: c.value } : undefined}
        >
          {c.value === "" ? "✕" : null}
        </button>
      ))}
    </div>
  );
}

function isSelectionInsideTable(editor: Editor): boolean {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === "table") return true;
  }
  return false;
}

const TableSelectionHighlight = Extension.create({
  name: "tableSelectionHighlight",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          decorations(state) {
            if (state.selection instanceof CellSelection) return DecorationSet.empty;
            const { $from } = state.selection;
            let cellDepth = -1;
            for (let depth = $from.depth; depth > 0; depth -= 1) {
              const nodeName = $from.node(depth).type.name;
              if (nodeName === "tableCell" || nodeName === "tableHeader") {
                cellDepth = depth;
                break;
              }
            }
            if (cellDepth < 0) return DecorationSet.empty;
            const cellPosition = $from.before(cellDepth);
            const cell = $from.node(cellDepth);
            return DecorationSet.create(state.doc, [
              Decoration.node(cellPosition, cellPosition + cell.nodeSize, {
                class: "rich-editor-active-cell",
              }),
            ]);
          },
        },
      }),
    ];
  },
});

type TableSelectionMode = "cell" | "row" | "column";

function selectTableRegion(editor: Editor, mode: TableSelectionMode) {
  const { selection, doc } = editor.state;
  let anchorCell = selection instanceof CellSelection ? selection.$anchorCell : null;
  let headCell = selection instanceof CellSelection ? selection.$headCell : null;

  const findCellPosition = (position: typeof selection.$from): number | null => {
    for (let depth = position.depth; depth > 0; depth -= 1) {
      const nodeName = position.node(depth).type.name;
      if (nodeName === "tableCell" || nodeName === "tableHeader") return position.before(depth);
    }
    return null;
  };

  if (!anchorCell || !headCell) {
    const anchorPosition = findCellPosition(selection.$from);
    const headPosition = findCellPosition(selection.$to) ?? anchorPosition;
    if (anchorPosition === null || headPosition === null) return;
    anchorCell = doc.resolve(anchorPosition);
    headCell = doc.resolve(headPosition);
  }

  const nextSelection =
    mode === "row"
      ? CellSelection.rowSelection(anchorCell, headCell)
      : mode === "column"
        ? CellSelection.colSelection(anchorCell, headCell)
        : new CellSelection(anchorCell);
  editor.view.dispatch(editor.state.tr.setSelection(nextSelection).scrollIntoView());
  editor.view.focus();
}

function TableToolbarButton({
  title,
  onClick,
  disabled = false,
  danger = false,
  children,
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={() => {
        if (!disabled) onClick();
      }}
      className={cn(
        "inline-flex h-7 items-center gap-1 rounded border border-border bg-background px-2 text-[11px] font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40",
        danger && "text-destructive hover:bg-destructive/10"
      )}
    >
      {children}
    </button>
  );
}

export interface RichEditorProps {
  value: string;
  onChange: (val: string) => void;
  editorRef?: MutableRefObject<{ getHTML: () => string } | null>;
  placeholder?: string;
  minHeight?: string;
  /** Giới hạn chiều cao vùng soạn thảo — khi vượt quá sẽ scroll nội bộ thay vì đẩy dialog ra ngoài */
  maxHeight?: string;
  /** Bật công cụ chèn bảng cho các nội dung cần trình bày dạng bảng. */
  enableTable?: boolean;
}

export function RichEditor({ value, onChange, editorRef, placeholder, minHeight = "72px", maxHeight, enableTable = true }: RichEditorProps) {
  const { toast } = useToast();
  const linkFieldId = useId();
  const [isUploading, setIsUploading] = useState(false);
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkText, setLinkText] = useState("");
  const [linkSelectionMode, setLinkSelectionMode] = useState<"selected" | "insert">("insert");
  const pendingLinkSelection = useRef<{ from: number; to: number } | null>(null);
  const [colorOpen, setColorOpen] = useState(false);
  const [highlightOpen, setHighlightOpen] = useState(false);
  const [tableOpen, setTableOpen] = useState(false);
  const [tableSize, setTableSize] = useState({ rows: 1, cols: 1 });
  const [selectionInsideTable, setSelectionInsideTable] = useState(false);
  const [canMergeCells, setCanMergeCells] = useState(false);
  const [canSplitCell, setCanSplitCell] = useState(false);
  const updateTableToolbarState = useCallback((activeEditor: Editor) => {
    setSelectionInsideTable(isSelectionInsideTable(activeEditor));
    setCanMergeCells(activeEditor.can().mergeCells());
    setCanSplitCell(activeEditor.can().splitCell());
  }, []);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        codeBlock: false,
        blockquote: false,
        horizontalRule: false,
      }),
      Image.configure({ inline: false, allowBase64: false }),
      VideoExtension,
      AudioExtension,
      Youtube.configure({ width: 480, height: 270, nocookie: true }),
      Link.configure({ openOnClick: false, autolink: true, linkOnPaste: true }),
      Placeholder.configure({ placeholder: placeholder ?? "Nhập nội dung..." }),
      TextAlign.configure({ types: ["paragraph", "heading"] }),
      TextStyle,
      FontFamily,
      FontSize,
      Color,
      Highlight.configure({ multicolor: true }),
      Underline,
      ...(enableTable
        ? [
            TableKit.configure({
              table: {
                resizable: true,
                HTMLAttributes: { class: "rich-content-table" },
              },
            }),
            TableSelectionHighlight,
          ]
        : []),
    ],
    content: legacyToHtml(value),
    onCreate: ({ editor }) => updateTableToolbarState(editor),
    onSelectionUpdate: ({ editor }) => updateTableToolbarState(editor),
    onUpdate: ({ editor }) => {
      updateTableToolbarState(editor);
      const html = editor.getHTML();
      onChange(html === "<p></p>" ? "" : html);
    },
    editorProps: {
      attributes: {
        class: `prose prose-sm max-w-none focus:outline-none px-3 py-2 text-sm`,
        style: `min-height: ${minHeight}`,
      },
      handlePaste(view, event) {
        const items = Array.from(event.clipboardData?.items ?? []);
        const imageItem = items.find((i) => i.type.startsWith("image/"));
        if (imageItem) {
          event.preventDefault();
          const file = imageItem.getAsFile();
          if (!file) return false;
          setIsUploading(true);
          uploadFilesApi([file])
            .then((results) => {
              view.dispatch(
                view.state.tr.replaceSelectionWith(
                  view.state.schema.nodes.image.create({ src: results[0].url })
                )
              );
            })
            .catch(() => toast({ title: "Lỗi upload ảnh", variant: "destructive" }))
            .finally(() => setIsUploading(false));
          return true;
        }
        return false;
      },
    },
  });

  useEffect(() => {
    if (!editorRef) return;
    editorRef.current = editor;
    return () => {
      if (editorRef.current === editor) editorRef.current = null;
    };
  }, [editor, editorRef]);

  useEffect(() => {
    if (!editor) return;
    const current = editor.getHTML();
    const incoming = legacyToHtml(value);
    if (current !== incoming && (incoming !== "<p></p>" || value === "")) {
      editor.commands.setContent(incoming, { emitUpdate: false });
    }
  }, [value, editor]);

  const handleMediaAttach = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files || []);
      if (!files.length || !editor) return;
      setIsUploading(true);
      try {
        const results = await uploadFilesApi(files);
        results.forEach((r) => {
          const mime = r.mimetype ?? "";
          const isImage = mime.startsWith("image/") || isImageUrl(r.url) || isImageUrl(r.name);
          const isVideo = mime.startsWith("video/") || isVideoUrl(r.url) || isVideoUrl(r.name);
          const isAudio = mime.startsWith("audio/") || isAudioUrl(r.url) || isAudioUrl(r.name);

          if (isImage) {
            editor.chain().focus().setImage({ src: r.url }).run();
          } else if (isVideo) {
            editor
              .chain()
              .focus()
              .insertContent({ type: "video", attrs: { src: r.url } })
              .run();
          } else if (isAudio) {
            editor
              .chain()
              .focus()
              .insertContent({ type: "audio", attrs: { src: r.url } })
              .run();
          }
        });
      } catch {
        toast({ title: "Lỗi upload file", variant: "destructive" });
      } finally {
        setIsUploading(false);
        e.target.value = "";
      }
    },
    [editor, toast]
  );

  const handleYoutube = useCallback(() => {
    const url = window.prompt("Dán link YouTube:");
    if (!url || !editor) return;
    const ytId = getYoutubeId(url.trim());
    if (ytId) {
      editor.chain().focus().setYoutubeVideo({ src: url.trim() }).run();
    } else {
      toast({
        title: "Link không hợp lệ",
        description: "Vui lòng nhập link YouTube hợp lệ",
        variant: "destructive",
      });
    }
  }, [editor, toast]);

  const handleLink = useCallback(() => {
    if (!editor) return;
    const { selection } = editor.state;
    const activeLinkRange = selection.empty && editor.isActive("link")
      ? getMarkRange(selection.$from, editor.schema.marks.link)
      : undefined;
    const from = activeLinkRange?.from ?? selection.from;
    const to = activeLinkRange?.to ?? selection.to;
    const selectedText = from < to ? editor.state.doc.textBetween(from, to, " ") : "";

    pendingLinkSelection.current = { from, to };
    setLinkSelectionMode(selectedText ? "selected" : "insert");
    setLinkText(selectedText);
    setLinkUrl(editor.getAttributes("link").href ?? "");
    setLinkDialogOpen(true);
  }, [editor]);

  const handleSaveLink = useCallback((event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editor || !pendingLinkSelection.current) return;

    const { from, to } = pendingLinkSelection.current;
    const trimmedUrl = linkUrl.trim();
    if (!trimmedUrl) {
      if (from < to) {
        editor.chain().focus().setTextSelection({ from, to }).unsetLink().run();
        setLinkDialogOpen(false);
        return;
      }
      toast({ title: "Vui lòng nhập đường dẫn liên kết", variant: "destructive" });
      return;
    }

    const label = linkText.trim();
    if (linkSelectionMode === "insert" && !label) {
      toast({ title: "Vui lòng nhập tên hiển thị cho liên kết", variant: "destructive" });
      return;
    }

    const href = /^https?:\/\//i.test(trimmedUrl) ? trimmedUrl : `https://${trimmedUrl}`;
    const attributes = { href, target: "_blank", rel: "noopener noreferrer" };
    if (linkSelectionMode === "selected") {
      editor.chain().focus().setTextSelection({ from, to }).setLink(attributes).run();
    } else {
      editor
        .chain()
        .focus()
        .setTextSelection(from)
        .insertContent({
          type: "text",
          text: label,
          marks: [{ type: "link", attrs: attributes }],
        })
        .run();
    }
    setLinkDialogOpen(false);
  }, [editor, linkSelectionMode, linkText, linkUrl, toast]);

  if (!editor) return null;

  const currentColor = editor.getAttributes("textStyle").color ?? "";
  const currentHighlight = editor.getAttributes("highlight").color ?? "";
  const currentFontFamily = editor.getAttributes("textStyle").fontFamily ?? "";
  const currentFontSize = editor.getAttributes("textStyle").fontSize ?? "";

  return (
    <div className={cn("tiptap-rich-editor rounded-md border border-input bg-background", isUploading && "opacity-60 pointer-events-none")}>
      <div className="flex flex-wrap items-center gap-0.5 px-1.5 py-1 border-b border-border/50">

        {/* Font family */}
        <select
          title="Font chữ"
          value={currentFontFamily}
          onMouseDown={(e) => e.stopPropagation()}
          onChange={(e) => {
            const v = e.target.value;
            if (v) editor.chain().focus().setFontFamily(v).run();
            else editor.chain().focus().unsetFontFamily().run();
          }}
          className="h-6 rounded border border-border bg-background text-[11px] text-foreground px-1 cursor-pointer hover:bg-muted focus:outline-none focus:ring-1 focus:ring-ring max-w-[110px]"
        >
          <option value="">Mặc định</option>
          <option value="Arial, sans-serif">Arial</option>
          <option value="Verdana, sans-serif">Verdana</option>
          <option value="Trebuchet MS, sans-serif">Trebuchet</option>
          <option value="Georgia, serif">Georgia</option>
          <option value="Times New Roman, serif">Times New Roman</option>
          <option value="Courier New, monospace">Courier New</option>
          <option value="'Segoe UI', sans-serif">Segoe UI</option>
        </select>

        {/* Font size */}
        <select
          title="Cỡ chữ"
          value={currentFontSize}
          onMouseDown={(e) => e.stopPropagation()}
          onChange={(e) => {
            const v = e.target.value;
            if (v) editor.chain().focus().setFontSize(v).run();
            else editor.chain().focus().unsetFontSize().run();
          }}
          className="h-6 w-14 rounded border border-border bg-background text-[11px] text-foreground px-1 cursor-pointer hover:bg-muted focus:outline-none focus:ring-1 focus:ring-ring"
        >
          <option value="">Cỡ</option>
          <option value="10px">10</option>
          <option value="11px">11</option>
          <option value="12px">12</option>
          <option value="14px">14</option>
          <option value="16px">16</option>
          <option value="18px">18</option>
          <option value="20px">20</option>
          <option value="24px">24</option>
          <option value="28px">28</option>
          <option value="32px">32</option>
          <option value="36px">36</option>
          <option value="48px">48</option>
        </select>

        <Divider />

        <ToolbarBtn active={editor.isActive("bold")} title="Đậm (Ctrl+B)" onClick={() => editor.chain().focus().toggleBold().run()}>
          <Bold className="w-3.5 h-3.5" />
        </ToolbarBtn>
        <ToolbarBtn active={editor.isActive("italic")} title="Nghiêng (Ctrl+I)" onClick={() => editor.chain().focus().toggleItalic().run()}>
          <Italic className="w-3.5 h-3.5" />
        </ToolbarBtn>
        <ToolbarBtn active={editor.isActive("underline")} title="Gạch chân (Ctrl+U)" onClick={() => editor.chain().focus().toggleUnderline().run()}>
          <UnderlineIcon className="w-3.5 h-3.5" />
        </ToolbarBtn>
        <ToolbarBtn active={editor.isActive("strike")} title="Gạch ngang" onClick={() => editor.chain().focus().toggleStrike().run()}>
          <Strikethrough className="w-3.5 h-3.5" />
        </ToolbarBtn>

        <Divider />

        <Popover open={colorOpen} onOpenChange={setColorOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              title="Màu chữ"
              className="p-1 rounded hover:bg-muted transition-colors flex flex-col items-center gap-0"
            >
              <Baseline className="w-3.5 h-3.5 text-muted-foreground" />
              <div
                className="w-3.5 h-1 rounded-sm border border-border/50"
                style={{ backgroundColor: currentColor || "#000000" }}
              />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="start">
            <p className="text-xs text-muted-foreground px-2 pt-2 pb-1 font-medium">Màu chữ</p>
            <ColorSwatches
              colors={TEXT_COLORS}
              onSelect={(v) => {
                if (v) editor.chain().focus().setColor(v).run();
                else editor.chain().focus().unsetColor().run();
              }}
              onClose={() => setColorOpen(false)}
            />
          </PopoverContent>
        </Popover>

        <Popover open={highlightOpen} onOpenChange={setHighlightOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              title="Màu nền"
              className="p-1 rounded hover:bg-muted transition-colors flex flex-col items-center gap-0"
            >
              <Highlighter className="w-3.5 h-3.5 text-muted-foreground" />
              <div
                className="w-3.5 h-1 rounded-sm border border-border/50"
                style={{ backgroundColor: currentHighlight || "transparent" }}
              />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="start">
            <p className="text-xs text-muted-foreground px-2 pt-2 pb-1 font-medium">Màu nền chữ</p>
            <ColorSwatches
              colors={HIGHLIGHT_COLORS}
              onSelect={(v) => {
                if (v) editor.chain().focus().setHighlight({ color: v }).run();
                else editor.chain().focus().unsetHighlight().run();
              }}
              onClose={() => setHighlightOpen(false)}
            />
          </PopoverContent>
        </Popover>

        <Divider />

        <ToolbarBtn active={editor.isActive({ textAlign: "left" })} title="Căn trái" onClick={() => editor.chain().focus().setTextAlign("left").run()}>
          <AlignLeft className="w-3.5 h-3.5" />
        </ToolbarBtn>
        <ToolbarBtn active={editor.isActive({ textAlign: "center" })} title="Căn giữa" onClick={() => editor.chain().focus().setTextAlign("center").run()}>
          <AlignCenter className="w-3.5 h-3.5" />
        </ToolbarBtn>
        <ToolbarBtn active={editor.isActive({ textAlign: "right" })} title="Căn phải" onClick={() => editor.chain().focus().setTextAlign("right").run()}>
          <AlignRight className="w-3.5 h-3.5" />
        </ToolbarBtn>
        <ToolbarBtn active={editor.isActive({ textAlign: "justify" })} title="Căn đều" onClick={() => editor.chain().focus().setTextAlign("justify").run()}>
          <AlignJustify className="w-3.5 h-3.5" />
        </ToolbarBtn>

        <Divider />

        <ToolbarBtn active={editor.isActive("bulletList")} title="Danh sách" onClick={() => editor.chain().focus().toggleBulletList().run()}>
          <List className="w-3.5 h-3.5" />
        </ToolbarBtn>
        <ToolbarBtn active={editor.isActive("orderedList")} title="Danh sách đánh số" onClick={() => editor.chain().focus().toggleOrderedList().run()}>
          <ListOrdered className="w-3.5 h-3.5" />
        </ToolbarBtn>

        <Divider />

        <label title="Đính kèm ảnh / video / audio" className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer">
          <ImageIcon className="w-3.5 h-3.5" />
          <input
            type="file"
            accept="image/*,video/mp4,video/webm,audio/mpeg,audio/mp3,audio/wav,audio/aac"
            multiple
            className="hidden"
            onChange={handleMediaAttach}
          />
        </label>
        <ToolbarBtn title="Chèn video YouTube" onClick={handleYoutube}>
          <Paperclip className="w-3.5 h-3.5" />
        </ToolbarBtn>
        <ToolbarBtn active={editor.isActive("link")} title="Gắn link vào đoạn văn bản" onClick={handleLink}>
          <LinkIcon className="w-3.5 h-3.5" />
        </ToolbarBtn>
        {enableTable && (
          <Popover open={tableOpen} onOpenChange={setTableOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                title="Chèn bảng"
                aria-label="Chèn bảng"
                data-testid="rich-editor-insert-table"
                className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                <Table2 className="w-3.5 h-3.5" />
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-3" align="end">
              <p className="text-xs font-medium text-muted-foreground mb-2">Chọn kích thước bảng</p>
              <div className="grid grid-cols-8 gap-1" role="group" aria-label="Kích thước bảng">
                {Array.from({ length: 64 }, (_, index) => {
                  const rows = Math.floor(index / 8) + 1;
                  const cols = (index % 8) + 1;
                  const isHighlighted = rows <= tableSize.rows && cols <= tableSize.cols;
                  return (
                    <button
                      key={`${rows}-${cols}`}
                      type="button"
                      title={`${cols} cột × ${rows} dòng`}
                      aria-label={`Chèn bảng ${rows} dòng ${cols} cột`}
                      aria-pressed={rows === tableSize.rows && cols === tableSize.cols}
                      onMouseEnter={() => setTableSize({ rows, cols })}
                      onFocus={() => setTableSize({ rows, cols })}
                      onClick={() => {
                        editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
                        setTableOpen(false);
                      }}
                      className={cn(
                        "h-5 w-5 rounded-[2px] border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isHighlighted
                          ? "border-blue-500 bg-blue-200 dark:bg-blue-900"
                          : "border-border bg-muted/30 hover:border-blue-400"
                      )}
                    />
                  );
                })}
              </div>
              <p className="mt-2 text-center text-sm font-medium text-foreground">
                {tableSize.cols} × {tableSize.rows}
              </p>
            </PopoverContent>
          </Popover>
        )}

        {isUploading && <span className="text-[10px] text-muted-foreground ml-1">Đang tải...</span>}
      </div>

      <div
        style={maxHeight ? { maxHeight, overflowY: "auto" } : undefined}
        className={maxHeight ? "overflow-y-auto" : undefined}
      >
        {enableTable && selectionInsideTable && (
          <div
            className="flex flex-wrap items-center gap-1.5 border-y border-border/60 bg-muted/30 px-2 py-1.5"
            aria-label="Công cụ chỉnh sửa bảng"
            data-testid="rich-editor-table-toolbar"
          >
            <span className="mr-1 text-[11px] font-semibold text-muted-foreground">Chọn</span>
            <TableToolbarButton title="Chỉ chọn ô hiện tại" onClick={() => selectTableRegion(editor, "cell")}>
              Ô
            </TableToolbarButton>
            <TableToolbarButton title="Chọn hàng chứa ô hiện tại" onClick={() => selectTableRegion(editor, "row")}>
              Hàng
            </TableToolbarButton>
            <TableToolbarButton title="Chọn cột chứa ô hiện tại" onClick={() => selectTableRegion(editor, "column")}>
              Cột
            </TableToolbarButton>

            <span className="mr-1 text-[11px] font-semibold text-muted-foreground">Hàng</span>
            <TableToolbarButton title="Thêm hàng phía trên" onClick={() => editor.chain().focus().addRowBefore().run()}>
              <Plus className="h-3 w-3" /> Trên
            </TableToolbarButton>
            <TableToolbarButton title="Thêm hàng phía dưới" onClick={() => editor.chain().focus().addRowAfter().run()}>
              <Plus className="h-3 w-3" /> Dưới
            </TableToolbarButton>
            <TableToolbarButton title="Xóa hàng hiện tại" danger disabled={!editor.can().deleteRow()} onClick={() => editor.chain().focus().deleteRow().run()}>
              <Trash2 className="h-3 w-3" /> Xóa
            </TableToolbarButton>

            <span className="ml-1 mr-1 text-[11px] font-semibold text-muted-foreground">Cột</span>
            <TableToolbarButton title="Thêm cột phía trước" onClick={() => editor.chain().focus().addColumnBefore().run()}>
              <Plus className="h-3 w-3" /> Trước
            </TableToolbarButton>
            <TableToolbarButton title="Thêm cột phía sau" onClick={() => editor.chain().focus().addColumnAfter().run()}>
              <Plus className="h-3 w-3" /> Sau
            </TableToolbarButton>
            <TableToolbarButton title="Xóa cột hiện tại" danger disabled={!editor.can().deleteColumn()} onClick={() => editor.chain().focus().deleteColumn().run()}>
              <Trash2 className="h-3 w-3" /> Xóa
            </TableToolbarButton>

            <span className="ml-1 mr-1 text-[11px] font-semibold text-muted-foreground">Ô</span>
            <TableToolbarButton title="Gộp các ô đang chọn" disabled={!canMergeCells} onClick={() => editor.chain().focus().mergeCells().run()}>
              Gộp ô
            </TableToolbarButton>
            <TableToolbarButton title="Tách ô đã gộp" disabled={!canSplitCell} onClick={() => editor.chain().focus().splitCell().run()}>
              Tách ô
            </TableToolbarButton>

            <span className="ml-1 mr-1 text-[11px] font-semibold text-muted-foreground">Căn ô</span>
            <ToolbarBtn active={editor.isActive({ textAlign: "left" })} title="Căn nội dung ô sang trái" onClick={() => editor.chain().focus().setTextAlign("left").run()}>
              <AlignLeft className="h-3.5 w-3.5" />
            </ToolbarBtn>
            <ToolbarBtn active={editor.isActive({ textAlign: "center" })} title="Căn nội dung ô vào giữa" onClick={() => editor.chain().focus().setTextAlign("center").run()}>
              <AlignCenter className="h-3.5 w-3.5" />
            </ToolbarBtn>
            <ToolbarBtn active={editor.isActive({ textAlign: "right" })} title="Căn nội dung ô sang phải" onClick={() => editor.chain().focus().setTextAlign("right").run()}>
              <AlignRight className="h-3.5 w-3.5" />
            </ToolbarBtn>

            <TableToolbarButton title="Xóa toàn bộ bảng" danger onClick={() => editor.chain().focus().deleteTable().run()}>
              <Trash2 className="h-3 w-3" /> Xóa bảng
            </TableToolbarButton>
          </div>
        )}
        <EditorContent editor={editor} />
      </div>
      <Dialog open={linkDialogOpen} onOpenChange={setLinkDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {linkSelectionMode === "selected" ? "Gắn link cho đoạn chữ đã chọn" : "Chèn liên kết"}
            </DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.stopPropagation();
              handleSaveLink(event);
            }}
            className="space-y-4"
          >
            {linkSelectionMode === "selected" ? (
              <div className="space-y-1">
                <p className="text-sm font-medium">Đoạn chữ</p>
                <p className="max-h-20 overflow-y-auto rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground break-words">
                  {linkText}
                </p>
              </div>
            ) : (
              <div className="space-y-1.5">
                <label htmlFor={`${linkFieldId}-text`} className="text-sm font-medium">Tên hiển thị</label>
                <Input
                  id={`${linkFieldId}-text`}
                  value={linkText}
                  onChange={(event) => setLinkText(event.target.value)}
                  placeholder="Ví dụ: Xem tài liệu"
                  autoFocus
                />
              </div>
            )}
            <div className="space-y-1.5">
              <label htmlFor={`${linkFieldId}-url`} className="text-sm font-medium">Đường dẫn</label>
              <Input
                id={`${linkFieldId}-url`}
                value={linkUrl}
                onChange={(event) => setLinkUrl(event.target.value)}
                placeholder="https://..."
                autoFocus={linkSelectionMode === "selected"}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setLinkDialogOpen(false)}>
                Hủy
              </Button>
              <Button type="submit">
                {linkSelectionMode === "selected" && linkUrl ? "Cập nhật link" : "Chèn link"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
