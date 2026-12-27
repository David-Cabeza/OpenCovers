// No guest data in the logs of the shipped proxy. Runs the Caddy image of apps/web/Dockerfile with the Caddy config of
// each compose stack, takes the API away so that every proxied request answers 502, and reads what Caddy logged.
// Then it turns on `log` and `debug`, as a person does by hand, and reads again.
// Needs Docker with Compose. Run with `pnpm check:proxy-logs`.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { resolve } from "node:path";
import { STACKS, STAFF, WIDGET, docker, image, root, startProxy } from "./proxy-stack.mjs";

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
      res.on("end", () => done({ status: res.statusCode, location: res.headers.location }));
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

function assertNoGuestData(log) {
  const leaks = log.split("\n").flatMap((line) => {
    const found = SECRETS.filter((secret) => readable(line).some((text) => text.includes(secret.toLowerCase())));
    return found.length ? [`${found.join(", ")} in: ${line}`] : [];
  });
  assert.equal(leaks.length, 0, `${leaks.length} log lines hold guest data. The first:\n${leaks[0]}`);
}

async function started(port, logs) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await get(port, STAFF, "/robots.txt");
    } catch (err) {
      if (attempt === 50) throw new Error(`Caddy did not start: ${err.message}\n${logs()}`);
      await sleep(200);
    }
  }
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

    await started(port, logs);

    for (const [host, path, query] of CASES) {
      assert.equal((await get(port, host, `${path}?${query}`, HEADERS)).status, 502, `${host}${path}`);
    }

    for (const [host, path] of LONG_CASES) assert.equal((await get(port, host, path)).status, 502, path.slice(0, 20));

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

    assertNoGuestData(logs());
    const longest = Math.max(...logs().split("\n").map((line) => line.length));
    assert.ok(longest <= LONGEST_LINE, `a log line takes ${longest} characters, more than ${LONGEST_LINE}`);
    console.log(`${stack.file}: ${failed().length} logged 502s, ${longest} characters at most, no guest data. One of them:\n${failed()[0]}`);
  });
}

// One case for each field that only `log` or `debug` writes a query in. `from` is what the client gets back, and
// `field` is where the log repeats it.
const VERBOSE_CASES = [
  {
    title: "the debug line of a rewrite",
    requests: [[STAFF, "/guests", `name=${encoded(NAME)}`]],
    status: 200,
    field: (line) => line.msg === "rewrote request" && line.uri,
  },
  {
    title: "the debug line of the API's response headers",
    requests: CASES,
    status: 302,
    field: (line) => line.msg === "upstream roundtrip" && line.headers?.Location?.[0],
  },
  {
    title: "the access line of the redirect from http to https",
    https: true,
    requests: [
      [STAFF, "/guests", `name=${encoded(NAME)}`],
      [WIDGET, "/w/pk_c20", `name=${encoded(NAME)}&phone=${encoded(PHONE)}`],
    ],
    status: 308,
    field: (line) => line.msg === "handled request" && line.resp_headers?.Location?.[0],
  },
];

const ADDRESSES = { SITE_ADDRESS: STAFF, WIDGET_ADDRESS: WIDGET };

/**
 * The shipped Caddyfile with `log` in both sites and `debug`, plus a stand-in API whose Location repeats the query. With
 * `https`, the sites are bare host names, so Caddy redirects http to them; `local_certs` keeps it off the network.
 */
function verbose(https) {
  let sites = 0;
  const text = readFileSync(resolve(root, "apps/web/Caddyfile"), "utf8")
    .replace("{$CADDY_GLOBAL_OPTIONS}", "debug\n\tlocal_certs\n\t$&")
    .replace(/^(\{\$(\w+):[^}]*\}) \{$/gm, (_, address, name) => {
      sites += 1;
      return `${https ? ADDRESSES[name] : address} {\n\tlog`;
    });
  assert.equal(sites, 2, "the staff and widget sites of the Caddyfile");
  return `${text}\nhttp://:3000 {\n\tredir * /elsewhere?{query} 302\n}\n`;
}

for (const stack of STACKS) {
  for (const [index, { title, https, requests, status, field }] of VERBOSE_CASES.entries()) {
    // A stack that fixes its own SITE_ADDRESS serves plain http, so it has no redirect to https.
    if (https && !stack.env.SITE_ADDRESS) continue;
    test(`${stack.file}: with log and debug on, ${title} holds no query`, async (t) => {
      const name = `oc-proxy-logs-${process.pid}-${stack.file.split(".")[1]}-${index}`;
      t.after(() => spawnSync("docker", ["rm", "-f", "-v", name]));
      const { port, logs } = startProxy(used, stack, name, { upstream: "127.0.0.1:3000" });
      await started(port, logs);
      // The image has no staff app, and without an index.html there is nothing to rewrite to.
      execFileSync(
        "docker",
        [
          "exec", "-i", name, "sh", "-c",
          "mkdir -p /srv && echo app > /srv/index.html && cat > /tmp/Caddyfile && caddy reload --config /tmp/Caddyfile --adapter caddyfile",
        ],
        { input: verbose(https), stdio: ["pipe", "ignore", "pipe"] },
      );

      for (const [host, path, query] of requests) {
        const answer = await get(port, host, `${path}?${query}`, HEADERS);
        assert.equal(answer.status, status, `${host}${path}`);
        // The filter changes the log, never what the client gets.
        if (answer.location) assert.ok(answer.location.endsWith(`?${query}`), answer.location);
      }

      const logged = () =>
        logs()
          .split("\n")
          .filter((line) => line.startsWith("{"))
          .map((line) => field(JSON.parse(line)))
          .filter(Boolean);
      for (let attempt = 0; attempt < 50 && logged().length < requests.length; attempt += 1) await sleep(200);
      // Without the field in the log there would be nothing to leak, and the check below would prove nothing.
      assert.equal(logged().length, requests.length, `a line with the field per request\n${logs()}`);
      assertNoGuestData(logs());
      for (const value of logged()) assert.match(value, /\?REDACTED$/);
    });
  }
}
