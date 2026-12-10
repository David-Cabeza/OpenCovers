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

// Demo panel: plays while on screen, stays paused after a manual pause, never starts with reduced motion.
const video = document.querySelector("video");
const button = document.querySelector(".toggle");
let stopped = false;
const label = () => (button.textContent = video.paused ? "Reproducir" : "Pausar");
video.addEventListener("play", label);
video.addEventListener("pause", label);
button.addEventListener("click", () => {
  stopped = !video.paused;
  video.paused ? video.play() : video.pause();
});
new IntersectionObserver(([e]) => {
  if (!e.isIntersecting) video.pause();
  else if (!stopped && !calm.matches) video.play().catch(() => {});
}, { threshold: 0.5 }).observe(video);
