import { errorMessage, isApiError } from "@/lib/error-message";
import { refreshBookings } from "@/lib/reservation-cache";
import { currentLocale, useT } from "@/i18n";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Group, SaveBar, StatusPanel } from "./form-parts";
import { EmailChoiceField, EmailDefaultCard } from "./email-default";
import { MailAccountNotice, mailAccountOf } from "./mail-account";
import { BlockingField, BLOCKING_MAX, BLOCKING_MIN, parseBlockingYears } from "./blocking";
import { parseRetentionDays, RETENTION_MAX, RETENTION_MIN, RetentionField, ShortenRetentionDialog } from "./retention";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadError } from "@/components/load-error";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useVenueConfig } from "@/hooks/use-venue-config";
import { api, ApiError, type ConfigWarning, type EmailChoice, type Role, type VenueConfig } from "@/lib/api";
import { useDemoStatus } from "@/lib/demo";

export const OVERBOOKING_MAX = 1000;
/** `00:00` to `08:00`, both included (C99). */
const DAY_CHANGE = /^(0[0-7]:[0-5]\d|08:00)$/;

export const SLOT_INTERVAL_MIN = 5;
export const SLOT_INTERVAL_MAX = 240;

function parseSlotInterval(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const n = Number(value);
  return n >= SLOT_INTERVAL_MIN && n <= SLOT_INTERVAL_MAX ? n : null;
}

function parseCeiling(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const n = Number(value);
  return n <= OVERBOOKING_MAX ? n : null;
}

/** The form as it was when Save was pressed, so that what is sent is what was confirmed. */
interface Draft {
  venueId: string;
  body: Parameters<typeof api.setConfig>[1];
  dayChanged: boolean;
}

