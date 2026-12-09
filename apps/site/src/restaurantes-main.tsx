import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import RestaurantesPage from "./RestaurantesPage";
import "./index.css";

const root = document.getElementById("root")!;
const page = (
  <StrictMode>
    <RestaurantesPage />
  </StrictMode>
);

// The production build ships the page already rendered (see scripts/prerender.mjs).
if (root.hasChildNodes()) {
  hydrateRoot(root, page);
} else {
  createRoot(root).render(page);
}
