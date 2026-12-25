// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compareSites, readSite, render } from "./texts.mjs";

const dirs = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function site(files) {
  const dir = mkdtempSync(path.join(tmpdir(), "texts-"));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  return readSite(dir);
}

const page = (body, lang = "es") => `<!doctype html><html lang="${lang}"><head><title>T</title></head><body>${body}</body></html>`;
const compare = (before, after) => compareSites(site(before), site(after));
const brief = ({ changes }) => changes.map(({ kind, before, after, where }) => ({ kind, before, after, where: [...where] }));

describe("the list of public texts that change", () => {
  it("tells changed, added and removed sentences apart, in each language", () => {
    const result = compare(
      { "index.html": page("<p>El alta es gratis. Sin permanencia.</p>"), "en/index.html": page("<h1>Free forever</h1><p>Read it.</p>", "en") },
      { "index.html": page("<p>El alta cuesta 10 €. Sin permanencia.</p><p>Guardamos tus datos dos años.</p>"), "en/index.html": page("<p>Read it.</p>", "en") },
    );
    expect(brief(result)).toEqual([
      { kind: "removed", before: "Free forever", after: undefined, where: ["/en/ (en)"] },
      { kind: "changed", before: "El alta es gratis.", after: "El alta cuesta 10 €.", where: ["/ (es)"] },
      { kind: "added", before: undefined, after: "Guardamos tus datos dos años.", where: ["/ (es)"] },
    ]);
  });

  it("sees two prices that swap places", () => {
    const plans = (a, b) => ({ "index.html": page(`<h2>Básico</h2><p>${a}</p><h2>Completo</h2><p>${b}</p>`) });
    const html = render(compare(plans("10 €", "20 €"), plans("20 €", "10 €")));
    expect(html).toContain("<b>10 €</b><br>Antes detrás de «Básico». Ahora detrás de «Completo».");
  });

  it("reads what is not in a paragraph: descriptions, links, structured data and llms.txt", () => {
    const files = (word) => ({
      "index.html": page(`<img alt="Foto ${word}"><a href="/${word}.html">Leer</a><script type="application/ld+json">{"text":"Dato ${word}"}</script>`),
      "llms.txt": `Line ${word}\n`,
    });
    const after = brief(compare(files("uno"), files("dos"))).map((change) => change.after);
    expect(after).toEqual(expect.arrayContaining(["Foto dos", "enlace a /dos.html", "Dato dos", "Line dos"]));
  });

  it("reads a text that only the script draws, whatever the build calls the file", () => {
    const result = compare(
      { "assets/story-AAAAAAAA.js": "const a={note:`No avisa al cliente.`,id:`x-1`};" },
      { "assets/story-BBBBBBBB.js": "const b={note:`Avisa al cliente.`,id:`x-2`};" },
    );
    expect(brief(result)).toMatchObject([{ kind: "changed", before: "No avisa al cliente.", after: "Avisa al cliente." }]);
  });

  it("does not repeat a sentence that the page and its script both carry", () => {
    const files = (text) => ({ "index.html": page(`<p>${text}</p>`), "assets/a-AAAAAAAA.js": `x(\`${text}\`)` });
    expect(compare(files("Abre a las ocho."), files("Abre a las nueve.")).changes).toHaveLength(1);
  });

  it("names every changed file it finds no sentence in", () => {
    const result = compare(
      { "a.webp": Buffer.from([0xff, 1]), "index.html": page("<p class='a'>Igual</p>"), "same.html": page('<script src="/assets/x-AAAAAAAA.js"></script>'), "assets/x-AAAAAAAA.js": 'import"./y-AAAAAAAA.js"', "assets/y-AAAAAAAA.js": "a()" },
      { "a.webp": Buffer.from([0xff, 2]), "index.html": page("<p class='b'>Igual</p>"), "same.html": page('<script src="/assets/x-BBBBBBBB.js"></script>'), "assets/x-BBBBBBBB.js": 'import"./y-BBBBBBBB.js"', "assets/y-BBBBBBBB.js": "b()" },
    );
    expect(result).toEqual({ changes: [], media: [{ file: "a.webp", state: "changed" }], silent: [{ file: "assets/y.js", state: "changed", code: true }, { file: "index.html", state: "changed" }] });
    const html = render(result, { published: "https://old/", candidate: "https://new/" });
    expect(html).toContain("No cambia ninguna frase");
    expect(html).toContain('<a href="https://old/a.webp">antes</a> <a href="https://new/a.webp">ahora</a>');
  });

  it("shows a text as it is typed, so it cannot hide itself or others in the list", () => {
    const html = render(compare({ "llms.txt": "a b\n" }, { "llms.txt": "a b\n</ul><!-- gra\u200btis\n" }));
    expect(html).toContain("&lt;/ul&gt;&lt;!-- gra[U+200B]tis");
  });
});
