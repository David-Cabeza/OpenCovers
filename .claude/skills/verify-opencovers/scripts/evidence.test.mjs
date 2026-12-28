// What the evidence must never say, and what the map must refuse. `node --test`, run by the root `pnpm test`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { gitState, openRecorrido, servedState } from "./evidence.mjs";
import { classify, globRegExp, problems, readMap } from "./map.mjs";
import { redact } from "./secrets.mjs";
import { stepper } from "./step.mjs";

const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

function repository() {
  const root = mkdtempSync(path.join(tmpdir(), "evidence-"));
  folders.push(root);
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args]);
  git("init", "-q");
  writeFileSync(path.join(root, ".gitignore"), ".audit/\ndist/\n");
  mkdirSync(path.join(root, "apps/widget/src"), { recursive: true });
  writeFileSync(path.join(root, "apps/widget/src/main.tsx"), "one\n");
  git("add", ".");
  git("commit", "-q", "-m", "one");
  return { root, git, dir: path.join(root, ".audit/walk") };
}

const read = (dir) => JSON.parse(readFileSync(path.join(dir, "recorrido.json"), "utf8"));
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

function walk({ root, dir }, { served = servedState(root), ok = true, ...options } = {}) {
  const evidence = openRecorrido({ dir, root, funcion: "f", served, ...options });
  evidence.step("see it", ok, ok ? "seen\n" : "not seen\n", "txt");
  return evidence.close(ok);
}

test("a walk on a clean commit names it and carries the sha256 of every file", () => {
  const repo = repository();
  const result = walk(repo, { limits: ["the rest"] });
  const record = read(repo.dir);
  assert.deepEqual(Object.keys(record), ["commit", "limpio", "skill", "funcion", "empezado", "acabado", "resultado", "pasos", "no_probado", "limites"]);
  assert.equal(record.commit, gitState(repo.root).commit);
  assert.equal(record.limpio, true);
  assert.equal(record.resultado, "pasa");
  assert.deepEqual(record.no_probado, []);
  assert.deepEqual(record.limites, ["the rest"]);
  assert.equal(record.pasos[0].sha256, sha(path.join(repo.dir, record.pasos[0].captura)));
  assert.equal(result.sha256, sha(path.join(repo.dir, "recorrido.json")));
});

test("uncommitted work is not clean, whether it was there before or appeared during the walk", () => {
  const before = repository();
  writeFileSync(path.join(before.root, "new.txt"), "x");
  walk(before);
  assert.equal(read(before.dir).limpio, false);

  const during = repository();
  const evidence = openRecorrido({ dir: during.dir, root: during.root, funcion: "f", served: servedState(during.root) });
  writeFileSync(path.join(during.root, "new.txt"), "x");
  evidence.close(true);
  assert.equal(read(during.dir).limpio, false);
});

test("servers started from another commit, or from uncommitted work, are not evidence of this one", () => {
  const repo = repository();
  const old = servedState(repo.root);
  repo.git("commit", "-q", "--allow-empty", "-m", "two");
  walk(repo, { served: old });
  assert.equal(read(repo.dir).limpio, false);

  const dirty = repository();
  walk(dirty, { served: { ...servedState(dirty.root), limpio: false } });
  assert.equal(read(dirty.dir).limpio, false);
});

/** A walk under way on a clean commit, while `change` happens. */
function walkWhile(change) {
  const repo = repository();
  const dist = path.join(repo.root, "apps/widget/dist");
  const served = servedState(repo.root);
  mkdirSync(dist);
  writeFileSync(path.join(dist, "main.js"), "built from one\n");
  served.builds["apps/widget/dist"] = Date.now() + 1;
  // The clock that stamps files on Linux runs some milliseconds late.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
  const evidence = openRecorrido({ dir: repo.dir, root: repo.root, funcion: "f", served });
  change({ ...repo, dist, source: path.join(repo.root, "apps/widget/src/main.tsx") });
  evidence.step("see it", true, "seen\n", "txt");
  const { written } = evidence.close(true);
  assert.equal(gitState(repo.root).limpio, true, "git must see nothing, or the case proves nothing");
  return { limpio: read(repo.dir).limpio, written };
}

test("a file changed during the walk and put back before its end is not clean", () => {
  assert.deepEqual(walkWhile(() => {}), { limpio: true, written: [] });
  const putBack = walkWhile(({ source }) => {
    writeFileSync(source, "two\n");
    writeFileSync(source, "one\n");
  });
  assert.deepEqual(putBack, { limpio: false, written: ["apps/widget/src/main.tsx"] });
  const movedBack = walkWhile(({ source }) => {
    renameSync(source, `${source}.old`);
    writeFileSync(source, "two\n");
    renameSync(`${source}.old`, source);
  });
  assert.equal(movedBack.limpio, false);
  const cameAndWent = walkWhile(({ source }) => {
    writeFileSync(source.replace(".tsx", ".js"), "two\n");
    rmSync(source.replace(".tsx", ".js"));
  });
  assert.deepEqual(cameAndWent, { limpio: false, written: ["apps/widget/src"] });
});

