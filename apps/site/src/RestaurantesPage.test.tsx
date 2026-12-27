import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import RestaurantesPage from "./RestaurantesPage";
import { siteFileExists } from "./test-site";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

describe("restaurants page (OpenCovers Cloud)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ stargazers_count: 42 }))));
  });

  it("has one h1, never skips a heading level and marks the nav as current", () => {
    const { container } = render(<RestaurantesPage />);
    expect(screen.getByRole("heading", { level: 1, name: "OpenCovers Cloud" })).toBeInTheDocument();
    const levels = [...container.querySelectorAll("h1, h2, h3, h4, h5, h6")].map((h) => Number(h.tagName[1]));
    expect(levels.filter((l) => l === 1)).toHaveLength(1);
    expect(levels[0]).toBe(1);
    levels.forEach((l, i) => {
      if (i > 0) expect(l, `heading ${i} jumps from h${levels[i - 1]} to h${l}`).toBeLessThanOrEqual(levels[i - 1] + 1);
    });
    const current = container.querySelectorAll("header a[aria-current='page']");
    expect(current.length).toBeGreaterThan(0);
    for (const a of current) expect(a).toHaveAttribute("href", "/restaurantes/");
  });

  it("states where the product stands and states no price, no 24/7 and no availability percentage", () => {
    const { container } = render(<RestaurantesPage />);
    const text = container.textContent ?? "";
    expect(text).toContain("OpenCovers está en pre-alfa");
    expect(text).toContain("ni es para el servicio de esta noche");
    expect(text).toContain("hasta tres restaurantes");
    expect(text).not.toMatch(/24\s*\/\s*7|24 horas|99[,.]\d* ?%|\d+\s?(€|euros)/i);
  });

  it("links the three draft legal templates and says what the subprocessors see, without promising compliance", () => {
    const { container } = render(<RestaurantesPage />);
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");
    for (const f of ["contrato-encargo-tratamiento", "subencargados", "procedimiento-violaciones-seguridad"]) {
      expect(hrefs.some((h) => h.endsWith(`/docs/legal/${f}.md`)), f).toBe(true);
    }
    const text = container.textContent ?? "";
    expect(text).toContain("sin otra empresa en medio que pueda leerlas");
    expect(text).not.toContain("Cloudflare");
    expect(text).toMatch(/no los ha revisado un abogado/i);
    expect(text).not.toMatch(/cumpl(e|imos) (con )?(el )?(RGPD|la ley)/i);
  });

  it("collects no personal data and offers one prepared message", () => {
    const { container } = render(<RestaurantesPage />);
    expect(container.querySelector("form, input, textarea")).toBeNull();
    const links = [...container.querySelectorAll("a[href^='mailto:']")];
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")!.startsWith("mailto:locales@opencovers.dev?subject=")).toBe(true);
  });

  it("links only to site pages that exist", () => {
    const { container } = render(<RestaurantesPage />);
    const paths = [...container.querySelectorAll("a, img, source")]
      .map((el) => el.getAttribute("href") ?? el.getAttribute("src") ?? "")
      .filter((p) => p.startsWith("/") && p !== "/");
    for (const p of paths) expect(siteFileExists(p.split("#")[0]), p).toBe(true);
  });

  it("is in the sitemap, the Vite inputs and the prerender list, with its own canonical and no language alternates", () => {
    expect(read("public/sitemap.xml")).toContain("<loc>https://opencovers.dev/restaurantes/</loc>");
    expect(read("vite.config.ts")).toContain("restaurantes/index.html");
    expect(read("scripts/pages.mjs")).toContain("restaurantes/index.html");
    const html = read("restaurantes/index.html");
    expect(html).toContain('<link rel="canonical" href="https://opencovers.dev/restaurantes/" />');
    expect(html).toContain('<meta property="og:url" content="https://opencovers.dev/restaurantes/" />');
    expect(html).not.toContain("hreflang");
  });
});
