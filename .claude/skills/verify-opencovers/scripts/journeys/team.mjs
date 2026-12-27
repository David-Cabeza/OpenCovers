// Team on a tablet: an admin invites, changes a role, takes an invitation back and removes a person, and the log says
// so. The other person has a session of their own. Each change is read back from the server, by the admin or by asking
// it with the session of the other person.
import { run, WEB } from "../harness.mjs";
import { emailOf, need, ownClipboard, ownVenue, PASSWORD, RUN, send, show } from "../own-venue.mjs";

const member = emailOf("plantilla");

await run("team", async ({ page, person, step, read, answer, twice, center, reply }) => {
  const copied = await ownClipboard(page);
  const dialog = page.getByRole("dialog");
  const card = (title) => page.locator("[data-slot=card]").filter({ has: page.locator("[data-slot=card-title]", { hasText: title }) });
  const row = (title, text) => card(title).getByRole("listitem").filter({ hasText: text });
  const teamButton = (on) => on.getByRole("button", { name: "Equipo", exact: true });
  let V;
  let admin;
  let theirId;
  const members = async () => (await read(`${V}/members`)).members;
  const invitations = async () => (await read(`${V}/invitations`)).invitations;
  const reload = async () => {
    await page.reload();
    await row("Miembros", "Admin equipo").waitFor();
  };
  /** Makes an invitation on the screen and gives its link. */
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
    need((await copied()) === decodeURIComponent(link.split("token=")[1]), "the copied token is not the one of the link");
    return link;
  };

  const other = await person();
  /** Asks the server with the session of the other person. */
  const theirs = async (what, method, route, body) => {
    const res = await send(other.context(), method, route, body);
    answer(`${what} -> ${res.status}`, res.body);
    return res;
  };

  await step("open the team of a new restaurant", async () => {
    ({ V, userId: admin } = await ownVenue(page, "equipo"));
    await page.goto(`${WEB}/?view=team`);
    await page.getByRole("heading", { name: "Equipo" }).waitFor();
    await row("Miembros", "Admin equipo").waitFor();
    await card("Invitaciones").getByText("Aún no hay invitaciones.").waitFor();
    need((await teamButton(page).count()) === 1, "the sidebar of an admin does not offer it");
  });

  let link;
  await step("invite a person to write", async () => {
    link = await invite("Escritura", member);
  });
  await step("the invitation is waiting", async () => {
    await dialog.getByRole("button", { name: "Hecho" }).tap();
    await row("Invitaciones", member).getByText("pendiente", { exact: true }).waitFor();
  });
  await step("the server has it, to write and for that person", async () => {
    const [made, ...rest] = await invitations();
    need(rest.length === 0 && made.status === "pending" && made.role === "write" && made.email === member, "not that invitation alone");
  });
  await step("they sign up from the link", async () => {
    await other.goto(link);
    await other.locator("#signup-name").fill("Sala Prueba");
    await other.locator("#signup-email").fill(member);
    await other.locator("#signup-password").fill(PASSWORD);
    await other.getByRole("button", { name: "Crear cuenta" }).tap();
    await other.getByRole("heading", { name: "Servicio" }).waitFor();
  }, { on: other });
  await step("the admin sees them in the team", async () => {
    await reload();
    await row("Miembros", member).waitFor();
    await row("Invitaciones", member).getByText("canjeada", { exact: true }).waitFor();
  });
  await step("the server has them, to write", async () => {
    const them = (await members()).find((m) => m.email === member);
    need(them?.role === "write", "not in the team to write");
    theirId = them.userId;
  });
  await step("and they write", async () => {
    const added = await theirs("a party they add to the waitlist", "POST", `${V}/waitlist`, { partySize: 2, guest: { name: `Prueba equipo ${RUN}` } });
    need(added.status === 201, `it answers ${added.status}`);
    const { entries } = await read(`${V}/waitlist`);
    need(entries.length === 1 && entries[0].guestName === `Prueba equipo ${RUN}`, "the admin does not find it");
  });

  await step("someone who writes does not see the team", async () => {
    await other.goto(`${WEB}/?view=team`);
    await other.getByRole("heading", { name: "Servicio" }).waitFor();
    need((await teamButton(other).count()) === 0, "the sidebar offers it");
  }, { on: other });
  await step("the server does not give it to them", async () => {
    const refused = await theirs("the team, asked for by someone who writes", "GET", `${V}/members`);
    need(refused.status === 403, `it answers ${refused.status}`);
  });
  await step("nor the keys and the booking page in the settings", async () => {
    await other.goto(`${WEB}/?view=setup`);
    await other.getByRole("heading", { name: "Ajustes", exact: true }).waitFor();
    const sections = (await other.getByRole("tab").allInnerTexts()).join();
    need(sections === "General,Sala", `it offers ${sections}`);
    need(await other.getByLabel("El día cambia a las").isDisabled(), "they can change the hour of the day change");
  }, { on: other });
  await step("the server refuses them the keys, revoking one, and a change of the rules or of the booking page", async () => {
    for (const [what, method, route, body] of [
      ["the keys", "GET", "keys"],
      ["revoking a key", "DELETE", "keys", { hash: "0".repeat(64) }],
      ["a change of the rules", "PUT", "config", { dayChangeTime: "03:00" }],
      ["a change of the booking page", "PUT", "online-booking", { maxPartySize: 3 }],
    ]) {
      const { status } = await theirs(`${what}, by someone who writes`, method, `${V}/${route}`, body);
      need(status === 403, `${what}: ${status}`);
    }
  });

  await step("change their role to read", async () => {
    await row("Miembros", member).getByLabel(`Rol de ${member}`).selectOption({ label: "lectura" });
    await page.getByText("Rol actualizado", { exact: true }).waitFor();
    await reload();
    const shown = await row("Miembros", member).getByLabel(`Rol de ${member}`).inputValue();
    need(shown === "read", `the screen says ${shown}`);
  });
  await step("the server has the new role, and refuses the write it took before", async () => {
    need((await members()).find((m) => m.email === member)?.role === "read", "not a reader");
    const refused = await theirs("the same write, now that they only read", "POST", `${V}/waitlist`, { partySize: 2, guest: { name: "Nadie" } });
    need(refused.status === 403, `a reader wrote: ${refused.status}`);
    need((await read(`${V}/waitlist`)).entries.length === 1, "the waitlist has it");
  });

  let taken;
  await step("take back an open invitation, after being asked", async () => {
    taken = await invite("Lectura");
    await dialog.getByRole("button", { name: "Hecho" }).tap();
    await row("Invitaciones", "Enlace abierto").getByRole("button", { name: "Revocar" }).tap();
    await reply(dialog.getByRole("button", { name: "Revocar invitación" }));
    await dialog.waitFor({ state: "detached" });
    await reload();
    await row("Invitaciones", "Enlace abierto").getByText("revocada", { exact: true }).waitFor();
  });
  await step("the server has it revoked, and its link no longer works", async () => {
    const open = (await invitations()).filter((made) => made.email === null);
    need(open.length === 1 && open[0].status === "revoked", "it is not revoked");
    const token = decodeURIComponent(taken.split("token=")[1]);
    const checked = await theirs("whether the link works", "POST", "/v1/invitations/check", { token });
    need(checked.body.valid === false, "it still works");
  });

  await step("remove the person, after being asked", async () => {
    const bin = row("Miembros", member).getByRole("button", { name: `Quitar a ${member}` });
    await bin.scrollIntoViewIfNeeded();
    await twice(await center(bin), 150);
    await page.waitForTimeout(400);
    need((await dialog.isVisible()) && (await members()).length === 2, "the second tap of a double tap answered");
    await reply(dialog.getByRole("button", { name: "Quitar", exact: true }));
    await dialog.waitFor({ state: "detached" });
    await reload();
    need((await row("Miembros", member).count()) === 0, "still in the list");
  });
  await step("the server keeps the admin alone", async () => {
    const left = await members();
    need(left.length === 1 && left[0].userId === admin, "someone else is in the team");
  });
  await step("they are out, and signing in again does not bring them back", async () => {
    const out = await theirs("their restaurants, with the session they had", "GET", "/v1/venues");
    need(out.status === 401, `their session answers ${out.status}`);
    const back = await theirs("they sign in again", "POST", "/api/auth/sign-in/email", { email: member, password: PASSWORD });
    need(back.status === 200, `the sign-in answers ${back.status}`);
    const mine = await theirs("their restaurants", "GET", "/v1/venues");
    need(mine.status === 200 && mine.body.venues.length === 0, "it is still in their list");
    for (const route of ["tables", "waitlist"]) {
      const asked = await theirs(`its ${route}`, "GET", `${V}/${route}`);
      need(asked.status === 404, `its ${route}: ${asked.status}`);
    }
  });

  await step("the log says who did what", async () => {
    const log = card("Registro de auditoría").getByRole("table");
    await log.waitFor();
    const said = await log.locator("tbody tr").evaluateAll((rows) => rows.map((tr) => [...tr.cells].slice(0, 3).map((cell) => cell.innerText.trim())));
    const gone = `${theirId.slice(0, 8)}… antiguo miembro`;
    const wanted = [
      ["Miembro quitado", "Admin equipo", gone],
      ["Invitación revocada", "Admin equipo", "Ninguna"],
      ["Invitación creada", "Admin equipo", "Ninguna"],
      ["Rol cambiado", "Admin equipo", gone],
      ["Invitación canjeada", "Ninguna", gone],
      ["Invitación creada", "Admin equipo", "Ninguna"],
    ];
    need(JSON.stringify(said) === JSON.stringify(wanted), `it says ${JSON.stringify(said)}`);
    await show(log);
  });
  await step("the server has the same log", async () => {
    const log = (await read(`${V}/audit`)).entries.map((e) => [e.action, e.actorUserId, e.targetUserId, e.role]);
    const wanted = [
      ["member_removed", admin, theirId, "read"],
      ["invite_revoked", admin, null, "read"],
      ["invited", admin, null, "read"],
      ["role_changed", admin, theirId, "read"],
      ["redeemed", null, theirId, "write"],
      ["invited", admin, null, "write"],
    ];
    need(JSON.stringify(log) === JSON.stringify(wanted), `the log is ${JSON.stringify(log)}`);
  });
}, { signIn: false });