test("a widget built from other code, with its source put back, is not clean", () => {
  const rebuilt = walkWhile(({ dist }) => writeFileSync(path.join(dist, "main.js"), "built from two\n"));
  assert.deepEqual(rebuilt, { limpio: false, written: ["apps/widget/dist/main.js"] });
  const replaced = walkWhile(({ dist }) => {
    rmSync(dist, { recursive: true });
    mkdirSync(dist);
  });
  assert.equal(replaced.limpio, false);
});

/** One step on `page`, and what it left. */
async function stepOn(page, fn = () => {}) {
  const kept = [];
  const { step, answer } = stepper({ page, evidence: { step: (_name, ok, _content, extension) => kept.push(`${ok ? "pasa" : "falla"} ${extension}`) }, log: () => {} });
  const failure = await step("see it", () => fn(answer)).then(() => null, (e) => e.message);
  return { kept, failure };
}

const styled = { url: () => "http://localhost/", waitForLoadState: async () => {}, evaluate: async () => ({ broken: [], used: 10, styled: 9 }), evaluateHandle: async () => ({ evaluate: async () => {} }), screenshot: async () => "png" };

test("a step whose screenshot cannot be taken fails, and so does one with nothing to show", async () => {
  assert.deepEqual(await stepOn(styled), { kept: ["pasa png"], failure: null });
  const noPicture = { ...styled, screenshot: async () => { throw new Error("cannot take it"); } };
  assert.deepEqual(await stepOn(noPicture), { kept: ["falla txt"], failure: "cannot take it" });
  const noPage = { ...styled, url: () => "about:blank" };
  assert.match((await stepOn(noPage)).failure, /nothing to show/);
  assert.deepEqual(await stepOn(noPage, (answer) => answer("GET /", "ok")), { kept: ["pasa txt"], failure: null });
});

test("a page without its styles fails its step", async (t) => {
  const { chromium } = createRequire(path.join(import.meta.dirname, "../../../../apps/site/package.json"))("playwright-core");
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }).catch(() => null);
  if (!browser) return t.skip("no Google Chrome here");
  try {
    const page = await browser.newPage();
    const css = { "/all.css": "@layer utilities { .flex { display: flex } .p-1\\.5 { padding: 6px } @media (width >= 1px) { .\\32 xl { color: red } } }", "/raw.css": "body { margin: 0 }" };
    await page.route("**/*", (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      if (pathname in css) return route.fulfill({ contentType: "text/css", body: css[pathname] });
      if (pathname !== "/") return route.fulfill({ status: 404, body: "" });
      const links = searchParams.getAll("css").map((name) => `<link rel="stylesheet" href="/${name}.css">`);
      return route.fulfill({ contentType: "text/html", body: `<!doctype html>${links.join("")}<main class="flex p-1.5 2xl marker">x</main>` });
    });
    const open = (query) => stepOn(page, () => page.goto(`http://styles.test/?${query}`));
    assert.equal((await open("css=all")).failure, null);
    assert.match((await open("css=raw")).failure, /no styles: 0 of its 4 classes/);
    assert.match((await open("")).failure, /no styles/);
    assert.match((await open("css=all&css=missing")).failure, /no styles from .*missing\.css/);
  } finally {
    await browser.close();
  }
});

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const SECRET = "Zm9vYmFyYmF6cXV4-_Zm9vYmFyYmF6cXV4Zm9vYmFy";
const KEY = "oc_0123456789abcdef0123456789abcdef";

test("no text of the evidence keeps a key or a private link", () => {
  for (const secret of [
    `page.goto: Timeout at http://localhost:1/#/invite?token=${ID}.${SECRET}`,
    `http://localhost:1/r?lang=es#${ID}.${SECRET}`,
    `http://localhost:1/r/waitlist#${SECRET}`,
    `{"selfServiceToken": "${SECRET}"}`,
    `claude mcp add opencovers --env OPENCOVERS_API_KEY=${KEY} --`,
    `Unexpected token 'c', "OPENCOVERS_API_KEY=${KEY.slice(0, 20)}"... is not valid JSON`,
    "re_prueba_abc123",
  ]) {
    const clean = redact(secret);
    assert.match(clean, /…/, secret);
    for (const part of [SECRET, KEY.slice(3, 20), "prueba_abc123"]) assert.ok(!clean.includes(part), clean);
    assert.equal(redact(clean), clean);
  }
  const plain = `{"id": "${ID}", "logo": "/logos/${ID}.png", "bookingKey": "pk_${SECRET}"}`;
  assert.equal(redact(plain), plain);
});

