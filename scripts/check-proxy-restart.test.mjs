// What a client of the shipped proxy gets while the API restarts (ADR-0057). Runs the Caddy image with the config of
// each compose stack in front of an API played by this file: away for a moment, or cutting a connection after it has
// read the request. Needs Docker with Compose. Run with `pnpm check:proxy-restart`.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { STACKS, STAFF, WIDGET, image, startProxy } from "./proxy-stack.mjs";

const PATH = "/v1/venues/VENUE/reservations";
// Every write route of the API, by whether a second send is safe. apps/api/test/write-routes.test.ts keeps it whole.
const ROUTES = JSON.parse(readFileSync(new URL("./write-routes.json", import.meta.url), "utf8"));
// Larger than one network read, so a body that was not kept cannot arrive whole by chance.
const BODY = JSON.stringify({ note: "x".repeat(200_000) });
// The widget host refuses more than 16 KB.
const PUBLIC_BODY = JSON.stringify({ note: "x".repeat(12_000) });

/** The API: it records each request whole, and cuts the connection of the first one for a key that starts `cut-`. */
function api() {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const key = req.headers["idempotency-key"] || req.headers["x-case"];
      const first = !seen.some((r) => r.key === key);
      seen.push({ key, body });
      if (first && key.startsWith("cut-")) return req.socket.resetAndDestroy();
      res.end("answered");
    });
  });
  const listen = (port = 0) => new Promise((done) => server.listen(port, "0.0.0.0", () => done(server.address().port)));
  const close = () =>
    new Promise((done) => {
      server.closeAllConnections();
      server.close(done);
    });
  return { seen, listen, close };
}

function send(port, headers, { method = "POST", path = PATH } = {}) {
  const guest = path.startsWith("/v1/public/");
  const body = guest ? PUBLIC_BODY : BODY;
  return new Promise((done, fail) => {
    const req = request(
      // Each host forwards only its own half of the API.
      { host: "127.0.0.1", port, method, path, headers: { Host: guest ? WIDGET : STAFF, "Content-Length": Buffer.byteLength(body), ...headers } },
      (res) => {
        res.resume();
        res.on("end", () => done(res.statusCode));
      },
    );
    req.on("error", fail);
    req.setTimeout(20000, () => req.destroy(new Error("no answer")));
    req.end(body);
  });
}

let used;
test.before(() => {
  used = image();
});

for (const stack of STACKS) {
  test(`${stack.file}: a restart of the API loses no request and repeats no write`, async (t) => {
    // A port that is free now, for the API to come back on.
    const upstream = api();
    const upstreamPort = await upstream.listen();
    await upstream.close();

    const name = `oc-proxy-restart-${process.pid}-${stack.file.split(".")[1]}`;
    t.after(() => spawnSync("docker", ["rm", "-f", "-v", name]));
    const { port, logs } = startProxy(used, stack, name, {
      upstream: `host.docker.internal:${upstreamPort}`,
      dockerArgs: ["--add-host", "host.docker.internal:host-gateway"],
    });
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fetch(`http://127.0.0.1:${port}/robots.txt`);
        break;
      } catch (err) {
        if (attempt === 50) throw new Error(`Caddy did not start: ${err.message}\n${logs()}`);
        await sleep(200);
      }
    }

    // Away: the request waits and is answered when the API listens, with its body. On every route, resent or not.
    const held = send(port, { "Idempotency-Key": "away" }, { path: "/v1/venues/VENUE/webhooks" });
    await sleep(1500);
    await upstream.listen(upstreamPort);
    t.after(() => upstream.close());
    assert.equal(await held, 200, `held while the API was away\n${logs()}`);
    assert.deepEqual(upstream.seen, [{ key: "away", body: BODY }]);

    // Cut after the request arrived. A GET, and a keyed write on a route that can take it again, is sent again whole.
    upstream.seen.length = 0;
    assert.equal(await send(port, { "Idempotency-Key": "cut-read" }, { method: "GET" }), 200, `a GET that was cut\n${logs()}`);
    assert.equal(upstream.seen.length, 2);

    const wrong = [];
    // `ALL /*` is middleware of the API, not a path of its own for the proxy to forward.
    const routes = [...ROUTES.resent.map((route) => [route, 2]), ...ROUTES.sentOnce.map((route) => [route, 1])].filter(
      ([route]) => route !== "ALL /*",
    );
    for (const [index, [route, expected]] of routes.entries()) {
      const [method, pattern] = route.split(" ");
      upstream.seen.length = 0;
      const status = await send(
        port,
        { "Idempotency-Key": `cut-${index}` },
        { method: method === "ALL" ? "POST" : method, path: pattern.replace(/:\w+|\*/g, "x1") },
      );
      const whole = upstream.seen.every((request) => request.body === (pattern.startsWith("/v1/public/") ? PUBLIC_BODY : BODY));
      if (upstream.seen.length !== expected || status !== (expected === 2 ? 200 : 502) || !whole) {
        wrong.push(`${route}: sent ${upstream.seen.length} times, expected ${expected}; answered ${status}`);
      }
    }
    assert.deepEqual(wrong, [], wrong.join("\n"));

    // Without a key the API could not tell a repeat from a second write, so it gets the request once.
    upstream.seen.length = 0;
    assert.equal(await send(port, { "X-Case": "cut-without-key" }), 502, "a write without a key that was cut");
    assert.equal(upstream.seen.length, 1);

    // Nor with an empty one, which the API reads as no key: the waitlist would add the party twice.
    upstream.seen.length = 0;
    const empty = { "Idempotency-Key": "", "X-Case": "cut-empty-key" };
    assert.equal(await send(port, empty, { path: "/v1/venues/VENUE/waitlist" }), 502, "a write with an empty key that was cut");
    assert.equal(upstream.seen.length, 1);
  });
}
