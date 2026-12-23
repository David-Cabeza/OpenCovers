// Loaded into the test API with `node --import`. The waitlist needs a venue that can send email (ADR-0021), so
// the API gets a made-up Resend key and this module answers api.resend.com itself. Every other address that is
// not this machine is refused, and both are written to E2E_MAILBOX for the tests to read.
import { appendFileSync } from "node:fs";
import net from "node:net";

const mailbox = process.env.E2E_MAILBOX;
if (!mailbox) throw new Error("fake-resend: E2E_MAILBOX is not set");
const record = (entry) => appendFileSync(mailbox, `${JSON.stringify(entry)}\n`);

const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const refuse = (to) => {
  record({ kind: "blocked", to });
  return new Error(`fake-resend: the test API may not reach ${to}`);
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === "api.resend.com") {
    record({ kind: "mail", ...JSON.parse(init.body) });
    return Response.json({ id: "e2e" });
  }
  if (!LOCAL.has(url.hostname)) throw refuse(url.host);
  return realFetch(input, init);
};

// Below fetch: a socket opened any other way (http, https, tls) is refused too.
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // net.connect() hands its parsed arguments over as one array.
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  const options = typeof first === "object" ? first : typeof first === "number" ? { port: first, host: second } : { path: first };
  const host = options.path ? null : (options.host ?? "localhost");
  if (host !== null && !LOCAL.has(host)) throw refuse(host);
  return connect.apply(this, args);
};
