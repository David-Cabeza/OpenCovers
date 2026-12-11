// Scroll-driven motion. The page is complete without it: everything starts from an offset and ends on the CSS layout,
// and nothing here runs for visitors who ask for reduced motion.
import { animate, backOut, inView, scroll, stagger } from "motion";

const clamp = (n) => Math.min(1, Math.max(0, n));
const out = [0.22, 1, 0.36, 1];

// Where an element sits in the page. offsetTop ignores the transforms being applied here.
const pageTop = (el) => {
  let y = 0;
  for (let n = el; n; n = n.offsetParent) y += n.offsetTop;
  return y;
};
// 0 to 1 while a point of the page travels from `from` to `to`, both fractions of the window height.
const between = (y, from, to) => clamp((scrollY + innerHeight * from - y) / (innerHeight * (from - to)));

export function motion(seats) {
  if (!matchMedia("(prefers-reduced-motion: no-preference)").matches) return;
  const all = (selector) => [...document.querySelectorAll(selector)];
  const one = (selector) => document.querySelector(selector);
  const frames = [];

  // 1. The table fills up and turns while the hero stays pinned.
  const hero = one(".ch-hero");
  if (hero) {
    animate(".ch-hero .copy > *", { y: [40, 0], opacity: [0, 1] }, { duration: 0.7, ease: out, delay: stagger(0.08) });
    const table = one(".table");
    animate(table, { scale: [0.7, 1], rotate: [-30, 0], opacity: [0, 1] }, { duration: 0.9, ease: backOut });
    // The seats are SVG circles placed by a transform attribute, so they grow by radius.
    frames.push(() => {
      const p = clamp((scrollY - pageTop(hero)) / (hero.offsetHeight - innerHeight));
      const step = p * (seats.length * 0.7 + 0.3);
      seats.forEach((s, i) => {
        const k = clamp(step - i * 0.7);
        const grown = k && backOut(k);
        s.plate.setAttribute("r", Math.max(0, 27 * grown));
        s.diner.setAttribute("r", Math.max(0, 34 * grown));
      });
      table.style.rotate = `${45 * p}deg`;
      table.style.scale = 1 + 0.08 * p;
    });
  }

  // 2. Each problem card sinks back as the next one lands on it. The cards are sticky, so their place in the page
  // is worked out from the list that holds them.
  const stack = one(".stack");
  if (stack) {
    const cards = all(".stack li");
    frames.push(() => {
      const gap = parseFloat(getComputedStyle(stack).rowGap) || 0;
      let y = pageTop(stack);
      const tops = cards.map((card) => {
        const top = y;
        y += card.offsetHeight + gap;
        return top;
      });
      cards.forEach((card, i) => {
        const icon = card.querySelector("svg");
        const left = 1 - between(tops[i], 0.95, 0.35);
        icon.style.scale = 1 - 0.5 * left;
        icon.style.rotate = `${(i % 2 ? 12 : -12) * left}deg`;
        if (i < cards.length - 1) card.style.scale = 1 - (0.1 - i * 0.02) * between(tops[i + 1], 0.9, 0.25);
      });
    });
  }

  // 3. The rule reads itself, one word per bit of scroll, with the screen held still.
  const line = one(".ch-line");
  const claim = one(".claim");
  if (line && claim) {
    const held = document.createElement("div");
    held.className = "line-pin";
    held.append(...line.childNodes);
    line.append(held);
    line.classList.add("pinned");
    const words = claim.textContent.split(" ").map((word) => Object.assign(document.createElement("span"), { textContent: word }));
    claim.replaceChildren(...words.flatMap((span) => [span, " "]));
    frames.push(() => {
      const p = clamp((scrollY - pageTop(line)) / (line.offsetHeight - innerHeight));
      words.forEach((span, i) => (span.style.opacity = 0.2 + 0.8 * clamp(p * (words.length + 1) - i)));
    });
  }

  // 4. Product panels rise into place and the recording settles inside them.
  for (const panel of all(".panel")) {
    const figure = panel.querySelector("figure");
    frames.push(() => {
      const top = pageTop(panel);
      const rise = 1 - between(top, 1, 0.45);
      panel.style.translate = `0 ${120 * rise}px`;
      panel.style.scale = 1 - 0.1 * rise;
      const settle = 1 - between(top, 0.8, 0.2);
      figure.style.translate = `${8 * settle}% 0`;
      figure.style.rotate = `${2 * settle}deg`;
    });
  }
  const closing = one(".ch-close");
  if (closing) {
    const title = closing.querySelector("h2");
    frames.push(() => (title.style.scale = 0.6 + 0.4 * between(pageTop(closing), 1, 0.2)));
  }

  // 5. The rest arrives once, in order.
  const arrive = (targets, trigger, { x = 0, y = 48, rotate = 0, step = 0.08 } = {}) => {
    const items = all(targets);
    if (!items.length) return;
    for (const item of items) item.style.opacity = 0;
    inView(trigger, () => {
      animate(items, { opacity: [0, 1], x: [x, 0], y: [y, 0], rotate: [rotate, 0] }, { duration: 0.6, ease: out, delay: stagger(step) });
    }, { margin: "0px 0px -20% 0px" });
  };
  arrive(".cloud > div > *", ".cloud");
  arrive(".cloud li", ".cloud ul", { x: 60, y: 0 });
  arrive(".who li", ".who", { y: 90, rotate: 4 });
  arrive("#state li", "#state", { y: 16, step: 0.03 });
  arrive(".more li", ".more", { y: 80 });
  arrive("#faq details", "#faq", { y: 24, step: 0.05 });

  const draw = () => frames.forEach((frame) => frame());
  scroll(draw);
  draw();
  // Anything that changes the page's height moves what is below it.
  new ResizeObserver(draw).observe(document.body);
}
