// Lists what a reader of the site would find changed between two builds of it, in Spanish and as HTML, for the
// person who decides whether to publish. Usage: node texts.mjs PUBLISHED_DIST CANDIDATE_DIST [PUBLISHED_URL CANDIDATE_URL]
// The addresses are where each build's images and videos can be opened.
// A file that changed without a text this script can read is still named, so nothing changes in silence.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { parseAst } from "vite";

const INLINE = new Set("a abbr b bdi bdo cite code data del dfn em i ins kbd mark q s samp small span strong sub sup time u var".split(" "));
const ATTRIBUTES = ["alt", "title", "aria-label", "aria-description", "placeholder", "data-l", "content", "value"];

const clean = (text) => text.replace(/\s+/g, " ").trim();

function sentences(text, lang = "es") {
  return [...new Intl.Segmenter(lang, { granularity: "sentence" }).segment(clean(text))].map((s) => s.segment.trim()).filter(Boolean);
}

const leaves = (value) => (value && typeof value === "object" ? Object.values(value).flatMap(leaves) : value === null ? [] : [String(value)]);

// Keeps what can be a phrase, a word on a button or a price. Leaves out identifiers, addresses and lone symbols.
const readable = (text) => /[\p{L}\d]/u.test(text) && (/[^\x21-\x7e]/.test(text) || /^\p{Lu}\p{Ll}+/u.test(text) || /^\W?\d/.test(text));

function codeTexts(js) {
  const found = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node.type !== "string") return;
    if (node.type === "Literal" && typeof node.value === "string") found.push(node.value);
    if (node.type === "TemplateLiteral") found.push(node.quasis.map((q) => q.value.cooked ?? q.value.raw).join("…"));
    for (const key in node) if (typeof node[key] === "object") walk(node[key]);
  };
  walk(parseAst(js).body);
  return found.filter(readable).flatMap((text) => sentences(text));
}

function markupTexts(markup, contentType) {
  const { document, Node } = new JSDOM(markup, { contentType }).window;
  const lang = document.documentElement.getAttribute("lang") || "es";
  const texts = [];
  let run = "";
  let attributes = [];
  let afterElement = false;
  const flush = () => {
    texts.push(...sentences(run, lang), ...attributes);
    run = "";
    attributes = [];
    afterElement = false;
  };
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
      run += node.data;
      if (node.data) afterElement = false;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.localName;
    if (tag === "style") return;
    if (tag === "script") {
      flush();
      const type = node.getAttribute("type") ?? "";
      if (/json/.test(type)) texts.push(...leaves(JSON.parse(node.textContent)).flatMap((text) => sentences(text, lang)));
      else texts.push(...codeTexts(node.textContent));
      return;
    }
    const inline = INLINE.has(tag);
    if (!inline) flush();
    else if (afterElement) run += " ";
    for (const name of ATTRIBUTES) if (node.getAttribute(name)?.trim()) attributes.push(clean(node.getAttribute(name)));
    if (tag === "a" && node.hasAttribute("href")) attributes.push(`enlace a ${node.getAttribute("href")}`);
    for (const child of (tag === "template" ? node.content : node).childNodes) walk(child);
    if (inline) afterElement = true;
    else flush();
  };
  walk(document.documentElement);
  flush();
  return { lang, texts };
}

const decode = (bytes) => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
};

// Vite puts a hash of the content in the name of each asset, so a file that did not change still names others that did.
function hashRemover(names) {
  const assets = names.filter((name) => name.startsWith("assets/")).map((name) => path.posix.basename(name));
  return (text) => assets.reduce((out, asset) => out.replaceAll(asset, asset.replace(/-[\w-]{8}(?=\.\w+$)/, "")), text);
}

