// Someone new on a tablet: signs up, opens the first restaurant, and joins another one with an invitation link. Each
// result is read back from the server.
import { launch, run, WEB } from "../harness.mjs";
import { emailOf, need, ownVenue, PASSWORD, RUN, send } from "../own-venue.mjs";

const email = emailOf("nueva");
const FIRST = `Casa Prueba ${RUN}`;

await run("accounts", async ({ page, step, answer, read }) => {
  const dialog = page.getByRole("dialog");
  const venues = async () => (await read("/v1/venues")).venues;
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
  await step("the server has it, with its time zone and this person as admin", async () => {
    const [first, ...rest] = await venues();
    need(rest.length === 0 && first.name === FIRST && first.timezone === "Europe/Lisbon" && first.role === "admin", "not that restaurant alone");
  });

  // The admin who invites is another person, with a browser of their own.
  const browser = await launch();
  try {
    const admin = await browser.newPage();
    const inviting = await ownVenue(admin, "invita");
    const invite = async (body) => {
      const { status, body: made } = await send(admin.context(), "POST", `${inviting.V}/invitations`, body);
      need(status === 201, `invitation: ${status}`);
      return `${WEB}/#/invite?token=${made.invitation.token}`;
    };
    const open = async (link) => {
      await page.goto("about:blank");
      await page.goto(link);
    };
    const link = await invite({ role: "write", email });

    await step("an invitation asks before joining", async () => {
      await open(link);
      await page.getByText("Te han invitado").waitFor();
      need(!page.url().includes("token"), "the token stays in the address");
    });
    await step("it can wait", async () => {
      await page.getByRole("button", { name: "Ahora no" }).tap();
      await page.getByRole("heading", { name: "Servicio" }).waitFor();
      need((await page.context().request.get(`${WEB}/v1/venues`).then((r) => r.json())).venues.length === 1, "joined without asking");
    });
    await step("join with the same link", async () => {
      await open(link);
      await page.getByRole("button", { name: "Unirme" }).tap();
      await page.getByRole("button", { name: "Unirme" }).waitFor({ state: "detached" });
      await page.getByText(inviting.name).first().waitFor();
    });
    await step("the server has both restaurants, the second to write", async () => {
      const joined = (await venues()).find((v) => v.id === inviting.id);
      need(joined?.role === "write", `role ${joined?.role}`);
    });
    await step("a used link says that it does not work", async () => {
      await open(link);
      await page.getByText("Esta invitación no funciona").waitFor();
    });
    await step("and leads back to the restaurants", async () => {
      await page.getByRole("button", { name: "Continuar" }).tap();
      await page.getByRole("heading", { name: "Servicio" }).waitFor();
    });

    await step("someone with no account opens their link", async () => {
      const fresh = await invite({ role: "read" });
      await page.context().clearCookies();
      await open(fresh);
      await page.getByText("Crea tu cuenta para unirte al local.").waitFor();
    });
    await step("they sign up and are in", async () => {
      await signUp(emailOf("invitada"), PASSWORD);
      await page.getByText(inviting.name).first().waitFor();
    });
    await step("the server lets them read that restaurant alone", async () => {
      const mine = await venues();
      need(mine.length === 1 && mine[0].id === inviting.id && mine[0].role === "read", "not that restaurant alone, to read");
      const refused = await send(page.context(), "PUT", `${inviting.V}/config`, { slotIntervalMinutes: 30 });
      answer("a change of the settings by a reader", refused);
      need(refused.status === 403, `a reader changed the settings: ${refused.status}`);
    });
  } finally {
    await browser.close();
  }
}, { signIn: false });