export function VenueSettings({ venueId, role }: { venueId: string; role?: Role }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data, isPending, isError, error, isRefetching, refetch } = useVenueConfig(venueId);
  const [enabled, setEnabled] = useState(false);
  const [noticeAddress, setNoticeAddress] = useState("");
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [notificationsChoice, setNotificationsChoice] = useState<EmailChoice>("default");
  const [fromEmail, setFromEmail] = useState("");
  const [resendApiKey, setResendApiKey] = useState("");
  const [slotIntervalMinutes, setSlotIntervalMinutes] = useState("15");
  const [leadTimeMinutes, setLeadTimeMinutes] = useState("0");
  const [lastSeatingOffsetMinutes, setLastSeatingOffsetMinutes] = useState("0");
  const [overbookingCeiling, setOverbookingCeiling] = useState("0");
  const [dayChangeTime, setDayChangeTime] = useState("");
  const [retentionDays, setRetentionDays] = useState("");
  const [shortening, setShortening] = useState<{ draft: Draft; now: VenueConfig; from: number; to: number } | null>(null);
  const retentionInput = useRef<HTMLInputElement>(null);
  const [blockingYears, setBlockingYears] = useState("");
  const blockingInput = useRef<HTMLInputElement>(null);
  const leadTimeInput = useRef<HTMLInputElement>(null);
  const lastSeatingInput = useRef<HTMLInputElement>(null);
  const [warnings, setWarnings] = useState<ConfigWarning[]>([]);
  const isAdmin = role === undefined || role === "admin";
  const demo = useDemoStatus();
  const [removingKey, setRemovingKey] = useState(false);
  const resendKeyInput = useRef<HTMLInputElement>(null);
  const removeKeyButton = useRef<HTMLButtonElement>(null);
  // What the form is filled from. A change to anything else in the config, such as removing the key, keeps what is
  // typed and not yet saved.
  const stored =
    data &&
    JSON.stringify([
      venueId,
      data.enabled,
      data.noticeAddress,
      data.notificationsEnabled,
      data.notificationsChoice,
      data.fromEmail,
      data.slotIntervalMinutes,
      data.leadTimeMinutes,
      data.lastSeatingOffsetMinutes,
      data.overbookingCeiling,
      data.dayChangeTime,
      data.retentionDays,
      data.blockingYears,
    ]);

  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    if (data) {
      setEnabled(data.enabled);
      setNoticeAddress(data.noticeAddress);
      setNotificationsEnabled(data.notificationsEnabled);
      setNotificationsChoice(data.notificationsChoice ?? "default");
      setFromEmail(data.fromEmail);
      setResendApiKey("");
      setSlotIntervalMinutes(String(data.slotIntervalMinutes));
      setLeadTimeMinutes(String(data.leadTimeMinutes));
      setLastSeatingOffsetMinutes(String(data.lastSeatingOffsetMinutes));
      setOverbookingCeiling(String(data.overbookingCeiling ?? 0));
      setDayChangeTime(data.dayChangeTime ?? "");
      setRetentionDays(String(data.retentionDays ?? ""));
      setBlockingYears(String(data.blockingYears ?? ""));
    }
  }, [stored]);

  // A warning speaks of the time as saved, so it goes with the venue it was about.
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
    useEffect(() => {
    setWarnings([]);
    setShortening(null);
  }, [venueId]);

  const defaultsGuestEmail = data?.capabilities?.defaultsGuestEmail === true;
  // The digest of a confirmation covers what is stored, so a change not yet saved has to be saved first.
  const emailUnsaved =
    data !== undefined &&
    (notificationsChoice !== (data.notificationsChoice ?? "default") || fromEmail !== data.fromEmail || resendApiKey !== "");
  const storedRetention = isAdmin && data?.capabilities?.acceptsRetentionDays ? data.retentionDays : undefined;
  const storedBlocking = isAdmin && data?.capabilities?.acceptsBlockingYears ? data.blockingYears : undefined;

  function refuseMinutes(label: "setup.venue.leadTime" | "setup.venue.lastSeating", input: RefObject<HTMLInputElement | null>) {
    toast.error(t("setup.venue.minutesRefused", { field: t(label) }));
    input.current?.focus();
  }

  const save = useMutation({
    mutationFn: ({ venueId, body }: Draft) => api.setConfig(venueId, body),
    onSuccess: ({ warnings: said, ...config }, { venueId, body, dayChanged }) => {
      queryClient.setQueryData(["config", venueId], config);
      setWarnings(said ?? []);
      // Bookings read another night now, so every list kept by night is out of date.
      if (dayChanged) {
        refreshBookings(queryClient, venueId);
        void queryClient.invalidateQueries({ queryKey: ["waitlist", venueId] });
      }
      if (body.retentionDays !== undefined) void queryClient.invalidateQueries({ queryKey: ["audit", venueId] });
      setResendApiKey("");
      toast.success(t("setup.venue.saved"));
    },
    onError: (err, { body }) => {
      // The field the API names is the one to blame, whatever else the same save carried.
      const refused = err instanceof ApiError && err.code === "invalid_request" ? err.fields : [];
      if (refused.includes("leadTimeMinutes")) return refuseMinutes("setup.venue.leadTime", leadTimeInput);
      if (refused.includes("lastSeatingOffsetMinutes")) return refuseMinutes("setup.venue.lastSeating", lastSeatingInput);
      const retention = body.retentionDays !== undefined;
      const blocking = body.blockingYears !== undefined;
      const message =
        refused.includes("blockingYears")
          ? t("setup.blocking.refused", { min: BLOCKING_MIN, max: BLOCKING_MAX })
          : blocking && isApiError(err, "forbidden")
            ? t("setup.blocking.forbidden")
            : refused.includes("retentionDays")
          ? t("setup.retention.refused", { min: RETENTION_MIN, max: RETENTION_MAX })
          : retention && isApiError(err, "forbidden")
            ? t("setup.retention.forbidden")
            : isApiError(err, "forbidden")
              ? t("setup.venue.forbidden")
              : errorMessage(err, t("setup.venue.saveFailed"));
      toast.error(message);
    },
    onSettled: () => setShortening(null),
  });

  // Whether a new period is shorter is judged against what is stored now: this screen may have been open since before
  // someone else raised it.
  const compare = useMutation({
    mutationFn: (draft: Draft) => api.getConfig(draft.venueId),
    onSuccess: (now, draft) => {
      const to = draft.body.retentionDays as number;
      const from = now.retentionDays as number;
      if (to < from) setShortening({ draft, now, from, to });
      else save.mutate(draft);
    },
    onError: (err) => toast.error(errorMessage(err, t("setup.venue.saveFailed"))),
  });
  const saving = save.isPending || compare.isPending;

  function submit() {
    const ceiling = parseCeiling(overbookingCeiling);
    if (ceiling === null) return void toast.error(t("setup.venue.ceilingInvalid", { max: OVERBOOKING_MAX }));
    // A stored value outside the range is left out unless it is changed: the engine keeps it.
    const interval = parseSlotInterval(slotIntervalMinutes);
    if (interval === null && slotIntervalMinutes !== String(data?.slotIntervalMinutes)) {
      return void toast.error(t("setup.venue.slotIntervalInvalid", { min: SLOT_INTERVAL_MIN, max: SLOT_INTERVAL_MAX }));
    }
    // Sent only when changed: only an admin may set it.
    const dayChanged = isAdmin && data?.dayChangeTime !== undefined && dayChangeTime !== data.dayChangeTime;
    if (dayChanged && !DAY_CHANGE.test(dayChangeTime)) return void toast.error(t("setup.venue.dayChangeInvalid"));
    // Sent only when changed: a stored value outside the range stays unless the admin replaces it (C111).
    const retentionChanged = storedRetention !== undefined && retentionDays !== String(storedRetention);
    const days = retentionChanged ? parseRetentionDays(retentionDays) : null;
    if (retentionChanged && days === null) {
      return void toast.error(t("setup.retention.invalid", { min: RETENTION_MIN, max: RETENTION_MAX }));
    }
    // Sent only when changed, like the period above. A change asks nothing and writes no audit row (ADR-0045).
    const blockingChanged = storedBlocking !== undefined && blockingYears !== String(storedBlocking);
    const years = blockingChanged ? parseBlockingYears(blockingYears) : null;
    if (blockingChanged && years === null) return void blockingInput.current?.focus();
    const draft: Draft = {
      venueId,
      dayChanged,
      body: {
        enabled,
        noticeAddress,
        ...(defaultsGuestEmail ? { notificationsChoice } : { notificationsEnabled }),
        fromEmail,
        resendApiKey: resendApiKey !== "" ? resendApiKey : undefined,
        slotIntervalMinutes: interval ?? undefined,
        leadTimeMinutes: Number(leadTimeMinutes) || 0,
        lastSeatingOffsetMinutes: Number(lastSeatingOffsetMinutes) || 0,
        overbookingCeiling: ceiling,
        dayChangeTime: dayChanged ? dayChangeTime : undefined,
        retentionDays: days ?? undefined,
        blockingYears: years ?? undefined,
      },
    };
    if (days === null) save.mutate(draft);
    else compare.mutate(draft);
  }

  const removeKey = useMutation({
    // The key alone: nothing typed in the form and not saved goes with it.
    mutationFn: () => api.setConfig(venueId, { resendApiKey: "" }),
    onSuccess: ({ warnings: _, ...config }) => {
      queryClient.setQueryData(["config", venueId], config);
      toast.success(t("setup.mail.removed"));
    },
    onError: (err) =>
      toast.error(
        isApiError(err, "forbidden") ? t("setup.venue.forbidden") : errorMessage(err, t("setup.mail.removeFailed")),
      ),
    onSettled: () => setRemovingKey(false),
  });
  const mailAccount = data && demo ? mailAccountOf(data, demo.enabled) : null;

  /** A warning in the app's words. A code this app does not know says nothing. */
  function warningText(warning: ConfigWarning): string | null {
    if (warning.code === "nights_moved") return t("setup.venue.warning.nightsMoved", { count: warning.count });
    if (warning.code !== "day_change_inside_service") return null;
    return t("setup.venue.warning.insideService", {
      count: warning.services.length,
      services: new Intl.ListFormat(currentLocale()).format(warning.services),
      time: data?.dayChangeTime ?? "",
    });
  }
  const said = warnings.flatMap((warning) => warningText(warning) ?? []);

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h3">{t("setup.venue.title")}</CardTitle>
        <CardDescription>{t("setup.venue.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {isPending ? (
          <Loading><Skeleton className="h-24 w-full" /></Loading>
        ) : isError && !data ? (
          <LoadError compact what={t("setup.venue.loadWhat")} error={error} retrying={isRefetching} onRetry={() => void refetch()} />
        ) : (
          <>
            <Group title={t("setup.venue.reservations")} description={t("setup.venue.reservationsDescription")}>
              <StatusPanel
                id="enabled"
                label={t("setup.venue.accepting")}
                description={t("setup.venue.acceptingDescription")}
                live={data?.enabled ?? false}
                checked={enabled}
                onCheckedChange={setEnabled}
              />

              <div className="space-y-2">
                <Label htmlFor="notice-address">{t("setup.venue.noticeAddress")}</Label>
                <Input
                  id="notice-address"
                  type="email"
                  placeholder="owner@example.com" // i18n-ok
                  value={noticeAddress}
                  onChange={(e) => setNoticeAddress(e.target.value)}
                />
                <p className="text-sm text-muted-foreground">
                  {t("setup.venue.noticeHelp")}
                </p>
              </div>
            </Group>

            <Group title={t("setup.venue.email")} description={t("setup.venue.emailDescription")}>
              {data && defaultsGuestEmail ? (
                <>
                  <EmailChoiceField value={notificationsChoice} onChange={setNotificationsChoice} />
                  <EmailDefaultCard
                    config={data}
                    venueId={venueId}
                    isAdmin={isAdmin}
                    unsaved={emailUnsaved}
                    sandbox={demo?.enabled === true}
                    showSandbox={!mailAccount}
                    disabled={saving || removeKey.isPending}
                  />
                </>
              ) : (
                <StatusPanel
                  id="notifications"
                  label={t("setup.venue.confirmations")}
                  description={t("setup.venue.confirmationsDescription")}
                  live={data?.notificationsEnabled ?? false}
                  checked={notificationsEnabled}
                  onCheckedChange={setNotificationsEnabled}
                  onLabel={t("setup.status.on")}
                />
              )}

              {mailAccount && <MailAccountNotice account={mailAccount} />}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="from-email">{t("setup.venue.fromAddress")}</Label>
                  <Input
                    id="from-email"
                    type="email"
                    placeholder="reservas@tu-restaurante.com" // i18n-ok
                    value={fromEmail}
                    onChange={(e) => setFromEmail(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="resend-key">{t("setup.venue.resendKey")}</Label>
                  <Input
                    id="resend-key"
                    type="password"
                    ref={resendKeyInput}
                    aria-describedby="resend-key-help"
                    placeholder={data?.resendConfigured ? t("setup.venue.resendConfigured") : "re_..."} // i18n-ok
                    value={resendApiKey}
                    onChange={(e) => setResendApiKey(e.target.value)}
                  />
                  <p id="resend-key-help" className="text-sm text-muted-foreground">
                    {demo && t(demo.enabled ? "setup.venue.resendHelpDemo" : "setup.venue.resendHelp")}
                  </p>
                  {isAdmin && data?.resendConfigured && (
                    <Button
                      ref={removeKeyButton}
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={saving || removeKey.isPending}
                      onClick={() => setRemovingKey(true)}
                    >
                      {t("setup.mail.removeKey")}
                    </Button>
                  )}
                </div>
              </div>
            </Group>

            <Group title={t("setup.venue.rules")} description={t("setup.venue.rulesDescription")}>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-2">
                  <Label htmlFor="slot-interval">{t("setup.venue.slotInterval")}</Label>
                  <Input
                    id="slot-interval"
                    type="number"
                    min={SLOT_INTERVAL_MIN}
                    max={SLOT_INTERVAL_MAX}
                    value={slotIntervalMinutes}
                    onChange={(e) => setSlotIntervalMinutes(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="lead-time">{t("setup.venue.leadTime")}</Label>
                  <Input
                    id="lead-time"
                    ref={leadTimeInput}
                    type="number"
                    min={0}
                    value={leadTimeMinutes}
                    onChange={(e) => setLeadTimeMinutes(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="last-seating">{t("setup.venue.lastSeating")}</Label>
                  <Input
                    id="last-seating"
                    ref={lastSeatingInput}
                    type="number"
                    min={0}
                    value={lastSeatingOffsetMinutes}
                    onChange={(e) => setLastSeatingOffsetMinutes(e.target.value)}
                  />
                </div>
              </div>
            </Group>

            {data?.dayChangeTime !== undefined && (
              <Group title={t("setup.venue.day")} description={t("setup.venue.dayDescription")}>
                <div className="space-y-2">
                  <Label htmlFor="day-change">{t("setup.venue.dayChange")}</Label>
                  <Input
                    id="day-change"
                    type="time"
                    min="00:00"
                    max="08:00"
                    className="w-40"
                    disabled={!isAdmin}
                    aria-describedby="day-change-help"
                    value={dayChangeTime}
                    onChange={(e) => {
                      setDayChangeTime(e.target.value);
                      setWarnings([]);
                    }}
                  />
                  <p id="day-change-help" className="text-sm text-muted-foreground">
                    {t("setup.venue.dayChangeHelp")}
                  </p>
                  {/* In the page while empty, so that its text is read out when it arrives. */}
                  <div role="status" className="empty:m-0">
                    {said.length > 0 && (
                      <div className="space-y-1 rounded-lg bg-warning-soft px-3 py-2 text-sm">
                        {said.map((text) => (
                          <p key={text}>{text}</p>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </Group>
            )}

            <Group title={t("setup.venue.overbooking")} description={t("setup.venue.overbookingDescription")}>
              <div className="space-y-2">
                <Label htmlFor="overbooking-ceiling">{t("setup.venue.ceiling")}</Label>
                <Input
                  id="overbooking-ceiling"
                  type="number"
                  min={0}
                  max={OVERBOOKING_MAX}
                  step={1}
                  className="w-40"
                  disabled={!isAdmin}
                  value={overbookingCeiling}
                  onChange={(e) => setOverbookingCeiling(e.target.value)}
                />
                <p className="text-sm text-muted-foreground">
                  {t("setup.venue.ceilingHelp")}
                </p>
              </div>
            </Group>

            {storedRetention !== undefined && (
              <RetentionField
                value={retentionDays}
                stored={storedRetention}
                onChange={setRetentionDays}
                inputRef={retentionInput}
              />
            )}

            {storedBlocking !== undefined && (
              <BlockingField
                value={blockingYears}
                onChange={setBlockingYears}
                inputRef={blockingInput}
                demo={demo?.enabled === true}
              />
            )}

            <SaveBar>
              <Button onClick={submit} disabled={saving || removeKey.isPending}>
                {saving ? t("common.saving") : t("setup.venue.save")}
              </Button>
            </SaveBar>
          </>
        )}
      </CardContent>
      <ShortenRetentionDialog
        change={shortening}
        pending={save.isPending}
        onConfirm={() => shortening && save.mutate(shortening.draft)}
        onClose={() => {
          // A save already sent cannot be called back.
          if (save.isPending || !shortening) return;
          // What was just read replaces what the screen held, and the field goes back to the stored period.
          queryClient.setQueryData(["config", shortening.draft.venueId], shortening.now);
          setRetentionDays(String(shortening.from));
          setShortening(null);
        }}
        onCloseAutoFocus={(event) => {
          // The Save button was disabled while the dialog opened, so it kept no focus to give back.
          event.preventDefault();
          retentionInput.current?.focus();
        }}
      />
      <ConfirmDialog
        open={removingKey}
        title={t("setup.mail.removeTitle")}
        description={t(demo?.enabled ? "setup.mail.removeDescriptionDemo" : "setup.mail.removeDescription")}
        confirmLabel={t("setup.mail.removeConfirm")}
        keepLabel={t("setup.mail.removeKeep")}
        pending={removeKey.isPending}
        onConfirm={() => removeKey.mutate()}
        onClose={() => setRemovingKey(false)}
        onCloseAutoFocus={(event) => {
          // Once the key is gone so is the button the dialog would give focus back to.
          if (removeKeyButton.current) return;
          event.preventDefault();
          resendKeyInput.current?.focus();
        }}
      />
    </Card>
  );
}
