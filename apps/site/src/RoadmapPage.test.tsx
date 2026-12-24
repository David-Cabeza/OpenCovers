import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import RoadmapPage from "./RoadmapPage";
import { commitments, datesNote, notPlanned, orderedCommitments, queue, work } from "./roadmap-data";
import { siteFileExists } from "./test-site";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

describe("roadmap page", () => {
  it("prints every area of status.json in the today table, with its date", () => {
    const status = JSON.parse(read("status.json")) as { updatedAt: string; areas: { es: { area: string } }[] };
    const { container } = render(<RoadmapPage />);
    const rows = [...container.querySelectorAll("table.today tbody th")].map((th) => th.textContent);
    expect(rows).toEqual(status.areas.map((a) => a.es.area));
    const [, , d] = status.updatedAt.split("-").map(Number);
    expect(container.querySelector("#donde-estamos-hoy summary")?.textContent).toContain(`${d} de`);
  });

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ stargazers_count: 42 }))),
    );
  });

  it("renders the whole roadmap with the nav marked as current", () => {
    const { container } = render(<RoadmapPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Hoja de ruta" })).toBeInTheDocument();
    for (const id of ["hoja-de-ruta", "locales-fundadores"]) {
      expect(container.querySelector(`#${id}`), id).not.toBeNull();
    }
    for (const name of ["La Prueba del Doble", "Primer Servicio", "Sin el Autor"]) {
      expect(screen.getByRole("heading", { name }), name).toBeInTheDocument();
    }
    const current = container.querySelectorAll("header a[aria-current='page']");
    expect(current.length).toBeGreaterThan(0);
    for (const a of current) expect(a).toHaveAttribute("href", "/hoja-de-ruta/");
    // The nav is the same on every page.
    expect(container.querySelector("header a[href='/restaurantes/']")).not.toBeNull();
  });

  it("prints every not-planned item whole, also the ones with a single sentence", () => {
    const { container } = render(<RoadmapPage />);
    const shown = Array.from(container.querySelectorAll("li")).map((li) => li.textContent?.replace(/\s+/g, " ").trim());
    for (const item of notPlanned) expect(shown, item).toContain(item.replace(/\s+/g, " "));
  });

  it("has an in-page index with one link per target, every href pointing at an id on the page", () => {
    const { container } = render(<RoadmapPage />);
    const nav = screen.getByRole("navigation", { name: "En esta página" });
    const hrefs = [...nav.querySelectorAll("a")].map((a) => a.getAttribute("href")!);
    expect(hrefs).toEqual([
      "#el-cuadro",
      ...orderedCommitments.map((c) => `#${c.id.toLowerCase()}`),
      "#hitos", "#trabajo", "#puerta-del-sabado", "#donde-estamos-hoy", "#no-haremos", "#locales-fundadores",
    ]);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const h of hrefs) expect(container.querySelector(h), h).not.toBeNull();
    expect(container.querySelectorAll("h1")).toHaveLength(1);
  });

  it("links only to site pages that exist", () => {
    const { container } = render(<RoadmapPage />);
    const paths = [...container.querySelectorAll("a, img, source")]
      .map((el) => el.getAttribute("href") ?? el.getAttribute("src") ?? "")
      .filter((p) => p.startsWith("/") && p !== "/")
      .map((p) => p.split("#")[0])
      .filter(Boolean);
    expect(paths).toContain("/hoja-de-ruta/");
    for (const p of paths) expect(siteFileExists(p), p).toBe(true);
  });

  it("shows every commitment in the order of work, the counters at zero and the rule that cuts stay visible", () => {
    const { container } = render(<RoadmapPage />);
    const rows = [...container.querySelectorAll("table.commit tbody tr")];
    expect(rows.map((r) => r.id)).toEqual(orderedCommitments.map((c) => c.id.toLowerCase()));
    expect(queue.slice(0, 3)).toEqual(["C1", "C3", "C5"]);
    expect(new Set(orderedCommitments).size).toBe(commitments.length);
    for (const w of work) expect(commitments.map((c) => c.id)).toContain(w.commitment);
    expect(commitments.map((c) => c.id)).toEqual(Array.from({ length: 10 }, (_, i) => `C${i + 1}`));
    for (const c of commitments) {
      const row = container.querySelector(`#${c.id.toLowerCase()}`)!;
      expect(row.textContent).toContain(c.title);
      expect(row.textContent).toContain(c.state);
      expect(row.textContent).toContain(c.measure);
    }
    const counts = [...container.querySelectorAll(".counters li")].map((li) => li.querySelector(".v")?.textContent);
    expect(counts).toEqual(["0", "0", "0"]);
    expect(screen.getByText(/0 de 10/)).toBeInTheDocument();
    expect(screen.getByText(/solo se recorta o se retira aquí, a la vista/)).toBeInTheDocument();
    expect(container.querySelector("table.commit caption")).not.toBeNull();
    for (const th of container.querySelectorAll("table.commit thead th")) expect(th).toHaveAttribute("scope", "col");
  });

  it("says in view that the dates were removed, and links to the dated version", () => {
    const { container } = render(<RoadmapPage />);
    const note = container.querySelector(".dates-note")!;
    expect(note.textContent).toContain(datesNote.title);
    expect(note.closest("details")).toBeNull();
    expect(note.querySelector("a")!.getAttribute("href")).toBe(datesNote.href);
  });

  it("states no target date or deadline", () => {
    const deadline = /202[789]|trimestre|quarter|\b(antes del|a|desde el|hasta el) \d{1,2} de [a-z]+|\b\d{1,2} (ene|feb|mar|abr|jun|jul|ago|sep|oct|nov|dic)\b|\b(by|before|until|from) \d{1,2} (January|March|April|May|June|July|September|December)\b/i;
    const { container } = render(<RoadmapPage />);
    for (const el of container.querySelectorAll(".amend, .dates-note")) el.remove();
    expect(container.textContent).not.toMatch(deadline);
    for (const file of ["../../ROADMAP.md", "public/en/index.html", "public/llms.txt", "hoja-de-ruta/index.html"]) {
      expect(read(file), file).not.toMatch(deadline);
    }
  });

  it("marks a commitment as done only with proof, and never drops a commitment", () => {
    for (const c of commitments.filter((x) => x.state === "cumplido")) {
      expect(c.evidence.length, c.id).toBeGreaterThan(0);
      for (const e of c.evidence) expect(e.href, c.id).toMatch(/^https:\/\//);
    }
  });

  it("collects no personal data in the founding venues section and offers one prepared message", () => {
    const { container } = render(<RoadmapPage />);
    const section = container.querySelector("#locales-fundadores")!;
    expect(section.querySelector("form, input, textarea")).toBeNull();
    const links = [...section.querySelectorAll("a[href^='mailto:']")];
    expect(links).toHaveLength(1);
    const href = links[0].getAttribute("href")!;
    expect(href.startsWith("mailto:locales@opencovers.dev?subject=")).toBe(true);
    expect(decodeURIComponent(href)).toContain("Nombre del local y ciudad");
  });
});

