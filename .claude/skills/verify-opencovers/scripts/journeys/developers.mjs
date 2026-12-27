// Settings > Developers on a tablet: make an API key to write, copy it and the setup for Claude, use it, and revoke
// it; then make one to read. Each change is read back from the server, or proved by using the key.
import { API, run, WEB } from "../harness.mjs";
import { need, ownClipboard, ownVenue, RUN } from "../own-venue.mjs";

const principal = `prueba-${RUN}`;

await run("developers", async ({ page, person, step, read, answer, reply }) => {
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
  });
  await step("the setup for Claude carries that key and this address", async () => {
    await dialog.getByRole("button", { name: "Copiar la configuración de Claude Desktop" }).tap();
    const setup = await copied();
    let server;
    // What JSON.parse says of a text it cannot read quotes it, and it has the key.
    try { server = JSON.parse(setup).mcpServers.opencovers; } catch { throw new Error("what is copied is not a setup for Claude Desktop"); }
    const { command, args, env } = server;
    need(command === "npx" && args.join(" ") === "-y @opencovers/mcp", `it runs ${command} ${args}`);
    need(env.OPENCOVERS_API_KEY === key && env.OPENCOVERS_BASE_URL === WEB, "another key or address");
    await dialog.getByRole("button", { name: "Copiar el comando de Claude Code" }).tap();
    need((await copied()) === `claude mcp add opencovers --env OPENCOVERS_API_KEY=${key} --env OPENCOVERS_BASE_URL=${WEB} -- npx -y @opencovers/mcp`, "the command for Claude Code is another one");
    await dialog.getByRole("button", { name: "Copiar el id del local" }).tap();
    need((await copied()) === venue.id, "another restaurant's id");
  });
  await step("the list has the key, and does not show it", async () => {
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
  await step("the key reaches this restaurant, and not the one of someone else", async () => {
    const { body } = await ask("the restaurants of the key", "GET", "/v1/venues");
    need(body.venues.length === 1 && body.venues[0].id === venue.id, "not this restaurant alone");
    need((await ask("the tables of this restaurant", "GET", `${venue.V}/tables`)).status === 200, "it does not read this one");
    const another = await ownVenue(await person(), "ajeno");
    const { status } = await ask("the tables of the restaurant of someone else", "GET", `${another.V}/tables`);
    need(status === 404, `the other one answers ${status}`);
  });
  await step("and writes in it", async () => {
    const name = `Prueba clave ${RUN}`;
    const added = await ask("a party added to the waitlist", "POST", `${venue.V}/waitlist`, { partySize: 2, guest: { name } });
    need(added.status === 201, `the write answers ${added.status}`);
    const { entries } = await read(`${venue.V}/waitlist`);
    need(entries.length === 1 && entries[0].guestName === name, "the admin does not find it");
  });

  await step("a key can be kept when asked", async () => {
    const revoked = [];
    page.on("request", (r) => { if (r.method() === "DELETE") revoked.push(r.url()); });
    await revoke.tap();
    await reply(dialog.getByRole("button", { name: "Conservar clave" }));
    await dialog.waitFor({ state: "detached" });
    need(revoked.length === 0, "it asked the server to revoke it");
    await page.reload();
    await revoke.waitFor();
  });
  await step("the server keeps it, and it still works", async () => {
    need((await read(`${venue.V}/keys`)).keys.length === 1, "it is not in the list");
    need((await ask("the restaurants of the key that was kept", "GET", "/v1/venues")).status === 200, "it opens nothing");
  });
  await step("revoke it", async () => {
    await revoke.tap();
    await reply(dialog.getByRole("button", { name: "Revocar clave" }));
    await dialog.waitFor({ state: "detached" });
    await page.reload();
    await page.getByText("Aún no hay claves.").waitFor();
  });
  await step("the server refuses the revoked key", async () => {
    need((await ask("the restaurants of the revoked key", "GET", "/v1/venues")).status === 401, "it still works");
    need((await read(`${venue.V}/keys`)).keys.length === 0, "the server still lists it");
  });

  await step("make a key to read", async () => {
    await page.getByRole("button", { name: "Nueva clave" }).tap();
    await dialog.locator("#key-principal").fill(principal);
    await dialog.getByLabel("Rol").selectOption({ label: "Lectura" });
    await dialog.getByRole("button", { name: "Crear clave" }).tap();
    await dialog.getByRole("button", { name: "Copiar clave" }).tap();
    const made = await copied();
    need(/^oc_[0-9a-f]{32}$/.test(made) && made !== key, "what is copied is not a new key");
    key = made;
  });
  await step("the server lets it read, and refuses its write", async () => {
    need((await ask("the tables, with the key to read", "GET", `${venue.V}/tables`)).status === 200, "it does not read");
    const { status } = await ask("a party added to the waitlist, with the key to read", "POST", `${venue.V}/waitlist`, { partySize: 2, guest: { name: "Nadie" } });
    need(status === 403, `the write answers ${status}`);
    need((await read(`${venue.V}/waitlist`)).entries.length === 1, "the waitlist has it");
    const { keys } = await read(`${venue.V}/keys`);
    need(keys.length === 1 && keys[0].role === "read", "the server does not list it to read");
  });
}, { signIn: false });
