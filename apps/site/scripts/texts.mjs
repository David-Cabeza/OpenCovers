// Lists everything that changes between two builds of the site, in Spanish and as HTML, for the person who decides
// whether to publish. Usage: node texts.mjs PUBLISHED_DIST CANDIDATE_DIST [PUBLISHED_URL CANDIDATE_URL]
// The addresses are where each build's images and videos can be opened.
//
// The rule: no file that changes is left out. Every file is cut into pieces that put together give the file back, and
// the pieces of both builds are compared. A piece that changed is either shown as a text or counted as a change this
// script cannot explain. Only what it can read well depends on the format; what it notices does not.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { parseAst } from "vite";

const INLINE = new Set("a abbr b bdi bdo cite code data del dfn em i ins kbd mark q s samp small span strong sub sup time u var".split(" "));

const clean = (text) => text.replace(/\s+/g, " ").trim();

// A piece is { raw, key, text? }. `raw` is its slice of the file and `key` is what gets compared. `text` is what a
// reader would see: { shown, label, code }. A sentence broken by inline tags has several pieces and one `text`.
const opaque = (raw) => ({ raw, key: raw });
const legible = (raw, shown, label = "", code = false) => (shown ? { raw, key: `${label}\0${raw}`, text: { shown, label, code } } : opaque(raw));

/** Cuts into sentences the text of a run of parts: { raw } is text, { gap, piece } is what stands between two texts. */
function sentencePieces(run, lang, decode, code = false) {
  const whole = run.map((part) => part.gap ?? part.raw).join("");
  const texts = [...new Intl.Segmenter(lang, { granularity: "sentence" }).segment(whole)].map(({ segment, index }) => ({
    start: index,
    end: index + segment.length,
    segment,
    text: { shown: clean(decode(segment)), label: "", code },
  }));
  const pieces = [];
  let at = 0;
  for (const part of run) {
    if (part.gap !== undefined) {
      at += part.gap.length;
      if (part.piece) pieces.push(part.piece);
      continue;
    }
    const end = at + part.raw.length;
    for (const s of texts) {
      const raw = whole.slice(Math.max(at, s.start), Math.min(end, s.end));
      if (Math.max(at, s.start) >= Math.min(end, s.end)) continue;
      // The whole sentence is in the key, so a change in one of its slices brings the sentence as it was and as it is.
      pieces.push(s.text.shown ? { raw, key: `${raw}\0${s.segment}`, text: s.text } : opaque(raw));
    }
    at = end;
  }
  return pieces;
}

const scratch = new JSDOM("").window.document.createElement("textarea");
function decodeEntities(raw) {
  if (!raw.includes("&")) return raw;
  scratch.innerHTML = raw;
  return scratch.value;
}

const ESCAPES = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };
const decodeEscapes = (raw) =>
  raw.replace(/\\(?:u\{([\da-f]+)\}|u([\da-f]{4})|x([\da-f]{2})|(\r\n|[\s\S]))/gi, (_, a, b, c, d) => (d ? (ESCAPES[d] ?? (/[\r\n]/.test(d) ? "" : d)) : String.fromCodePoint(parseInt(a ?? b ?? c, 16))));

