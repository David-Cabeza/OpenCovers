// The HTTP API with a key, as an integration uses it: availability, one booking's life and two refusals. No screen: what
// the API answered is the evidence, and every write is read back.
import { API, run, seedLog } from "../harness.mjs";

const printed = (label) => seedLog().match(new RegExp(`^${label}: +(\\S+)`, "m"))[1];
const venue = printed("Venue id for prompts");
const key = printed("Write key");
const guest = `Verify API ${Date.now() % 100000}`;
const night = new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10);
// The end of a range is not in it.
const after = new Date(Date.parse(night) + 86_400_000).toISOString().slice(0, 10);
const need = (ok, message) => { if (!ok) throw new Error(message); };

await run("http-api", async ({ step, answer }) => {
  const V = `/v1/venues/${venue}`;
  const call = async (method, route, { body, idempotencyKey, apiKey = key } = {}) => {
    const res = await fetch(`${API}${route}`, {
      method,
      headers: {
        ...(apiKey && { apikey: apiKey }),
        ...(body && { "content-type": "application/json" }),
        ...(idempotencyKey && { "Idempotency-Key": idempotencyKey }),
      },
      body: body && JSON.stringify(body),
    });
    const text = await res.text();
    answer(`${method} ${route}${apiKey === key ? "" : apiKey ? " (another key)" : " (no key)"} -> ${res.status}`, text);
    return { status: res.status, body: JSON.parse(text) };
  };
  const ok = async (...args) => {
    const res = await call(...args);
    need(res.status === 200, `${args[0]} ${args[1]}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const saved = () => ok("GET", `${V}/reservations/search?dateStart=${night}&dateEnd=${after}`).then((r) => r.reservations.filter((b) => b.guest.name === guest));

  // Every write carries a key of its own.
  const write = (route, body) => ["POST", route, { body, idempotencyKey: crypto.randomUUID() }];

  let slot;
  let made;
  const create = () => ok("POST", `${V}/reservations`, { idempotencyKey: `verify-${guest}`, body: { date: slot.date, time: slot.time, partySize: 2, guest: { name: guest } } });

  await step("availability lists a free time", async () => {
    const { availability } = await ok("GET", `${V}/availability?date=${night}&partySize=2`);
    slot = Object.values(availability).flat().find((s) => s.available && s.date === night && s.time >= "12:00");
    need(slot, "no free time from 12:00");
  });
  await step("create a booking", async () => {
    made = await create();
    need(made.id && made.version === 1, "no id and first version");
  });
  await step("the same request again writes nothing more", async () => {
    need((await create()).id === made.id, "another booking came back");
    need((await saved()).length === 1, "not exactly one booking");
  });
  await step("change the party size, and read it back", async () => {
    await ok(...write(`${V}/reservations/${made.id}/modify`, { partySize: 3, version: 1 }));
    const read = await ok("GET", `${V}/reservations/${made.id}`);
    need(read.partySize === 3 && read.version === 2, `party ${read.partySize}, version ${read.version}`);
  });
  await step("a change with the old version is refused and writes nothing", async () => {
    const res = await call(...write(`${V}/reservations/${made.id}/modify`, { partySize: 4, version: 1 }));
    need(res.status === 409 && res.body.code === "reservation_changed", `${res.status} ${res.body.code}`);
    need((await ok("GET", `${V}/reservations/${made.id}`)).partySize === 3, "it was written");
  });
  await step("cancel it, and read it back", async () => {
    await ok(...write(`${V}/reservations/${made.id}/cancel`));
    need((await ok("GET", `${V}/reservations/${made.id}`)).status === "cancelled", "not cancelled");
  });
  await step("no key, and an unknown venue, get nothing", async () => {
    const none = await call("GET", `${V}/reservations/${made.id}`, { apiKey: null });
    need(none.status === 401, `without a key: ${none.status}`);
    const other = await call("GET", `/v1/venues/00000000-0000-0000-0000-000000000000/reservations/${made.id}`);
    need(other.status === 404 && other.body.code === "venue_not_found", `another venue: ${other.status} ${other.body.code}`);
  });
}, { signIn: false });
