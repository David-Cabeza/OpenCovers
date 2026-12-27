// The one definition of the demo restaurant (ADR-0022, decision 4). `provisionSandbox` builds it in-process
// for every visitor, and `seed-demo-venue.ts` builds it through the HTTP API for screenshots. Both read the same
// object, so the demo cannot drift from the engine: a feature that adds a screen or a setting adds it here.
//
// Bodies (`publicProfile`, `onlineBooking`, `config`) have the shape of the matching HTTP request. Dates are never
// written down. `planReservations` derives them from the night running at provisioning (ADR-0031). A time before
// `config.dayChangeTime` is on the calendar date after its night. Every guest is invented and uses an example.com
// address.

import { readFileSync } from "node:fs";
import type { DietaryValue } from "../lib/dietary";
import { addDays, nightOf, toTimestamp } from "../lib/time";
import { DEFAULT_DURATION_MINUTES } from "../lib/turn-times";

export interface ServiceTemplate {
  name: string;
  openStart: string;
  openEnd: string;
  minPartySize: number;
  maxPartySize: number;
}

export interface TableTemplate {
  id: string;
  name: string;
  seats: number;
  zone: string;
  shape: "square" | "round" | "rect";
  x: number;
  y: number;
}

export interface FloorItemTemplate {
  type: string;
  label: string;
  posX: number;
  posY: number;
  width: number;
  height: number;
}

export interface GuestTemplate {
  name: string;
  /** The part before `@example.com`. */
  local: string;
}

export interface DemoTemplate {
  venue: { name: string; timezone: string };
  services: ServiceTemplate[];
  /** Replaces `services` when a trial needs a service open at any hour (walk-ins, waitlist). */
  allDayService: ServiceTemplate;
  tables: TableTemplate[];
  floorItems: FloorItemTemplate[];
  config: {
    maxAdvanceDays: number;
    maxActivePerGuestPerDay: number;
    overbookingCeiling: number;
    dayChangeTime: string;
    retentionDays: number;
    blockingYears: number;
  };
  publicProfile: Record<string, unknown>;
  onlineBooking: Record<string, unknown>;
  guests: GuestTemplate[];
  /**
   * A booking under one of those names with another address, as a work email leaves it: a second record of one person,
   * so the Guests screen has a merge to show. `day` is past `bookingDays`, so it is later than that guest's other one.
   */
  duplicateGuest: { name: string; local: string; day: number; time: string; partySize: number };
  /** Booking times, party sizes and the number of nights (the one running included) the agenda is filled for. */
  slots: string[];
  parties: number[];
  bookingDays: number;
  /**
   * Invented allergies and diets (ADR-0027). Each goes to the first booking planned at that time, `day` nights from
   * the one running. A builder writes them only when the instance has `DIETARY=on`.
   */
  dietary: { day: number; time: string; value: DietaryValue }[];
  /** The slot index that gets the birthday note. */
  commentarySlot: number;
  commentary: string;
  waitlist: { name: string; local: string; partySize: number }[];
  walkIn: { name: string; partySize: number };
  /**
   * One evening on which every table is taken, so Availability shows a time that is not free for any party size and
   * the tour can show the no-double-booking rule. `day` is nights from the one running; the bookings that would
   * overlap it are left out of the plan.
   */
  fullService: { day: number; time: string; guestName: string; commentary: string; clearMinutes: number };
  /**
   * One day with no table at any time for any party, so the widget reads it as full and offers the public waitlist.
   * Each of `times` is a booking that holds every table, and it is the only booking of that day. With the default
   * turn of two hours, every start of the regular services overlaps one of them. `day` is nights from the one running.
   */
  fullDay: { day: number; times: string[]; partySize: number; guestName: string; local: string; commentary: string };
  /**
   * Late bookings of the night running, on both sides of midnight. Each is seated once its time has passed and stays
   * so, and stays `booked` until then.
   */
  lateTonight: { name: string; local: string; time: string; partySize: number }[];
  /**
   * Only with one service all day (`ALLDAY=1`): a booking to arrive, one tonight and one tomorrow night, that nobody
   * seats or closes. At its opening time it is the first of its night on the Service screen, at any hour and also when
   * the day changes after the build. One table takes it.
   */
  allDayArrival: { name: string; local: string; time: string; partySize: number };
  /**
   * Bookings of the night before the one running that nobody closed, so the agenda shows its notice. Each stays
   * `booked`, or `seated` when `seated` is true.
   */
  unclosed: { name: string; local: string; time: string; partySize: number; seated: boolean }[];
  /**
   * Guests who told the venue they are running late (ADR-0043). Each is the booking planned at that `day` and `time`,
   * which must be tomorrow or later so its arrival is ahead at any hour of provisioning. `minutes` is 1 to 30.
   * `acknowledged` says a staff session already saw the notice.
   */
  lateNotices: { day: number; time: string; minutes: number; acknowledged: boolean }[];
  pendingInvitation: { role: "read"; email: string };
  /**
   * The restaurant's logo, a PNG (ADR-0042). The hosted demo refuses uploads, so a sandbox shows only this one, stored
   * as an upload when the sandbox is built.
   */
  logo: Uint8Array;
}

