// The map of the skill: `mapa.json` says which paths are which function and which are never seen, and `journeys.json`
// how each function is walked. `node map.mjs` fails on a path the map does not know; `node map.mjs --changed <base>`
// names the functions a branch touches.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SKILL = path.join(import.meta.dirname, "..");
const MAP = ".claude/skills/verify-opencovers/mapa.json";

export const readMap = () => ({
  mapa: JSON.parse(readFileSync(path.join(SKILL, "mapa.json"), "utf8")),
  journeys: JSON.parse(readFileSync(path.join(SKILL, "journeys.json"), "utf8")),
  journeyFiles: readdirSync(path.join(SKILL, "scripts/journeys")).filter((file) => file.endsWith(".mjs")),
});

/** `**`, `*` and `{a,b}`, as paths from the repository root. */
export function globRegExp(glob) {
  let re = "";
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      const folder = glob[i + 2] === "/";
      re += folder ? "(?:.*/)?" : ".*";
      i += folder ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "{") {
      braces++;
      re += "(?:";
    } else if (c === "}" && braces) {
      braces--;
      re += ")";
    } else if (c === "," && braces) re += "|";
    else re += c.replace(/[.+^$()|[\]\\?{}]/, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

const matcher = (globs) => {
  const res = globs.map(globRegExp);
  return (file) => res.some((re) => re.test(file));
};

/** The functions that claim a path, and whether the map says nobody sees it. */
export function classify(mapa, files) {
  const unseen = matcher(mapa.no_se_ve);
  const functions = Object.entries(mapa.funciones).map(([name, globs]) => [name, matcher(globs)]);
  // A function wins over `no_se_ve`: a path in both would otherwise change what is seen and ask for no walk.
  return files.map((file) => {
    const claimed = functions.filter(([, claims]) => claims(file)).map(([name]) => name);
    return { file, functions: claimed, unseen: claimed.length === 0 && unseen(file) };
  });
}

/** The steps each pass of a function does at least: `min` is a number, or one for each of its passes. */
export const minimums = ({ min }) => (typeof min === "number" ? { "": min } : (min ?? {}));

const hasMinimums = (entry) => {
  const passes = entry.passes ?? [""];
  const least = minimums(entry);
  return Object.keys(least).length === passes.length && passes.every((pass) => Number.isInteger(least[pass]) && least[pass] > 0);
};

/** What is wrong with the map, in the words that say what to add. */
export function problems({ mapa, journeys, journeyFiles }, files) {
  const found = [];
  for (const { file, functions, unseen } of classify(mapa, files)) {
    if (functions.length || unseen) continue;
    found.push(
      `${file} is not in the map. If someone sees or uses it, add its path to a function under "funciones" in ${MAP} ` +
        `(a new function also needs an entry in journeys.json). If nobody does, add it under "no_se_ve".`,
    );
  }
  for (const [name, globs] of Object.entries(mapa.funciones)) {
    if (name.includes(",")) found.push(`function "${name}": a name takes no commas`);
    for (const glob of globs) if (!files.some(matcher([glob]))) found.push(`function "${name}": ${glob} matches no file. Fix or remove it in ${MAP}`);
    const entry = journeys[name];
    if (!entry) found.push(`function "${name}" has no entry in journeys.json: give it {"journey": "<file>.mjs"} or {"without": "<why nobody walks it>"}`);
    else if (Boolean(entry.journey) === Boolean(entry.without)) found.push(`function "${name}": journeys.json needs exactly one of "journey" and "without"`);
    else if (entry.journey && !journeyFiles.includes(entry.journey)) found.push(`function "${name}": scripts/journeys/${entry.journey} does not exist`);
    else if (entry.journey && !hasMinimums(entry)) {
      const shape = entry.passes ? `{${entry.passes.map((pass) => `"${pass}": <steps>`).join(", ")}}` : "<steps>";
      found.push(`function "${name}": journeys.json needs "min": ${shape}, the steps the journey does at least`);
    }
  }
  for (const name of Object.keys(journeys)) if (!mapa.funciones[name]) found.push(`journeys.json names "${name}", which ${MAP} does not have`);
  for (const file of journeyFiles) {
    if (!Object.values(journeys).some((entry) => entry.journey === file)) found.push(`scripts/journeys/${file} walks no function: name it in journeys.json`);
  }
  return found;
}

const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = git(SKILL, "rev-parse", "--show-toplevel")[0].trim();
  const map = readMap();
  const [flag, base] = process.argv.slice(2);
  if (flag === "--changed") {
    const changed = git(root, "diff", "--name-only", "--no-renames", "-z", `${base ?? "origin/main"}...HEAD`);
    for (const { file, functions, unseen } of classify(map.mapa, changed)) {
      console.log(`${unseen ? "not seen" : functions.join(" | ") || "NOT IN THE MAP"}: ${file}`);
    }
  } else {
    // Untracked files too: a new screen must fail before it is committed.
    const found = problems(map, git(root, "ls-files", "--cached", "--others", "--exclude-standard", "-z"));
    for (const problem of found) console.error(problem);
    if (found.length) process.exit(1);
    console.log(`map: every path is a function or is not seen (${Object.keys(map.mapa.funciones).length} functions)`);
  }
}