test("a step covers what is secret in its screenshot, also when it fails, and leaves the page as it was", async (t) => {
  const { chromium } = createRequire(path.join(import.meta.dirname, "../../../../apps/site/package.json"))("playwright-core");
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }).catch(() => null);
  if (!browser) return t.skip("no Google Chrome here");
  try {
    const page = await browser.newPage();
    // What the page shows at the moment of the screenshot.
    const seen = [];
    const look = () => page.evaluate(() => [document.querySelector("code").innerText, document.querySelector("input").style.webkitTextSecurity]);
    const watched = new Proxy(page, {
      get: (target, name) => {
        if (name === "screenshot") return async () => { seen.push(await look()); return "png"; };
        const value = target[name];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const fill = () => page.setContent(`<code>${KEY}</code><input value="http://localhost/r#${ID}.${SECRET}">`);
    await fill();
    const styles = { ...styled, url: () => "http://localhost/" };
    for (const fails of [false, true]) {
      const on = new Proxy(watched, { get: (target, name) => (["url", "waitForLoadState", "evaluate"].includes(name) ? styles[name] : target[name]) });
      const { kept } = await stepOn(on, () => { if (fails) throw new Error("no"); });
      assert.deepEqual(kept, [fails ? "falla png" : "pasa png"]);
      assert.deepEqual(seen.pop(), ["oc_…", "disc"]);
      assert.deepEqual(await look(), [KEY, ""]);
    }
  } finally {
    await browser.close();
  }
});

test("a failed step, a walk that was killed and a walk without steps all say falla", () => {
  const failed = repository();
  walk(failed, { ok: false });
  assert.equal(read(failed.dir).resultado, "falla");

  const killed = repository();
  openRecorrido({ dir: killed.dir, root: killed.root, funcion: "f", served: servedState(killed.root) }).step("see it", true, "seen\n", "txt");
  assert.equal(read(killed.dir).resultado, "falla");

  const empty = repository();
  openRecorrido({ dir: empty.dir, root: empty.root, funcion: "f", served: servedState(empty.root) }).close(true);
  assert.equal(read(empty.dir).resultado, "falla");
});

test("the passes of a function share one file, name the ones not run, and a later pass does not hide a failure", () => {
  const repo = repository();
  const passes = ["tablet", "phone", "keyboard"];
  walk(repo, { pass: "tablet", passes, limits: ["English"], ok: false });
  walk(repo, { pass: "phone", passes, limits: ["English"] });
  const record = read(repo.dir);
  assert.equal(record.resultado, "falla");
  assert.deepEqual(record.no_probado, ["pass not run: keyboard"]);
  assert.deepEqual(record.limites, ["English"]);
  assert.deepEqual(record.pasos.map((step) => step.paso), ["tablet: see it", "phone: see it"]);
  assert.equal(new Set(record.pasos.map((step) => step.captura)).size, 2);
});

test("the globs of the map", () => {
  assert.match("a/x.test.ts", globRegExp("**/*.test.{ts,tsx}"));
  assert.match("x.test.tsx", globRegExp("**/*.test.{ts,tsx}"));
  assert.match("src/a/b.ts", globRegExp("src/**"));
  assert.doesNotMatch("src/a/b.ts", globRegExp("src/*"));
  assert.doesNotMatch("apps/web/package.json", globRegExp("*"));
});

const map = {
  mapa: { funciones: { agenda: ["web/agenda/**"] }, no_se_ve: ["**/*.test.tsx", "docs/**"] },
  journeys: { agenda: { journey: "agenda.mjs", min: 1 } },
  journeyFiles: ["agenda.mjs"],
};

test("a screen the map does not know fails, and the message says what to add", () => {
  const found = problems(map, ["web/agenda/view.tsx", "web/payments/view.tsx", "docs/a.md"]);
  assert.equal(found.length, 1);
  assert.match(found[0], /^web\/payments\/view\.tsx is not in the map\..*add its path to a function under "funciones".*"no_se_ve"/);
});

test("a path in both lists is a function, so it asks for a walk", () => {
  assert.deepEqual(classify(map.mapa, ["web/agenda/view.test.tsx", "web/other.test.tsx"]), [
    { file: "web/agenda/view.test.tsx", functions: ["agenda"], unseen: false },
    { file: "web/other.test.tsx", functions: [], unseen: true },
  ]);
});

test("the map of this repository hides no path that changes what is seen", () => {
  const { mapa } = readMap();
  const functions = (file) => classify(mapa, [file])[0].functions;
  for (const file of [
    "apps/web/Caddyfile", "apps/web/vite.config.ts", "apps/widget/vite.config.ts", "apps/api/src/db/schema.ts", "apps/api/src/db/stored-types.ts",
    "apps/api/migrations/9999_new.sql", "pnpm-lock.yaml", ...["api", "mcp", "site", "web", "widget"].map((app) => `apps/${app}/package.json`),
    "apps/site/public/precios.md",
  ]) assert.notDeepEqual(functions(file), [], file);
  // Neither list has it, so the check stops at it.
  assert.deepEqual(classify(mapa, ["apps/web/src/components/test/drive.tsx"])[0], { file: "apps/web/src/components/test/drive.tsx", functions: [], unseen: false });
  assert.deepEqual(functions("apps/web/src/components/limited-textarea.tsx").sort(), ["agenda", "live-agenda", "new-reservation"]);
});

test("a function with no walk needs a reason", () => {
  const files = ["web/agenda/view.tsx"];
  assert.deepEqual(problems(map, files), []);
  assert.match(problems({ ...map, journeys: { agenda: {} } }, files).join("\n"), /exactly one of "journey" and "without"/);
  assert.match(problems({ ...map, journeyFiles: [] }, files).join("\n"), /agenda\.mjs does not exist/);
});