export const DEMO_TEMPLATE: DemoTemplate = {
  venue: { name: "La Taberna del Faro", timezone: "Europe/Madrid" },
  services: [
    { name: "Comidas", openStart: "13:00", openEnd: "16:30", minPartySize: 1, maxPartySize: 10 },
    { name: "Cenas", openStart: "20:00", openEnd: "01:00", minPartySize: 1, maxPartySize: 12 },
  ],
  allDayService: { name: "Todo el día", openStart: "09:00", openEnd: "23:45", minPartySize: 1, maxPartySize: 12 },
  tables: [
    // Three zones, each apart from the others on the plan and narrow enough to be read on a phone.
    { id: "1", name: "Mesa 1", seats: 2, zone: "Sala", shape: "square", x: 60, y: 60 },
    { id: "2", name: "Mesa 2", seats: 2, zone: "Sala", shape: "square", x: 180, y: 60 },
    { id: "3", name: "Mesa 3", seats: 4, zone: "Sala", shape: "round", x: 300, y: 60 },
    { id: "4", name: "Mesa 4", seats: 4, zone: "Sala", shape: "round", x: 60, y: 180 },
    { id: "5", name: "Mesa 5", seats: 4, zone: "Sala", shape: "round", x: 180, y: 180 },
    { id: "6", name: "Mesa 6", seats: 6, zone: "Bodega", shape: "rect", x: 60, y: 460 },
    { id: "7", name: "Mesa 7", seats: 6, zone: "Bodega", shape: "rect", x: 180, y: 460 },
    { id: "8", name: "Mesa 8", seats: 8, zone: "Bodega", shape: "rect", x: 300, y: 460 },
    { id: "T1", name: "Terraza 1", seats: 2, zone: "Terraza", shape: "square", x: 700, y: 60 },
    { id: "T2", name: "Terraza 2", seats: 2, zone: "Terraza", shape: "square", x: 700, y: 200 },
    { id: "T3", name: "Terraza 3", seats: 4, zone: "Terraza", shape: "round", x: 840, y: 60 },
    { id: "T4", name: "Terraza 4", seats: 4, zone: "Terraza", shape: "round", x: 840, y: 200 },
  ],
  floorItems: [
    { type: "bar", label: "Barra", posX: 60, posY: 300, width: 260, height: 48 },
    { type: "kitchen", label: "Cocina", posX: 620, posY: 450, width: 160, height: 100 },
    { type: "entrance", label: "Entrada", posX: 700, posY: 330, width: 100, height: 24 },
    { type: "plant", label: "", posX: 320, posY: 200, width: 40, height: 40 },
  ],
  config: { maxAdvanceDays: 90, maxActivePerGuestPerDay: 3, overbookingCeiling: 0, dayChangeTime: "05:00", retentionDays: 400, blockingYears: 3 },
  publicProfile: {
    publicProfileEnabled: true,
    street: "Calle del Faro 7",
    locality: "Madrid",
    postalCode: "28012",
    region: "Madrid",
    country: "ES",
    cuisine: "Cocina mediterránea de mercado",
  },
  onlineBooking: {
    enabled: true,
    askConsent: true,
    minPartySize: 1,
    maxPartySize: 8,
    leadTimeMinutes: 0,
    maxAdvanceDays: 60,
    selfServiceCutoffMinutes: 120,
    locale: "es",
    privacyNoticeUrl: "https://opencovers.dev/privacidad.html",
    // C110: both invented.
    controllerName: "Taberna del Faro, S.L. (empresa ficticia)",
    controllerContact: "privacidad@example.invalid",
    // ADR-0021, section 2: the zones of the tables above, and the service named on each time.
    publicZones: ["Sala", "Bodega", "Terraza"],
    showServiceNames: true,
    // ADR-0021, section 3: on, so a guest can join on the day of `fullDay`. A sandbox mails only its owner (ADR-0022).
    waitlistEnabled: true,
  },
  guests: [
    { name: "Lucía Prado", local: "lucia.prado" },
    { name: "Pablo Serrano", local: "pablo.serrano" },
    { name: "Irene Molina", local: "irene.molina" },
    { name: "Héctor Gil", local: "hector.gil" },
    { name: "Carmen Ortiz", local: "carmen.ortiz" },
    { name: "Diego Ferrer", local: "diego.ferrer" },
    { name: "Noelia Vidal", local: "noelia.vidal" },
    { name: "Raúl Campos", local: "raul.campos" },
    { name: "Paula Iglesias", local: "paula.iglesias" },
    { name: "Adrián Mora", local: "adrian.mora" },
    { name: "Sara Beltrán", local: "sara.beltran" },
    { name: "Javier Roldán", local: "javier.roldan" },
    { name: "Marina Cuesta", local: "marina.cuesta" },
    { name: "Óscar Peña", local: "oscar.pena" },
    { name: "Elena Santos", local: "elena.santos" },
    { name: "Tomás Aguilar", local: "tomas.aguilar" },
    { name: "Alba Ruiz", local: "alba.ruiz" },
    { name: "Víctor Lara", local: "victor.lara" },
  ],
  duplicateGuest: { name: "Lucía Prado", local: "lucia.prado.trabajo", day: 4, time: "14:00", partySize: 2 },
  slots: ["13:00", "13:30", "14:00", "14:30", "15:00", "20:00", "20:30", "21:00", "21:30", "22:00"],
  parties: [2, 2, 4, 3, 2, 6, 4, 2, 5, 2, 8, 4],
  bookingDays: 4,
  // No halal or kosher: either could read as a religious belief. The last one is at the full service, so the floor
  // plan has a marked table at tomorrow 21:00 whatever the clock says.
  dietary: [
    { day: 0, time: "13:30", value: { allergens: ["gluten"], diets: [], note: "" } },
    { day: 0, time: "14:00", value: { allergens: [], diets: ["vegetarian"], note: "" } },
    { day: 0, time: "21:00", value: { allergens: ["peanuts", "nuts"], diets: [], note: "" } },
    { day: 0, time: "23:30", value: { allergens: [], diets: [], note: "Intolerancia a la cebolla" } },
    { day: 1, time: "21:00", value: { allergens: ["milk"], diets: [], note: "" } },
  ],
  commentarySlot: 3,
  commentary: "Cumpleaños, una vela en el postre",
  waitlist: [
    { name: "Familia Herrero", local: "herrero.familia", partySize: 5 },
    { name: "Cristina Nieto", local: "cristina.nieto", partySize: 2 },
  ],
  walkIn: { name: "Mesa de barra", partySize: 2 },
  // Tomorrow at 21:00, the night after the current one (the tour names it). `clearMinutes` is wider than the longest
  // turn time, so nothing else holds a table.
  fullService: { day: 1, time: "21:00", guestName: "Cena de empresa", commentary: "Ejemplo de servicio completo", clearMinutes: 150 },
  // The day after tomorrow: wholly ahead at any hour of provisioning, and apart from the tour's evening.
  fullDay: {
    day: 2,
    times: ["14:30", "21:00", "23:00"],
    partySize: 10,
    guestName: "Evento privado",
    local: "evento.privado",
    commentary: "Local completo: día de ejemplo para la lista de espera",
  },
  lateTonight: [
    { name: "Rocío Navarro", local: "rocio.navarro", time: "23:30", partySize: 4 },
    { name: "Iván Cordero", local: "ivan.cordero", time: "00:15", partySize: 2 },
    { name: "Nuria Esteban", local: "nuria.esteban", time: "00:30", partySize: 3 },
  ],
  allDayArrival: { name: "Teresa Aranda", local: "teresa.aranda", time: "09:00", partySize: 2 },
  unclosed: [
    { name: "Manuel Rivas", local: "manuel.rivas", time: "20:30", partySize: 2, seated: false },
    { name: "Beatriz Soto", local: "beatriz.soto", time: "21:00", partySize: 4, seated: true },
    { name: "Gonzalo Marín", local: "gonzalo.marin", time: "21:30", partySize: 3, seated: false },
  ],
  // Tomorrow 14:30 is unseen and the third night 13:30 is acknowledged; both are `booked` and start ahead at any hour.
  lateNotices: [
    { day: 1, time: "14:30", minutes: 15, acknowledged: false },
    { day: 3, time: "13:30", minutes: 10, acknowledged: true },
  ],
  pendingInvitation: { role: "read", email: "sala@example.com" },
  logo: readFileSync(new URL("./template-logo.png", import.meta.url)),
};

