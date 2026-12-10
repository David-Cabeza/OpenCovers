// The header and footer of the hand-written pages in public/ (English page, 404 and legal pages), so they live in the
// same shell as the React pages. The build replaces the two markers; shell.test.mjs keeps the links equal to chrome.tsx.
const REPO = "https://github.com/David-Cabeza/OpenCovers";

export const NAV_MARKER = "<!--shell:nav-->";
export const FOOTER_MARKER = "<!--shell:footer-->";

const link = ([href, label]) => `<li><a href="${href}">${label}</a></li>`;

const text = {
  es: {
    skip: "Saltar al contenido",
    sections: "Secciones",
    menu: "Menú",
    demo: "Probar la demo",
    home: ["/", "OpenCovers, inicio"],
    nav: [["/restaurantes/", "Para restaurantes"], ["/hoja-de-ruta/", "Hoja de ruta"], ["/brigada/", "La Brigada"], [`${REPO}/blob/main/docs/contract/openapi.yaml`, "Contrato"]],
    who: "Motor de reservas open source para restaurantes, y OpenCovers Cloud para quien no quiere montarlo. Pre-alfa.",
  },
  en: {
    skip: "Skip to content",
    sections: "Sections",
    menu: "Menu",
    demo: "Try the demo",
    home: ["/en/", "OpenCovers, home"],
    nav: [["/restaurantes/", "For restaurants (ES)"], ["/hoja-de-ruta/", "Roadmap (ES)"], ["/brigada/", "Contribute (ES)"], [`${REPO}/blob/main/docs/contract/openapi.yaml`, "API contract"]],
    who: "Open source reservation engine for restaurants, and OpenCovers Cloud for those who would rather not run it. Pre-alpha.",
  },
};

export const FOOTER_LINKS = [
  [[REPO, "Repositorio"], [`${REPO}/issues`, "Incidencias"], ["/restaurantes/", "OpenCovers Cloud"], ["/contacto.html", "Contacto"]],
  [[`${REPO}/blob/main/CONTRIBUTING.md`, "Contribuir"], ["/brigada/", "La Brigada"], ["/hoja-de-ruta/", "Hoja de ruta"], ["/hoja-de-ruta/#locales-fundadores", "Locales fundadores"]],
  [[`${REPO}/blob/main/LICENSE`, "Apache-2.0"], ["/privacidad.html", "Privacidad"], ["/condiciones.html", "Condiciones"], ["/aviso-legal.html", "Aviso legal"], ["/aviso-legal.html#cookies", "Cookies"], ["/en/", "English"]],
];

export function nav(lang, demoUrl) {
  const t = text[lang];
  const items = t.nav.map(link).join("");
  const demo = demoUrl ? `<a class="btn accent navdemo" href="${demoUrl}">${t.demo}</a>` : "";
  return `<a class="skip" href="#contenido">${t.skip}</a>
<header class="nav"><div class="in">
<a href="${t.home[0]}" class="brand" aria-label="${t.home[1]}"><img src="/mark.svg" alt="" width="30" height="30">OpenCovers</a>
<nav class="sections" aria-label="${t.sections}"><ul class="links">${items}</ul><details class="menu"><summary>${t.menu}</summary><ul>${items}</ul></details></nav>
<div class="navacts">${demo}<a class="btn" href="${REPO}">GitHub</a></div>
</div></header>`;
}

export function footer(lang) {
  return `<footer class="foot">
<div class="mark" role="img" aria-label="OpenCovers"><img src="/mark.svg" alt="" width="72" height="72"><span aria-hidden="true">OpenCovers</span></div>
<div class="cols">${FOOTER_LINKS.map((col) => `<ul>${col.map(link).join("")}</ul>`).join("")}<p class="who">${text[lang].who}</p></div>
<div class="last"><span>© OpenCovers</span></div>
</footer>`;
}

export function applyShell(html, demoUrl, file) {
  for (const marker of [NAV_MARKER, FOOTER_MARKER]) {
    if (!html.includes(marker)) throw new Error(`prerender: ${marker} not found in dist/${file}`);
  }
  const lang = /<html lang="en">/.test(html) ? "en" : "es";
  return html.replace(NAV_MARKER, () => nav(lang, demoUrl)).replace(FOOTER_MARKER, () => footer(lang));
}

export const shellPages = ["en/index.html", "404.html", "privacidad.html", "condiciones.html", "aviso-legal.html", "contacto.html"];
