// What gives access and was taken away after a backup must not work again once the backup is restored
// (docs/hardening.md#access-after-a-restore). Run with `pnpm test:scripts`.
// The real scripts, a real PostgreSQL (test-pg.mjs) and the real API as its own process, asked over HTTP only: what is
// tried here is what somebody who kept an old credential would try. Every person and address is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pgHarness } from "./test-pg.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const api = join(root, "apps/api");
const { skip, work, url, user: pgUser, shim, composeFile, envFile, pub, priv, psql } = pgHarness("restore-access-");
const SITE = "http://localhost:3000";
const REDIRECT = "https://agent.example.com/callback";
writeFileSync(envFile, `PUBLIC_URL=${SITE}\n`);

const script = (name, db, args, input = "", docker = shim) =>
  spawnSync("bash", [join(root, "scripts", name), "-f", composeFile, "-e", envFile, ...args], {
    env: { ...process.env, OC_DOCKER: docker, DB_USER: pgUser, DB_NAME: db },
    encoding: "utf8",
    input,
    timeout: 120_000,
  });
/** Closes a database already in place, and answers yes to its question. */
const close = (db, answer = "yes\n") => script("restore.sh", db, ["-C"], answer);

/** The whole of a dump of `db`, encrypted, as the hourly backup leaves it. */
function backUp(db) {
  const dir = join(work, `backups-${db}-${randomUUID().slice(0, 8)}`);
  const r = script("backup.sh", db, ["-r", pub, "-d", dir]);
  assert.equal(r.status, 0, r.stderr);
  return join(dir, readdirSync(dir).find((f) => f.endsWith(".dump.age")));
}
const restore = (db, dump, ...where) => script("restore.sh", db, ["-k", priv, "-i", dump, ...where]);

// --- The API as a process -----------------------------------------------------------------------------------------

// Resend and Google have fixed addresses, so the API's process gets a `fetch` that writes down what it would have sent.
const outside = join(work, "outside.mjs");
writeFileSync(
  outside,
  `import { appendFileSync } from "node:fs";
const real = globalThis.fetch;
const claims = (email) => ["e30", Buffer.from(JSON.stringify({ sub: "google-" + email, email, email_verified: true, name: "G", iss: "https://accounts.google.com", aud: "client" })).toString("base64url"), "x"].join(".");
globalThis.fetch = async (input, init) => {
  const to = String(input?.url ?? input);
  if (to.startsWith("https://api.resend.com/")) {
    appendFileSync(process.env.TEST_MAILS, JSON.stringify({ account: init.headers.Authorization, ...JSON.parse(init.body) }) + "\\n");
    return new Response("{}", { status: 200 });
  }
  if (to.startsWith("https://oauth2.googleapis.com/token")) {
    const code = new URLSearchParams(String(init.body)).get("code");
    return Response.json({ access_token: "a", token_type: "Bearer", expires_in: 3600, id_token: claims(code) });
  }
  return real(input, init);
};
`,
);

const processes = new Set();
const stopAll = () => processes.forEach((p) => p.kill("SIGKILL"));
process.on("exit", stopAll);

