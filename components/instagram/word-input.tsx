"use client";

import { useRef } from "react";
import { X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cleanWords } from "@/modules/instagram/campaign-rules";

/** A comma, also as phones for other scripts type it, or a new line. */
const BREAK = /[,،、\n\r]+/;
export const addWords = (words: string[], text: string) => cleanWords([...words, ...text.split(BREAK)]);

/** Words as chips. `typed` is what is in the box and not a word yet. */
export function WordInput({
  id,
  words,
  typed,
  invalid,
  describedBy,
  onChange,
}: {
  id: string;
  words: string[];
  typed: string;
  invalid: boolean;
  describedBy?: string;
  onChange: (words: string[], typed: string) => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-2">
      <Input
        ref={box}
        id={id}
        value={typed}
        placeholder="price, link, pp"
        autoComplete="off"
        enterKeyHint="done"
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        // Not on the comma key: phones do not say which key was pressed.
        onChange={({ target: { value } }) => {
          const parts = value.split(BREAK);
          const last = parts.pop() ?? "";
          onChange(parts.length ? cleanWords([...words, ...parts]) : words, last.trimStart());
        }}
        onPaste={(event) => {
          const text = event.clipboardData.getData("text");
          if (!BREAK.test(text)) return;
          event.preventDefault();
          onChange(addWords(words, `${typed},${text}`), "");
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          onChange(addWords(words, typed), "");
        }}
        onBlur={() => (typed.trim() ? onChange(addWords(words, typed), "") : null)}
      />
      {words.length ? (
        <ul aria-label="Words" className="flex flex-wrap gap-2">
          {words.map((word) => (
            <li key={word} className="flex max-w-full items-center rounded-full border border-border bg-surface-soft pl-3 text-sm">
              <span dir="auto" className="min-w-0 truncate">{word}</span>
              <button
                type="button"
                aria-label={`Remove ${word}`}
                className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand sm:size-8"
                onClick={() => {
                  onChange(words.filter((item) => item !== word), typed);
                  box.current?.focus();
                }}
              >
                <X aria-hidden className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
