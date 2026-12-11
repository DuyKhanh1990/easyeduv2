import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type IELTSAnswerChoice = {
  id: string;
  text: string;
};

export function AnswerKeySelect({
  label,
  value,
  choices,
  onChange,
  disabledChoiceIds = [],
  disabled = false,
  inline = false,
  placeholder = "Chọn đáp án đúng",
}: {
  label: string;
  value: string;
  choices: IELTSAnswerChoice[];
  onChange: (value: string) => void;
  disabledChoiceIds?: string[];
  disabled?: boolean;
  inline?: boolean;
  placeholder?: string;
}) {
  const control = (
    <>
      {!inline && <Label className="text-xs">{label}</Label>}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        aria-label={label}
        className={inline
          ? "mx-1 inline-flex h-8 max-w-[min(18rem,42vw)] align-baseline rounded-md border border-blue-300 bg-white px-2 text-sm font-medium text-blue-800 shadow-sm"
          : "h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"}
      >
        <option value="">{placeholder}</option>
        {choices.map((choice) => {
          const id = String(choice.id ?? "");
          const text = String(choice.text ?? id);
          return (
          <option
            key={id}
            value={id}
            disabled={disabledChoiceIds.includes(id.toUpperCase())}
          >
            {text === id ? text : `${id} — ${text}`}
          </option>
          );
        })}
      </select>
    </>
  );

  return (
    inline
      ? <span className="inline-flex align-baseline">{control}</span>
      : <div className="space-y-1">{control}</div>
  );
}

export function AnswerKeyTextInput({
  label,
  value,
  onChange,
  placeholder = "Đáp án được chấp nhận, dùng | để phân cách",
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <Label className="sr-only">{label}</Label>
      <Input
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
    </div>
  );
}

export function AnswerKeyMultipleChoice({
  choices,
  selected,
  requiredCount,
  onChange,
}: {
  choices: IELTSAnswerChoice[];
  selected: string[];
  requiredCount: number;
  onChange: (selected: string[]) => void;
}) {
  return (
    <div className="space-y-2">
      <Label className="text-xs">
        Đáp án đúng — chọn đúng {requiredCount > 0 ? requiredCount : "các"} lựa chọn
      </Label>
      {choices.map((choice) => {
        const isSelected = selected.includes(choice.id);
        return (
          <label
            key={choice.id}
            className="flex items-center gap-2 rounded border px-2 py-1.5 text-sm"
          >
            <input
              type="checkbox"
              checked={isSelected}
              disabled={!isSelected && requiredCount > 0 && selected.length >= requiredCount}
              onChange={() => {
                const next = isSelected
                  ? selected.filter((answer) => answer !== choice.id)
                  : [...selected, choice.id];
                onChange(next);
              }}
            />
            {choice.id !== choice.text && (
              <Badge variant="secondary" className="w-8 justify-center">{choice.id}</Badge>
            )}
            <span>{choice.text}</span>
          </label>
        );
      })}
    </div>
  );
}