export function templateServices(template: DemoTemplate, allDay: boolean): ServiceTemplate[] {
  return allDay ? [template.allDayService] : template.services;
}

/** The night `offset` nights from the one running at `now` (ADR-0031). The staff app's "today" is offset 0. */
export function nightAhead(template: DemoTemplate, offset: number, now: Date = new Date()): string {
  return addDays(nightOf(now, template.config.dayChangeTime, template.venue.timezone), offset);
}

export interface PlannedReservation {
  /** Nights from the one running: 0 is tonight, negative is before it. */
  day: number;
  /** The calendar date of `time`, as a create takes it: for a time after midnight, the day after its night. */
  date: string;
  time: string;
  partySize: number;
  guestName: string;
  contact: string;
  commentary: string;
  dietary?: DietaryValue;
  /** The tables the booking names. Left out, the engine assigns them. */
  tables?: string[];
  /** Set on a booking settled by name: `true` seats it once its time has passed, `false` leaves it `booked`. */
  seated?: boolean;
}

/** The bookings that fill the agenda, relative to `now`. Deterministic: the same night gives the same plan. */
export function planReservations(template: DemoTemplate, now: Date = new Date(), allDay = false): PlannedReservation[] {
  const plan: PlannedReservation[] = [];
  const full = template.fullService;
  const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const on = (day: number, time: string) => {
    const night = nightAhead(template, day, now);
    return { day, date: time < template.config.dayChangeTime ? addDays(night, 1) : night, time };
  };
  let g = 0;
  for (let day = 0; day < template.bookingDays; day += 1) {
    if (day === template.fullDay.day) continue;
    template.slots.forEach((time, i) => {
      if ((i + day) % 2 === 1 && day > 0) return;
      if (day === full.day && Math.abs(minutes(time) - minutes(full.time)) < full.clearMinutes) return;
      const guest = template.guests[g % template.guests.length]!;
      const partySize = template.parties[g % template.parties.length]!;
      g += 1;
      plan.push({
        ...on(day, time),
        partySize,
        guestName: guest.name,
        contact: `${guest.local}@example.com`,
        commentary: i === template.commentarySlot ? template.commentary : "",
      });
    });
  }
  // One booking per table, each as large as its table, so no table is left for anyone else at that time.
  [...template.tables]
    .sort((a, b) => b.seats - a.seats)
    .forEach((table, n) => {
      plan.push({
        ...on(full.day, full.time),
        partySize: table.seats,
        guestName: `${full.guestName} ${n + 1}`,
        contact: `cena.empresa.${n + 1}@example.com`,
        commentary: full.commentary,
      });
    });
  const event = template.fullDay;
  for (const time of event.times) {
    plan.push({
      ...on(event.day, time),
      partySize: event.partySize,
      guestName: event.guestName,
      contact: `${event.local}@example.com`,
      commentary: event.commentary,
      tables: template.tables.map((t) => t.id),
    });
  }
  const named = (day: number, b: DemoTemplate["lateTonight"][number], seated: boolean): PlannedReservation => ({
    ...on(day, b.time),
    partySize: b.partySize,
    guestName: b.name,
    contact: `${b.local}@example.com`,
    commentary: "",
    seated,
  });
  for (const late of template.lateTonight) plan.push(named(0, late, true));
  if (allDay) plan.push(named(0, template.allDayArrival, false), named(1, template.allDayArrival, false));
  for (const u of template.unclosed) plan.push(named(-1, u, u.seated));
  const twin = template.duplicateGuest;
  plan.push({
    ...on(twin.day, twin.time),
    partySize: twin.partySize,
    guestName: twin.name,
    contact: `${twin.local}@example.com`,
    commentary: "",
  });
  for (const { day, time, value } of template.dietary) {
    const booking = plan.find((p) => p.day === day && p.time === time);
    if (booking) booking.dietary = value;
  }
  return plan;
}