/** What each file of a build says. `code` gathers every script, because the build decides which file a phrase lands in. */
export function readSite(dir) {
  const site = { pages: new Map(), code: [], files: new Map() };
  const names = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
  const withoutHashes = hashRemover(names);
  for (const name of names) {
    const bytes = readFileSync(path.join(dir, name));
    const text = decode(bytes);
    const digest = createHash("sha256").update(text === null ? bytes : withoutHashes(text)).digest("hex");
    const page = withoutHashes(name);
    site.files.set(page, { digest, binary: text === null });
    if (text === null) continue;
    if (name.endsWith(".js")) site.code.push(...codeTexts(text));
    else if (name.endsWith(".css")) site.code.push(...[...text.matchAll(/content:\s*(["'])(.*?)\1/g)].map((m) => m[2]).filter(readable));
    else if (name.endsWith(".html")) site.pages.set(page, markupTexts(text, "text/html"));
    else if (/\.(xml|svg)$/.test(name)) site.pages.set(page, markupTexts(text, "application/xml"));
    else if (name.endsWith(".json")) site.pages.set(page, { texts: leaves(JSON.parse(text)).flatMap((leaf) => sentences(leaf)) });
    else site.pages.set(page, { texts: text.split("\n").map(clean).filter(Boolean) });
  }
  return site;
}

const words = (text) => new Set(text.toLowerCase().match(/[\p{L}\d]+/gu) ?? []);
function likeness(a, b) {
  const [x, y] = [words(a), words(b)];
  return (2 * [...x].filter((word) => y.has(word)).length) / (x.size + y.size || 1);
}

/** The texts that differ, in reading order. `near` is the text just before, to place a short one such as a price. */
export function diffTexts(before, after) {
  const [n, m] = [before.length, after.length];
  const common = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      common[i][j] = before[i] === after[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const changes = [];
  let [i, j] = [0, 0];
  while (i < n || j < m) {
    if (i < n && j < m && before[i] === after[j]) {
      i++;
      j++;
      continue;
    }
    const gone = [];
    const come = [];
    while ((i < n || j < m) && !(i < n && j < m && before[i] === after[j])) {
      if (j >= m || (i < n && common[i + 1][j] >= common[i][j + 1])) gone.push({ text: before[i], near: before[i++ - 1] });
      else come.push({ text: after[j], near: after[j++ - 1] });
    }
    const oneToOne = gone.length === come.length;
    for (const [k, item] of come.entries()) {
      const best = oneToOne ? gone[k] : gone.filter((g) => !g.used).sort((a, b) => likeness(b.text, item.text) - likeness(a.text, item.text))[0];
      if (best && (oneToOne || likeness(best.text, item.text) >= 0.4)) {
        best.used = true;
        changes.push({ kind: "changed", before: best.text, after: item.text, near: item.near });
      } else changes.push({ kind: "added", after: item.text, near: item.near });
    }
    for (const g of gone) if (!g.used) changes.push({ kind: "removed", before: g.text, near: g.near });
  }
  for (const added of changes.filter((c) => c.kind === "added")) {
    const removed = changes.find((c) => c.kind === "removed" && c.before === added.after);
    if (!removed) continue;
    Object.assign(added, { kind: "moved", from: removed.near });
    changes.splice(changes.indexOf(removed), 1);
  }
  return changes;
}

export function compareSites(published, candidate) {
  const changes = new Map();
  const add = (change, where) => {
    const key = JSON.stringify([change.kind, change.before, change.after]);
    if (!changes.has(key)) changes.set(key, { ...change, where: new Set() });
    changes.get(key).where.add(where);
  };
  const files = { media: [], silent: [] };
  for (const file of [...new Set([...published.files.keys(), ...candidate.files.keys()])].sort()) {
    const [old, now] = [published.files.get(file), candidate.files.get(file)];
    if (old?.digest === now?.digest) continue;
    const state = !old ? "added" : !now ? "removed" : "changed";
    if ((now ?? old).binary) {
      files.media.push({ file, state });
      continue;
    }
    if (/\.(js|css)$/.test(file)) {
      files.silent.push({ file, state, code: true });
      continue;
    }
    const [was, is] = [published.pages.get(file), candidate.pages.get(file)];
    const found = diffTexts(was?.texts ?? [], is?.texts ?? []);
    const lang = is?.lang ?? was?.lang;
    for (const change of found) add(change, `/${file.replace(/(^|\/)index\.html$/, "$1")}${lang ? ` (${lang})` : ""}`);
    if (found.length === 0) files.silent.push({ file, state });
  }
  // A page that React draws says the same in its HTML and in its script. Only what no page showed is news.
  const shown = [...changes.values()];
  const told = (side, text) => text === undefined || shown.some((change) => change[side]?.includes(text));
  const inCode = diffTexts(published.code, candidate.code).filter((change) => change.kind !== "moved");
  for (const change of inCode) {
    if (!(told("before", change.before) && told("after", change.after))) add(change, "dentro del código: sale al usar la página");
  }
  if (inCode.length > 0) files.silent = files.silent.filter((file) => !file.code);
  return { changes: [...changes.values()], ...files };
}

// An invisible character could make a text read differently from what this list shows.
const show = (text) =>
  text
    .replace(/\p{Cf}/gu, (c) => `[U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}]`)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const HEADINGS = { changed: "Frases cambiadas", added: "Frases añadidas", removed: "Frases quitadas", moved: "Frases que cambian de sitio" };
const STATES = { added: "nuevo", removed: "quitado", changed: "cambiado" };

// One HTML block per section, without blank lines: inside it, Markdown typed in a text is not read as Markdown.
export function render({ changes, media, silent }, urls = {}) {
  const sections = [];
  if (changes.length === 0) sections.push("<p><b>No cambia ninguna frase.</b></p>");
  for (const [kind, heading] of Object.entries(HEADINGS)) {
    const items = changes.filter((change) => change.kind === kind);
    if (items.length === 0) continue;
    const rows = items.map(({ before, after, near, from, where }) => {
      const text = kind === "changed" ? `Antes: ${show(before)}<br>Ahora: <b>${show(after)}</b>` : `<b>${show(after ?? before)}</b>`;
      if (kind === "moved") return `<li><b>${show(after)}</b><br>Antes detrás de «${show(from ?? "el principio")}». Ahora detrás de «${show(near ?? "el principio")}».<br><sub>${show([...where].join(" · "))}</sub></li>`;
      const place = near && (after ?? before).length < 30 ? `, detrás de «${show(near)}»` : "";
      return `<li>${text}<br><sub>${show([...where].join(" · "))}${place}</sub></li>`;
    });
    sections.push(`<h4>${heading}: ${items.length}</h4>\n<ul>\n${rows.join("\n")}\n</ul>`);
  }
  const list = (files, links = () => "") => `<ul>\n${files.map((f) => `<li>${show(f.file)} (${STATES[f.state]})${links(f)}</li>`).join("\n")}\n</ul>`;
  const open = ({ file, state }) =>
    (urls.published && state !== "added" ? ` <a href="${urls.published}${encodeURI(file)}">antes</a>` : "") +
    (urls.candidate && state !== "removed" ? ` <a href="${urls.candidate}${encodeURI(file)}">ahora</a>` : "");
  if (media.length > 0) sections.push(`<h4>Imágenes, vídeos y letras: ${media.length}. Hay que abrirlos para saber qué dicen</h4>\n${list(media, open)}`);
  if (silent.length > 0) sections.push(`<h4>Archivos que cambian sin cambiar ninguna frase: ${silent.length}</h4>\n${list(silent)}`);
  return `${sections.join("\n\n")}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [published, candidate, publishedUrl, candidateUrl] = process.argv.slice(2);
  const html = render(compareSites(readSite(published), readSite(candidate)), { published: publishedUrl, candidate: candidateUrl });
  // GitHub drops a job summary over 1 MiB and the job stays green, so the list would be missing where it is read.
  if (Buffer.byteLength(html) > 1_000_000) throw new Error("texts: the list is over 1 MB and GitHub would not show it. Publish an earlier commit first.");
  process.stdout.write(html);
}
