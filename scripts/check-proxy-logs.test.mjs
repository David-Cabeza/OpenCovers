// No guest data in the logs of the shipped proxy. Runs the Caddy image of apps/web/Dockerfile with the Caddy config of
// each compose stack, takes the API away so that every proxied request answers 502, and reads what Caddy logged.
// Needs Docker with Compose. Run with `pnpm check:proxy-logs`.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = resolve(import.meta.dirname, "..");
const dockerfile = readFileSync(resolve(root, "apps/web/Dockerfile"), "utf8");
const imageName = /^FROM (caddy:\S+)$/m.exec(dockerfile)[1];
const caddyfilePath = /^COPY apps\/web\/Caddyfile (\S+)$/m.exec(dockerfile)[1];

const STAFF = "staff.test";
const WIDGET = "book.test";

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

const STACKS = [
  { file: "compose.prod.yaml", env: { SITE_ADDRESS: `http://${STAFF}`, WIDGET_ADDRESS: `http://${WIDGET}` } },
  { file: "compose.demo.yaml", env: { SITE_ADDRESS: `http://${STAFF}`, WIDGET_ADDRESS: `http://${WIDGET}` } },
  // The tunnel stack fixes SITE_ADDRESS and adds http:// to a bare widget host.
  { file: "compose.tunnel.yaml", env: { WIDGET_ADDRESS: WIDGET } },
];

const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** The image the web service is built on. Docker Hub refuses pulls past a quota, so a public mirror stands by. */
function image() {
  for (const name of [imageName, `mirror.gcr.io/library/${imageName}`]) {
    if (spawnSync("docker", ["image", "inspect", name]).status === 0) return name;
    if (spawnSync("docker", ["pull", "--quiet", name], { stdio: "inherit" }).status === 0) return name;
  }
  throw new Error(`cannot pull ${imageName}`);
}

/** The `web` service as Compose resolves it: its environment, its command and the config files it mounts. */
function webService({ file, env }) {
  const out = execFileSync("docker", ["compose", "--env-file", "/dev/null", "-f", file, "config", "--format", "json"], {
    cwd: root,
    encoding: "utf8",
    // Nothing from the caller's shell but what Docker needs, so a stray SITE_ADDRESS cannot change the run.
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}),
      POSTGRES_PASSWORD: "unused",
      BETTER_AUTH_SECRET: "unused",
      BLOCKLIST_KEY: "unused",
      TUNNEL_TOKEN: "unused",
      PUBLIC_URL: `https://${STAFF}`,
      MCP_REMOTE: "experimental",
      ...env,
    },
  });
  const config = JSON.parse(out);
  const web = config.services.web;
  return {
    command: web.command ?? [],
    environment: web.environment,
    mounts: (web.configs ?? []).map(({ source, target }) => [config.configs[source].file, target]),
  };
}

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
    const { command, environment, mounts } = webService(stack);
    // Port 1 refuses the connection, as the API does while it restarts. The stacks hold such a request for a while
    // before the 502 (ADR-0057), cut short here: what is logged when the wait ends is what this reads.
    const upstream = (environment.API_UPSTREAM ?? "api:3000")
      .replace("api:3000", "127.0.0.1:1")
      .replace(/lb_try_duration \S+/, "lb_try_duration 300ms");
    const name = `oc-proxy-logs-${process.pid}-${stack.file.split(".")[1]}`;
    t.after(() => spawnSync("docker", ["rm", "-f", "-v", name]));
    docker(
      "run", "-d", "--name", name, "-p", "127.0.0.1::80",
      ...Object.entries({ ...environment, API_UPSTREAM: upstream }).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
      ...[[resolve(root, "apps/web/Caddyfile"), caddyfilePath], ...mounts].flatMap(([from, to]) => ["-v", `${from}:${to}:ro`]),
      used, ...command,
    );
    const port = Number(docker("port", name, "80/tcp").trim().split(":").at(-1));
    const logs = () => {
      const run = spawnSync("docker", ["logs", name], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
      return run.stdout + run.stderr;
    };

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

    const failed = () => logs().split("\n").filter((line) => /"status":502\b/.test(line));
    for (let attempt = 0; attempt < 50 && failed().length < CASES.length; attempt += 1) await sleep(200);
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
    console.log(`${stack.file}: ${failed().length} logged 502s, no guest data. One of them:\n${failed()[0]}`);
  });
}
