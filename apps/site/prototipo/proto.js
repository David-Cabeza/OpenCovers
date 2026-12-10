import data from "../features.json";
import status from "../status.json";
import { faqs } from "../src/App";

const calm = matchMedia("(prefers-reduced-motion: reduce)");

// Chapter 1: eight seats around the table fill up as the visitor scrolls.
const svg = document.querySelector(".table");
const NS = "http://www.w3.org/2000/svg";
const el = (name, attrs) => {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return svg.appendChild(n);
};
el("circle", { cx: 300, cy: 300, r: 168, class: "top" });
const seats = Array.from({ length: 8 }, (_, i) => {
  const t = `rotate(${i * 45} 300 300)`;
  el("rect", { x: 252, y: 50, width: 96, height: 54, rx: 18, class: "chair", transform: t });
  return {
    plate: el("circle", { cx: 300, cy: 184, r: 27, class: "plate", transform: t }),
    diner: el("circle", { cx: 300, cy: 70, r: 34, class: "diner", transform: t }),
  };
});

const scene = document.querySelector("[data-scene]");
let queued = false;
function draw() {
  queued = false;
  const span = scene.offsetHeight - innerHeight;
  const p = calm.matches || span <= 0 ? 1 : Math.min(1, Math.max(0, scrollY / span));
  const n = Math.round(p * seats.length);
  seats.forEach((s, i) => {
    s.plate.classList.toggle("on", i < n);
    s.diner.classList.toggle("on", i < n);
  });
}
addEventListener("scroll", () => queued || (queued = true, requestAnimationFrame(draw)), { passive: true });
addEventListener("resize", draw);
draw();

// One panel per chapter of features.json: pick a feature, watch it. A finished clip moves on to the next one.
const make = (tag, props = {}, ...children) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...children);
  return n;
};
const narrow = matchMedia("(max-width: 860px)");
const states = { works: "Funciona", preview: "En pruebas" };

for (const chapter of data.chapters) {
  const features = data.features.filter((f) => f.chapter === chapter.id);
  const video = make("video", { muted: true, playsInline: true, preload: "none" });
  const toggle = make("button", { type: "button", className: "toggle" });
  const code = make("ol", { className: "session" });
  let current = 0;
  let visible = false;
  let stopped = calm.matches;
  const play = () => visible && !stopped && video.getAttribute("src") && video.play().catch(() => {});
  const items = features.map((f, i) => {
    const button = make("button", { type: "button" }, make("span", { textContent: f.title }), make("small", { textContent: states[f.state], className: f.state }));
    button.addEventListener("click", () => (show(i), play()));
    const detail = make("p", { textContent: f.text });
    if (f.note) detail.append(make("em", { textContent: f.note }));
    return { button, detail, li: make("li", {}, button, detail) };
  });
  const show = async (i) => {
    current = i;
    const f = features[i];
    const isCode = f.kind === "code";
    code.hidden = !isCode;
    video.hidden = toggle.hidden = isCode;
    if (isCode) {
      video.pause();
      video.removeAttribute("src");
      code.setAttribute("aria-label", f.alt);
    } else {
      const file = `/features/${f.id}${narrow.matches ? ".m" : ""}`;
      video.poster = `${file}.webp`;
      video.src = `${file}.mp4`;
      video.setAttribute("aria-label", f.alt);
    }
    items.forEach((item, n) => {
      item.button.setAttribute("aria-pressed", String(n === i));
      item.detail.hidden = n !== i;
    });
    if (!isCode) return;
    const lines = await (await fetch(`/features/${f.id}.json`)).json();
    if (current !== i) return;
    code.replaceChildren(...lines.map((l) => make("li", { className: l.from },
      make("strong", { textContent: l.from === "agent" ? "El agente pide" : "El motor responde" }),
      make("code", { textContent: l.text }))));
  };
  const label = () => (toggle.textContent = video.paused ? "Reproducir" : "Pausar");
  video.addEventListener("play", label);
  video.addEventListener("pause", label);
  video.addEventListener("ended", () => (show((current + 1) % features.length), play()));
  toggle.addEventListener("click", () => {
    stopped = !video.paused;
    video.paused ? video.play() : video.pause();
  });
  show(0);
  label();
  if (chapter.id === "agents")
    document.querySelector("#refusal").addEventListener("click", () => show(features.findIndex((f) => f.id === "agent-refused")));
  document.querySelector(chapter.id === "agents" ? "#dev-panel" : "#panels").append(
    make("article", { className: "panel", id: chapter.id },
      make("div", { className: "panel-copy" },
        make("h3", { textContent: chapter.title }),
        make("p", { textContent: chapter.text }),
        make("ul", { className: "features" }, ...items.map((item) => item.li)),
        chapter.id === "agents"
          ? make("a", { className: "big", href: "https://github.com/David-Cabeza/OpenCovers/tree/main/apps/mcp#readme", textContent: "Conectar mi agente" })
          : make("a", { className: "big", href: "https://demo.opencovers.dev", textContent: "Probarlo en la demo" })),
      make("figure", {}, video, code, toggle)),
  );
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    visible ? play() : video.pause();
  }, { threshold: 0.5 }).observe(video);
}

// Where we are, read from status.json so it never drifts from the rest of the site.
const areas = status.areas.filter((a) => !["operations", "community", "venues"].includes(a.id)).map((a) => a.es);
const first = (text) => text.split(/\.\s/)[0].replace(/\.$/, "");
const list = (key) => make("ul", {}, ...areas.filter((a) => a[key]).map((a) =>
  make("li", {}, make("b", { textContent: `${a.area}. ` }), first(a[key]))));
document.querySelector("#state").append(
  make("div", {}, make("h3", { textContent: "Funciona" }), list("works")),
  make("div", {}, make("h3", { textContent: "En pruebas" }), list("preview")),
  make("details", {}, make("summary", { textContent: "Lo que le falta" }), list("missing")),
);
const { facts } = status;
document.querySelector("#facts").textContent =
  `${facts.conformancePass} de ${facts.conformanceTotal} casos de conformidad pasan y ${facts.conformancePartial} están a medias, con su motivo. ${facts.mcpTools} herramientas MCP.`;
document.querySelector("#updated").textContent = new Intl.DateTimeFormat("es-ES", { dateStyle: "long", timeZone: "UTC" }).format(new Date(status.updatedAt));

for (const f of faqs) {
  document.querySelector("#faq").append(make("details", {}, make("summary", { textContent: f.q }), make("p", { textContent: f.a })));
}
