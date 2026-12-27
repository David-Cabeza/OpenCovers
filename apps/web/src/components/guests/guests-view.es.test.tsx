import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavigationProvider } from "@/components/layout/navigation";
import { useUiStore } from "@/stores/ui-store";
import { GUESTS, guestServer } from "@/test/guest-server";
import { renderWithApp, resetApiMocks } from "@/test/mock-api";
import { GuestsView } from "./guests-view";

beforeEach(() => useUiStore.setState({ locale: "es" }));
afterEach(resetApiMocks);

const open = () =>
  renderWithApp(
    <NavigationProvider value={{ goTo: vi.fn(), role: "admin" }}>
      <GuestsView venueId="v1" />
    </NavigationProvider>,
  );
const record = () => screen.getByRole("region", { name: "Ficha del cliente" });
const list = () => screen.getByRole("region", { name: "Lista de clientes" });
const row = (name: RegExp) => within(list()).findByRole("button", { name });

describe("la pantalla de clientes", () => {
  it("lista, busca y dice que nadie coincide", async () => {
    const user = userEvent.setup();
    const server = guestServer();
    server.state.pageSize = 2;
    open();

    expect(screen.getByRole("heading", { name: "Clientes" })).toBeInTheDocument();
    expect(await within(await row(/eva@example\.com/)).findByText("Última actividad 2 nov 2026")).toBeInTheDocument();
    expect(within(list()).getByRole("button", { name: "Cargar más" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Buscar clientes" })).toHaveAccessibleDescription(
      "El nombre se busca por cómo empieza. El email o el teléfono tienen que estar completos.",
    );

    await user.type(screen.getByRole("searchbox"), "zoe{Enter}");

    expect(await screen.findByText("Ningún cliente coincide con la búsqueda")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Borrar búsqueda" }));
    expect(await row(/eva@example\.com/)).toBeInTheDocument();
  });

  it("dice que todavía no hay clientes, o que no se han podido cargar", async () => {
    const empty = guestServer();
    empty.state.guests.length = 0;
    const view = open();
    expect(await screen.findByText("Todavía no hay clientes")).toBeInTheDocument();
    view.unmount();

    guestServer({ routes: { [`GET ${GUESTS}`]: { status: 500, body: { code: "transient" } } } });
    open();
    expect(await screen.findByText("No se pudieron cargar los clientes")).toBeInTheDocument();
  });

  it("muestra la ficha y su historial", async () => {
    const user = userEvent.setup();
    guestServer();
    open();

    await user.click(await row(/eva@example\.com/));

    expect(await within(record()).findByRole("heading", { name: "Eva Ruiz" })).toBeInTheDocument();
    expect(within(record()).getByText("Reservas").nextElementSibling).toHaveTextContent("2");
    expect(within(record()).getByText("Primera reserva").nextElementSibling).toHaveTextContent("1 oct 2026");
    expect(within(record()).getByRole("heading", { name: "Historial de reservas" })).toBeInTheDocument();
    await waitFor(() => expect(within(record()).getAllByRole("listitem")[0]).toHaveTextContent("Grupo de 4Reservada"));
    expect(within(record()).getByRole("button", { name: "Volver a la lista" })).toBeInTheDocument();
  });

  it("fusiona un duplicado y lo deshace", async () => {
    const user = userEvent.setup();
    guestServer();
    open();
    await user.click(await row(/eva@example\.com/));
    await user.click(await within(record()).findByRole("button", { name: "Fusionar un duplicado en este cliente" }));
    await user.click(await within(screen.getByRole("dialog")).findByRole("button", { name: /\+34600123456/ }));

    const confirmation = screen.getByRole("dialog");
    expect(await within(confirmation).findByText("1 reserva pasa a la ficha que se queda.")).toBeInTheDocument();
    expect(confirmation).toHaveTextContent("Esta ficha se queda");
    expect(confirmation).toHaveTextContent("Esta ficha sale de la lista");
    expect(confirmation).toHaveTextContent(
      "Las próximas reservas con su email o teléfono se asociarán a la ficha que se queda.",
    );
    expect(confirmation).toHaveTextContent("Puedes deshacerlo desde la ficha que se queda.");
    await user.click(within(confirmation).getByRole("button", { name: "Fusionar fichas" }));

    expect(await screen.findByText("Fichas fusionadas", { selector: "[data-title]" })).toBeInTheDocument();
    await user.click(await within(record()).findByRole("button", { name: "Deshacer la fusión de +34600123456" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "Eva Ruiz vuelve a la lista de clientes, con las reservas que ahora tienen su email o teléfono, o los de una ficha que se fusionó antes con la suya.",
    );
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Deshacer fusión" }));

    expect(await screen.findByText("Fusión deshecha")).toBeInTheDocument();
  });

  it("enseña el error de la API al fusionar", async () => {
    const user = userEvent.setup();
    guestServer({ routes: { [`POST ${GUESTS}/g2/merge`]: { status: 409, body: { code: "guest_merged" } } } });
    open();
    await user.click(await row(/eva@example\.com/));
    await user.click(await within(record()).findByRole("button", { name: "Fusionar un duplicado en este cliente" }));
    const dialog = () => screen.getByRole("dialog");
    await user.click(await within(dialog()).findByRole("button", { name: /\+34600123456/ }));
    const confirm = within(dialog()).getByRole("button", { name: "Fusionar fichas" });
    await waitFor(() => expect(confirm).toBeEnabled());

    await user.click(confirm);

    expect(await within(dialog()).findByText("Uno de estos clientes ya se ha fusionado con otro.")).toBeInTheDocument();
  });

  it("dice que un cliente borrado ya no existe", async () => {
    const user = userEvent.setup();
    const server = guestServer();
    open();
    const jon = await row(/jon@example\.com/);

    server.guest("g3").erased = true;
    await user.click(jon);

    expect(await within(record()).findByText("Este cliente ya no existe.")).toBeInTheDocument();
    await waitFor(() => expect(document.body).not.toHaveTextContent("jon@example.com"));
  });
});
