import { useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/i18n";
import { guestSearch, type GuestSearch } from "@/lib/guest-search";

/** Searches when submitted, not while typing. */
export function GuestSearchForm({
  search,
  onSearch,
  inputRef,
}: {
  search: GuestSearch;
  onSearch: (search: GuestSearch) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const t = useT();
  const id = useId();
  const own = useRef<HTMLInputElement>(null);
  const input = inputRef ?? own;
  const [text, setText] = useState(search.name ?? search.contact ?? "");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSearch(guestSearch(text));
  };
  const clear = () => {
    setText("");
    onSearch({});
    input.current?.focus();
  };

  return (
    <form role="search" onSubmit={submit} className="space-y-2">
      <Label htmlFor={id}>{t("guests.search.label")}</Label>
      <div className="flex gap-2">
        {/* What is typed here is a name or a contact, so the browser is told to keep and send none of it. */}
        <Input
          ref={input}
          id={id}
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-describedby={`${id}-hint`}
          value={text}
          onChange={(event) => setText(event.target.value)}
          className="flex-1"
        />
        <Button type="submit">{t("guests.search.submit")}</Button>
      </div>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {t("guests.search.hint")}
      </p>
      {(text !== "" || search.name !== undefined || search.contact !== undefined) && (
        <Button type="button" variant="outline" size="sm" onClick={clear}>
          {t("guests.search.clear")}
        </Button>
      )}
    </form>
  );
}
