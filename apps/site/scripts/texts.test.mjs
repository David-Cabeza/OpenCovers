// @vitest-environment node
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compareSites, cut, readSite, render } from "./texts.mjs";

const dirs = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function folder() {
  const dir = mkdtempSync(path.join(tmpdir(), "texts-"));
  dirs.push(dir);
  return dir;
}

function site(files) {
  const dir = folder();
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  return readSite(dir);
}

const page = (body, lang = "es") => `<!doctype html><html lang="${lang}"><head><title>T</title></head><body>${body}</body></html>`;
const compare = (before, after) => compareSites(site(before), site(after));
const brief = ({ changes }) => changes.map(({ kind, before, after, where }) => ({ kind, before, after, where: [...where].map(([file, nears]) => `${file} ${nears.length}`) }));

describe("the list of what changes", () => {
  it("tells changed, added and removed sentences apart, in each language", () => {
    const result = compare(
      { "index.html": page("<p>El alta es gratis. Sin permanencia.</p>"), "en/index.html": page("<h1>Free forever</h1><p>Read it.</p>", "en") },
      { "index.html": page("<p>El alta cuesta 10 €. Sin permanencia.</p><p>Guardamos tus datos dos años.</p>"), "en/index.html": page("<p>Read it.</p>", "en") },
    );
    expect(brief(result)).toEqual([
      { kind: "removed", before: "Free forever", after: undefined, where: ["en/index.html 1"] },
      { kind: "changed", before: "El alta es gratis.", after: "El alta cuesta 10 €.", where: ["index.html 1"] },
      { kind: "added", before: undefined, after: "Guardamos tus datos dos años.", where: ["index.html 1"] },
    ]);
  });

  it("sees two prices that swap places, on a page and in a script", () => {
    const plans = (a, b) => ({ "index.html": page(`<h2>Básico</h2><p>${a} €</p><h2>Completo</h2><p>${b} €</p>`), "assets/a-AAAAAAAA.js": `x("basico",${a},"completo",${b})` });
    const html = render(compare(plans(10, 20), plans(20, 10)));
    for (const [name, before, after] of [["Básico", "10 €", "20 €"], ["Completo", "20 €", "10 €"], ["basico", 10, 20], ["completo", 20, 10]]) {
      expect(html).toMatch(new RegExp(`Antes: ${before}<br>Ahora: <b>${after}</b><br><sub>.*, detrás de «${name}»`));
    }
  });

  it("reads any word or number of a script, also one that looks like an identifier", () => {
    const result = compare(
      { "assets/story-AAAAAAAA.js": 'const a=[`gratis`,"Parar",9,"GRATIS",`${x} casos`];' },
      { "assets/story-BBBBBBBB.js": 'const a=[`pago`,"Detener",49,"PAGO",`${x} mesas`];' },
    );
    expect(result.changes.map(({ before, after }) => [before, after])).toEqual([["gratis", "pago"], ["Parar", "Detener"], ["9", "49"], ["GRATIS", "PAGO"], ["casos", "mesas"]]);
    expect(result.files).toEqual([{ file: "assets/story-[hash].js", state: "changed", texts: 5, unknown: 0, binary: false }]);
  });

  it("shows an image swapped for another and a canonical address, next to a text that also changes", () => {
    const home = (text, image, address) => ({ "index.html": page(`<link rel="canonical" href="${address}"><img src="${image}" alt="Sala"><p>${text}</p>`) });
    const html = render(compare(home("Uno.", "/a.webp", "https://a.example/"), home("Dos.", "/b.webp", "https://b.example/")));
    for (const text of ["Antes: Uno.", "Ahora: <b>Dos.</b>", "Antes: /a.webp<br>Ahora: <b>/b.webp</b><br><sub>img src", "Ahora: <b>https://b.example/</b><br><sub>link href"]) expect(html).toContain(text);
  });

  it("counts a change that repeats, on each page, and says where each one is", () => {
    const cards = (word) => page(["Agenda", "Sala", "Lista", "Equipo"].map((name) => `<h2>${name}</h2><a href="/">${word}</a>`).join(""));
    const result = compare({ "index.html": cards("Ver"), "otra.html": page("<p>Ver</p>") }, { "index.html": cards("De pago"), "otra.html": page("<p>De pago</p>") });
    expect(brief(result)).toEqual([{ kind: "changed", before: "Ver", after: "De pago", where: ["index.html 4", "otra.html 1"] }]);
    const html = render(result);
    expect(html).toContain("Textos cambiados: 1, en 5 sitios");
    expect(html).toContain("/, 4 veces, detrás de «Agenda», «Sala», «Lista», «Equipo» · /otra.html");
  });

  it("shows once, whole, a sentence that inline tags break", () => {
    const result = compare({ "index.html": page("<p>El <b>alta</b> es <i>gratis</i> hoy.</p>") }, { "index.html": page("<p>El <b>alta</b> es <i>cara</i> hoy.</p>") });
    expect(brief(result)).toEqual([{ kind: "changed", before: "El alta es gratis hoy.", after: "El alta es cara hoy.", where: ["index.html 1"] }]);
  });

  it("says it cannot explain a change, also next to a text it does explain", () => {
    const result = compare(
      { "a.webp": Buffer.from([0xff, 1]), "index.html": page("<p>Igual</p>"), "otra.html": page("<p>Uno.</p><p>Fin</p>"), "robots.txt": "a\n" },
      { "a.webp": Buffer.from([0xff, 2]), "index.html": page("<p hidden>Igual</p>"), "otra.html": page("<p>Dos.</p><p><br>Fin</p>"), "robots.txt": "a\n\n" },
    );
    expect(result.files.map(({ file, texts, unknown }) => [file, texts, unknown])).toEqual([["a.webp", 0, 1], ["index.html", 0, 1], ["otra.html", 1, 1], ["robots.txt", 0, 1]]);
    const html = render(result, { published: "https://old/", candidate: "https://new/" });
    expect(html).toContain('a.webp (cambiado): cambia y no sé decir qué: hay que abrirlo <a href="https://old/a.webp">antes</a> <a href="https://new/a.webp">ahora</a>');
    expect(html).toContain("index.html (cambiado): cambia y no sé decir qué");
    expect(html).toContain("otra.html (cambiado): 1 vez arriba; cambia algo más y no sé decir qué");
  });

  it("leaves out only the names that the build derives from the content of a file", () => {
    const files = (hash, y) => ({ "same.html": page(`<script src="/assets/x-${hash}.js"></script>`), [`assets/x-${hash}.js`]: `import"./y-${hash}.js"`, [`assets/y-${hash}.js`]: y });
    expect(compare(files("AAAAAAAA", "a()"), files("BBBBBBBB", "b()")).files.map(({ file }) => file)).toEqual(["assets/y-[hash].js"]);
    // Two files with one plain name: neither may hide the other.
    const twins = (last) => ({ "assets/x-AAAAAAAA.js": "a()", "assets/x-BBBBBBBB.js": last });
    expect(compare(twins("b()"), twins("c()")).files.map(({ file }) => file)).toEqual(["assets/x-BBBBBBBB.js"]);
  });

  describe("writes a mark where a file name has its hash", () => {
    const names = (text, files = {}) => ({ "index.html": page(`<p>Abre ${text}</p>`), ...files });
    const photo = { "assets/foto-AAAAAAAA.webp": "a" };
    const changed = (before, after) => [{ kind: "changed", before: `Abre ${before}`, after: `Abre ${after}`, where: ["index.html 1"] }];

    it("in a text that starts to name a new file", () => {
      const result = compare(names("foto.webp"), names("foto-AAAAAAAA.webp", photo));
      expect(brief(result)).toEqual(expect.arrayContaining(changed("foto.webp", "foto-[hash].webp")));
      expect(result.files.map(({ file }) => file)).toEqual(["assets/foto-[hash].webp", "index.html"]);
    });

    it("in a text that starts to name a file that was there", () => {
      expect(brief(compare(names("foto.webp", photo), names("foto-AAAAAAAA.webp", photo)))).toEqual(changed("foto.webp", "foto-[hash].webp"));
    });

    it("in a text that no longer names a file that stays", () => {
      expect(brief(compare(names("foto-AAAAAAAA.webp", photo), names("foto.webp", photo)))).toEqual(changed("foto-[hash].webp", "foto.webp"));
    });

    it("and lists every file, also one named like another with its hash", () => {
      const twins = { "assets/x-AAAAAAAA.js": 'a("uno")', "assets/x-BBBBBBBB.js": 'a("dos")' };
      const result = compare(twins, { ...twins, "assets/x-AAAAAAAA-CCCCCCCC.js": 'a("tres")' });
      expect(brief(result)).toEqual([{ kind: "added", before: undefined, after: "tres", where: ["assets/x-AAAAAAAA-[hash].js 1"] }]);
      expect(result.files.map(({ file }) => file)).toEqual(["assets/x-AAAAAAAA-[hash].js"]);
    });
  });

  it("shows a text as it is typed, so it cannot hide itself or others in the list", () => {
    const html = render(compare({ "llms.txt": "a b\n" }, { "llms.txt": "a b\n</ul><!-- gra\u200btis\n" }));
    expect(html).toContain("&lt;/ul&gt;&lt;!-- gra[U+200B]tis");
  });
});

