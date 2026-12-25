// The evidence of one walk: `recorrido.json` and, for each step, a screenshot or the text of what was answered, with its
// sha256. The field names are what the program that asks for this evidence reads.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export function gitState(root) {
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  return { commit: git("rev-parse", "HEAD"), limpio: git("status", "--porcelain", "--untracked-files=all") === "" };
}

export const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

const notRun = (pass) => `pass not run: ${pass}`;

/**
 * Opens `<dir>/recorrido.json`, or goes on with it: the passes of one function (tablet, phone) share it.
 * `served` is the git state the servers were started from; they do not reload, so evidence of another commit is not clean.
 * It says `falla` until `close` says otherwise, so a walk that is killed never reads as passed.
 */
export function openRecorrido({ dir, root, funcion, pass, passes = [], notTested = [], served }) {
  const file = path.join(dir, "recorrido.json");
  mkdirSync(dir, { recursive: true });
  const before = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  const start = gitState(root);
  const clean = (state) => state.limpio && served?.limpio === true && served.commit === state.commit;
  const record = {
    commit: before?.commit ?? start.commit,
    limpio: clean(start) && (!before || (before.limpio && before.commit === start.commit)),
    skill: "verify-opencovers",
    funcion,
    empezado: before?.empezado ?? new Date().toISOString(),
    acabado: new Date().toISOString(),
    resultado: "falla",
    pasos: before?.pasos ?? [],
    no_probado: (before?.no_probado ?? [...notTested, ...passes.map(notRun)]).filter((line) => line !== notRun(pass)),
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
      if (!clean(end) || end.commit !== record.commit) record.limpio = false;
      const own = record.pasos.slice(first);
      if (ok && !failedBefore && own.length && own.every((step) => step.resultado === "pasa")) record.resultado = "pasa";
      save();
      return { resultado: record.resultado, limpio: record.limpio, sha256: sha256(file) };
    },
  };
}