/** Scripts and JSON: every string, piece of template and number is a text. What is between them is code. */
function codePieces(source, lang) {
  const spans = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node.type !== "string") return;
    if (node.type === "Literal" && typeof node.value === "string") spans.push([node.start + 1, node.end - 1]);
    else if (node.type === "Literal" && typeof node.value === "number") spans.push([node.start, node.end]);
    else if (node.type === "TemplateElement") spans.push([node.start, node.end]);
    for (const key in node) if (typeof node[key] === "object") walk(node[key]);
  };
  // The parentheses make a JSON document a script. They are taken off again below.
  const json = /^\s*[[{"]/.test(source);
  try {
    walk(parseAst(json ? `(${source})` : source).body);
  } catch {
    return linePieces(source);
  }
  const pieces = [];
  let at = 0;
  for (const [start, end] of spans.map((span) => span.map((n) => n - (json ? 1 : 0))).sort((a, b) => a[0] - b[0])) {
    if (start < at || end <= start) continue;
    if (start > at) pieces.push(opaque(source.slice(at, start)));
    pieces.push(...sentencePieces([{ raw: source.slice(start, end) }], lang, decodeEscapes, true));
    at = end;
  }
  if (at < source.length) pieces.push(opaque(source.slice(at)));
  return pieces;
}

const stylePieces = (css) => (css.match(/"[^"\n]*"|'[^'\n]*'|[;{}]|[^"';{}]+|["']/g) ?? []).map((raw) => (/^["'].+["']$/.test(raw) ? legible(raw, clean(raw.slice(1, -1)), "", true) : opaque(raw)));

const linePieces = (text) => (text.match(/[^\n]*\n|[^\n]+$/g) ?? []).map((raw) => legible(raw, clean(raw)));

const COMMENT = /<!--[\s\S]*?-->|<[!?][^>]*>/y;
const TAG_NAME = /<(\/?)([a-zA-Z][^\s/>]*)/y;
const ATTRIBUTE = /(\s+)([^\s=>/]+)(?:(\s*=\s*)("[^"]*"|'[^']*'|[^\s>"']+))?|\s+|\//y;

/** HTML, XML and SVG: sentences as they read across inline tags, and the value of every attribute with its name. */
function markupPieces(source) {
  const lang = source.match(/<html[^>]*\slang="([a-z-]+)"/i)?.[1] ?? "es";
  const pieces = [];
  let run = [];
  let afterTag = false;
  const flush = () => {
    pieces.push(...sentencePieces(run, lang, decodeEntities));
    run = [];
    afterTag = false;
  };
  const read = (regex, at) => {
    regex.lastIndex = at;
    return regex.exec(source);
  };
  // One attribute after another, so that a broken tag costs no more than its length.
  const readTag = (start) => {
    const open = read(TAG_NAME, start);
    if (!open) return null;
    const attributes = [];
    let end = start + open[0].length;
    for (let attribute; (attribute = read(ATTRIBUTE, end)); end += attribute[0].length) attributes.push(attribute);
    return source[end] === ">" ? { slash: open[1], name: open[2], attributes, end: end + 1 } : null;
  };
  let at = 0;
  while (at < source.length) {
    const comment = read(COMMENT, at);
    if (comment) {
      run.push({ gap: "", piece: opaque(comment[0]) });
      at += comment[0].length;
      continue;
    }
    const tag = readTag(at);
    if (!tag) {
      const next = source.indexOf("<", at + 1);
      const raw = source.slice(at, next < 0 ? undefined : next);
      run.push({ raw });
      afterTag = false;
      at += raw.length;
      continue;
    }
    at = tag.end;
    const { slash, name, attributes } = tag;
    const own = [opaque(`<${slash}${name}`)];
    for (const [raw, space, attribute, equals, value] of attributes) {
      if (value === undefined) own.push(opaque(raw));
      else own.push(opaque(`${space}${attribute}${equals}`), legible(value, clean(decodeEntities(value.replace(/^(["'])([\s\S]*)\1$/, "$2"))), `${name} ${attribute}`));
    }
    own.push(opaque(">"));
    const element = name.toLowerCase();
    if (INLINE.has(element)) {
      // Two tags in a row with nothing between them, as in a menu, are two words for the reader.
      run.push({ gap: afterTag && !slash ? " " : "" }, ...own.map((piece) => ({ gap: "", piece })));
      if (slash) afterTag = true;
      continue;
    }
    flush();
    pieces.push(...own);
    if (slash || attributes.at(-1)?.[0] === "/" || (element !== "script" && element !== "style")) continue;
    const end = source.toLowerCase().indexOf(`</${element}`, at);
    const body = source.slice(at, end < 0 ? undefined : end);
    pieces.push(...(element === "style" ? stylePieces(body) : codePieces(body, lang)));
    at += body.length;
  }
  flush();
  return pieces;
}

const READERS = [
  [/\.(html|xml|svg)$/, markupPieces],
  [/\.(js|mjs|json)$/, (text) => codePieces(text, "es")],
  [/\.css$/, stylePieces],
];

/** The pieces of a file. A reader that would lose a single character of it is not used: its lines are compared. */
export function cut(name, text) {
  const pieces = READERS.find(([names]) => names.test(name))?.[1](text);
  return pieces?.map((piece) => piece.raw).join("") === text ? pieces : linePieces(text);
}

function decode(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

// Vite names every file of assets/ after its content, so a file that did not change still cites others by a new name.
// In place of that hash goes a mark: the file it names is compared too, and a name with a hash never reads as one
// without it. Two files that would share a name keep theirs.
function plainNames(names) {
  const plain = new Map(names.map((name) => [name, name.replace(/^(assets\/.+)-[\w-]{8}(\.\w+)$/, "$1-[hash]$2")]));
  const uses = Map.groupBy(plain.values(), (name) => name);
  return new Map([...plain].map(([name, short]) => [name, uses.get(short).length === 1 ? short : name]));
}

/** Every file of a build by its plain name: { bytes, text }, with `text` null when it is not text. */
export function readSite(dir) {
  const names = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
  const plain = plainNames(names);
  const renamed = [...plain].filter(([name, short]) => name !== short).map((pair) => pair.map((name) => path.posix.basename(name)));
  return new Map(
    names.map((name) => {
      const bytes = readFileSync(path.join(dir, name));
      const text = decode(bytes);
      return [plain.get(name), { bytes, text: text === null ? null : renamed.reduce((out, [from, to]) => out.replaceAll(from, to), text) }];
    }),
  );
}

/** The runs of pieces that differ, as [gone, come]. Git aligns them: any alignment is right, and its own is a good one. */
function hunks(before, after) {
  const dir = mkdtempSync(path.join(tmpdir(), "texts-"));
  try {
    const files = [before, after].map((pieces, i) => {
      const file = path.join(dir, String(i));
      writeFileSync(file, pieces.map((piece) => `${JSON.stringify(piece.key)}\n`).join(""));
      return file;
    });
    const args = ["diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color", "--text", "--histogram", "-U0", ...files];
    let out = "";
    try {
      out = execFileSync("git", args, { encoding: "utf8", maxBuffer: 2 ** 30, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      if (error.status !== 1) throw error;
      out = error.stdout;
    }
    const range = (pieces, start, count = "1") => pieces.slice(+start - (count === "0" ? 0 : 1)).slice(0, +count);
    return [...out.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map(([, a, b, c, d]) => [range(before, a, b), range(after, c, d)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The text of `texts` that shares most words with `text`, if it shares enough to be the same one written anew. */
function closest(text, texts) {
  const words = (one) => (one.words ??= new Set(one.shown.toLowerCase().match(/[\p{L}\d]+/gu)));
  let [best, most] = [null, 0.4];
  for (const other of texts) {
    if (other.label !== text.label) continue;
    if (other.shown === text.shown) return other;
    let shared = 0;
    for (const word of words(text)) if (words(other).has(word)) shared++;
    const likeness = (2 * shared) / (words(text).size + words(other).size || 1);
    if (likeness > most || (likeness === most && !best)) [best, most] = [other, likeness];
  }
  return best;
}

/** What changes in one file: the texts, and how many changes there are that no text explains. */
export function diffPieces(before, after) {
  const near = new Map();
  for (const pieces of [before, after]) {
    let last;
    let sentence;
    for (const { text } of pieces) {
      if (!text || near.has(text)) continue;
      near.set(text, text.label ? last : sentence);
      last = text.shown;
      if (!text.label) sentence = last;
    }
  }
  const changes = [];
  const push = (kind, { text, old }) =>
    changes.push({ kind, before: kind === "added" ? undefined : (old ?? text).shown, after: kind === "removed" ? undefined : text.shown, label: text.label, code: text.code, near: near.get(text) });
  let unknown = 0;
  // A sentence broken by tags turns up once for each of its pieces. The first pair it makes is the one to tell.
  const told = new Set();
  const alone = [];
  for (const [gone, come] of hunks(before, after)) {
    const [old, now] = [gone, come].map((pieces) => [...new Set(pieces.map((piece) => piece.text))].filter((text) => text && !told.has(text)));
    const [was, is] = [gone, come].map((pieces) => pieces.map((piece) => (piece.text ? "" : piece.raw)).join(""));
    let unexplained = was !== is;
    const oneToOne = old.length === now.length && old.every((text, i) => text.label === now[i].label);
    // A script rewritten whole has thousands of texts on each side. They are told as removed and added.
    const comparable = old.length * now.length < 200_000;
    for (const [i, text] of now.entries()) {
      const best = oneToOne ? old[i] : comparable && closest(text, old.filter((one) => !told.has(one)));
      if (!best) continue;
      told.add(best).add(text);
      if (best.shown === text.shown) unexplained = true;
      else push("changed", { text, old: best });
    }
    alone.push(...now.map((text) => ["added", text]), ...old.map((text) => ["removed", text]));
    if (unexplained) unknown++;
  }
  for (const [kind, text] of alone) {
    if (told.has(text)) continue;
    told.add(text);
    push(kind, { text });
  }
  for (const added of changes.filter((c) => c.kind === "added")) {
    const removed = changes.findIndex((c) => c.kind === "removed" && c.before === added.after && c.label === added.label);
    if (removed < 0) continue;
    Object.assign(added, { kind: "moved", from: changes[removed].near });
    changes.splice(removed, 1);
  }
  return { changes, unknown };
}

/** `files` has every file that differs. `changes` has each different change once, with every place it happens in. */
export function compareSites(published, candidate) {
  const changes = new Map();
  const files = [];
  for (const file of [...new Set([...published.keys(), ...candidate.keys()])].sort()) {
    const [old, now] = [published.get(file), candidate.get(file)];
    const isText = [old, now].every((side) => !side || side.text !== null);
    if (old && now && (isText ? old.text === now.text : old.bytes.equals(now.bytes))) continue;
    const state = !old ? "added" : !now ? "removed" : "changed";
    if (!isText) {
      files.push({ file, state, texts: 0, unknown: 1, binary: true });
      continue;
    }
    const found = diffPieces(...[old, now].map((side) => (side ? cut(file, side.text) : [])));
    // An empty file, or a change that left no trace above, is still a change.
    files.push({ file, state, texts: found.changes.length, unknown: found.changes.length > 0 ? found.unknown : Math.max(found.unknown, 1), binary: false });
    for (const { near, ...change } of found.changes) {
      const key = JSON.stringify(change);
      if (!changes.has(key)) changes.set(key, { ...change, where: new Map() });
      const { where } = changes.get(key);
      if (!where.has(file)) where.set(file, []);
      where.get(file).push(near);
    }
  }
  return { changes: [...changes.values()], files };
}

// An invisible character could make a text read differently from what this list shows.
const show = (text) =>
  text
    .replace(/[\p{Cf}\p{Cc}]/gu, (c) => `[U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}]`)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const HEADINGS = { changed: "Textos cambiados", added: "Textos añadidos", removed: "Textos quitados", moved: "Textos que cambian de sitio" };
const STATES = { added: "nuevo", removed: "quitado", changed: "cambiado" };
const pageOf = (file) => `/${file.replace(/(^|\/)index\.html$/, "$1")}`;
const quote = (text) => (text === undefined ? "el principio" : `«${show(text)}»`);
const times = (n) => (n === 1 ? "1 vez" : `${n} veces`);

function row({ kind, before, after, label, code, from, where }) {
  const text =
    kind === "changed" ? `Antes: ${show(before)}<br>Ahora: <b>${show(after)}</b>` : `<b>${show(after ?? before)}</b>${kind === "moved" ? `<br>Antes, detrás de ${quote(from)}` : ""}`;
  // A long text says where it is. A price or a word on a button needs the text before it.
  const short = kind === "moved" || (after ?? before).length < 30;
  const places = [...where].map(([file, nears]) => {
    const count = nears.length > 1 ? `, ${times(nears.length)}` : "";
    return `${show(pageOf(file))}${count}${short ? `, detrás de ${nears.map(quote).join(", ")}` : ""}`;
  });
  const what = label ? `${show(label)} · ` : code ? "en el código · " : "";
  return `<li>${text}<br><sub>${what}${places.join(" · ")}</sub></li>`;
}

// One HTML block per section, without blank lines: inside it, Markdown typed in a text is not read as Markdown.
export function render({ changes, files }, urls = {}) {
  if (files.length === 0) return "<p><b>No cambia nada.</b></p>\n";
  const sections = [];
  if (changes.length === 0) sections.push("<p><b>No cambia ningún texto.</b></p>");
  const rank = (change) => (change.code ? 2 : change.label ? 1 : 0);
  for (const [kind, heading] of Object.entries(HEADINGS)) {
    const items = changes.filter((change) => change.kind === kind).sort((a, b) => rank(a) - rank(b));
    if (items.length === 0) continue;
    const total = items.flatMap((change) => [...change.where.values()]).flat().length;
    sections.push(`<h4>${heading}: ${items.length}${total > items.length ? `, en ${total} sitios` : ""}</h4>\n<ul>\n${items.map(row).join("\n")}\n</ul>`);
  }
  const rows = files.map(({ file, state, texts, unknown, binary }) => {
    const link = (url, word) => (url ? ` <a href="${url}${encodeURI(file)}">${word}</a>` : "");
    const what = binary
      ? `cambia y no sé decir qué: hay que abrirlo${state === "added" ? "" : link(urls.published, "antes")}${state === "removed" ? "" : link(urls.candidate, "ahora")}`
      : [texts > 0 && `${times(texts)} arriba`, unknown > 0 && (texts > 0 ? "cambia algo más y no sé decir qué" : "cambia y no sé decir qué")].filter(Boolean).join("; ");
    return `<li>${show(file)} (${STATES[state]}): ${what}</li>`;
  });
  sections.push(`<h4>Todos los archivos que cambian: ${files.length}</h4>\n<ul>\n${rows.join("\n")}\n</ul>`);
  return `${sections.join("\n\n")}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [published, candidate, publishedUrl, candidateUrl] = process.argv.slice(2);
  const html = render(compareSites(readSite(published), readSite(candidate)), { published: publishedUrl, candidate: candidateUrl });
  // GitHub drops a job summary over 1 MiB and the job stays green, so the list would be missing where it is read.
  if (Buffer.byteLength(html) > 1_000_000) throw new Error("texts: the list is over 1 MB and GitHub would not show it. Publish an earlier commit first.");
  process.stdout.write(html);
}