it("reads a tag that never ends in no time", () => {
  const broken = `<p>Uno.</p><a ${"    b    =   ".repeat(400)}<p>Dos.</p>`;
  expect(cut("a.html", broken).map((piece) => piece.raw).join("")).toBe(broken);
}, 1000);

// Random changes to the site's own files. A failure names the seed that repeats it.
describe("no change is left out", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const FILES = {
    "index.html": "index.html",
    "estado/index.html": "estado/index.html",
    "en/index.html": "public/en/index.html",
    "privacidad.html": "public/privacidad.html",
    "llms.txt": "public/llms.txt",
    "sitemap.xml": "public/sitemap.xml",
    "mark.svg": "public/mark.svg",
    "features/agent-books.json": "public/features/agent-books.json",
    "media/agenda.webp": "public/media/agenda.webp",
    "assets/story-AAAAAAAA.js": "src/story/story.js",
    "assets/motion-AAAAAAAA.js": "src/story/motion.js",
    "assets/story-AAAAAAAA.css": "src/story/story.css",
  };

  // TEXTS_SEEDS=1-1000 tries more than the few that every run does.
  const [firstSeed, lastSeed] = (process.env.TEXTS_SEEDS ?? "1-20").split("-").map(Number);
  const seeds = Array.from({ length: lastSeed - firstSeed + 1 }, (_, i) => firstSeed + i);
  const TIMEOUT = 5000 + seeds.length * 1500;

  function random(seed) {
    let state = seed * 2654435761;
    const next = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
    const below = (n) => Math.floor(next() * n);
    return { below, pick: (list) => list[below(list.length)] };
  }

  const build = () => {
    const dir = folder();
    for (const [name, source] of Object.entries(FILES)) cpSync(path.join(root, source), path.join(dir, name), { recursive: true });
    return dir;
  };
  const listOf = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join("/")).sort();

  it("names every file that differs, whatever bytes change in it", () => {
    const old = build();
    const published = readSite(old);
    for (const seed of seeds) {
      const { below, pick } = random(seed);
      const dir = build();
      for (let n = 1 + below(4); n > 0; n--) {
        const file = path.join(dir, pick(listOf(dir)));
        const bytes = readFileSync(file);
        const [at, length] = [below(bytes.length + 1), below(12)];
        const noise = Buffer.from(Array.from({ length: below(12) }, () => pick([..."<>\"'`/=&{}; \nab€0"])).join(""));
        const kind = below(8);
        if (kind === 0) rmSync(file);
        else if (kind === 1) writeFileSync(path.join(dir, `nuevo-${n}.${pick(["html", "js", "txt", "webp"])}`), bytes);
        else writeFileSync(file, Buffer.concat([bytes.subarray(0, at), noise, bytes.subarray(at + length)]));
      }
      const read = (from, name) => (listOf(from).includes(name) ? readFileSync(path.join(from, name)).toString("latin1") : null);
      const differ = [...new Set([...listOf(old), ...listOf(dir)])].filter((name) => read(old, name) !== read(dir, name)).map((name) => name.replace("-AAAAAAAA", "-[hash]"));
      const candidate = readSite(dir);
      const result = compareSites(published, candidate);
      expect(result.files.map(({ file }) => file).sort(), `seed ${seed}`).toEqual(differ.sort());
      const html = render(result);
      for (const { file, texts, unknown } of result.files) {
        expect(texts + unknown, `seed ${seed}, ${file}`).toBeGreaterThan(0);
        expect(html, `seed ${seed}`).toContain(`<li>${file} (`);
      }
      // What the guarantee rests on: the pieces of a file are the file.
      for (const [name, { text }] of candidate) if (text !== null) expect(cut(name, text).map((piece) => piece.raw).join("") === text, `seed ${seed}, ${name}`).toBe(true);
    }
  }, TIMEOUT);

  it("shows every word that changes, or says that the file has a change it cannot explain", () => {
    const published = readSite(build());
    let shown = 0;
    for (const seed of seeds) {
      const { below, pick } = random(seed);
      const candidate = new Map(published);
      const marks = [];
      for (let n = 1 + below(12); n > 0; n--) {
        const name = pick([...published.keys()].filter((key) => published.get(key).text !== null));
        const { text } = candidate.get(name);
        const word = pick([...text.matchAll(/[\p{L}\d]+/gu)]);
        const mark = `zq${seed}x${n}qz`;
        marks.push([name, mark]);
        candidate.set(name, { ...candidate.get(name), text: text.slice(0, word.index) + mark + text.slice(word.index + word[0].length) });
      }
      const result = compareSites(published, candidate);
      const html = render(result);
      for (const [name, mark] of marks) {
        const alive = candidate.get(name).text.includes(mark);
        const seen = html.includes(mark);
        if (seen) shown++;
        expect(!alive || seen || result.files.find(({ file }) => file === name).unknown > 0, `seed ${seed}: ${mark} in ${name}`).toBe(true);
      }
    }
    expect(shown).toBeGreaterThan(seeds.length);
  }, TIMEOUT);

  it("does not let a text that changes cover for a tag that also does", () => {
    const published = readSite(build());
    for (const seed of seeds) {
      const { pick } = random(seed);
      const name = pick(["index.html", "en/index.html", "privacidad.html", "estado/index.html"]);
      const { text } = published.get(name);
      const [a, b] = [pick([...text.matchAll(/<\/(?:p|h1|h2|li|a)>/g)]).index, pick([...text.matchAll(/<(?:p|section|li|h2)(?=[ >])/g)]).index];
      const [first, second] = [[a, " Es de pago."], [b, "<hr>"]].sort((x, y) => y[0] - x[0]);
      const put = (into, [at, what]) => into.slice(0, at) + what + into.slice(at);
      const result = compareSites(published, new Map(published).set(name, { text: put(put(text, first), second) }));
      expect(render(result), `seed ${seed}`).toContain("Es de pago.");
      expect(result.files[0].unknown, `seed ${seed}, ${name}`).toBeGreaterThan(0);
    }
  }, TIMEOUT);
});
