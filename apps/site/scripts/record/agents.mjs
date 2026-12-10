// The agent cards have no video: this runs a real MCP session against the demo restaurant and keeps what was asked
// and answered, as public/features/<id>.json.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const root = new URL("../../../../", import.meta.url).pathname;
const need = createRequire(`${root}apps/mcp/package.json`);
const { Client } = await import(need.resolve("@modelcontextprotocol/sdk/client/index.js"));
const { StdioClientTransport } = await import(need.resolve("@modelcontextprotocol/sdk/client/stdio.js"));

// The seed prints the host configuration with a throwaway key of the local sandbox. It is never written to disk.
const key = process.env.OPENCOVERS_API_KEY;
if (!key) throw new Error("OPENCOVERS_API_KEY is required: the write key the demo seed prints");
const client = new Client({ name: "site-recorder", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({
    command: "pnpm",
    args: ["--silent", "--dir", root, "--filter", "@opencovers/mcp", "dev"],
    env: { ...process.env, OPENCOVERS_API_KEY: key, OPENCOVERS_BASE_URL: "http://localhost:3000" },
  }),
);

const call = async (name, args) => {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content[0].text;
  try {
    return { error: Boolean(result.isError), body: JSON.parse(text) };
  } catch {
    return { error: Boolean(result.isError), body: text };
  }
};

const venues = await call("venue.list", {});
const venueId = (venues.body.venues ?? venues.body)[0].id;
const date = new Date(Date.now() + 3 * 864e5).toLocaleDateString("sv");
const floor = await call("venue.floor", { venueId });
const booking = { venueId, date, time: "20:00", partySize: 2, guestName: "Sara Montes", guestContact: "sara.montes@example.com" };
const availability = await call("reservation.availability", { venueId, date, partySize: 2 });
const created = await call("reservation.create", booking);
const table = (created.body.reservation ?? created.body).tables?.[0];
const refused = await call("reservation.create", { ...booking, guestName: "Iván Reyes", guestContact: "ivan.reyes@example.com", tables: [table?.id ?? table] });
const events = await call("reservation.events", { venueId });
await client.close();

// The answers are the real ones, cut down to the fields that tell the story.
const pick = (body, keys) => JSON.stringify(Object.fromEntries(keys.map((k) => [k, body[k]])));
const ask = (tool, args) => ({ from: "agent", text: `${tool} ${JSON.stringify(args)}` });
const answer = (text) => ({ from: "engine", text });
if (created.error) throw new Error(`the booking failed: ${created.body}`);
if (!refused.error) throw new Error("the second booking of the same table was accepted");
const { venueId: _, guestContact: __, ...shown } = booking;
const slot = Object.values(availability.body.availability).flat().find((s) => s.time === booking.time);
const sessions = {
  "agent-books": [
    ask("reservation.availability", { date, partySize: 2 }),
    answer(pick(slot, ["time", "available"])),
    ask("reservation.create", shown),
    answer(pick(created.body, ["status", "tables", "bookedVia", "version"])),
  ],
  "agent-refused": [
    ask("reservation.create", { ...shown, guestName: "Iván Reyes", tables: created.body.tables }),
    answer(refused.body),
  ],
  "agent-events": [
    ask("reservation.events", {}),
    answer(pick(events.body.events.at(-1), ["type", "reservationId", "version", "occurredAt"])),
  ],
};
const out = new URL("../../public/features/", import.meta.url);
mkdirSync(out, { recursive: true });
for (const [id, lines] of Object.entries(sessions)) {
  writeFileSync(new URL(`${id}.json`, out), `${JSON.stringify(lines, null, 2)}\n`);
  console.log("ok  ", id);
}
