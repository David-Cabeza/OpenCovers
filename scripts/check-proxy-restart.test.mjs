// What a client of the shipped proxy gets while the API restarts (ADR-0057). Runs the Caddy image with the config of
// each compose stack in front of an API played by this file: away for a moment, or cutting a connection after it has
// read the request. Needs Docker with Compose. Run with `pnpm check:proxy-restart`.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer, request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { STACKS, STAFF, image, startProxy } from "./proxy-stack.mjs";

const PATH = "/v1/venues/VENUE/reservations";
// Larger than one network read, so a body that was not kept cannot arrive whole by chance.
const BODY = JSON.stringify({ note: "x".repeat(200_000) });

/** The API: it records each request whole, and cuts the connection of the first one for a key that starts `cut-`. */
function api() {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const key = req.headers["idempotency-key"] ?? req.headers["x-case"];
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

function post(port, headers) {
  return new Promise((done, fail) => {
    const req = request(
      { host: "127.0.0.1", port, method: "POST", path: PATH, headers: { Host: STAFF, "Content-Length": Buffer.byteLength(BODY), ...headers } },
      (res) => {
        res.resume();
        res.on("end", () => done(res.statusCode));
      },
    );
    req.on("error", fail);
    req.setTimeout(20000, () => req.destroy(new Error("no answer")));
    req.end(BODY);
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

    // Away: the request waits and is answered when the API listens, with its body.
    const held = post(port, { "Idempotency-Key": "away" });
    await sleep(1500);
    await upstream.listen(upstreamPort);
    t.after(() => upstream.close());
    assert.equal(await held, 200, `held while the API was away\n${logs()}`);
    assert.deepEqual(upstream.seen, [{ key: "away", body: BODY }]);

    // Cut after the request arrived: with a key it is sent again, whole.
    upstream.seen.length = 0;
    assert.equal(await post(port, { "Idempotency-Key": "cut-with-key" }), 200, `a keyed write that was cut\n${logs()}`);
    assert.deepEqual(upstream.seen, [
      { key: "cut-with-key", body: BODY },
      { key: "cut-with-key", body: BODY },
    ]);

    // Without a key the API could not tell a repeat from a second write, so it gets the request once.
    upstream.seen.length = 0;
    assert.equal(await post(port, { "X-Case": "cut-without-key" }), 502, "a write without a key that was cut");
    assert.equal(upstream.seen.length, 1);
  });
}
