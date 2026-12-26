// Settings > Developers on a tablet: make an API key, copy it and the setup for Claude, use it, and revoke it. The key
// is not written to any evidence.
import { API, run, WEB } from "../harness.mjs";
import { hide, need, ownClipboard, ownVenue, RUN } from "../own-venue.mjs";

const principal = `prueba-${RUN}`;

await run("developers", async ({ page, step, read, answer }) => {
  const copied = await ownClipboard(page);
  const dialog = page.getByRole("dialog");
  const revoke = page.getByRole("button", { name: `Revocar la clave de ${principal}` });
  const open = async () => {
    await page.goto(`${WEB}/?section=developers`);
    await page.getByRole("heading", { name: "Claves de API" }).waitFor();
  };
  let venue;
  let key;
  const ask = async (what, method, route, body) => {
    const res = await fetch(`${API}${route}`, {
      method,
      headers: { apikey: key, ...(body && { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() }) },
      body: body && JSON.stringify(body),
    });
    const text = await res.text();
    answer(`${what} -> ${res.status}`, text);
    return { status: res.status, body: JSON.parse(text) };
  };

  await step("a new restaurant has no keys", async () => {
    venue = await ownVenue(page, "claves");
    await open();
    await page.getByText("Aún no hay claves.").waitFor();
  });
  await step("a key needs the name of who uses it", async () => {
    await page.getByRole("button", { name: "Nueva clave" }).tap();
    await dialog.getByRole("button", { name: "Crear clave" }).tap();
    await dialog.locator("#key-principal ~ p").waitFor();
  });
  await step("make a key to write, shown once", async () => {
    await dialog.locator("#key-principal").fill(principal);
    await dialog.getByLabel("Rol").selectOption({ label: "Escritura" });
    await dialog.getByRole("button", { name: "Crear clave" }).tap();
    await dialog.getByText("Copia esta clave ahora.").waitFor();
    await dialog.getByRole("button", { name: "Copiar clave" }).tap();
    key = await copied();
    need(/^oc_[0-9a-f]{32}$/.test(key), "what is copied is not a key");
    need((await dialog.locator("code").first().innerText()) === key, "the copied key is not the one shown");
    await hide(page, key);
  });
  await step("the setup for Claude carries that key and this address", async () => {
    await dialog.getByRole("button", { name: "Copiar la configuración de Claude Desktop" }).tap();
    const { command, args, env } = JSON.parse(await copied()).mcpServers.opencovers;
    need(command === "npx" && args.join(" ") === "-y @opencovers/mcp", `it runs ${command} ${args}`);
    need(env.OPENCOVERS_API_KEY === key && env.OPENCOVERS_BASE_URL === WEB, "another key or address");
    await dialog.getByRole("button", { name: "Copiar el comando de Claude Code" }).tap();
    const line = await copied();
    need(line.startsWith("claude mcp add opencovers ") && line.includes(`OPENCOVERS_API_KEY=${key}`) && line.includes(`OPENCOVERS_BASE_URL=${WEB}`), "the command lacks the key or the address");
    await dialog.getByRole("button", { name: "Copiar el id del local" }).tap();
    need((await copied()) === venue.id, "another restaurant's id");
  });
  await step("the list has the key, and never shows it again", async () => {
    await dialog.getByRole("button", { name: "Hecho" }).tap();
    await dialog.waitFor({ state: "detached" });
    await page.reload();
    await page.getByRole("listitem").filter({ hasText: principal }).getByText("Escritura").waitFor();
    need(!(await page.content()).includes(key), "the page holds the key");
  });
  await step("the server lists it, without the key", async () => {
    const { keys } = await read(`${venue.V}/keys`);
    need(keys.length === 1 && keys[0].principal === principal && keys[0].role === "write", "not that key alone");
    need(!JSON.stringify(keys).includes(key), "the list gives the key away");
  });
  await step("the key reaches this restaurant alone, and writes", async () => {
    const { body } = await ask("the restaurants of the key", "GET", "/v1/venues");
    need(body.venues.length === 1 && body.venues[0].id === venue.id, "not this restaurant alone");
    const added = await ask("a party added to the waitlist", "POST", `${venue.V}/waitlist`, { partySize: 2, guest: { name: `Prueba clave ${RUN}` } });
    need(added.status < 300, `the write answers ${added.status}`);
  });

  await step("a key can be kept when asked", async () => {
    await revoke.tap();
    await dialog.getByRole("button", { name: "Conservar clave" }).tap();
    await dialog.waitFor({ state: "detached" });
    await revoke.waitFor();
  });
  await step("revoke it", async () => {
    await revoke.tap();
    await dialog.getByRole("button", { name: "Revocar clave" }).tap();
    await dialog.waitFor({ state: "detached" });
    await page.reload();
    await page.getByText("Aún no hay claves.").waitFor();
  });
  await step("the key opens nothing any more", async () => {
    need((await ask("the restaurants of the revoked key", "GET", "/v1/venues")).status === 401, "it still works");
    need((await read(`${venue.V}/keys`)).keys.length === 0, "the server still lists it");
  });
}, { signIn: false });
