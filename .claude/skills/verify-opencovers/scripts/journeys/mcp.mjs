// MCP server from this worktree against the real API: one booking's life, then what it must refuse.
import { createRequire } from "node:module";
import path from "node:path";
import { API, ROOT, run, seedLog, WEB } from "../harness.mjs";

const pkg = path.join(ROOT, "apps/mcp");
const req = createRequire(path.join(pkg, "package.json"));
const { Client } = req("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = req("@modelcontextprotocol/sdk/client/stdio.js");

const printed = (label) => seedLog().match(new RegExp(`^${label}: +(\\S+)`, "m"))[1];
const venueId = printed("Venue id for prompts");
const guest = `Verify MCP ${Date.now() % 100000}`;
const day = (ahead) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(Date.now() + ahead * 86_400_000);
const tomorrow = day(1);

// The URL is always set: without it the server calls :3000, another session's API.
async function connect(label) {
  const client = new Client({ name: "verify-opencovers", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "src/index.ts"],
      cwd: pkg,
      env: { OPENCOVERS_API_KEY: printed(label), OPENCOVERS_BASE_URL: API },
    }),
  );
  return client;
}

const writer = await connect("Write key");
const reader = await connect("Read key");

await run("mcp", async ({ page, step, log, answer, read }) => {
  const call = async (client, name, args) => {
    const result = await client.callTool({ name, arguments: { venueId, ...args } });
    const text = result.content[0].text;
    answer(`${client === reader ? "read key, " : ""}${name} ${JSON.stringify(args)}${result.isError ? " (error)" : ""}`, text);
    log(`     ${client === reader ? "read key " : ""}${name} ${JSON.stringify(args)} -> ${result.isError ? text : "ok"}`);
    return { isError: Boolean(result.isError), text, data: result.isError ? undefined : JSON.parse(text) };
  };
  const ok = async (client, name, args) => {
    const r = await call(client, name, args);
    if (r.isError) throw new Error(`${name}: ${r.text}`);
    return r.data;
  };
  const expect = (what, actual, wanted) => {
    if (actual !== wanted) throw new Error(`${what}: expected ${wanted}, got ${actual}`);
  };

  // Read back with the staff session, not through the server under test.
  const staff = (route) => read(`/v1/venues/${venueId}${route}`);
  const ofGuest = async () => {
    const { reservations } = await staff(`/reservations/search?${new URLSearchParams({ dateStart: tomorrow, dateEnd: day(2) })}`);
    return reservations.filter((r) => r.guest.name === guest);
  };
  const agenda = async () => {
    await page.goto(`${WEB}/?view=agenda`);
    await page.locator("input[type=date]").fill(tomorrow);
    await page.getByText(guest).first().waitFor();
    await page.getByText(guest).first().scrollIntoViewIfNeeded();
  };

  let slot;
  let id;
  const booking = () => ({ date: slot.date, time: slot.time, partySize: 2, guestName: guest, idempotencyKey: `verify-${guest}` });

  await step("venue list reaches the seeded restaurant", async () => {
    const text = await writer.callTool({ name: "venue.list", arguments: {} }).then((r) => r.content[0].text);
    answer("venue.list", text);
    const { venues } = JSON.parse(text);
    if (!venues.some((v) => v.id === venueId)) throw new Error("the seeded venue is not listed");
  });

  await step("availability offers a time tomorrow", async () => {
    const { availability } = await ok(writer, "reservation.availability", { date: tomorrow, partySize: 2 });
    slot = Object.values(availability).flat().find((s) => s.available && s.date === tomorrow && s.time >= "12:00");
    if (!slot) throw new Error("no free slot from 12:00");
  });

  await step("create a booking", async () => {
    id = (await ok(writer, "reservation.create", booking())).id;
    const saved = await staff(`/reservations/${id}`);
    expect("status", saved.status, "booked");
    expect("party size", saved.partySize, 2);
    expect("guest", saved.guest.name, guest);
  });

  await step("a retry with the same idempotency key does not book twice", async () => {
    expect("returned id", (await ok(writer, "reservation.create", booking())).id, id);
    expect("bookings for the guest", (await ofGuest()).length, 1);
  });

  await step("staff see the booking in the agenda", agenda);

  await step("modify the party size", async () => {
    const { version } = await ok(writer, "reservation.get", { id });
    await ok(writer, "reservation.modify", { id, partySize: 3, version });
    expect("party size", (await staff(`/reservations/${id}`)).partySize, 3);
    expect("party size read through the server", (await ok(writer, "reservation.get", { id })).partySize, 3);
  });

  await step("move the booking to another time, same id, one version more", async () => {
    const before = await ok(writer, "reservation.get", { id });
    const { availability } = await ok(writer, "reservation.availability", { date: tomorrow, partySize: 3, reservationId: id });
    const later = Object.values(availability).flat().find((s) => s.available && s.date === tomorrow && s.time > before.time);
    if (!later) throw new Error("no later slot to move to");
    await ok(writer, "reservation.modify", { id, time: later.time, version: before.version });
    const saved = await staff(`/reservations/${id}`);
    expect("time", saved.time, later.time);
    expect("version", saved.version, before.version + 1);
    expect("bookings for the guest", (await ofGuest()).length, 1);

    const stale = await call(writer, "reservation.modify", { id, time: before.time, version: before.version });
    if (!stale.text.startsWith("API error 409: reservation_changed") || !stale.text.includes("Next:")) {
      throw new Error(`move with an old version: ${stale.text.slice(0, 200)}`);
    }
    expect("time after the refusal", (await staff(`/reservations/${id}`)).time, later.time);
  });

  await step("staff see the moved booking in the agenda", agenda);

  await step("the read key cannot create or cancel", async () => {
    for (const [name, args] of [
      ["reservation.create", { ...booking(), idempotencyKey: `verify-read-${guest}` }],
      ["reservation.cancel", { id }],
    ]) {
      const r = await call(reader, name, args);
      if (!r.isError || !r.text.startsWith("API error 403")) throw new Error(`${name} with a read key: ${r.text.slice(0, 120)}`);
    }
    const saved = await ofGuest();
    expect("bookings for the guest", saved.length, 1);
    expect("status", saved[0].status, "booked");
  });

  await step("cancel the booking", async () => {
    await ok(writer, "reservation.cancel", { id });
    expect("status", (await staff(`/reservations/${id}`)).status, "cancelled");
  });

  await step("staff see it cancelled", agenda);

  await Promise.all([writer.close(), reader.close()]);
});
