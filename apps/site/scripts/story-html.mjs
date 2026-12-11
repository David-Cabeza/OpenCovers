// The parts of the story pages that come from data, written into the HTML so they are read without scripts.
import features from "../features.json" with { type: "json" };
import faqs from "../src/faqs.json" with { type: "json" };
import status from "../status.json" with { type: "json" };

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const cases = (id) =>
  features.chapters
    .filter((c) => (id ? c.id === id : c.id !== "agents"))
    .map((c) => `<div class="plain"><h2>${esc(c.title)}</h2><p>${esc(c.text)}</p><ul>${features.features
      .filter((f) => f.chapter === c.id)
      .map((f) => `<li><b>${esc(f.title)}.</b> ${esc(f.text)}</li>`)
      .join("")}</ul></div>`)
    .join("");

const areas = status.areas.filter((a) => !["operations", "community", "venues"].includes(a.id)).map((a) => a.es);
const first = (text) => text.split(/\.\s/)[0].replace(/\.$/, "");
const list = (key) => `<ul>${areas.filter((a) => a[key]).map((a) => `<li><b>${esc(a.area)}.</b> ${esc(first(a[key]))}</li>`).join("")}</ul>`;
const state = () =>
  `<div><h2>Funciona</h2>${list("works")}</div><div><h2>En pruebas</h2>${list("preview")}</div><details><summary>Lo que le falta</summary>${list("missing")}</details>`;

const faq = () => faqs.map((f) => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join("");

const { facts } = status;
const parts = {
  "<!--features-->": () => cases(),
  "<!--features:agents-->": () => cases("agents"),
  "<!--state-->": state,
  "<!--faq-->": faq,
  "<!--facts-->": () => `${facts.conformancePass} de ${facts.conformanceTotal} casos de conformidad pasan y ${facts.conformancePartial} están a medias, con su motivo. ${facts.mcpTools} herramientas MCP.`,
  "<!--updated-->": () => new Intl.DateTimeFormat("es-ES", { dateStyle: "long", timeZone: "UTC" }).format(new Date(status.updatedAt)),
};

export const storyPages = ["index.html", "funciones/index.html", "desarrolladores/index.html", "estado/index.html"];

export const fillStory = (html) => Object.entries(parts).reduce((out, [marker, render]) => out.replace(marker, render), html);
