// The live star count on the header's GitHub button. Without an answer the button is still a link to the repository.
fetch("https://api.github.com/repos/David-Cabeza/OpenCovers", { headers: { Accept: "application/vnd.github+json" } })
  .then((r) => (r.ok ? r.json() : Promise.reject()))
  .then(({ stargazers_count: n }) => {
    if (!n) return;
    for (const el of document.querySelectorAll(".stars")) {
      el.textContent = `★ ${n}`;
      el.setAttribute("aria-label", `${n} estrellas`);
      el.hidden = false;
    }
  })
  .catch(() => {});
