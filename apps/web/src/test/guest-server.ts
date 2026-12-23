import type { Reservation, Role } from "@/lib/api";
import { mockApi, type MockResponse, type RecordedRequest } from "@/test/mock-api";

export const GUESTS = "/v1/venues/v1/guests";

interface FakeGuest {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  firstVisitAt: string | null;
  lastVisitAt: string;
  bookings: string[];
  /** The guest this one was merged into, and the bookings that moved with it. */
  merged?: { into: string; moved: string[] };
  erased?: boolean;
}

export function booking(id: string, date: string, time: string, more: Partial<Reservation> = {}): Reservation {
  return {
    id,
    venueId: "v1",
    date,
    serviceDate: date,
    time,
    service: "dinner",
    partySize: 2,
    status: "booked",
    version: 1,
    bookedVia: "staff",
    guest: {},
    ...more,
  };
}

const guests = (): FakeGuest[] => [
  {
    id: "g1",
    name: "Eva Ruiz", // i18n-ok
    email: "eva@example.com",
    phone: null,
    firstVisitAt: "2026-10-01T19:00:00.000Z",
    // Half past midnight on 2 November in Madrid.
    lastVisitAt: "2026-11-01T23:30:00.000Z",
    bookings: ["r1", "r2"],
  },
  {
    id: "g2",
    name: "Eva Ruiz", // i18n-ok
    email: null,
    phone: "+34600123456",
    firstVisitAt: "2026-10-05T19:00:00.000Z",
    lastVisitAt: "2026-10-20T10:00:00.000Z",
    bookings: ["r3"],
  },
  {
    id: "g3",
    name: "Jon Sanz", // i18n-ok
    email: "jon@example.com",
    phone: null,
    firstVisitAt: "2026-10-02T19:00:00.000Z",
    lastVisitAt: "2026-10-10T10:00:00.000Z",
    bookings: ["r4"],
  },
];

const bookings = (): Reservation[] => [
  booking("r1", "2026-10-01", "21:00", { status: "attended" }),
  booking("r2", "2026-11-05", "14:00", {
    partySize: 4,
    commentary: "Window table",
    dietary: { allergens: ["peanuts"], diets: ["vegan"], note: "No onion", consented: true, consentVersion: null, recordedAt: "2026-10-01T10:00:00Z", recordedBy: null }, // i18n-ok
  }),
  booking("r3", "2026-10-05", "20:30", { status: "cancelled" }),
  booking("r4", "2026-10-02", "13:30"),
];

const gone: MockResponse = { status: 404, body: { code: "guest_not_found" } };
const summary = ({ id, name, email, phone, lastVisitAt }: FakeGuest) => ({ id, name, email, phone, lastVisitAt });

/**
 * A venue's guests behind the guest routes, so a test changes what the server holds and looks at the screen. `routes`
 * replaces any answer, to make one fail.
 */
export function guestServer({
  role = "admin",
  routes = {},
}: { role?: Role; routes?: Parameters<typeof mockApi>[0] } = {}) {
  const state = { guests: guests(), bookings: bookings(), pageSize: 50 };
  const find = (id: string) => state.guests.find((g) => g.id === id);
  const listed = (g: FakeGuest | undefined): g is FakeGuest => g !== undefined && !g.merged && !g.erased;

  const list = (req: RecordedRequest): MockResponse => {
    const query = new URL(req.path, "http://test").searchParams;
    const name = query.get("name")?.toLowerCase();
    const contact = query.get("contact");
    const matches = state.guests.filter(
      (g) =>
        listed(g) &&
        (!name || g.name.toLowerCase().startsWith(name)) &&
        (!contact || g.email === contact || g.phone === contact),
    );
    const from = Number(query.get("cursor") ?? 0);
    const to = from + state.pageSize;
    return { body: { guests: matches.slice(from, to).map(summary), nextCursor: to < matches.length ? String(to) : null } };
  };

  const detail = (id: string): MockResponse => {
    const guest = find(id);
    if (!listed(guest)) return gone;
    const held = state.bookings.filter((b) => guest.bookings.includes(b.id));
    return {
      body: {
        ...summary(guest),
        visitCount: held.length,
        firstVisitAt: guest.firstVisitAt,
        reservations: held
          .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))
          .map(({ id, status }) => ({ id, status })),
        mergedGuests: state.guests
          .filter((g) => g.merged?.into === id && !g.erased)
          .map(({ id, name, email, phone }) => ({ id, name, email, phone })),
      },
    };
  };

  const merge = (sourceId: string) => (req: RecordedRequest): MockResponse => {
    const source = find(sourceId);
    const target = find((req.body as { intoGuestId: string }).intoGuestId);
    if (!listed(source) || !listed(target)) return { status: 409, body: { code: "guest_merged" } };
    source.merged = { into: target.id, moved: source.bookings };
    target.bookings = [...target.bookings, ...source.bookings];
    source.bookings = [];
    return detail(target.id);
  };

  const unmerge = (sourceId: string) => (): MockResponse => {
    const source = find(sourceId);
    if (!source?.merged) return { status: 409, body: { code: "guest_not_merged" } };
    const { into, moved } = source.merged;
    const target = find(into)!;
    target.bookings = target.bookings.filter((id) => !moved.includes(id));
    source.bookings = moved;
    delete source.merged;
    return detail(source.id);
  };

  const api = mockApi({
    "GET /v1/venues": {
      body: { venues: [{ id: "v1", name: "La Taberna", timezone: "Europe/Madrid", role }] }, // i18n-ok
    },
    [`GET ${GUESTS}`]: list,
    ...Object.fromEntries(
      state.guests.flatMap((g) => [
        [`GET ${GUESTS}/${g.id}`, () => detail(g.id)],
        [`POST ${GUESTS}/${g.id}/merge`, merge(g.id)],
        [`POST ${GUESTS}/${g.id}/unmerge`, unmerge(g.id)],
      ]),
    ),
    ...Object.fromEntries(
      state.bookings.map((b) => [
        `GET /v1/venues/v1/reservations/${b.id}`,
        () => ({ body: state.bookings.find((held) => held.id === b.id) }),
      ]),
    ),
    ...routes,
  });

  return {
    ...api,
    state,
    guest: (id: string) => find(id)!,
    detail,
    /** The queries the list was asked with, oldest first. */
    searches: () => api.calls("GET", GUESTS).map((r) => Object.fromEntries(new URL(r.path, "http://test").searchParams)),
  };
}
