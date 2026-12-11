import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error -- plain script, shared with the build
import { applyShell } from "../scripts/shell.mjs";
// @ts-expect-error -- plain script, shared with the build
import { fillStory, storyPages } from "../scripts/story-html.mjs";
import { Nav } from "./chrome";
import faqs from "./faqs.json";
import { siteFileExists } from "./test-site";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");
const demo = "https://demo.opencovers.dev";
const built = (file: string) => new DOMParser().parseFromString(applyShell(fillStory(read(file)), demo, file), "text/html");

describe("story pages", () => {
  it.each(storyPages as string[])("%s has one h1, its own address and no marker left", (file) => {
    const doc = built(file);
    expect(doc.querySelectorAll("h1")).toHaveLength(1);
    const url = `https://opencovers.dev/${file.replace("index.html", "")}`;
    expect(doc.querySelector("link[rel=canonical]")!.getAttribute("href")).toBe(url);
    expect(doc.querySelector("meta[name=description]")!.getAttribute("content")!.length).toBeGreaterThan(50);
    expect(doc.querySelector("meta[name=robots]")).toBeNull();
    expect(read("public/sitemap.xml")).toContain(`<loc>${url}</loc>`);
    expect(doc.body.innerHTML).not.toMatch(/<!--(features|state|faq|facts|updated|shell)/);
  });

  it.each(storyPages as string[])("%s links only to pages, files and README headings that exist", (file) => {
    const slugs = [...read("../../README.md").matchAll(/^#{1,6} (.+)$/gm)].map((m) =>
      m[1].toLowerCase().replace(/[^\p{L}\p{N} -]/gu, "").replace(/ /g, "-"),
    );
    for (const el of built(file).querySelectorAll("a, img")) {
      const to = el.getAttribute("href") ?? el.getAttribute("src") ?? "";
      if (to.startsWith("/") && to !== "/") expect(siteFileExists(to), to).toBe(true);
      if (to.startsWith("https://github.com/David-Cabeza/OpenCovers#")) expect(slugs).toContain(to.split("#")[1]);
    }
  });

  it("writes the answers, the status and the cases into the HTML", () => {
    const estado = built("estado/index.html");
    expect(estado.querySelectorAll("#faq details")).toHaveLength(faqs.length);
    expect(estado.querySelector("#state")!.textContent).toContain("En pruebas");
    const status = JSON.parse(read("status.json"));
    expect(built("desarrolladores/index.html").querySelector(".lead")!.textContent).toContain(
      `${status.facts.conformancePass} de ${status.facts.conformanceTotal}`,
    );
    const features = JSON.parse(read("features.json"));
    const text = built("funciones/index.html").body.textContent! + built("desarrolladores/index.html").body.textContent!;
    for (const f of features.features) expect(text).toContain(f.title);
  });

  it("points at the demo of demo.json", () => {
    expect(JSON.parse(read("demo.json")).url).toBe(demo);
  });
});

describe("header", () => {
  const stubStars = (n: number) =>
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ stargazers_count: n }))));

  it("makes one request for both GitHub buttons and stores nothing in the browser", async () => {
    stubStars(2);
    render(<Nav />);
    await waitFor(() => expect(screen.getAllByRole("link", { name: "GitHub, 2 estrellas" })).toHaveLength(2));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);
  });

  it("shows only the label when the repository has no stars", async () => {
    stubStars(0);
    const { container } = render(<Nav />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container.querySelector(".stars")).toBeNull();
  });
});

describe("custom domain", () => {
  it("keeps CNAME pointing at opencovers.dev", () => {
    const cname = readFileSync(resolve(process.cwd(), "public/CNAME"), "utf8");
    expect(cname.trim()).toBe("opencovers.dev");
  });
});

describe("discoverability", () => {
  const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

  it("ships an English page with canonical and hreflang alternates", () => {
    const html = read("public/en/index.html");
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<link rel="canonical" href="https://opencovers.dev/en/" />');
    expect(html).toMatch(/<title>[^<]+<\/title>/);
    expect(html).toMatch(/<meta\s+name="description"/);
    for (const page of [html, read("index.html")]) {
      expect(page).toContain('hreflang="es" href="https://opencovers.dev/"');
      expect(page).toContain('hreflang="en" href="https://opencovers.dev/en/"');
      expect(page).toContain('hreflang="x-default" href="https://opencovers.dev/"');
    }
  });

  it("lists the English page in the sitemap and lets robots crawl everything", () => {
    expect(read("public/sitemap.xml")).toContain("<loc>https://opencovers.dev/en/</loc>");
    expect(read("public/robots.txt")).toMatch(/^Allow: \/$/m);
  });

  it("publishes an llms.txt whose links are absolute https URLs or existing paths", () => {
    const text = read("public/llms.txt");
    expect(text.startsWith("# OpenCovers\n")).toBe(true);
    expect(text).toMatch(/^> .+/m);
    const urls = [...text.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);
    expect(urls.length).toBeGreaterThan(5);
    expect(urls).toContain("https://opencovers.dev/en/");
    for (const url of urls) {
      if (url.startsWith("https://")) continue;
      expect(url.startsWith("/"), url).toBe(true);
      expect(existsSync(resolve(process.cwd(), "public", url.slice(1))), url).toBe(true);
    }
  });

  it("points every repository doc link at a file that exists", () => {
    const base = "https://github.com/David-Cabeza/OpenCovers/";
    const text = read("public/llms.txt") + read("public/en/index.html");
    const links = [...text.matchAll(/https:\/\/github\.com\/David-Cabeza\/OpenCovers\/(?:blob|tree)\/main\/([^)"\s]+)/g)];
    expect(links.length).toBeGreaterThan(5);
    for (const [, path] of links) {
      expect(existsSync(resolve(process.cwd(), "../..", path)), base + path).toBe(true);
    }
  });
});
