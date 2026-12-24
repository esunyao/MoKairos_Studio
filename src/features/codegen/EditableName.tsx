import { useState } from "react";
import { Input } from "@/components/ui/Primitives";
import { toast } from "@/components/ui/toast";

/** Keep the old port name valid until the complete replacement is available. */
export function EditableName({ value, label, onCommit }: {
  value: string;
  label: string;
  onCommit: (name: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return <Input className="font-mono" aria-label={label} value={draft ?? value}
    onChange={(e) => setDraft(e.target.value)}
    onKeyDown={(e) => {
      if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
      if (e.key === "Escape") setDraft(null);
    }}
    onBlur={() => {
      if (draft === null) return;
      const next = draft.trim();
      setDraft(null);
      if (next === value) return;
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(next)) {
        toast.error(`${label}须为非空 C 标识符`);
        return;
      }
      onCommit(next);
    }} />;
}