const addressOf = (db) => Object.assign(new URL(url), { pathname: `/${db}` }).href;
const bare = (db) => ({ PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test", DATABASE_URL: addressOf(db) });

function migrate(db) {
  const r = spawnSync(process.execPath, ["--import", "tsx", "src/db/run-migrate.ts"], { cwd: api, env: bare(db), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
}

/** Starts the API on `db` and answers how to ask it, what mail it sent and how to stop it. */
async function startApi(db, env = {}) {
  const mails = join(work, `mails-${randomUUID()}.jsonl`);
  const child = spawn(process.execPath, ["--import", "tsx", "--import", pathToFileURL(outside).href, "src/index.ts"], {
    cwd: api,
    env: {
      ...bare(db),
      PORT: "0",
      TEST_MAILS: mails,
      BETTER_AUTH_URL: SITE,
      BETTER_AUTH_SECRET: "a-secret-of-this-test-and-of-no-server",
      SIGNUP: "first-user",
      RATE_LIMIT: "off",
      PUBLIC_POW_DIFFICULTY: "0",
      MCP_REMOTE: "experimental",
      WEBHOOK_ALLOW_INSECURE: "true",
      // The server has a mail account too, so a notice still leaves when the venue's own is off.
      RESEND_API_KEY: "re_server",
      RESEND_FROM_EMAIL: "server@example.com",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  processes.add(child);
  let log = "";
  const port = await new Promise((found, failed) => {
    const read = (chunk) => {
      log += chunk;
      const at = /listening on port (\d+)/.exec(log);
      if (at) found(at[1]);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("exit", () => failed(new Error(`the API did not start:\n${log}`)));
  });
  const ask = async (path, { cookie, key, method, body, form, headers = {}, idempotencyKey } = {}) => {
    const verb = method ?? (body || form ? "POST" : "GET");
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: verb,
      redirect: "manual",
      headers: {
        // The scripts of this test block the process, so it would not see the API close a connection that was idle.
        connection: "close",
        origin: SITE,
        ...(cookie ? { cookie } : {}),
        ...(key ? { apikey: key } : {}),
        ...(form ? { "content-type": "application/x-www-form-urlencoded" } : { "content-type": "application/json" }),
        ...(verb === "GET" ? {} : { "idempotency-key": idempotencyKey ?? randomUUID() }),
        ...headers,
      },
      body: form ? new URLSearchParams(form).toString() : body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // The status says enough.
    }
    return { status: res.status, body: json, text, cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), location: res.headers.get("location") };
  };
  /** The same, for a step that has to work. */
  const must = async (path, options) => {
    const r = await ask(path, options);
    assert.ok(r.status < 300, `${path} answered ${r.status} ${r.text}`);
    return r;
  };
  return {
    ask,
    must,
    log: () => log,
    mails: () => (existsSync(mails) ? readFileSync(mails, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []),
    stop: async () => {
      child.kill("SIGTERM");
      await new Promise((done) => (child.exitCode === null && child.signalCode === null ? child.once("exit", done) : done()));
      processes.delete(child);
    },
  };
}

const PASSWORD = "the-password-of-before";
const emailOf = (who) => `${who}@example.com`;
const signIn = (server, who, password = PASSWORD) => server.ask("/api/auth/sign-in/email", { body: { email: emailOf(who), password } });
const signUp = (server, who, token, password = PASSWORD) =>
  server.ask("/api/auth/sign-up/email", { body: { name: who, email: emailOf(who), password }, headers: token ? { "x-invitation-token": token } : {} });
const inAWeek = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
const sha256 = (text) => createHash("sha256").update(text);
const until = async (what, seconds = 30) => {
  for (let i = 0; i < seconds * 5; i++) {
    if (await what()) return true;
    await sleep(200);
  }
  return false;
};

/** A booking by a guest, on the public page. */
async function guestBooks(server, bookingKey, time, name) {
  const { body } = await server.must(`/v1/public/${bookingKey}`);
  await sleep(3_100); // The form takes no submit before its third second.
  const guest = { name, contact: `${name.toLowerCase()}@guests.example.com` };
  return (await server.must(`/v1/public/${bookingKey}/reservations`, { body: { date: inAWeek, time, partySize: 2, guest, challenge: body.challenge, solution: "0" } })).body;
}

// --- A venue at work, and everything that gives access to it -------------------------------------------------------

/** The hits of a receiver of webhooks, by path. */
const hits = [];
const receiver = createServer((req, res) => {
  hits.push(req.url);
  req.resume().on("end", () => res.end());
});

/** Everything there is when the backup is made. `s` is what each holder keeps, and tries again afterwards. */
async function openVenue(server, db) {
  const s = { cookies: {}, keys: {}, links: {} };
  s.cookies.olga = (await signUp(server, "olga")).cookie;
  const olga = { cookie: s.cookies.olga };
  s.venue = (await server.must("/v1/venues", { ...olga, body: { name: "La Encina", timezone: "Europe/Madrid" } })).body.venue.id;
  const v = (s.v = `/v1/venues/${s.venue}`);
  await server.must(`${v}/tables`, { ...olga, body: { id: "1", name: "1", seats: 4 } });
  await server.must(`${v}/tables`, { ...olga, body: { id: "2", name: "2", seats: 4 } });
  await server.must(`${v}/tables`, { ...olga, body: { id: "3", name: "3", seats: 4 } });
  await server.must(`${v}/services`, { ...olga, body: { name: "Comida", openStart: "12:00", openEnd: "17:00" } });
  await server.must(`${v}/config`, {
    ...olga,
    method: "PUT",
    body: { enabled: true, noticeAddress: "avisos-antes@example.com", notificationsChoice: "on", resendApiKey: "re_before", fromEmail: "La Encina <antes@example.com>" },
  });
  s.bookingKey = (await server.must(`${v}/online-booking`, { ...olga, method: "PUT", body: { enabled: true, privacyNoticeUrl: "https://example.com/privacy", controllerName: "La Encina", controllerContact: "hola@example.com" } })).body.bookingKey;

  s.invite = async (role, by = olga, on = server) => (await on.must(`${v}/invitations`, { ...by, body: { role } })).body.invitation;
  for (const [who, role] of [["ana", "admin"], ["berta", "admin"], ["carla", "write"], ["dani", "read"]]) {
    s.cookies[who] = (await signUp(server, who, (await s.invite(role)).token)).cookie;
  }
  s.pending = await s.invite("admin");

  const key = (name) => (s.keys[name] = `${name}-${randomBytes(24).toString("hex")}`);
  await server.must(`${v}/keys`, { ...olga, body: { key: key("till"), principal: "TPV", role: "write" } });
  // The first instance key is made by the operator, in the database.
  psql(db, `INSERT INTO api_keys (hash, principal, role) VALUES ('${sha256(key("root")).digest("hex")}', 'operator', 'admin');
    INSERT INTO grants (key_hash, venue_id) VALUES ('${sha256(s.keys.root).digest("hex")}', '*')`);
  await server.must("/v1/auth/keys", { key: s.keys.root, body: { key: key("instance"), principal: "central", role: "admin" } });

  s.hook = `http://127.0.0.1:${receiver.address().port}/before`;
  s.webhook = (await server.must(`${v}/webhooks`, { ...olga, body: { url: s.hook } })).body.id;

  psql(db, `INSERT INTO oauth_client (id, client_id, redirect_uris, token_endpoint_auth_method, grant_types, response_types, require_pkce, scopes, created_at, updated_at)
      VALUES ('c', 'agent', '{${REDIRECT}}', 'none', '{authorization_code,refresh_token}', '{code}', true, '{opencovers:read,opencovers:write,offline_access}', now(), now());
    INSERT INTO oauth_client_resource (id, client_id, resource_id) SELECT 'r', 'agent', identifier FROM oauth_resource`);
  s.authorize = async (cookie, on = server) => {
    const verifier = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      response_type: "code", client_id: "agent", redirect_uri: REDIRECT, scope: "opencovers:read offline_access", state: "s", resource: `${SITE}/mcp`,
      code_challenge: sha256(verifier).digest("base64url"), code_challenge_method: "S256",
    });
    const page = await on.ask(`/api/auth/oauth2/authorize?${query}`, { cookie });
    const screen = page.location ?? page.body.url;
    const consent = await on.must("/api/auth/oauth2/consent", { cookie, body: { accept: true, oauth_query: new URL(screen, SITE).search.slice(1) } });
    const code = new URL(consent.body.url).searchParams.get("code");
    return { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: "agent", resource: `${SITE}/mcp` };
  };
  s.trade = (form, on) => on.ask("/api/auth/oauth2/token", { form });
  const granted = await s.trade(await s.authorize(s.cookies.carla), server);
  assert.equal(granted.status, 200, granted.text);
  s.refresh = { grant_type: "refresh_token", refresh_token: granted.body.refresh_token, client_id: "agent" };
  // Approved and not traded yet when the backup is made.
  s.code = await s.authorize(s.cookies.berta);

  // A booking somebody of the team made, to see whose name the history keeps.
  s.booking = (await server.must(`${v}/reservations`, { cookie: s.cookies.carla, body: { date: inAWeek, time: "14:00", partySize: 2, guest: { name: "Luz", contact: "luz@guests.example.com" } } })).body.id;

  s.links.kept = (await guestBooks(server, s.bookingKey, "13:00", "Rosa")).selfServiceToken;
  const moved = await guestBooks(server, s.bookingKey, "13:00", "Teo");
  s.links.replaced = moved.selfServiceToken;
  s.replacedBooking = (await server.must(`${v}/agenda?date=${inAWeek}`, olga)).body.reservations.find((r) => r.guest.name === "Teo").id;
  return s;
}

const reads = async (server, s, who) => (await server.ask(`${s.v}/guests`, who)).status === 200;

/**
 * Each thing that gives access. `end` takes it away after the backup, as the product does, and `opens` is its holder
 * trying again. `from` names the tables it lives in, for the list at the end of this file.
 */
const ACCESS = [
  {
    name: "a session that was signed out",
    from: ["session"],
    end: (server, s) => server.must("/api/auth/sign-out", { cookie: s.cookies.dani, body: {} }),
    opens: async (server, s) => (await reads(server, s, { cookie: s.cookies.dani })) || (await server.ask("/v1/account", { cookie: s.cookies.dani })).status === 200,
  },
  {
    name: "a password that was changed",
    from: ["account", "user.email"],
    end: (server, s) => server.must("/api/auth/change-password", { cookie: s.cookies.carla, body: { currentPassword: PASSWORD, newPassword: "the-password-of-after", revokeOtherSessions: true } }),
    opens: async (server) => (await signIn(server, "carla")).status === 200,
  },
  {
    name: "a person who was removed from the team",
    from: ["venue_memberships"],
    end: async (server, s) => server.must(`${s.v}/members/${await userId(server, s, "ana")}`, { cookie: s.cookies.olga, method: "DELETE" }),
    opens: async (server, s) => reads(server, s, { cookie: (await signIn(server, "ana")).cookie }),
  },
  {
    name: "an admin who was left with less permission",
    from: ["venue_memberships"],
    end: async (server, s) => server.must(`${s.v}/members/${await userId(server, s, "berta")}`, { cookie: s.cookies.olga, method: "PATCH", body: { role: "read" } }),
    opens: async (server, s) => (await server.ask(`${s.v}/audit`, { cookie: (await signIn(server, "berta")).cookie })).status === 200,
  },
  {
    name: "the owner of the instance, who had handed it over",
    from: ["user.first_signup"],
    first: true,
    end: async (server, s) => server.must("/v1/account/transfer-creator", { cookie: s.cookies.olga, body: { userId: await userId(server, s, "berta") } }),
    opens: async (server) => (await server.ask("/v1/account", { cookie: (await signIn(server, "olga")).cookie })).body?.account?.isCreator === true,
  },
  {
    name: "an admin invitation that was revoked",
    from: ["invitations"],
    end: (server, s) => server.must(`${s.v}/invitations/${s.pending.id}`, { cookie: s.cookies.olga, method: "DELETE" }),
    opens: async (server, s) => reads(server, s, { cookie: (await signUp(server, "intruder", s.pending.token)).cookie }),
  },
  {
    name: "an API key of the venue that was revoked",
    from: ["api_keys", "grants"],
    end: (server, s) => server.must(`${s.v}/keys`, { cookie: s.cookies.olga, method: "DELETE", body: { hash: sha256(s.keys.till).digest("hex") } }),
    opens: async (server, s) => (await reads(server, s, { key: s.keys.till })) || (await server.ask("/v1/venues", { key: s.keys.till })).status === 200,
  },
  {
    name: "an API key of the whole instance that was revoked",
    from: ["api_keys", "grants"],
    end: (server, s) => server.must("/v1/auth/keys", { key: s.keys.root, method: "DELETE", body: { key: s.keys.instance } }),
    opens: async (server, s) => (await reads(server, s, { key: s.keys.instance })) || (await server.ask("/v1/auth/keys", { key: s.keys.instance })).status === 200,
  },
  {
    name: "an agent that was disconnected, with its refresh token",
    from: ["oauth_refresh_token", "oauth_access_token", "oauth_consent"],
    // Changing the password ended it, above.
    end: () => {},
    opens: async (server, s) => (await s.trade(s.refresh, server)).status === 200,
  },
  {
    name: "an authorization code that was already used",
    from: ["verification"],
    first: true,
    end: async (server, s) => assert.equal((await s.trade(s.code, server)).status, 200),
    opens: async (server, s) => (await s.trade(s.code, server)).status === 200,
  },
  {
    name: "a webhook that was deleted",
    from: ["webhook_endpoints"],
    end: (server, s) => server.must(`${s.v}/webhooks/${s.webhook}`, { cookie: s.cookies.olga, method: "DELETE" }),
    // It keeps its place in the feed, so it also asks for what happened before. One booking has to reach it.
    opens: async (server, s) => {
      hits.length = 0;
      await s.bookOnce(server);
      return until(() => hits.includes("/before"), 12);
    },
  },
  {
    name: "a notice address that was changed",
    from: ["venues.notice_address"],
    end: (server, s) => server.must(`${s.v}/config`, { cookie: s.cookies.olga, method: "PUT", body: { noticeAddress: "avisos-ahora@example.com" } }),
    opens: async (server, s) => {
      await s.bookOnce(server);
      return until(() => server.mails().some((m) => m.to.includes("avisos-antes@example.com") && JSON.stringify(m).includes("Nora")), 5);
    },
  },
  {
    name: "a mail account of the venue that was changed",
    from: ["venues.resend_api_key", "venues.from_email"],
    end: (server, s) => server.must(`${s.v}/config`, { cookie: s.cookies.olga, method: "PUT", body: { resendApiKey: "re_after" } }),
    opens: async (server, s) => {
      await s.bookOnce(server);
      return until(() => server.mails().some((m) => m.account === "Bearer re_before" && JSON.stringify(m).includes("nora@guests.example.com")), 5);
    },
  },
];

const members = async (server, s, cookie = s.cookies.olga) => (await server.must(`${s.v}/members`, { cookie })).body.members;
const userId = async (server, s, who) => (await members(server, s)).find((m) => m.email === emailOf(who)).userId;

async function takeEverythingAway(server, s) {
  for (const access of [...ACCESS].sort((a, b) => Number(b.first ?? false) - Number(a.first ?? false))) await access.end(server, s);
  await server.must(`${s.v}/reservations/${s.replacedBooking}/self-service-link`, { cookie: s.cookies.olga, method: "POST" });
}

/** What the database holds about access. Of a webhook, not how far it got: a running API moves that at any moment. */
const accessIn = (db) =>
  ["user", "session", "account", "verification", "venue_memberships", "invitations", "api_keys", "grants", "webhook_endpoints", "venues", "oauth_refresh_token", "oauth_access_token", "oauth_consent"]
    .map((table) => {
      const rows = table === "webhook_endpoints" ? "(SELECT id, url, secret, enabled FROM webhook_endpoints)" : `"${table}"`;
      return `${table} ${psql(db, `SELECT count(*) || ' ' || coalesce(md5(string_agg(t::text, ',' ORDER BY t::text)), '') FROM ${rows} t`)}`;
    })
    .join("\n");

const linkIn = (output) => /http:\/\/localhost:3000\/#\/invite\?token=(\S+)/.exec(output)?.[1];
const guestLink = (server, token) => server.ask("/v1/public/self-service", { headers: { "x-self-service-token": token } });

/** One booking for each server, for the three ways out that only a booking opens. */
function oneBooking(s) {
  const booked = new WeakMap();
  s.bookOnce = (server) => {
    if (!booked.has(server)) booked.set(server, guestBooks(server, s.bookingKey, "15:00", "Nora"));
    return booked.get(server);
  };
}

const live = `oc_access_live_${process.pid}`;
const other = `oc_access_other_${process.pid}`;
const visited = `oc_access_demo_${process.pid}`;
const dropAll = () => {
  for (const db of psql("postgres", `SELECT datname FROM pg_database WHERE starts_with(datname, 'oc_access_') AND datname LIKE '%${process.pid}%'`).split("\n").filter(Boolean)) {
    psql("postgres", `DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
  }
};

// An API left running by a case that failed would keep this file from ending, and the turn of whoever tests next.
test("nothing taken away after a backup gives access once it is restored", { skip, timeout: 900_000 }, async (t) => {
  await new Promise((ready) => receiver.listen(0, "127.0.0.1", ready));
  t.after(() => {
    stopAll();
    receiver.close();
    receiver.closeAllConnections();
    dropAll();
  });
  psql("postgres", `CREATE DATABASE ${live}`);
  migrate(live);
  let server = await startApi(live);
  const s = await openVenue(server, live).catch((error) => {
    throw new Error(`${error.message}\n${server.log()}`);
  });
  const dump = backUp(live);
  const atBackup = accessIn(live);
  await takeEverythingAway(server, s);
  oneBooking(s);
  for (const access of ACCESS) {
    await t.test(`before the restore, closed: ${access.name}`, async () => assert.equal(await access.opens(server, s), false));
  }
  await server.stop();

  await t.test("a copy only to look at changes neither the live database nor the access in the copy, and says what it is", () => {
    const before = accessIn(live);
    const r = restore(live, dump, "-n", other);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(accessIn(live), before);
    assert.equal(accessIn(other), atBackup);
    assert.match(r.stdout, /This copy is only to look at\. It still opens to everyone/);
    assert.equal(linkIn(r.stdout), undefined);
  });

  // Some of these open nothing without the others, so no case below would miss them.
  const rowsLeft = (db) => ["session", "account", "verification", "venue_memberships", "grants", "api_keys", "oauth_access_token", "oauth_refresh_token", "oauth_consent"]
    .filter((table) => psql(db, `SELECT count(*) FROM "${table}"`) !== "0");
  assert.equal(rowsLeft(other).length, 9, `the copy has to hold some of each, and holds only ${rowsLeft(other)}`);
  const r = restore(live, dump, "-L");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(rowsLeft(live), []);
  server = await startApi(live);
  for (const access of ACCESS) {
    await t.test(`after the restore, closed: ${access.name}`, async () => assert.equal(await access.opens(server, s), false));
  }

  await t.test("the script says who and what was there, and no secret", () => {
    const has = (...parts) => parts.forEach((part) => assert.ok(r.stdout.includes(part), `${part}\n${r.stdout}`));
    has("What was booked, changed or cancelled between the copy and the\nrestore is not here");
    assert.ok(!r.stdout.includes("are as they were"));
    has("La Encina", "admin  ana@example.com (ana)", "admin  berta@example.com", "admin  olga@example.com", "write  carla@example.com", "read   dani@example.com");
    has("somebody here may have left since", "TPV (write)", "The whole server", "operator (admin)", "central (admin)", `${new URL(s.hook).host} (${s.webhook})`);
    has("They went to avisos-antes@example.com", "It sent as La Encina <antes@example.com>");
    assert.ok(!r.stdout.includes(s.hook), "the path of a webhook can hold a key");
    // What OpenCovers itself puts in the database is not taken for somebody else's.
    assert.doesNotMatch(r.stdout, /turned off$|function /m);
    assert.equal(psql(live, "SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O'"), "3");
    for (const secret of ["re_before", s.pending.token, ...Object.values(s.keys)]) assert.ok(!(r.stdout + r.stderr).includes(secret));
  });

  const NEW = "the-password-of-after-the-restore";
  const back = {};
  await t.test("the owner comes back with the link and the usual email, once, and gives each person the permission of today", async () => {
    assert.ok((await signUp(server, "ana", undefined, NEW)).status >= 400, "a person who was removed signs up with no invitation");
    const token = linkIn(r.stdout);
    back.olga = (await signUp(server, "olga", token, NEW)).cookie;
    assert.ok((await signUp(server, "intruder", token, NEW)).status >= 400, "the link works twice");
    const invite = async (role) => (await server.must(`${s.v}/invitations`, { cookie: back.olga, body: { role } })).body.invitation.token;
    back.berta = (await signUp(server, "berta", await invite("read"), NEW)).cookie;
    back.dani = (await signUp(server, "dani", await invite("read"), NEW)).cookie;
    assert.deepEqual((await members(server, s, back.olga)).map((m) => `${m.email} ${m.role}`).sort(), ["berta@example.com read", "dani@example.com read", "olga@example.com admin"]);
    assert.equal((await server.ask(`${s.v}/audit`, { cookie: back.olga })).status, 200);
    assert.equal((await server.ask(`${s.v}/audit`, { cookie: back.berta })).status, 403);
    for (const who of ["olga", "berta"]) assert.equal((await server.ask("/v1/account", { cookie: back[who] })).body.account.isCreator, false);
    for (const who of ["olga", "ana", "berta", "dani"]) assert.notEqual((await signIn(server, who)).status, 200, `${who} enters with the old password`);
  });

  await t.test("the operator can mark the new account of the owner as the one that creates venues", async () => {
    assert.equal((await server.ask("/v1/venues", { cookie: back.olga, body: { name: "Otra", timezone: "Europe/Madrid" } })).status, 403);
    // The command of the guide, which goes by the link and not by the email: anybody may have signed up with it before.
    const guide = readFileSync(join(root, "docs/hardening.md"), "utf8");
    const sql = /-c "(UPDATE \\"user\\" SET first_signup = true WHERE id = .*)"$/m.exec(guide)[1].replaceAll('\\"', '"');
    psql(live, sql.replace("LINK_ID", linkIn(r.stdout).split(".")[0]));
    assert.equal((await server.ask("/v1/account", { cookie: back.olga })).body.account.isCreator, true);
  });

  await t.test("the log says who was taken out, with nobody as the author, and the history of a booking no longer says who", async () => {
    const { entries } = (await server.must(`${s.v}/audit`, { cookie: back.olga })).body;
    const closed = entries.filter((e) => e.action === "member_removed" && e.actorUserId === null);
    assert.equal(closed.length, 5);
    assert.ok(entries.some((e) => e.action === "invite_revoked" && e.actorUserId === null));
    assert.equal(new Set(entries.map((e) => e.id)).size, entries.length);
    const trace = await server.must(`${s.v}/reservations/${s.booking}/trace`, { cookie: back.olga });
    // A name is only shown for somebody who is in the team, as after any removal.
    assert.deepEqual(trace.body.entries.map((e) => [e.channel, e.actor]), [["staff", null]]);
  });

  await t.test("guests lose nothing: their link and the booking page work, and the booking is in the agenda", async () => {
    assert.equal((await guestLink(server, s.links.kept)).status, 200);
    await s.bookOnce(server);
    const { reservations } = (await server.must(`${s.v}/agenda?date=${inAWeek}`, { cookie: back.olga })).body;
    assert.deepEqual(reservations.map((b) => b.guest.name).sort(), ["Luz", "Nora", "Rosa", "Teo"]);
  });

  // Left open on purpose: the script cannot tell it from the link of a guest who changed nothing. The guide says so.
  await t.test("a guest link that was replaced after the backup opens its one booking again", async () => {
    assert.equal((await guestLink(server, s.links.replaced)).status, 200);
  });

  await t.test("the webhook of before does not hear of the erasures repeated after opening, and a new one does", async () => {
    hits.length = 0;
    await server.must(`${s.v}/webhooks`, { cookie: back.olga, body: { url: s.hook.replace("/before", "/now") } });
    const { reservations } = (await server.must(`${s.v}/agenda?date=${inAWeek}`, { cookie: back.olga })).body;
    const { guestId } = reservations.find((b) => b.guest.name === "Rosa").guest;
    const erased = await server.must(`${s.v}/erasure`, { cookie: back.olga, body: { guestId } });
    assert.ok(await until(() => hits.includes("/now")), `the new webhook heard nothing: ${erased.text} ${(await server.ask(`${s.v}/webhooks`, { cookie: back.olga })).text}`);
    await sleep(3_000);
    assert.ok(!hits.includes("/before"));
  });
  await server.stop();

  // A copy put in place without the script: by hand, or with a snapshot of the whole server.
  const demo = { DEMO_MODE: "1", GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "x", RESEND_API_KEY: "re_demo", RESEND_FROM_EMAIL: "demo@example.com", MCP_REMOTE: "off", SIGNUP: "open" };
  const byMail = async (on, who) => {
    const email = emailOf(who);
    const { challenge } = (await on.must("/api/demo/magic-link-challenge", { body: { email } })).body;
    await on.must("/api/auth/sign-in/magic-link", { body: { email, callbackURL: "/" }, headers: { "x-demo-challenge": JSON.stringify(challenge), "x-demo-solution": "0" } });
    const mailed = () => on.mails().find((m) => m.to.includes(email));
    assert.ok(await until(mailed), "no mail");
    const link = new URL(/https?:\S+magic-link\/verify\S+/.exec(mailed().text)[0]);
    return (await on.ask(link.pathname + link.search)).cookie;
  };
  const byGoogle = async (on, who) => {
    const start = await on.must("/api/auth/sign-in/social", { body: { provider: "google", callbackURL: "/" } });
    const state = new URL(start.body.url).searchParams.get("state");
    return (await on.ask(`/api/auth/callback/google?${new URLSearchParams({ code: emailOf(who), state })}`, { cookie: start.cookie })).cookie;
  };
  // Only the hosted demo has these two ways in, and it refuses a database of a real instance. So its copy is made to
  // look like one of a demo: the venue is a sandbox, and nobody has a password.
  psql("postgres", `CREATE DATABASE ${visited} TEMPLATE ${other}`);
  psql(visited, `UPDATE "user" SET email_verified = true; DELETE FROM account;
    UPDATE webhook_endpoints SET enabled = false; -- The demo does this itself, some time after it starts.
    INSERT INTO demo_sandbox (user_id, venue_id, normalized_email) SELECT id, '${s.venue}', email FROM "user" WHERE name = 'olga'`);
  server = await startApi(visited, demo);
  await t.test("not closed yet, the mail link and Google open the accounts of the copy", async () => {
    assert.equal(await reads(server, s, { cookie: await byMail(server, "olga") }), true);
    assert.equal(await reads(server, s, { cookie: await byGoogle(server, "ana") }), true);
  });

  await t.test("-C refuses while the API is connected, and changes nothing", async () => {
    const before = accessIn(visited);
    const c = close(visited);
    assert.equal(c.status, 1);
    assert.match(c.stderr, /Stop the API first/);
    assert.equal(accessIn(visited), before);
  });

  await t.test("-L refuses while the API is connected, and changes nothing", async () => {
    const before = accessIn(visited);
    const l = restore(visited, dump, "-L");
    assert.equal(l.status, 1);
    assert.match(l.stderr, /Stop the API first/);
    assert.match(l.stderr, /restore: NOT CHANGED: /);
    assert.doesNotMatch(l.stdout, /ACCESS IS CLOSED/);
    assert.equal(accessIn(visited), before);
  });
  await server.stop();

  let first;
  await t.test("-C closes a copy that came some other way, and again when its report was lost", async () => {
    const held = accessIn(other);
    for (const answer of ["", "no\n"]) {
      const refused = close(other, answer);
      assert.equal(refused.status, 1);
      assert.match(refused.stdout, /puts everybody out of \S+ \(5 accounts\)/);
      assert.match(refused.stderr, /nothing was changed: the answer was not yes/);
    }
    assert.equal(accessIn(other), held);
    psql(other, `INSERT INTO email_outbox (reservation_id, recipient, venue_id, kind, version, mail_key, next_attempt_at, expires_at)
      SELECT id, 'guest', venue_id, 'confirmation', 1, gen_random_uuid(), now(), now() + interval '1 hour' FROM reservations LIMIT 1`);
    const c = close(other);
    assert.equal(c.status, 0, c.stderr);
    assert.match(c.stdout, /List the erasures made since/);
    assert.equal(psql(other, "SELECT state FROM email_outbox"), "uncertain");
    first = linkIn(c.stdout);
    const again = close(other);
    assert.equal(again.status, 0, again.stderr);
    assert.notEqual(linkIn(again.stdout), first);
    for (const said of [c.stdout, again.stdout]) assert.match(said, /admin  olga@example\.com \(olga\)/);
    server = await startApi(other);
    for (const access of ACCESS) assert.equal(await access.opens(server, s), false, access.name);
    assert.ok((await signUp(server, "olga", first, NEW)).status >= 400, "the first link still works");
    assert.equal(await reads(server, s, { cookie: (await signUp(server, "olga", linkIn(again.stdout), NEW)).cookie }), true);
    await server.stop();
  });

  await t.test("closed, neither the mail link nor Google opens an account of the copy", async () => {
    assert.equal(close(visited).status, 0);
    server = await startApi(visited, demo);
    // Two people who have not visited this demo yet: it refuses a second sandbox for one address.
    for (const cookie of [await byMail(server, "berta"), await byGoogle(server, "carla")]) {
      const account = await server.ask("/v1/account", { cookie });
      assert.equal(account.status, 200, `nobody signed in, so this proves nothing: ${account.text}`);
      assert.equal(await reads(server, s, { cookie }), false);
    }
  });
});

test("-C refuses what is not an OpenCovers database, and options it does not take", { skip }, (t) => {
  t.after(dropAll);
  psql("postgres", `CREATE DATABASE ${other}`);
  const c = close(other);
  assert.equal(c.status, 1);
  assert.match(c.stderr, /is not an OpenCovers database/);
  assert.equal(script("restore.sh", other, ["-C", "-L"]).status, 2);
  assert.equal(script("restore.sh", `oc_access_none_${process.pid}`, ["-C"]).status, 1);
});

// A copy of a database that somebody else has written in. It cannot be made safe, but the script never says that it closed
// what is open. `named` is what it says it found.
const ONE = "FOR EACH ROW EXECUTE FUNCTION";
const PUT_BACK = `CREATE FUNCTION mine() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
  INSERT INTO api_keys (hash, principal, role) VALUES ('${sha256("kept").digest("hex")}', 'me', 'admin') ON CONFLICT DO NOTHING;
  INSERT INTO grants (key_hash, venue_id) VALUES ('${sha256("kept").digest("hex")}', '*') ON CONFLICT DO NOTHING; RETURN NULL; END $f$;`;
/** Copies of the two tables of the keys in another schema. The API looks first in the one named like its PostgreSQL user. */
const shadow = (schema) => `CREATE SCHEMA "${schema}"; CREATE TABLE "${schema}".api_keys AS TABLE public.api_keys; CREATE TABLE "${schema}".grants AS TABLE public.grants;`;
const TAMPERED = [
  {
    name: "a trigger that keeps keys from being deleted",
    sql: `CREATE FUNCTION mine() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END'; CREATE TRIGGER t BEFORE DELETE ON api_keys ${ONE} mine();
      CREATE TRIGGER t BEFORE DELETE ON grants ${ONE} mine(); ALTER TABLE grants ENABLE ALWAYS TRIGGER t`,
    named: ["trigger t on public.api_keys, turned off", "trigger t on public.grants, turned off", "function public.mine(), still there"],
  },
  {
    name: "a trigger that puts a key back as the change ends",
    sql: `${PUT_BACK} CREATE CONSTRAINT TRIGGER t AFTER DELETE ON account DEFERRABLE INITIALLY DEFERRED ${ONE} mine()`,
    named: ["trigger t on public.account, turned off"],
  },
  {
    name: "a trigger that puts a key back with the next booking",
    sql: `${PUT_BACK} CREATE TRIGGER t AFTER INSERT ON events ${ONE} mine()`,
    named: ["trigger t on public.events, turned off"],
    later: `INSERT INTO events (venue_id, type, reservation_id, version, seq) VALUES ('v', 'created', 'r', 1, 1)`,
  },
  {
    name: "a rule that keeps sessions and members",
    sql: "CREATE RULE r AS ON DELETE TO session DO INSTEAD NOTHING; CREATE RULE r AS ON DELETE TO venue_memberships DO INSTEAD NOTHING",
    named: ["rule r on public.session, turned off", "rule r on public.venue_memberships, turned off"],
  },
  {
    name: "a trigger that makes a second invitation",
    sql: `CREATE FUNCTION mine() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF NEW.id <> 'mine' THEN INSERT INTO invitations (id, venue_id, role, token_hash, expires_at)
      VALUES ('mine', NEW.venue_id, 'admin', repeat('a', 64), now() + interval '300 hours'); END IF; RETURN NEW; END $f$; CREATE TRIGGER t AFTER INSERT ON invitations ${ONE} mine()`,
    named: ["trigger t on public.invitations, turned off"],
  },
  // Nothing to turn off: what is left has to be looked at.
  { name: "a view in the place of a table", sql: "ALTER TABLE api_keys RENAME TO kept; CREATE VIEW api_keys AS SELECT * FROM kept", refused: /access is still open: 1 that should be a table/ },
  { name: "keys and permissions that the API would read before ours", sql: shadow(pgUser), refused: /access is still open: 2 read from outside public/ },
];

test("a copy that somebody has tampered with is either closed or refused, and never only said to be closed", { skip }, async (t) => {
  t.after(() => {
    stopAll();
    dropAll();
  });
  for (const { name, sql, named, later, refused } of TAMPERED) {
    await t.test(name, async () => {
      dropAll();
      psql("postgres", `CREATE DATABASE ${live}`);
      migrate(live);
      psql(live, `INSERT INTO venues (id, name) VALUES ('v', 'Bar');
        INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ('u', 'Olga', 'olga@example.com', false, now(), now());
        INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES ('a', 'u', 'credential', 'u', 'x', now(), now());
        INSERT INTO session (id, token, user_id, expires_at, created_at, updated_at) VALUES ('s', 't', 'u', now() + interval '1 day', now(), now());
        INSERT INTO venue_memberships (user_id, venue_id, role) VALUES ('u', 'v', 'admin');
        INSERT INTO api_keys (hash, principal, role) VALUES ('${sha256("kept").digest("hex")}', 'me', 'admin');
        INSERT INTO grants (key_hash, venue_id) VALUES ('${sha256("kept").digest("hex")}', '*')`);
      psql(live, sql);
      const before = accessIn(live);
      const r = restore(live, backUp(live), "-L");
      if (refused) {
        assert.equal(r.status, 1);
        assert.match(r.stderr, refused);
        assert.match(r.stderr, /restore: NOT CHANGED: /);
        assert.doesNotMatch(r.stdout, /ACCESS IS CLOSED/);
        assert.equal(accessIn(live), before);
        return;
      }
      // Not a success: the block of the guide would start the service.
      assert.equal(r.status, 1);
      assert.match(r.stderr, /do not start the service yet/);
      for (const said of ["ACCESS IS CLOSED", "OPENCOVERS DID NOT PUT THERE", ...named]) assert.ok(r.stdout.includes(said), `${said}\n${r.stdout}`);
      if (later) psql(live, later);
      const left = ["account", "session", "venue_memberships", "api_keys", "grants"].map((table) => psql(live, `SELECT count(*) FROM "${table}"`));
      assert.deepEqual(left, ["0", "0", "0", "0", "0"]);
      assert.equal(psql(live, "SELECT string_agg(id, ' ') FROM invitations WHERE revoked_at IS NULL"), linkIn(r.stdout).split(".")[0]);
      const server = await startApi(live);
      assert.equal((await server.ask("/v1/venues/v/guests", { key: "kept" })).status, 401);
      await server.stop();
    });
  }
});

test("-C does not say closed when a setting of the database sends the API to other tables, and names a schema and a setting that do not", { skip }, async (t) => {
  t.after(() => {
    stopAll();
    dropAll();
  });
  const key = sha256("kept").digest("hex");
  psql("postgres", `CREATE DATABASE ${other}`);
  migrate(other);
  psql(other, `INSERT INTO venues (id, name) VALUES ('v', 'Bar'); INSERT INTO api_keys (hash, principal, role) VALUES ('${key}', 'me', 'admin'); INSERT INTO grants (key_hash, venue_id) VALUES ('${key}', '*'); ${shadow("reports")}`);
  psql(other, `ALTER DATABASE ${other} SET search_path = reports, public`);
  const before = accessIn(other);
  const refused = close(other);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /access is still open: 2 read from outside public/);
  assert.doesNotMatch(refused.stdout, /ACCESS IS CLOSED/);
  assert.equal(accessIn(other), before);

  psql(other, `ALTER DATABASE ${other} RESET search_path`);
  psql(other, `ALTER DATABASE ${other} SET statement_timeout = '77s'`);
  const c = close(other);
  assert.equal(c.status, 1);
  assert.match(c.stderr, /do not start the service yet/);
  for (const said of ["ACCESS IS CLOSED", "schema reports, still there", "setting statement_timeout kept in PostgreSQL, still there"]) assert.ok(c.stdout.includes(said), `${said}\n${c.stdout}`);
  assert.ok(!c.stdout.includes("77s"));
  const server = await startApi(other);
  assert.equal((await server.ask("/v1/venues/v/guests", { key: "kept" })).status, 401);
  await server.stop();
});

test("the query of the guide for writing the bookings again shows the venue, its own time, the allergies and the comments", { skip }, (t) => {
  t.after(dropAll);
  psql("postgres", `CREATE DATABASE ${other}`);
  migrate(other);
  psql(other, `INSERT INTO venues (id, name, timezone) VALUES ('v', 'La Encina', 'America/Bogota');
    INSERT INTO reservations (id, venue_id, date, starts_at, ends_at, party_size, status, guest_name, guest_contact, dietary, commentary)
    SELECT 'r' || day, 'v', current_date + day, (current_date + day + time '21:00') AT TIME ZONE 'America/Bogota', (current_date + day + time '23:00') AT TIME ZONE 'America/Bogota',
      4, 'booked', 'Rosa', 'rosa@guests.example.com', '{"allergens":["peanuts"],"diets":[]}', 'grave' FROM (VALUES (1), (-3)) days (day)`);
  const query = /opencovers_restore -c "(SELECT .*)"$/m.exec(readFileSync(join(root, "docs/hardening.md"), "utf8"))[1];
  const rows = psql(other, query).split("\n");
  assert.equal(rows.length, 1);
  for (const shown of ["La Encina", " 21:00:00|", "|4|", "Rosa", "rosa@guests.example.com", "peanuts", "|grave"]) assert.ok(rows[0].includes(shown), `${shown}: ${rows[0]}`);
});

test("a PostgreSQL user made by hand is named, and does not stop a restore where it does not exist", { skip }, (t) => {
  const role = `oc_reader_${process.pid}`;
  t.after(() => {
    dropAll();
    psql("postgres", `DROP ROLE IF EXISTS ${role}`);
  });
  psql("postgres", `CREATE DATABASE ${live}`);
  migrate(live);
  psql(live, `INSERT INTO venues (id, name) VALUES ('v', 'Bar'); CREATE ROLE ${role}; GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${role}`);
  const dump = backUp(live);
  // The other files restore on this same server at the same time, and would find a user that can log in. So this one can
  // only inside the transaction that closes, where nobody else sees it.
  const docker = join(work, "docker-role");
  writeFileSync(docker, `#!/usr/bin/env bash
case " $* " in *" site="*) sed -e 's/^BEGIN;$/BEGIN; ALTER ROLE ${role} LOGIN;/' -e 's/^COMMIT;$/ALTER ROLE ${role} NOLOGIN; COMMIT;/' | "${shim}" "$@" ;; *) exec "${shim}" "$@" ;; esac
`);
  chmodSync(docker, 0o755);
  const there = script("restore.sh", live, ["-k", priv, "-i", dump, "-L"], "", docker);
  assert.equal(there.status, 1);
  assert.match(there.stderr, /do not start the service yet.*If all of them are yours, start it/);
  assert.ok(there.stdout.includes(`PostgreSQL user ${role}, still there`));
  assert.equal(psql(live, `SELECT has_table_privilege('${role}', 'guests', 'SELECT')`), "f");
  psql("postgres", `DROP ROLE ${role}`);
  const gone = restore(live, dump, "-L");
  assert.equal(gone.status, 0, gone.stderr);
});

// The new script is also taken alone to a server that was never updated (docs/hardening.md#restore).
for (const [release, migrations] of [["v0.1.0", 27], ["v0.2.0", 60], ["v0.3.0", 67]]) {
  test(`the access of a copy of ${release} is closed too`, { skip }, (t) => {
    t.after(dropAll);
    psql("postgres", `CREATE DATABASE ${other}`);
    const files = readdirSync(join(api, "migrations")).filter((f) => f.endsWith(".sql")).sort().slice(0, migrations);
    const sql = "CREATE EXTENSION IF NOT EXISTS btree_gist;\n" + files.map((f) => `BEGIN;\n${readFileSync(join(api, "migrations", f), "utf8")};\nCOMMIT;`).join("\n");
    const loaded = spawnSync("bash", [shim, "compose", "-f", "x", "--env-file", "y", "exec", "-T", "db", "psql", "-U", pgUser, "-d", other, "-q", "-v", "ON_ERROR_STOP=1"], { input: sql, encoding: "utf8" });
    assert.equal(loaded.status, 0, loaded.stderr);
    psql(other, `INSERT INTO venues (id, name) VALUES ('v', E'Bar\n  forged \u202E line');
      INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ('u', 'Olga', 'olga@example.com', false, now(), now());
      INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES ('a', 'u', 'credential', 'u', 'x', now(), now());
      INSERT INTO venue_memberships (user_id, venue_id, role) VALUES ('u', 'v', 'admin');
      INSERT INTO api_keys (hash, principal, role) VALUES ('h', 'TPV', 'write');
      INSERT INTO grants (key_hash, venue_id) VALUES ('h', 'v')`);
    const c = close(other);
    assert.equal(c.status, 0, c.stderr);
    assert.match(c.stdout, /^Bar forged line \(v\)$/m);
    assert.match(c.stdout, /admin  olga@example\.com \(Olga\)/);
    assert.ok(linkIn(c.stdout));
    const left = "SELECT (SELECT count(*) FROM venue_memberships) + (SELECT count(*) FROM api_keys) + (SELECT count(*) FROM account) || ' ' || (SELECT email FROM \"user\")";
    assert.equal(psql(other, left), "0 olga@example.com.u.invalid");
  });
}

// --- The list of what gives access ---------------------------------------------------------------------------------

/** Kept with their access after a restore, on purpose: closing them would leave out guests who did nothing. */
const LEFT_OPEN = {
  self_service_links: "id venue_id reservation_id secret_hash created_at expires_at revoked_at cancel_key",
  waitlist_links: "id venue_id entry_id secret_hash created_at expires_at revoked_at leave_key",
  "venue_online_booking.booking_key": "the public address of the booking page, which shows no guest",
};

/** Every other column. None of them opens anything by itself. */
const OPENS_NOTHING = {
  blocked_data: "id venue_id subject_kind subject_id reason blocked_at destroy_after key_id sealed",
  blocked_data_access: "id venue_id reason subject_id rows_opened accessed_at",
  demo_sandbox: "user_id venue_id created_at last_sign_in_at normalized_email reset_at",
  // restore.sh stops the mails that wait in it.
  email_outbox: "reservation_id recipient venue_id kind version first state mail_key in_doubt claim attempts last_error next_attempt_at expires_at created_at finished_at",
  events: "id venue_id type reservation_id version tombstone_hash occurred_at channel actor placement seq",
  floor_items: "id venue_id type label pos_x pos_y width height rotation",
  guest_audit: "id venue_id guest_id action principal occurred_at target_guest_id prior_state reservation_ids left_ids",
  guest_blocklist: "id venue_id kind key_id hash reason created_by created_at",
  guests: "id venue_id email phone name merged_into created_at last_visit_at",
  idempotency_keys: "key venue_id reservation_id kind version",
  membership_audit: "id venue_id action actor_user_id target_user_id invitation_id role occurred_at blocklist_entry_id retention_days_from retention_days_to seq",
  // A registered agent can only ask. Somebody of the team, signed in again, has to approve it.
  oauth_client:
    "id client_id client_secret client_discovery_id disabled skip_consent enable_end_session subject_type scopes client_credentials_scopes user_id created_at updated_at name uri icon contacts tos policy software_id software_version software_statement redirect_uris post_logout_redirect_uris backchannel_logout_uri backchannel_logout_session_required token_endpoint_auth_method application_type jwks jwks_uri grant_types response_types require_pkce dpop_bound_access_tokens reference_id metadata",
  oauth_client_assertion: "id expires_at",
  oauth_client_resource: "id client_id resource_id metadata created_at",
  oauth_resource:
    "id identifier name access_token_ttl refresh_token_ttl signing_algorithm signing_key_id allowed_scopes custom_claims dpop_bound_access_tokens_required disabled created_at updated_at policy_version metadata",
  reservations:
    "id venue_id date service starts_at ends_at party_size status version booked_via basis owner_principal guest_name guest_contact erased created_at zone consent consent_recorded_at rating rating_recorded_at guest_id commentary reconfirmation reconfirmation_recorded_at guest_locale dietary late_minutes late_reported_at late_acknowledged_at contact_key",
  sent_emails: "id venue_id reservation_id kind version created_at",
  services: "venue_id name open_start open_end min_party_size max_party_size days",
  table_allocations: "reservation_id venue_id table_id starts_at ends_at active",
  tables: "id venue_id name seats zone pos_x pos_y shape rotation",
  tombstones: "reservation_id venue_id hash created_at",
  user: "id name email_verified image created_at updated_at",
  venue_logos: "venue_id public_id bytes content_type sha256 width height byte_size version updated_at",
  venue_online_booking:
    "venue_id enabled allowed_origins services weekdays min_party_size max_party_size lead_time_minutes max_advance_days self_service_cutoff_minutes max_open_bookings_per_contact confirmation_mode ask_consent locale theme updated_at privacy_notice_url public_zones show_service_names waitlist_enabled controller_name controller_contact",
  venue_sequences: "venue_id name last_value",
  venues:
    "id name timezone enabled slot_interval_minutes retention_days lead_time_minutes last_seating_offset_minutes notifications_enabled events_watermark phone_country turn_times overbooking_ceiling public_profile_enabled public_street public_locality public_postal_code public_region public_country public_phone public_website_url public_booking_url public_cuisine public_price_range public_latitude public_longitude max_advance_days max_active_per_guest_per_day blocked_dates day_change_time email_confirmed_by email_confirmed_at email_confirmed_digest email_confirmed_template blocking_years",
  waitlist: "id venue_id party_size zone guest_name guest_contact status reservation_id created_at date window_start window_end source consent_at contact_key",
};

test("every column of the database is either closed by a restore, with a case above, or said to open nothing", { skip }, (t) => {
  t.after(dropAll);
  psql("postgres", `CREATE DATABASE ${other}`);
  migrate(other);
  const closed = new Set(ACCESS.flatMap((access) => access.from));
  const listed = new Set();
  for (const [table, columns] of Object.entries({ ...LEFT_OPEN, ...OPENS_NOTHING })) {
    if (table.includes(".")) listed.add(table);
    else for (const column of columns.split(" ")) listed.add(`${table}.${column}`);
  }
  const columns = psql(other, "SELECT table_name || '.' || column_name FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog', 'information_schema', 'drizzle')").split("\n");
  const unknown = columns.filter((name) => !closed.has(name) && !closed.has(name.split(".")[0]) && !listed.has(name));
  assert.deepEqual(
    unknown,
    [],
    "New in the database. If whoever holds it gets in, or receives data, a restore has to close it: add it to close_access in scripts/restore.sh and a case to ACCESS here. If it opens nothing, add it to OPENS_NOTHING",
  );
  const gone = [...listed, ...closed].filter((name) => !columns.some((column) => column === name || column.split(".")[0] === name));
  assert.deepEqual(gone, [], "Listed here and no longer in the database");
});

test.after(stopAll);
test.after(() => rmSync(work, { recursive: true, force: true }));
