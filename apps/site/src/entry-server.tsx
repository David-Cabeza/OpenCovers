import { renderToString } from "react-dom/server";
import BrigadaPage from "./BrigadaPage";
import RestaurantesPage from "./RestaurantesPage";
import RoadmapPage from "./RoadmapPage";

export function renderRoadmap(): string {
  return renderToString(<RoadmapPage />);
}

export function renderBrigada(): string {
  return renderToString(<BrigadaPage />);
}

export function renderRestaurantes(): string {
  return renderToString(<RestaurantesPage />);
}