describe("entry pages", () => {
  const entries = ["hoja-de-ruta/index.html", "brigada/index.html", "restaurantes/index.html"];
  const csp = (html: string) => html.match(/<meta http-equiv="Content-Security-Policy"[^>]*>/)?.[0];
  const inline = (html: string) => html.match(/<script>[^<]*<\/script>/)?.[0];

  it("carry the same CSP and the same inline script, so one hash covers both", () => {
    const [home, ...others] = entries.map(read);
    expect(csp(home)).toBeDefined();
    expect(inline(home)).toBeDefined();
    for (const html of others) {
      expect(csp(html)).toBe(csp(home));
      expect(inline(html)).toBe(inline(home));
    }
  });

  it("gives the roadmap page its own canonical URL and no language alternates", () => {
    const html = read("hoja-de-ruta/index.html");
    expect(html).toContain('<html lang="es">');
    expect(html).toContain('<link rel="canonical" href="https://opencovers.dev/hoja-de-ruta/" />');
    expect(html).toContain('<meta property="og:url" content="https://opencovers.dev/hoja-de-ruta/" />');
    expect(html).not.toContain("hreflang");
    expect(html).toContain("<title>Hoja de ruta · OpenCovers</title>");
  });

  it("lists the roadmap page in the sitemap, the Vite inputs and the prerender list", () => {
    expect(read("public/sitemap.xml")).toContain("<loc>https://opencovers.dev/hoja-de-ruta/</loc>");
    expect(read("vite.config.ts")).toContain("hoja-de-ruta/index.html");
    expect(read("scripts/pages.mjs")).toContain("hoja-de-ruta/index.html");
  });

  it("lists the Brigada page in the sitemap, the Vite inputs and the prerender list, with its own canonical", () => {
    expect(read("public/sitemap.xml")).toContain("<loc>https://opencovers.dev/brigada/</loc>");
    expect(read("vite.config.ts")).toContain("brigada/index.html");
    expect(read("scripts/pages.mjs")).toContain("brigada/index.html");
    const html = read("brigada/index.html");
    expect(html).toContain('<link rel="canonical" href="https://opencovers.dev/brigada/" />');
    expect(html).toContain('<meta property="og:url" content="https://opencovers.dev/brigada/" />');
    expect(html).not.toContain("hreflang");
  });

  it("has one h1 and never skips a heading level", () => {
    const { container } = render(<RoadmapPage />);
    const levels = [...container.querySelectorAll("h1, h2, h3, h4, h5, h6")].map((h) => Number(h.tagName[1]));
    expect(levels.filter((l) => l === 1)).toHaveLength(1);
    expect(levels[0]).toBe(1);
    levels.forEach((l, i) => {
      if (i > 0) expect(l, `heading ${i} jumps from h${levels[i - 1]} to h${l}`).toBeLessThanOrEqual(levels[i - 1] + 1);
    });
  });
});
