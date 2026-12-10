// The header and footer every prototype page shares.
const REPO = "https://github.com/David-Cabeza/OpenCovers";
const P = "/prototipo/";
const pages = [["funciones/", "Funciones"], ["desarrolladores/", "Desarrolladores"], ["estado/", "Estado"]];
const here = location.pathname;
const link = (href, label, extra = "") => `<a href="${href}"${href === here ? ' aria-current="page"' : ""}${extra}>${label}</a>`;
const sections = [...pages.map(([p, l]) => link(P + p, l)), link("/hoja-de-ruta/", "Hoja de ruta"), link("/brigada/", "La Brigada"), link("/contacto.html", "Contacto")].join("");
const cloud = link(`${P}cloud/`, "OpenCovers Cloud", ' class="cta cloudbtn"');
const mark = '<svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27s-1.36.09-2 .27c-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>';
const github = `<a class="cta ghbtn" href="${REPO}">${mark}<span>GitHub</span><span class="stars" hidden></span></a>`;

document.querySelector(".bar").innerHTML = `
  <a href="${P}" class="brand"><img src="/mark.svg" alt="" width="28" height="28">OpenCovers</a>
  <nav class="links" aria-label="Secciones">${sections}</nav>
  <div class="barcta">${cloud}${github}<a class="btn" href="https://demo.opencovers.dev">Probar la demo</a></div>
  <details class="menu"><summary>Menú</summary><nav aria-label="Secciones">${sections}${cloud}${github}</nav></details>`;

document.querySelector(".foot").innerHTML =
  [[REPO, "Repositorio"], [`${P}cloud/`, "OpenCovers Cloud"], ["/brigada/", "La Brigada"], ["/hoja-de-ruta/", "Hoja de ruta"], ["/en/", "English"], ["/privacidad.html", "Privacidad"], ["/condiciones.html", "Condiciones"], ["/contacto.html", "Contacto"], ["/aviso-legal.html", "Aviso legal"], ["/aviso-legal.html#cookies", "Cookies"]]
    .map(([h, l]) => link(h, l)).join("");

// The live star count. Without an answer the button is still a link to the repository.
fetch("https://api.github.com/repos/David-Cabeza/OpenCovers", { headers: { Accept: "application/vnd.github+json" } })
  .then((r) => (r.ok ? r.json() : Promise.reject()))
  .then(({ stargazers_count: n }) => {
    for (const el of document.querySelectorAll(".stars")) {
      el.textContent = `★ ${n}`;
      el.setAttribute("aria-label", `${n} estrellas`);
      el.hidden = false;
    }
  })
  .catch(() => {});
