// Someone new on a tablet: signs up, opens the first restaurant, and joins another one with an invitation link. Each
// result is read back from the server.
import { KEEPS_PAGES, launch, run, WEB } from "../harness.mjs";
import { emailOf, need, ownVenue, PASSWORD, RUN, send } from "../own-venue.mjs";

const email = emailOf("nueva");
const FIRST = `Casa Prueba ${RUN}`;

await run("accounts", async ({ page, person, step, answer, read }) => {
  const dialog = page.getByRole("dialog");
  const venues = async () => (await read("/v1/venues")).venues;
  /** Asks the server with the session of `who`. */
  const ask = async (who, what, method, route, body) => {
    const res = await send(who.context(), method, route, body);
    answer(`${what} -> ${res.status}`, res.body);
    return res;
  };
  const signUp = async (address, password) => {
    await page.locator("#signup-name").fill("Persona Nueva");
    await page.locator("#signup-email").fill(address);
    await page.locator("#signup-password").fill(password);
    await page.getByRole("button", { name: "Crear cuenta" }).tap();
  };

  await step("sign-up refuses a short password", async () => {
    await page.goto(WEB);
    await page.getByRole("tab", { name: "Registrarse" }).tap();
    await signUp(email, "corta");
    await page.getByText("Usa al menos 8 caracteres.").waitFor();
  });
  await step("sign-up refuses the email of another account", async () => {
    await signUp("demo@opencovers.test", PASSWORD);
    await page.getByRole("alert").waitFor();
    need((await page.context().request.get(`${WEB}/v1/venues`)).status() === 401, "signed in with a taken email");
  });
  await step("sign up, and there is no restaurant yet", async () => {
    await signUp(email, PASSWORD);
    await page.getByRole("heading", { name: "Aún no tienes locales" }).waitFor();
  });

  await step("a restaurant needs a name", async () => {
    await page.getByRole("button", { name: "Crear tu primer local" }).tap();
    await dialog.getByRole("button", { name: "Crear local" }).tap();
    await dialog.getByText("El nombre es obligatorio.").waitFor();
  });
  await step("create the first restaurant", async () => {
    await dialog.getByLabel("Nombre").fill(FIRST);
    await dialog.getByRole("combobox").tap();
    await page.getByRole("option", { name: "Europe/Lisbon" }).tap();
    await dialog.getByRole("button", { name: "Crear local" }).tap();
    await dialog.waitFor({ state: "detached" });
    await page.reload();
    await page.getByRole("heading", { name: "Servicio" }).waitFor();
  });
  let first;
  await step("the server has it, with its time zone and this person as admin", async () => {
    let rest;
    [first, ...rest] = await venues();
    need(rest.length === 0 && first.name === FIRST && first.timezone === "Europe/Lisbon" && first.role === "admin", "not that restaurant alone");
  });

  const admin = await person();
  const inviting = await ownVenue(admin, "invita");
  const invite = async (body) => {
    const { status, body: made } = await send(admin.context(), "POST", `${inviting.V}/invitations`, body);
    need(status === 201, `invitation: ${status}`);
    return { token: made.invitation.token, link: `${WEB}/#/invite?token=${made.invitation.token}` };
  };
  const open = async (link) => {
    await page.goto("about:blank");
    await page.goto(link);
  };
  /** Redeems a used invitation, which must let nobody in: the screen only asks whether it works. */
  const redeemAgain = async (who, what, token) => {
    const { status, body } = await ask(who, what, "POST", "/v1/invitations/redeem", { token });
    need(status === 400 && body.code === "invalid_invitation", `it answers ${status}`);
  };
  const bound = await invite({ role: "write", email });

  await step("an invitation asks before joining", async () => {
    await open(bound.link);
    await page.getByText("Te han invitado").waitFor();
    need(!page.url().includes("token"), "the token stays in the address");
  });
  await step("it can wait", async () => {
    await page.getByRole("button", { name: "Ahora no" }).tap();
    await page.getByRole("heading", { name: "Servicio" }).waitFor();
  });
  await step("the server has not joined them", async () => {
    need((await venues()).length === 1, "joined without asking");
  });
  await step("join with the same link", async () => {
    await open(bound.link);
    await page.getByRole("button", { name: "Unirme" }).tap();
    await page.getByRole("button", { name: "Unirme" }).waitFor({ state: "detached" });
    await page.getByText(inviting.name).first().waitFor();
  });
  await step("the server has both restaurants, the second to write", async () => {
    const mine = await venues();
    const joined = mine.find((v) => v.id === inviting.id);
    need(mine.length === 2 && joined?.role === "write", `${mine.length} restaurants, role ${joined?.role}`);
  });
  await step("and they write there", async () => {
    const added = await ask(page, "a party they add to the waitlist", "POST", `${inviting.V}/waitlist`, { partySize: 2, guest: { name: `Prueba cuenta ${RUN}` } });
    need(added.status === 201, `it answers ${added.status}`);
    const found = await ask(admin, "the waitlist, for the admin", "GET", `${inviting.V}/waitlist`);
    need(found.body.entries.length === 1 && found.body.entries[0].guestName === `Prueba cuenta ${RUN}`, "the admin does not find it");
  });
  await step("a used link says that it does not work", async () => {
    await open(bound.link);
    await page.getByText("Esta invitación no funciona").waitFor();
  });
  await step("and leads back to the restaurants", async () => {
    await page.getByRole("button", { name: "Continuar" }).tap();
    await page.getByRole("heading", { name: "Servicio" }).waitFor();
  });
  await step("the server does not take it a second time", async () => {
    await redeemAgain(page, "the used invitation, from the same person", bound.token);
  });

  const free = await invite({ role: "read" });
  await step("someone with no account opens their link", async () => {
    await page.context().clearCookies();
    await open(free.link);
    await page.getByText("Crea tu cuenta para unirte al local.").waitFor();
  });
  await step("they sign up and are in", async () => {
    await signUp(emailOf("invitada"), PASSWORD);
    await page.getByText(inviting.name).first().waitFor();
  });
  await step("the server lets them read that restaurant", async () => {
    const mine = await venues();
    need(mine.length === 1 && mine[0].id === inviting.id && mine[0].role === "read", "not that restaurant alone, to read");
    need((await ask(page, "its tables", "GET", `${inviting.V}/tables`)).status === 200, "they cannot read it");
    const refused = await ask(page, "a change of the settings by a reader", "PUT", `${inviting.V}/config`, { slotIntervalMinutes: 30 });
    need(refused.status === 403, `a reader changed the settings: ${refused.status}`);
  });
  await step("and not the first one", async () => {
    const { status } = await ask(page, "the tables of the first restaurant", "GET", `/v1/venues/${first.id}/tables`);
    need(status === 404, `it answers ${status}`);
  });
  await step("a used link that was for anyone does not let another account in", async () => {
    const late = await person();
    await send(late.context(), "POST", "/api/auth/sign-up/email", { name: "Llega Tarde", email: emailOf("tarde"), password: PASSWORD });
    await redeemAgain(late, "the used invitation, from another account", free.token);
    const { body } = await ask(admin, "the team, for the admin", "GET", `${inviting.V}/members`);
    const team = body.members.map((m) => m.email).sort().join();
    need(team === [inviting.email, email, emailOf("invitada")].sort().join(), `the team is ${team}`);
  });

  const tablet = await launch(KEEPS_PAGES);
  const shared = await tablet.newPage({ viewport: page.viewportSize(), hasTouch: true, isMobile: true, locale: "es-ES" });
  const enter = async (address) => {
    await shared.fill("#signin-email", address);
    await shared.fill("#signin-password", PASSWORD);
    await shared.locator("button[type=submit]").tap();
    await shared.locator("#signin-email").waitFor({ state: "detached" });
  };
  /** Leaves a marked page for another one. The mark lives in that page alone, so a page loaded again has none. */
  const leaveMarked = async () => {
    await shared.getByText(inviting.name).first().waitFor();
    await shared.evaluate(() => { window.marked = true; });
    await shared.goto(`${WEB}/?view=waitlist`);
    await shared.getByText(inviting.name).first().waitFor();
  };
  // Not `goBack`, which waits for a load that a kept page never has. No step can end on one: its picture waits for it too.
  const back = async () => {
    await shared.evaluate(() => { setTimeout(() => history.back()); });
    await shared.waitForURL(/view=agenda/, { waitUntil: "commit" });
    return shared.evaluate(() => window.marked === true);
  };
  await step("on a shared tablet, Back gives whoever stays the page as they left it", async () => {
    await shared.goto(`${WEB}/?view=agenda`);
    await enter(inviting.email);
    await leaveMarked();
    need(await back(), "the page was loaded again");
    await leaveMarked();
  }, { on: shared });
  await step("and not to who signs in after them", async () => {
    await shared.locator("header button").last().tap();
    await shared.getByRole("menuitem", { name: "Cerrar sesión" }).tap();
    await shared.locator("#signin-email").waitFor();
    await enter(emailOf("tarde"));
    await shared.getByRole("heading", { name: "Aún no tienes locales" }).waitFor();
    need(!(await back()), "the browser brought back the page of the one who signed out");
    await shared.getByRole("heading", { name: "Aún no tienes locales" }).waitFor();
  }, { on: shared });
  await tablet.close();
}, { signIn: false });
