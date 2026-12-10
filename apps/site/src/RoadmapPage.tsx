import { useEffect } from "react";
import { Footer, Nav } from "./chrome";
import { Roadmap } from "./Roadmap";

/* A link to a commitment (#c3) points inside a closed <details>: open it and scroll there. */
function useOpenTarget() {
  useEffect(() => {
    const open = () => {
      const target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
      const details = target?.closest("details");
      if (!target || !details || details.open) return;
      details.open = true;
      target.scrollIntoView();
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);
}

export default function RoadmapPage() {
  useOpenTarget();
  return (
    <>
      <a className="skip" href="#contenido">Saltar al contenido</a>
      <Nav page="roadmap" />
      <main id="contenido" tabIndex={-1}>
        <Roadmap pageTitle />
      </main>
      <Footer />
    </>
  );
}
