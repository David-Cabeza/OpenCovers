// Builds the two images of this checkout and breaks them the way a power cut does. Run with `pnpm test:scripts`.
// A version whose own images do not pass scripts/check-images.sh could not be installed anywhere.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

const root = resolve(import.meta.dirname, "..");
const run = promisify(execFile);
const skip = process.env.CI || process.env.CHECK_IMAGES === "on" ? false : "builds both images: CHECK_IMAGES=on runs it";
const tag = `opencovers-check-images-${process.pid}`;
const images = { api: `${tag}-api`, web: `${tag}-web` };
const made = [];

const build = (name, ...args) => {
  made.push(name);
  return run("docker", ["build", "-q", "-t", name, ...args], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
};
const check = ({ api, web } = images) =>
  spawnSync("bash", ["scripts/check-images.sh", ".", api ?? images.api, web ?? images.web], { cwd: root, encoding: "utf8" });

// Docker Hub refuses pulls past a quota, so a public mirror stands by.
const base = async (name) => {
  if (spawnSync("docker", ["image", "inspect", name]).status === 0) return;
  if (spawnSync("docker", ["pull", "-q", name]).status === 0) return;
  await run("docker", ["pull", "-q", `mirror.gcr.io/library/${name}`]);
  await run("docker", ["tag", `mirror.gcr.io/library/${name}`, name]);
};

test.before(async () => {
  if (skip) return;
  await Promise.all(["node:22-slim", "caddy:2-alpine"].map(base));
  await Promise.all(["api", "web"].map((app) => build(images[app], "-f", `apps/${app}/Dockerfile`, ".")));
}, { timeout: 900_000 });
test.after(() => made.length && spawnSync("docker", ["image", "rm", "-f", ...made]));

test("the images of this checkout carry it, file by file", { skip }, () => {
  const r = check();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^check-images: [1-9]\d{3,} files are the ones of this version\n$/);
});

// [what is empty, image, how, what it must say]
const broken = [
  ["every program of the API", "api", "find /app/apps/api -type f -not -path '*/node_modules/*' -exec truncate -s 0 {} +", /the API: \d+ files/],
  ["one program of the API", "api", ": > /app/apps/api/src/db/run-migrate.ts", /the API: 1 files[\s\S]*run-migrate\.ts/],
  ["one file of a dependency", "api", ": > $(find /app/node_modules/.pnpm -path '*/hono/dist/hono.js' | head -n 1)", /the dependencies of the API: 1 files/],
  ["the list of the dependencies", "api", ": > /build-sums/deps", /the dependencies of the API: there is nothing to compare with/],
  ["the booking page", "api", "find /app/apps/widget/dist -name '*.js' -exec truncate -s 0 {} +", /the widget: \d+ files/],
  ["the shell", "api", ": > /tmp/x; cp /tmp/x /usr/bin/sha256sum", /the API: \d+ files/],
  ["the staff app", "web", "find /srv -name '*.js' -exec truncate -s 0 {} +", /the staff app: \d+ files/],
  ["the Caddyfile", "web", ": > /etc/caddy/Caddyfile", /the Caddyfile: 1 files/],
];
test("an image with empty files is refused, whatever its name says", { skip, timeout: 300_000 }, async () => {
  await Promise.all(
    broken.map(async ([what, app, how, says], i) => {
      const name = `${tag}-broken-${i}`;
      made.push(name);
      const child = run("docker", ["build", "-q", "-t", name, "-"]);
      child.child.stdin.end(`FROM ${images[app]}\nUSER 0\nRUN ${how}\n`);
      await child;
      const r = check({ [app]: name });
      assert.equal(r.status, 1, `${what}: ${r.stdout}`);
      assert.match(r.stderr, says, what);
      assert.equal(r.stdout, "", what);
    }),
  );
});

test("a program that does nothing in place of Docker is not taken for a good image", () => {
  const r = spawnSync("bash", ["scripts/check-images.sh", ".", "x", "y"], { cwd: root, encoding: "utf8", env: { ...process.env, OC_DOCKER: "true" } });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
});
