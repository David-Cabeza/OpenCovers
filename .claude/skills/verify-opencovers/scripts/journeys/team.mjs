// Team on a tablet: an admin invites, changes a role, takes an invitation back and removes a person, and the log says
// so. The other person is in a browser of their own. Each result is read back from the server.
import { launch, run, WEB } from "../harness.mjs";
import { emailOf, hide, need, ownClipboard, ownVenue, PASSWORD, send, show } from "../own-venue.mjs";

const member = emailOf("sala");

await run("team", async ({ page, step, read, answer }) => {
  const copied = await ownClipboard(page);
  const dialog = page.getByRole("dialog");
  const card = (title) => page.locator("[data-slot=card]").filter({ has: page.locator("[data-slot=card-title]", { hasText: title }) });
  const row = (title, text) => card(title).getByRole("listitem").filter({ hasText: text });
  let V;
  const members = async () => (await read(`${V}/members`)).members;
  const reload = async () => {
    await page.reload();
    await row("Miembros", "Admin equipo").waitFor();
  };
  /** Makes an invitation on the screen and gives its link, which is not left in the screenshot. */
  const invite = async (role, email) => {
    await page.getByRole("button", { name: "Invitar", exact: true }).tap();
    await dialog.getByLabel("Rol").selectOption({ label: role });
    if (email) await dialog.getByLabel("Email (opcional)").fill(email);
    await dialog.getByRole("button", { name: "Crear invitación" }).tap();
    await dialog.getByRole("button", { name: "Copiar enlace" }).tap();
    await dialog.getByRole("button", { name: "Copiar enlace" }).locator(".lucide-check").waitFor();
    const link = await copied();
    need(link === (await dialog.getByTestId("invite-link").innerText()), "the copied link is not the one shown");
    await dialog.getByRole("button", { name: "Copiar token" }).tap();
    const token = decodeURIComponent(link.split("token=")[1]);
    need((await copied()) === token, "the copied token is not the one of the link");
    await hide(page, token);
    return link;
  };

  const browser = await launch();
  try {
    const other = await (await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true, locale: "es-ES" })).newPage();
    const theirs = async () => {
      const res = await other.request.get(`${WEB}/v1/venues`);
      return res.ok() ? (await res.json()).venues : res.status();
    };

    await step("open the team of a new restaurant", async () => {
      ({ V } = await ownVenue(page, "equipo"));
      await page.goto(`${WEB}/?view=team`);
      await page.getByRole("heading", { name: "Equipo" }).waitFor();
      await row("Miembros", "Admin equipo").waitFor();
      await card("Invitaciones").getByText("Aún no hay invitaciones.").waitFor();
    });

    let link;
    await step("invite a person to write", async () => {
      link = await invite("Escritura", member);
    });
    await step("the invitation is waiting", async () => {
      await dialog.getByRole("button", { name: "Hecho" }).tap();
      await row("Invitaciones", member).getByText("pendiente", { exact: true }).waitFor();
    });
    await step("they sign up from the link and are in the team", async () => {
      await other.goto(link);
      await other.locator("#signup-name").fill("Sala Prueba");
      await other.locator("#signup-email").fill(member);
      await other.locator("#signup-password").fill(PASSWORD);
      await other.getByRole("button", { name: "Crear cuenta" }).tap();
      await other.getByRole("heading", { name: "Servicio" }).waitFor();
      await reload();
      await row("Miembros", member).waitFor();
      await row("Invitaciones", member).getByText("canjeada", { exact: true }).waitFor();
    });
    await step("the server has them, to write", async () => {
      need((await members()).find((m) => m.email === member)?.role === "write", "not in the team to write");
    });
    await step("someone who writes does not see the team", async () => {
      await other.goto(`${WEB}/?view=team`);
      await other.getByRole("heading", { name: "Servicio" }).waitFor();
      need((await other.getByRole("button", { name: "Equipo", exact: true }).count()) === 0, "the sidebar offers it");
      const refused = await send(other.context(), "GET", `${V}/members`);
      answer("the team, asked for by someone who writes", refused);
      need(refused.status === 403, `the server answers ${refused.status}`);
    });
    await step("nor the keys and the booking page in the settings", async () => {
      await other.goto(`${WEB}/?view=setup`);
      await other.getByRole("heading", { name: "Ajustes", exact: true }).waitFor();
      const sections = (await other.getByRole("tab").allInnerTexts()).join();
      need(sections === "General,Sala", `it offers ${sections}`);
      need(await other.getByLabel("El día cambia a las").isDisabled(), "they can change the hour of the day change");
      const refused = await send(other.context(), "GET", `${V}/keys`);
      answer("the keys, asked for by someone who writes", refused);
      need(refused.status === 403, `the server answers ${refused.status}`);
    });

    await step("change their role to read", async () => {
      await row("Miembros", member).getByLabel(`Rol de ${member}`).selectOption({ label: "lectura" });
      await page.getByText("Rol actualizado", { exact: true }).waitFor();
      await reload();
      const shown = await row("Miembros", member).getByLabel(`Rol de ${member}`).inputValue();
      need(shown === "read", `the screen says ${shown}`);
    });
    await step("the server has the new role, and refuses their writes", async () => {
      need((await members()).find((m) => m.email === member)?.role === "read", "not a reader");
      const refused = await send(other.context(), "POST", `${V}/waitlist`, { partySize: 2, guest: { name: "Nadie" } });
      answer("a write of theirs", refused);
      need(refused.status === 403, `a reader wrote: ${refused.status}`);
    });

    let taken;
    await step("take back an open invitation, after being asked", async () => {
      taken = await invite("Lectura");
      await dialog.getByRole("button", { name: "Hecho" }).tap();
      await row("Invitaciones", "Enlace abierto").getByRole("button", { name: "Revocar" }).tap();
      await dialog.getByRole("button", { name: "Revocar invitación" }).tap();
      await dialog.waitFor({ state: "detached" });
      await reload();
      await row("Invitaciones", "Enlace abierto").getByText("revocada", { exact: true }).waitFor();
    });
    await step("its link no longer works", async () => {
      const token = decodeURIComponent(taken.split("token=")[1]);
      const checked = await send(other.context(), "POST", "/v1/invitations/check", { token });
      answer("whether the link works", checked);
      need(checked.body.valid === false, "it still works");
    });

    await step("remove the person, after being asked", async () => {
      await row("Miembros", member).getByRole("button", { name: `Quitar a ${member}` }).tap();
      await dialog.getByRole("button", { name: "Quitar", exact: true }).tap();
      await dialog.waitFor({ state: "detached" });
      await reload();
      need((await row("Miembros", member).count()) === 0, "still in the list");
    });
    await step("the server keeps the admin alone, and they are out", async () => {
      need((await members()).length === 1, "someone else is in the team");
      const left = await theirs();
      answer("the restaurants of the person removed", left);
      need(left === 401 || left.length === 0, "they still reach the restaurant");
    });

    await step("the log says who did what", async () => {
      const log = card("Registro de auditoría");
      for (const action of ["Miembro quitado", "Invitación revocada", "Rol cambiado", "Invitación canjeada", "Invitación creada"]) {
        await log.getByRole("row").filter({ hasText: action }).first().waitFor();
      }
      await show(log.getByRole("table"));
    });
    await step("the server has the same log", async () => {
      const actions = (await read(`${V}/audit`)).entries.map((e) => e.action);
      const wanted = ["member_removed", "invite_revoked", "invited", "role_changed", "redeemed", "invited"];
      need(actions.join() === wanted.join(), `the log is ${actions.join()}`);
    });
  } finally {
    await browser.close();
  }
}, { signIn: false });
