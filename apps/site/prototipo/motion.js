// Scroll-driven motion. The page is complete without it: every tween starts from an offset and ends on the CSS layout,
// and nothing here runs for visitors who ask for reduced motion.
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

gsap.registerPlugin(ScrollTrigger);

export function motion(seats) {
  const has = (selector) => document.querySelector(selector) !== null;
  gsap.matchMedia().add("(prefers-reduced-motion: no-preference)", () => {
    if (has(".ch-hero")) {
    // 1. The table fills up and turns while the hero stays pinned.
    gsap.from(".ch-hero .copy > *", { y: 40, opacity: 0, duration: 0.7, ease: "power3.out", stagger: 0.08 });
    gsap.from(".table", { scale: 0.7, rotate: -30, opacity: 0, duration: 0.9, ease: "back.out(1.4)" });
    const hero = gsap.timeline({ scrollTrigger: { trigger: ".ch-hero", start: "top top", end: "bottom bottom", scrub: 0.6 } });
    seats.forEach((s, i) => {
      hero.from([s.plate, s.diner], { scale: 0, transformOrigin: "50% 50%", ease: "back.out(2.5)", duration: 1 }, i * 0.7);
    });
    hero.to(".table", { rotate: 45, scale: 1.08, ease: "none", duration: hero.duration() }, 0);
    }

    // 2. Each problem card sinks back as the next one lands on it.
    const cards = gsap.utils.toArray(".stack li");
    cards.forEach((card, i) => {
      gsap.from(card.querySelector("svg"), {
        scale: 0.5, rotate: i % 2 ? 12 : -12, transformOrigin: "50% 50%", ease: "none",
        scrollTrigger: { trigger: card, start: "top 95%", end: "top 35%", scrub: 0.6 },
      });
      if (i < cards.length - 1)
        gsap.to(card, {
          scale: 0.9 + i * 0.02, ease: "none",
          scrollTrigger: { trigger: cards[i + 1], start: "top 90%", end: "top 25%", scrub: true },
        });
    });

    const claim = document.querySelector(".claim");
    const text = claim?.textContent;
    if (claim) {
    // 3. The rule reads itself, one word per bit of scroll, with the screen held still.
        claim.replaceChildren(...text.split(" ").flatMap((word) => [Object.assign(document.createElement("span"), { textContent: word }), " "]));
    gsap.from(claim.children, {
      opacity: 0.2, stagger: 0.5, ease: "none",
      scrollTrigger: { trigger: ".ch-line", start: "top top", end: "+=90%", pin: true, scrub: 0.4 },
    });
    }

    // 4. Product panels rise into place and the recording settles inside them.
    gsap.utils.toArray(".panel").forEach((panel) => {
      gsap.from(panel, { y: 120, scale: 0.9, ease: "none", scrollTrigger: { trigger: panel, start: "top bottom", end: "top 45%", scrub: 0.5 } });
      gsap.from(panel.querySelector("figure"), { xPercent: 8, rotate: 2, ease: "none", scrollTrigger: { trigger: panel, start: "top 80%", end: "top 20%", scrub: 0.5 } });
    });

    // 5. The rest arrives once, in order.
    const arrive = (targets, trigger, from) =>
      has(trigger) &&
      gsap.from(targets, { opacity: 0, y: 48, duration: 0.6, ease: "power3.out", stagger: 0.08, ...from, scrollTrigger: { trigger, start: "top 80%", once: true } });
    arrive(".cloud > div > *", ".cloud");
    arrive(".cloud li", ".cloud ul", { y: 0, x: 60 });
    arrive(".who li", ".who", { y: 90, rotate: 4 });
    arrive("#state li", "#state", { y: 16, stagger: 0.03 });
    arrive(".more li", ".more", { y: 80 });
    arrive("#faq details", "#faq", { y: 24, stagger: 0.05 });
    if (has(".ch-close")) gsap.from(".ch-close h2", { scale: 0.6, ease: "none", scrollTrigger: { trigger: ".ch-close", start: "top bottom", end: "top 20%", scrub: 0.5 } });

    return () => claim && (claim.textContent = text);
  });

  // Anything that changes the page's height moves every trigger below it.
  document.addEventListener("toggle", () => ScrollTrigger.refresh(), true);
  document.fonts.ready.then(() => ScrollTrigger.refresh());
  addEventListener("load", () => ScrollTrigger.refresh());
}
