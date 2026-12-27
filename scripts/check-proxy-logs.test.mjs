// No guest data in the logs of the shipped proxy. Runs the Caddy image of apps/web/Dockerfile with the Caddy config of
// each compose stack, takes the API away so that every proxied request answers 502, and reads what Caddy logged.
// Needs Docker with Compose. Run with `pnpm check:proxy-logs`.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { STACKS, STAFF, WIDGET, docker, image, startProxy } from "./proxy-stack.mjs";

// Invented. The plus sign, the spaces and the non-ASCII letters each have more than one spelling in an address.
const NAME = "Ximena Quintanilla Ñíguez";
const EMAIL = "ximena.quintanilla+mesa@example.com";
const PHONE = "+34 600 987 321";
const SECRETS = [NAME, "Quintanilla", "Ñíguez", EMAIL, "ximena.quintanilla", PHONE, "600 987 321", "600987321"];

const encoded = encodeURIComponent;
const form = (value) => new URLSearchParams({ v: value }).toString().slice(2);
const everyByte = (value) => [...Buffer.from(value)].map((b) => `%${b.toString(16).padStart(2, "0")}`).join("");

const guests = "/v1/venues/VENUE/guests";
// Every one of these is forwarded to the API, so each one fails and is logged. A path appears once per host.
const CASES = [
  [STAFF, guests.replace("VENUE", "c01"), `name=${encoded(NAME)}`],
  [STAFF, guests.replace("VENUE", "c02"), `name=${form(NAME)}&limit=50`],
  [STAFF, guests.replace("VENUE", "c03"), `contact=${encoded(EMAIL)}`],
  [STAFF, guests.replace("VENUE", "c04"), `contact=${EMAIL}`],
  [STAFF, guests.replace("VENUE", "c05"), `contact=${encoded(PHONE)}`],
  [STAFF, guests.replace("VENUE", "c06"), `contact=${PHONE.replaceAll(" ", "")}`],
  [STAFF, guests.replace("VENUE", "c07"), `%63ontact=${everyByte(EMAIL)}`],
  [STAFF, "/api/auth/sign-in/c08", `email=${encoded(EMAIL)}`],
  [STAFF, "/health", `contact=${encoded(EMAIL)}`],
  [STAFF, "/mcp", `login_hint=${encoded(EMAIL)}`],
  [WIDGET, "/w/pk_c09", `name=${encoded(NAME)}&phone=${encoded(PHONE)}`],
  [WIDGET, "/v1/public/pk_c10/availability", `contact=${encoded(EMAIL)}`],
  [WIDGET, "/r", `email=${encoded(EMAIL)}`],
];

// The same values in headers: a page address as Referer, and the e-mail an access proxy in front may add.
const HEADERS = {
  Referer: `http://${STAFF}/?name=${encoded(NAME)}&contact=${encoded(EMAIL)}&phone=${form(PHONE)}`,
  "Cf-Access-Authenticated-User-Email": EMAIL,
  "X-Forwarded-Email": EMAIL,
};

function get(port, host, path, headers = {}) {
  return new Promise((done, fail) => {
    const req = request({ host: "127.0.0.1", port, path, headers: { Host: host, ...headers } }, (res) => {
      res.resume();
      res.on("end", () => done(res.statusCode));
    });
    req.on("error", fail);
    req.setTimeout(10000, () => req.destroy(new Error(`no answer for ${host}${path}`)));
    req.end();
  });
}

// The log keeps 200 characters of a path and 255 of a host.
const LONG = "a".repeat(1000);
const LONG_CASES = [
  [STAFF, `/v1/${LONG}`],
  [STAFF, `/v1/venues/c11/${LONG}?contact=${encoded(EMAIL)}`],
  [WIDGET, `/w/${LONG}`],
  [`${STAFF}:${"1".repeat(1000)}`, "/v1/c12"],
];
const LONGEST_LINE = 1000;

/** Percent escapes read as the bytes they stand for, `+` as a space, all in lower case. */
function readable(text) {
  const decode = (s) => s.replace(/(%[0-9a-f]{2})+/gi, (run) => Buffer.from(run.replaceAll("%", ""), "hex").toString("utf8"));
  return [text, decode(text), decode(text.replaceAll("+", " ")), decode(decode(text))].map((s) => s.toLowerCase());
}

let used;
test.before(() => {
  used = image();
  console.log(`${used}: Caddy ${docker("run", "--rm", used, "caddy", "version").trim()}`);
});

for (const stack of STACKS) {
  test(`${stack.file}: a request that fails leaves no guest data in the log`, async (t) => {
    const name = `oc-proxy-logs-${process.pid}-${stack.file.split(".")[1]}`;
    t.after(() => spawnSync("docker", ["rm", "-f", "-v", name]));
    // Port 1 refuses the connection, as the API does while it restarts. The stacks hold such a request for a while
    // before the 502 (ADR-0057), cut short here: what is logged when the wait ends is what this reads.
    const { port, logs } = startProxy(used, stack, name, {
      upstream: "127.0.0.1:1",
      rewrite: (value) => value.replace(/lb_try_duration \S+/, "lb_try_duration 300ms"),
    });

    for (let attempt = 0; ; attempt += 1) {
      try {
        await get(port, STAFF, "/robots.txt");
        break;
      } catch (err) {
        if (attempt === 50) throw new Error(`Caddy did not start: ${err.message}\n${logs()}`);
        await sleep(200);
      }
    }

    for (const [host, path, query] of CASES) {
      assert.equal(await get(port, host, `${path}?${query}`, HEADERS), 502, `${host}${path}`);
    }

    for (const [host, path] of LONG_CASES) assert.equal(await get(port, host, path), 502, path.slice(0, 20));

    const failed = () => logs().split("\n").filter((line) => /"status":502\b/.test(line));
    const sent = CASES.length + LONG_CASES.length;
    for (let attempt = 0; attempt < 50 && failed().length < sent; attempt += 1) await sleep(200);
    assert.equal(failed().length, sent, "a log line per request");
    // Without a logged line per request there would be nothing to leak, and the check below would prove nothing.
    for (const [host, path] of CASES) {
      assert.ok(
        failed().some((line) => line.includes(`"host":"${host}"`) && line.includes(`"uri":"${path}?`)),
        `no log line for the 502 of ${host}${path}\n${logs()}`,
      );
    }

    const leaks = logs()
      .split("\n")
      .flatMap((line) => {
        const found = SECRETS.filter((secret) => readable(line).some((text) => text.includes(secret.toLowerCase())));
        return found.length ? [`${found.join(", ")} in: ${line}`] : [];
      });
    assert.equal(leaks.length, 0, `${leaks.length} log lines hold guest data. The first:\n${leaks[0]}`);
    const longest = Math.max(...logs().split("\n").map((line) => line.length));
    assert.ok(longest <= LONGEST_LINE, `a log line takes ${longest} characters, more than ${LONGEST_LINE}`);
    console.log(`${stack.file}: ${failed().length} logged 502s, ${longest} characters at most, no guest data. One of them:\n${failed()[0]}`);
  });
}
