// The header and footer of the hand-written pages in public/ (English page, 404 and legal pages), so they live in the
// same shell as the React pages. The build replaces the two markers; shell.test.mjs keeps the links equal to chrome.tsx.
import site from "../src/nav.json" with { type: "json" };

const REPO = "https://github.com/David-Cabeza/OpenCovers";

export const NAV_MARKER = "<!--shell:nav-->";
export const FOOTER_MARKER = "<!--shell:footer-->";

const link = ([href, label]) => `<a href="${href}">${label}</a>`;
const mark = '<svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27s-1.36.09-2 .27c-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>';

const text = {
  es: { skip: "Saltar al contenido", sections: "Secciones", menu: "Menú", demo: "Probar la demo", home: [site.home, "OpenCovers, inicio"], nav: site.sections },
  en: {
    skip: "Skip to content",
    sections: "Sections",
    menu: "Menu",
    demo: "Try the demo",
    home: ["/en/", "OpenCovers, home"],
    nav: [["/restaurantes/", "For restaurants (ES)"], ["/hoja-de-ruta/", "Roadmap (ES)"], ["/brigada/", "Contribute (ES)"], [`${REPO}/blob/main/docs/contract/openapi.yaml`, "API contract"]],
  },
};

export const FOOTER_LINKS = site.footer;

export function nav(lang, demoUrl) {
  const t = text[lang];
  const items = t.nav.map(link).join("");
  const github = `<a class="cta ghbtn" href="${REPO}">${mark}GitHub<span class="stars" hidden></span></a>`;
  const cloud = lang === "es" ? `<a class="cta cloudbtn" href="${site.cloud[0]}">${site.cloud[1]}</a>` : "";
  const demo = demoUrl ? `<a class="godemo" href="${demoUrl}">${t.demo}</a>` : "";
  return `<a class="skip" href="#contenido">${t.skip}</a>
<header class="bar">
<a href="${t.home[0]}" class="brand" aria-label="${t.home[1]}"><img src="/mark.svg" alt="" width="28" height="28">OpenCovers</a>
<nav class="links" aria-label="${t.sections}">${items}</nav>
<div class="barcta">${cloud}${github}${demo}</div>
<details class="menu"><summary>${t.menu}</summary><nav aria-label="${t.sections}">${items}${cloud}${github}</nav></details>
</header>`;
}

export function footer() {
  return `<footer class="foot">${FOOTER_LINKS.map(link).join("")}</footer>`;
}

export function applyShell(html, demoUrl, file) {
  for (const marker of [NAV_MARKER, FOOTER_MARKER]) {
    if (!html.includes(marker)) throw new Error(`prerender: ${marker} not found in dist/${file}`);
  }
  const lang = /<html lang="en">/.test(html) ? "en" : "es";
  return html.replace(NAV_MARKER, () => nav(lang, demoUrl)).replace(FOOTER_MARKER, () => footer());
}

export const shellPages = ["en/index.html", "404.html", "privacidad.html", "condiciones.html", "aviso-legal.html", "contacto.html"];
