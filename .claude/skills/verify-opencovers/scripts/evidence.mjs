// The evidence of one walk: `recorrido.json` and, for each step, a screenshot or the text of what was answered, with its
// sha256. The field names are what the program that asks for this evidence reads.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

export const gitState = (root) => ({
  commit: git(root, "rev-parse", "HEAD").trim(),
  limpio: git(root, "status", "--porcelain", "--untracked-files=all") === "",
});

/**
 * The commit that servers are about to be started from. `since` comes before the look at git, so a write in between
 * counts as later. `builds` gets each folder of built files that is served, with the time its build ended.
 */
export const servedState = (root) => ({ since: Date.now(), ...gitState(root), builds: {} });

// The root gets `.audit`, and these two get the `dist` that a walk builds.
const WRITTEN_BY_A_WALK = [".", "apps/widget", "apps/site"];

/**
 * What was written after it was read to be served, also if it was put back afterwards: git compares contents, and a
 * file put back keeps the time of that write (ctime), which no program can set. A folder's time tells of a file that
 * came and went.
 */
export function writtenSince(root, { since, builds }) {
  const late = (file, time) => (lstatSync(path.join(root, file), { throwIfNoEntry: false })?.ctimeMs ?? Infinity) >= time;
  const sources = new Set();
  for (const file of git(root, "ls-files", "-z").split("\0").filter(Boolean)) {
    for (let at = file; !sources.has(at); at = path.dirname(at)) sources.add(at);
  }
  for (const folder of WRITTEN_BY_A_WALK) sources.delete(folder);
  const built = Object.entries(builds).flatMap(([folder, time]) =>
    [folder, ...readdirSync(path.join(root, folder), { recursive: true }).map((file) => path.join(folder, file))].filter((file) => late(file, time)),
  );
  return [...[...sources].filter((file) => late(file, since)), ...built];
}

export const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

const notRun = (pass) => `pass not run: ${pass}`;

/**
 * Opens `<dir>/recorrido.json`, or goes on with it: the passes of one function (tablet, phone) share it.
 * `served` is the `servedState` of the servers: evidence of another commit, or of files written since, is not clean.
 * `limits` is what the walk never covers. `no_probado` is only what this walk was to do and did not.
 * It says `falla` until `close` says otherwise, so a walk that is killed never reads as passed.
 */
export function openRecorrido({ dir, root, funcion, pass, passes = [], limits = [], served }) {
  const file = path.join(dir, "recorrido.json");
  mkdirSync(dir, { recursive: true });
  const before = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  const start = gitState(root);
  const clean = (state) => state.limpio && served.limpio && served.commit === state.commit;
  const record = {
    commit: before?.commit ?? start.commit,
    limpio: clean(start) && (!before || (before.limpio && before.commit === start.commit)),
    skill: "verify-opencovers",
    funcion,
    empezado: before?.empezado ?? new Date().toISOString(),
    acabado: new Date().toISOString(),
    resultado: "falla",
    pasos: before?.pasos ?? [],
    no_probado: (before?.no_probado ?? passes.map(notRun)).filter((line) => line !== notRun(pass)),
    limites: limits,
  };
  const failedBefore = before !== null && before.resultado !== "pasa";
  const save = () => {
    record.acabado = new Date().toISOString();
    writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  };
  save();
  const first = record.pasos.length;

  return {
    file,
    /** `content` is the screenshot (png) or the text of what was answered (txt). */
    step(name, ok, content, extension) {
      const label = pass && passes.length > 1 ? `${pass}: ${name}` : name;
      const slug = label.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 60);
      const captura = `${String(record.pasos.length + 1).padStart(2, "0")}-${slug}.${extension}`;
      writeFileSync(path.join(dir, captura), content);
      record.pasos.push({ paso: label, resultado: ok ? "pasa" : "falla", captura, sha256: sha256(path.join(dir, captura)) });
      save();
    },
    close(ok) {
      const end = gitState(root);
      const written = writtenSince(root, served);
      if (!clean(end) || end.commit !== record.commit || written.length) record.limpio = false;
      const own = record.pasos.slice(first);
      if (ok && !failedBefore && own.length && own.every((step) => step.resultado === "pasa")) record.resultado = "pasa";
      save();
      return { resultado: record.resultado, limpio: record.limpio, written, sha256: sha256(file) };
    },
  };
}