export type Settlement =
  | { index: number; action: "seated" | "attended" | "no_show" | "cancel" }
  | { index: number; action: "modify"; partySize: number };

/**
 * What happened to the bookings of tonight and earlier whose time has passed at `now` (`created` are the ones that
 * exist, in plan order), the seating of those marked `seated`, and one change to a booking of tomorrow, so the trace
 * of a booking shows more than its creation. A booking that has not started stays `booked`. A party of `slots` whose
 * turn is over has left: it would keep its table (C159), and the ones seated after it need it.
 */
export function settle(
  template: DemoTemplate,
  created: readonly Pick<PlannedReservation, "day" | "date" | "time" | "partySize" | "seated">[],
  now: Date = new Date(),
): Settlement[] {
  const out: Settlement[] = [];
  let n = 0;
  created.forEach((res, index) => {
    const startsAt = toTimestamp(res.date, res.time, template.venue.timezone);
    if (res.day > 0 || startsAt >= now) return;
    if (res.seated !== undefined) {
      if (res.seated) out.push({ index, action: "seated" });
      return;
    }
    if (n % 5 === 4) out.push({ index, action: "no_show" });
    else if (n % 5 === 3) out.push({ index, action: "cancel" });
    else {
      out.push({ index, action: "seated" });
      const turnIsOver = startsAt.getTime() + DEFAULT_DURATION_MINUTES * 60_000 <= now.getTime();
      if (n % 2 === 0 || turnIsOver) out.push({ index, action: "attended" });
    }
    n += 1;
  });
  const tomorrow = created.findIndex((res) => res.day === 1);
  if (tomorrow >= 0) out.push({ index: tomorrow, action: "modify", partySize: created[tomorrow]!.partySize + 1 });
  return out;
}
