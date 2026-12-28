// One scene per feature card in ../../features.json, with the same id. `setup` is off camera and `run` is the clip.
// A clip shows one action and ends on its result. Every name here is invented.

const dialog = (p) => p.getByRole("dialog");
const row = (p, name) => p.locator("main li, main tr").filter({ hasText: name }).first();
const rowMenu = (p, name) => row(p, name).getByRole("button").last();

export const scenes = [
  {
    id: "online-booking",
    async setup(p, h) {
      await p.goto(h.APP + h.widget);
      await p.waitForSelector("input[type=radio]");
      await p.getByText(/Cargando días|Buscando horas libres/).first().waitFor({ state: "hidden" });
    },
    async run(p, h) {
      await h.wait(600);
      await h.click(p.getByRole("button", { name: new RegExp(`\\b${Number(h.date(2).slice(8))}\\b`) }).first());
      const time = p.locator(`label:has(input[value="${h.date(2)} 19:00"])`);
      await h.show(time);
      await h.click(time);
      await h.click(p.getByRole("button", { name: "Continuar" }));
      await h.click(p.getByRole("button", { name: "Continuar" }));
      const fields = p.locator("input:not([type=radio]):not([type=checkbox]), textarea");
      await h.type(fields.nth(0), "Nuria Campos");
      await h.type(fields.nth(1), "nuria.campos@example.com");
      // The confirmation shows the guest's private link, token included. It must not be readable.
      await p.addStyleTag({ content: "input[readonly] { filter: blur(7px) }" });
      await h.click(p.getByRole("button", { name: /^Reservar/ }));
      await h.wait(2500);
      await h.view(`agenda&date=${h.date(2)}`);
      const added = row(p, "Nuria Campos");
      await h.show(added);
      await h.point(added);
    },
  },
  {
    id: "phone-booking",
    async setup(p, h) {
      await h.view("agenda");
    },
    async run(p, h) {
      await h.click(p.getByRole("button", { name: "Nueva reserva" }));
      await dialog(p).locator("input[type=time]").fill("21:45");
      await h.wait(500);
      await dialog(p).locator("input[type=number]").fill("4");
      await h.type(dialog(p).getByLabel("Nombre del cliente"), "Álvaro Sanz");
      await h.type(dialog(p).getByLabel("Contacto"), "alvaro.sanz@example.com");
      await h.click(dialog(p).getByRole("button", { name: "Crear reserva" }));
      const added = row(p, "Álvaro Sanz");
      await h.show(added);
      await h.point(added);
    },
  },
  {
    id: "service-screen",
    // The clip needs two parties past their time, so they are booked here, on the last half hours that have passed.
    // It works at any hour once two half hours the venue takes bookings at have passed since the day changed. With
    // the demo's all-day service that is not so between the day change and about 09:35, and the setup then fails.
    async setup(p, h) {
      await h.view("service");
      await p.evaluate(async (guests) => {
        const post = { method: "POST", headers: { "content-type": "application/json" } };
        const send = async (path, body) => {
          const init = body === undefined ? {} : { ...post, headers: { ...post.headers, "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify(body) };
          const res = await fetch(path, init);
          return { ok: res.ok, json: await res.json() };
        };
        const {
          venues: [venue],
        } = (await send("/v1/venues")).json;
        const base = `/v1/venues/${venue.id}`;
        const { dayChangeTime } = (await send(`${base}/config`)).json;
        const local = (at) => {
          const text = new Date(at).toLocaleString("sv", { timeZone: venue.timezone });
          return { date: text.slice(0, 10), time: text.slice(11, 16) };
        };
        const nightOf = ({ date, time }) => (time < dayChangeTime ? new Date(Date.parse(date) - 864e5).toISOString().slice(0, 10) : date);
        const now = local(Date.now());
        const night = nightOf(now);
        const { reservations } = (await send(`${base}/agenda?night=${night}`)).json;
        for (const r of reservations) {
          // Whoever else is past their time would be on the list too, and a party that an earlier take seated keeps
          // its table.
          if (r.status === "booked" && !r.lateMinutes && `${r.date} ${r.time}` < `${now.date} ${now.time}`) await send(`${base}/reservations/${r.id}/cancel`, {});
          else if (r.status === "seated" && guests.some((g) => g.name === r.guest.name)) await send(`${base}/reservations/${r.id}/status`, { status: "attended" });
        }
        const step = 30 * 60e3;
        const waiting = [...guests];
        let refused;
        for (let at = Math.floor((Date.now() - 5 * 60e3) / step) * step; waiting.length && nightOf(local(at)) === night; at -= step) {
          // A name and no contact, so no guest record gathers visits from one take to the next.
          const { name, partySize } = waiting[0];
          const made = await send(`${base}/reservations`, { ...local(at), partySize, guest: { name } });
          if (made.ok) waiting.shift();
          else refused = made.json;
        }
        if (waiting.length) throw new Error(`no past time left to book tonight: ${JSON.stringify(refused)}`);
      }, [
        { name: "Silvia Rueda", partySize: 2 },
        { name: "Marcos Ibáñez", partySize: 4 },
      ]);
      await h.view("service");
      await p.locator("section ul li button").first().waitFor();
    },
    async run(p, h) {
      await h.wait(1200);
      await h.click(p.getByRole("button", { name: /sin llegar ni avisar/ }));
      // On a phone the second row is below the fold: scroll only what it lacks, so the button stays in view.
      const rows = p.locator("section ul li button");
      await rows.last().evaluate((e) => scrollBy({ top: Math.max(0, e.getBoundingClientRect().bottom - innerHeight + 8), behavior: "smooth" }));
      await h.wait(2000);
      await h.click(rows.first());
      await h.wait(1200);
      await h.click(p.getByRole("button", { name: "Sentar", exact: true }));
    },
  },
  {
    id: "walk-in",
    async setup(p, h) {
      await h.view("floor");
    },
    async run(p, h) {
      await h.click(p.getByRole("button", { name: /sentar a un cliente sin reserva/i }).nth(2));
      await h.type(dialog(p).getByLabel("Nombre del cliente"), "Teresa Vidal");
      await h.click(dialog(p).getByRole("button", { name: "Sentar cliente" }));
    },
  },
  {
    id: "waitlist",
    async setup(p, h) {
      await h.view("waitlist");
    },
    async run(p, h) {
      await h.click(p.getByRole("button", { name: "Añadir" }));
      await dialog(p).locator("input[type=number]").fill("3");
      await h.type(dialog(p).getByLabel("Nombre del cliente"), "Jorge Peña");
      await h.click(dialog(p).getByRole("button", { name: "Añadir a la lista de espera" }));
      await h.wait(800);
      await h.click(row(p, "Jorge Peña").getByRole("button", { name: "Sentar" }));
    },
  },
  {
    id: "guest-records",
    async setup(p, h) {
      await h.view("guests");
      await p.locator("[data-guest-row]").first().waitFor();
    },
    async run(p, h) {
      await h.type(p.getByRole("searchbox", { name: "Buscar clientes" }), "Lucía");
      await p.keyboard.press("Enter");
      await h.wait(900);
      await h.click(p.locator("[data-guest-row]").filter({ hasText: "lucia.prado@example.com" }));
      await h.click(p.getByRole("button", { name: "Fusionar un duplicado en este cliente" }));
      await h.click(dialog(p).locator("[data-guest-row]").filter({ hasText: "lucia.prado.trabajo" }));
      await h.wait(1200);
      await h.click(dialog(p).getByRole("button", { name: "Fusionar fichas" }));
      await dialog(p).waitFor({ state: "detached" });
      await h.show(p.getByRole("heading", { name: "Historial de reservas" }));
    },
  },
  {
    id: "move-booking",
    async setup(p, h) {
      await h.view("agenda");
    },
    async run(p, h) {
      await h.click(rowMenu(p, "Pablo Serrano"));
      await h.click(p.getByRole("menuitem", { name: "Mover reserva" }));
      const later = dialog(p).locator('label:has(input[aria-label="21:45"])');
      await h.show(later);
      await h.click(later);
      const confirm = dialog(p).locator("button[type=submit]");
      await h.show(confirm);
      await h.click(confirm);
      const moved = row(p, "Pablo Serrano");
      await h.show(moved);
      await h.point(moved);
    },
  },
  {
    id: "closed-slot",
    async setup(p, h) {
      await h.view(`availability&date=${h.date(1)}`);
    },
    async run(p, h) {
      const slot = p.getByRole("button", { name: /21:00/ });
      await h.show(slot);
      await h.click(slot);
      await h.wait(1500);
    },
  },
  {
    id: "pre-service",
    async setup(p, h) {
      await h.view("preshift");
    },
    async run(p, h) {
      await h.wait(800);
      await h.show(p.getByText("Cumpleaños", { exact: false }).first());
      await h.point(p.getByText("Cumpleaños", { exact: false }).first());
      await h.wait(900);
      await h.show(p.getByText("grupo grande", { exact: false }).first());
      await h.point(p.getByText("grupo grande", { exact: false }).first());
    },
  },
  {
    id: "pacing",
    async setup(p, h) {
      await h.view("pacing");
    },
    async run(p, h) {
      await h.wait(1200);
      await h.show(p.getByText("21:30", { exact: true }).last());
      await h.point(p.getByText("21:30", { exact: true }).last());
      await h.wait(800);
      await h.click(p.getByRole("button", { name: /siguiente/i }).first());
    },
  },
  {
    id: "room-editor",
    async setup(p, h) {
      await h.view("setup&section=room");
      await p.getByText("Terraza 1", { exact: false }).last().scrollIntoViewIfNeeded();
      await h.wait(600);
    },
    async run(p, h) {
      const table = p.getByText("Terraza 1", { exact: false }).last();
      await h.point(table);
      const box = await table.boundingBox();
      await p.mouse.down();
      await p.mouse.move(box.x - Math.min(150, box.x - 70), box.y + 10, { steps: 25 });
      await p.mouse.up();
      await h.wait(900);
    },
  },
  {
    id: "team",
    async setup(p, h) {
      await h.view("team");
    },
    async run(p, h) {
      await h.wait(800);
      const role = row(p, "Andrés Roca").locator("select");
      await h.show(role);
      await h.point(role);
      await role.selectOption({ label: "lectura" });
      await h.wait(900);
    },
  },
];
