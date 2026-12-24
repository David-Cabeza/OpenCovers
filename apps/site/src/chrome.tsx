import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import demo from "../demo.json";
import nav from "./nav.json";
import { REPO } from "./brigada-data";

const REPO_API = "https://api.github.com/repos/David-Cabeza/OpenCovers";
// The hosted demo (ADR-0022). Empty hides every demo link. Set `url` in apps/site/demo.json once the demo is live.
export const DEMO_URL: string = demo.url;

/* Sub-block headings keep the level they have on the home, under a section h2. A page whose title is an h1 sets the shift to 1 so no level is skipped.
   The CSS selects on data-lv (the home level), not on the tag. */
export const HeadingShift = createContext(0);
export function H({ n, children }: { n: 3 | 4; children: ReactNode }) {
  const Tag = `h${n - useContext(HeadingShift)}` as "h2" | "h3" | "h4";
  return <Tag data-lv={n}>{children}</Tag>;
}

/* One header for every content section: an optional eyebrow (a nav label) and the heading. The page title stays an h1. */
export function SectionHead({ id, eyebrow, Title = "h2", children }: { id?: string; eyebrow?: string; Title?: "h1" | "h2"; children: ReactNode }) {
  return (
    <div className="sh">
      {eyebrow && <p className="eyebrow">{eyebrow}</p>}
      <Title id={id}>{children}</Title>
    </div>
  );
}


/* Live star count from the public GitHub API. Nothing is stored in the visitor's browser:
   the buttons that mount together share one request, and the count lives in memory only.
   The button still works as a plain link if the request fails or is rate-limited. */
let starsInFlight: Promise<number | null> | null = null;

function fetchStars(): Promise<number | null> {
  starsInFlight ??= fetch(REPO_API, { headers: { Accept: "application/vnd.github+json" } })
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((j) => (typeof j.stargazers_count === "number" ? (j.stargazers_count as number) : null))
    .catch(() => null)
    .finally(() => {
      starsInFlight = null;
    });
  return starsInFlight;
}

function useStars() {
  const [stars, setStars] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    fetchStars().then((n) => {
      if (alive) setStars(n);
    });
    return () => {
      alive = false;
    };
  }, []);
  return stars;
}

const fmtStars = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

export function GithubButton() {
  const stars = useStars();
  return (
    <a className="cta ghbtn" href={REPO} aria-label={stars ? `GitHub, ${stars} estrellas` : "GitHub"}>
      <svg viewBox="0 0 16 16" width={18} height={18} fill="currentColor" aria-hidden>
        <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27s-1.36.09-2 .27c-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
      </svg>
      GitHub
      {!!stars && <span className="stars">★ {fmtStars(stars)}</span>}
    </a>
  );
}

/** The same header on every page. `page` marks the current one. */
export function Nav({ page = "home" }: { page?: "home" | "roadmap" | "brigada" | "restaurantes" }) {
  const here = { home: "", roadmap: "/hoja-de-ruta/", brigada: "/brigada/", restaurantes: "/restaurantes/" }[page];
  const link = ([href, label]: string[], className?: string) => (
    <a key={href} href={href} className={className} aria-current={href === here ? "page" : undefined}>{label}</a>
  );
  const sections = nav.sections.map((s) => link(s));
  const cloud = link(nav.cloud, "cta cloudbtn");
  return (
    <header className="bar">
      <a href={nav.home} className="brand" aria-label="OpenCovers, inicio">
        <img src="/mark.svg" alt="" width={28} height={28} />
        OpenCovers
      </a>
      <nav className="links" aria-label="Secciones">{sections}</nav>
      <div className="barcta">
        {cloud}
        <GithubButton />
        {DEMO_URL && <a className="godemo" href={DEMO_URL}>Probar la demo</a>}
      </div>
      <details className="menu">
        <summary>Menú</summary>
        <nav aria-label="Secciones">
          {sections}
          {cloud}
          <GithubButton />
        </nav>
      </details>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="foot">
      {nav.footer.map(([href, label]) => <a key={href} href={href}>{label}</a>)}
    </footer>
  );
}
