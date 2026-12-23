import { BookUserIcon, SearchXIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { EmptyState } from "@/components/empty-state";
import { useNavigation } from "@/components/layout/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { useVenues } from "@/hooks/use-venues";
import { useT } from "@/i18n";
import type { GuestSearch } from "@/lib/guest-search";
import { cn } from "cn";
import { GuestRecord, type GuestDialog } from "./guest-record";
import { GuestResults } from "./guest-results";
import { GuestSearchForm } from "./guest-search-form";

/** What the screen is showing. It stays in memory: a search or a record never reaches the address or the storage. */
interface Screen {
  search: GuestSearch;
  selected: string | null;
  /** The dialog open over the selected record. */
  dialog: GuestDialog;
}

const CLOSED: GuestDialog = { kind: "none" };

export function GuestsView({ venueId }: { venueId: string }) {
  const t = useT();
  const admin = useNavigation()?.role === "admin";
  const [{ search, selected, dialog }, setScreen] = useState<Screen>({ search: {}, selected: null, dialog: CLOSED });
  const venues = useVenues();
  const timeZone = venues.data?.venues.find((v) => v.id === venueId)?.timezone;
  const list = useRef<HTMLElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const record = useRef<HTMLElement>(null);

  const focusRecord = () => {
    const pane = record.current;
    if (!pane) return;
    pane.scrollTop = 0;
    pane.focus();
    // Below `lg` the record replaces a list that may have been scrolled far down. The button is not drawn from `lg`.
    pane.querySelector("[data-slot=guest-back]")?.scrollIntoView?.({ block: "nearest" });
  };

  const open = (guestId: string) => {
    flushSync(() => setScreen((s) => ({ ...s, selected: guestId, dialog: CLOSED })));
    focusRecord();
  };

  const back = () => {
    flushSync(() => setScreen((s) => ({ ...s, selected: null, dialog: CLOSED })));
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-guest-row]") ?? [])];
    (rows.find((row) => row.dataset.guestRow === selected) ?? searchBox.current)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // A dialog opened from the record is its child to React, not to the page, and takes Escape for itself.
    if (event.key !== "Escape" || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
    if (!selected) return;
    event.preventDefault();
    back();
  };

  const searching = search.name !== undefined || search.contact !== undefined;

  return (
    <div className="space-y-4">
      <PageHeader title={t("guests.title")} description={t("guests.description")} />
      <div className="lg:grid lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-start lg:gap-6">
        {/* Hidden and not unmounted under a record, so the pages already loaded are still there on the way back. */}
        <section ref={list} aria-label={t("guests.listRegion")} className={cn("min-w-0 space-y-4", selected && "max-lg:hidden")}>
          <GuestSearchForm search={search} inputRef={searchBox} onSearch={(next) => setScreen((s) => ({ ...s, search: next }))} />
          <GuestResults
            venueId={venueId}
            search={search}
            timeZone={timeZone}
            current={selected}
            onSelect={open}
            empty={
              searching ? (
                <EmptyState icon={SearchXIcon} title={t("guests.list.noMatch")} description={t("guests.list.noMatchHint")} />
              ) : (
                <EmptyState icon={BookUserIcon} title={t("guests.list.empty")} description={t("guests.list.emptyHint")} />
              )
            }
          />
        </section>
        <section
          ref={record}
          tabIndex={-1}
          aria-label={t("guests.recordRegion")}
          onKeyDown={onKeyDown}
          className={cn(
            "min-w-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto lg:p-1",
            !selected && "max-lg:hidden",
          )}
        >
          {selected ? (
            <GuestRecord
              key={selected}
              venueId={venueId}
              guestId={selected}
              timeZone={timeZone}
              admin={admin}
              dialog={dialog}
              onDialog={(next) => setScreen((s) => ({ ...s, dialog: next }))}
              onBack={back}
              onFocusRecord={focusRecord}
            />
          ) : (
            <EmptyState icon={BookUserIcon} title={t("guests.record.placeholder")} />
          )}
        </section>
      </div>
    </div>
  );
}
