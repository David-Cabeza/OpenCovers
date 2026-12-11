import data from "../../features.json";
import { motion } from "./motion";
import "./stars";

const calm = matchMedia("(prefers-reduced-motion: reduce)");

// Addresses of the former home that people or other sites may still hold.
const moved = { "#faq": "/estado/#faq", "#estado": "/estado/", "#locales-fundadores": "/hoja-de-ruta/#locales-fundadores" };
const old = location.pathname === "/" && (moved[location.hash] ?? (/^#c([1-9]|10)$/.test(location.hash) ? `/hoja-de-ruta/${location.hash}` : null));
if (old) location.replace(old);

// Chapter 1: eight seats around the table fill up as the visitor scrolls.
const svg = document.querySelector(".table");
const NS = "http://www.w3.org/2000/svg";
const el = (name, attrs) => {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return svg.appendChild(n);
};
if (svg) el("circle", { cx: 300, cy: 300, r: 168, class: "top" });
const seats = Array.from({ length: svg ? 8 : 0 }, (_, i) => {
  const t = `rotate(${i * 45} 300 300)`;
  el("rect", { x: 252, y: 50, width: 96, height: 54, rx: 18, class: "chair", transform: t });
  return {
    plate: el("circle", { cx: 300, cy: 184, r: 27, class: "plate", transform: t }),
    diner: el("circle", { cx: 300, cy: 70, r: 34, class: "diner", transform: t }),
  };
});

// One panel per chapter of features.json: pick a feature, watch it. A finished clip moves on to the next one.
const make = (tag, props = {}, ...children) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...children);
  return n;
};
const narrow = matchMedia("(max-width: 860px)");
const states = { works: "Funciona", preview: "En pruebas" };

for (const chapter of data.chapters) {
  const target = document.querySelector(chapter.id === "agents" ? "#dev-panel" : "#panels");
  if (!target) continue;
  const features = data.features.filter((f) => f.chapter === chapter.id);
  const video = make("video", { muted: true, playsInline: true, preload: "none" });
  const toggle = make("button", { type: "button", className: "toggle" });
  const code = make("ol", { className: "session" });
  let current = 0;
  let visible = false;
  let stopped = calm.matches;
  const play = () => visible && !stopped && video.getAttribute("src") && video.play().catch(() => {});
  const items = features.map((f, i) => {
    const icon = make("i", { className: f.kind === "code" ? "icon code" : "icon" });
    icon.setAttribute("aria-hidden", "true");
    const button = make("button", { type: "button" }, icon, make("span", { textContent: f.title }), make("small", { textContent: states[f.state], className: f.state }));
    button.addEventListener("click", () => {
      show(i);
      play();
      // On a phone the recording sits above the list, out of sight of the case just pressed.
      if (narrow.matches) (video.hidden ? code : video).scrollIntoView({ block: "nearest", behavior: calm.matches ? "auto" : "smooth" });
    });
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
      item.li.style.setProperty("--played", 0);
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
  // The bar under the chosen case follows its recording.
  video.addEventListener("timeupdate", () => items[current].li.style.setProperty("--played", video.currentTime / video.duration || 0));
  video.addEventListener("play", label);
  video.addEventListener("pause", label);
  video.addEventListener("ended", () => (show((current + 1) % features.length), play()));
  toggle.addEventListener("click", () => {
    stopped = !video.paused;
    video.paused ? video.play() : video.pause();
  });
  show(0);
  label();
  // The build lists the cases as plain text for readers without scripts; the panel replaces it.
  target.querySelector(".plain")?.remove();
  if (chapter.id === "agents" && location.hash === "#rechazo") {
    show(features.findIndex((f) => f.id === "agent-refused"));
    target.scrollIntoView();
  }
  target.append(
    make("article", { className: "panel", id: chapter.id },
      make("div", { className: "panel-copy" },
        make("h3", { textContent: chapter.title }),
        make("p", { textContent: chapter.text }),
        make("p", { className: "hint", textContent: `${features.length} casos. Pulsa uno para ${chapter.id === "agents" ? "ver la petición y la respuesta" : "verlo en la aplicación"}.` }),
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

motion(seats);

// Panels arrive after the browser tried to follow the address, so follow it again.
if (location.hash.length > 1 && location.hash !== "#rechazo") document.getElementById(location.hash.slice(1))?.scrollIntoView();
