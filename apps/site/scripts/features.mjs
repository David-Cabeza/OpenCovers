// Keeps features.json (what the site tells about each feature) in step with status.json (what the product does).
// `node scripts/features.mjs` checks; `node scripts/features.mjs --seen <area>...` records that the cards of an
// area were reviewed against its current status. The pattern is described in ../FEATURES.md.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
const read = (file) => JSON.parse(readFileSync(new URL(file, root), "utf8"));

export const fingerprint = (area) => createHash("sha256").update(`${area.es.works}\n${area.es.preview}`).digest("hex").slice(0, 10);

export function problems(data = read("features.json"), status = read("status.json")) {
  const found = [];
  const areas = new Map(status.areas.map((a) => [a.id, a]));
  const chapters = new Set(data.chapters.map((c) => c.id));
  for (const area of areas.values()) {
    const entry = data.areas[area.id];
    const told = data.features.some((f) => f.area === area.id);
    if (!entry) found.push(`${area.id}: new area in status.json, add it to features.json`);
    else if (entry.seen !== fingerprint(area))
      found.push(`${area.id}: status.json says something new. Update its cards, then run: node scripts/features.mjs --seen ${area.id}`);
    if (!told && !entry?.untold) found.push(`${area.id}: no feature card and no "untold" reason`);
  }
  for (const f of data.features) {
    const area = areas.get(f.area);
    if (!area) found.push(`${f.id}: unknown area ${f.area}`);
    else if (f.state !== "works" && f.state !== "preview") found.push(`${f.id}: state must be works or preview`);
    else if (!area.es[f.state]) found.push(`${f.id}: says ${f.state}, status.json has nothing under ${f.state} for ${f.area}`);
    if (!chapters.has(f.chapter)) found.push(`${f.id}: unknown chapter ${f.chapter}`);
    for (const key of ["title", "text", "alt"]) if (!f[key]) found.push(`${f.id}: ${key} is empty`);
    for (const ext of f.kind === "code" ? ["json"] : ["mp4", "webp", "m.mp4", "m.webp"])
      if (!existsSync(new URL(`public/features/${f.id}.${ext}`, root))) found.push(`${f.id}: missing public/features/${f.id}.${ext}`);
  }
  return found;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const seen = process.argv.indexOf("--seen");
  if (seen > 0) {
    const data = read("features.json");
    const status = read("status.json");
    for (const id of process.argv.slice(seen + 1)) {
      const area = status.areas.find((a) => a.id === id);
      if (!area) throw new Error(`unknown area ${id}`);
      data.areas[id] = { ...data.areas[id], seen: fingerprint(area) };
    }
    writeFileSync(new URL("features.json", root), `${JSON.stringify(data, null, 2)}\n`);
  }
  const found = problems();
  for (const line of found) console.error(line);
  process.exitCode = found.length ? 1 : 0;
}
