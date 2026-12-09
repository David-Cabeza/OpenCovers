import { Footer, Nav, useReveal } from "./chrome";
import { Restaurantes } from "./Restaurantes";

export default function RestaurantesPage() {
  useReveal();

  return (
    <>
      <a className="skip" href="#contenido">Saltar al contenido</a>
      <Nav page="restaurantes" />
      <main id="contenido" tabIndex={-1}>
        <Restaurantes />
      </main>
      <Footer />
    </>
  );
}
