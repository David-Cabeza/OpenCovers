import type { Ref } from "react";
import type { Translate } from "./messages";
import { Field, inputClass } from "./ui";
import { NOTE_MAX, noteTooLong } from "./validate";

/** The guest's note. It never cuts what is typed or pasted, so the form that holds it must not send it while it is too long. */
export function NoteField(props: { id: string; t: Translate; inputRef: Ref<HTMLTextAreaElement>; value: string; onChange(value: string): void }) {
  const { id, t, value } = props;
  const over = noteTooLong(value);
  return (
    <Field id={id} label={t("field.note")} hint={t("field.noteHint")}>
      <textarea
        ref={props.inputRef}
        id={id}
        rows={3}
        value={value}
        onChange={(e) => props.onChange(e.target.value)}
        aria-invalid={over || undefined}
        aria-describedby={`${over ? `${id}-error ` : ""}${id}-count ${id}-hint`}
        className={inputClass}
      />
      <p id={`${id}-count`} className={`text-right text-sm tabular-nums ${over ? "text-danger" : "text-muted"}`}>
        {t("field.charCount", { used: value.trim().length, max: NOTE_MAX })}
      </p>
      {/* No count in here: an alert whose text changes is read again on every key. */}
      {over && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {t("validate.tooLong", { max: NOTE_MAX })}
        </p>
      )}
    </Field>
  );
}
