import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import status from "../status.json";
import { REPO } from "./brigada";
import { DEMO_URL, Footer, Nav, SectionHead } from "./chrome";
import { counters, longDate, updatedAt } from "./roadmap";

/* ------------------------------------------------------------------ data */

const screens = [
  {
    name: "Agenda",
    body: "Las reservas del día con su estado y su traza: por qué canal entró cada una (widget, app, API o MCP) y quién la cambió después. Una reserva pasada la medianoche cuenta en la noche de servicio a la que pertenece.",
    img: "/media/agenda.webp",
    alt: "Agenda del día en la app de sala, con las reservas de comida y cena y su estado",
  },
  {
    name: "Plano de sala",
    body: "Mesas con sillas y símbolos de barra, cocina, puerta y planta. Disponibilidad por zona y mesa automática cuando el cliente solo dice hora y personas.",
    img: "/media/floor-plan.webp",
    alt: "Plano de sala con mesas y sillas",
  },
  {
    name: "Editor de plano",
    body: "Mesas redondas, ovaladas, cuadradas y largas, y elementos de sala. Arrastra, rota 90° y redimensiona con ajuste a rejilla.",
    img: "/media/floor-editor.webp",
    alt: "Editor del plano de sala",
  },
  {
    name: "Lista de espera",
    body: "Dos grupos esperando y el botón Sentar, con el ritmo del servicio a la vista. La lista pública, para que el comensal se apunte desde el widget, está en pruebas.",
    img: "/media/waitlist.webp",
    alt: "Lista de espera con dos grupos y el botón Sentar",
  },
  {
    name: "Reserva online",
    body: "El cliente reserva desde tu web, recibe un enlace privado y cambia o cancela sin llamar. Con tus colores y en siete idiomas. En pruebas: los emails al comensal solo salen en español y su texto es provisional.",
    img: "/media/online-booking.webp",
    alt: "Formulario de reserva del widget y página de autoservicio de una reserva, con el restaurante de prueba La Taberna del Faro",
  },
];

export const faqs = [
  {
    t: "Alcance",
    q: "¿Es un CRM o un TPV?",
    a: "No. OpenCovers es el motor de reservas: disponibilidad, reservas, mesas y eventos. No sustituye a tu TPV ni a tu CRM. Guarda una ficha mínima de cliente por local. Hoy no cobra depósitos ni pagos a los comensales y está abierto a combinarse con lo que ya usas.",
  },
  {
    t: "Privacidad",
    q: "¿Qué datos de clientes guarda?",
    a: "Lo mínimo que necesita una reserva: nombre, un contacto, personas, fecha y hora, y una nota opcional de hasta 500 caracteres. Hay una ficha de cliente por local. Un administrador puede borrar los datos de un cliente y recibe un recuento y la fecha hasta la que se conserva una copia cifrada (blockedUntil). El motor conserva huellas y guarda esa copia cifrada de lo que borra. La lee solo un comando del operador, con una clave que no está en el servidor, hasta el fin del periodo de bloqueo del local (de 1 a 6 años, 3 por defecto). Tras ese periodo se destruye. Un trabajo cada hora borra, del mismo modo, los datos de clientes que superan el plazo de retención del local. La demo no guarda nada de esto, porque sus datos son inventados. Describe lo que hace el motor, no es asesoramiento legal.",
  },
  {
    t: "Estado",
    q: "¿En qué estado está?",
    a: "Pre-alfa. Funcionan hoy el motor y su API, la app de sala, el servidor MCP, las copias cifradas con su script de restauración y una demo abierta en demo.opencovers.dev, donde cada visitante recibe un restaurante de prueba con datos inventados. En pruebas están el widget de reservas para la web del local, la lista de espera pública y los emails al comensal, solo en español y con texto provisional. Sin construir: pagos y depósitos, SMS y WhatsApp, recordatorios y adaptadores de TPV. Ningún restaurante lo usa hoy y aún no recomendamos usarlo para reservas reales. OpenCovers Cloud todavía no está abierto. Los textos legales de la demo no los ha revisado un abogado.",
  },
  {
    t: "Hosting",
    q: "¿Puedo autohospedarlo?",
    a: "Sí. Es Apache-2.0. Para probarlo basta Node.js, pnpm y Docker. Para producción, el repositorio incluye un Compose con PostgreSQL, la API y Caddy (que obtiene el certificado HTTPS), un runbook de despliegue y una guía de refuerzo. Sigue siendo pre-alfa.",
  },
  {
    t: "Accesibilidad",
    q: "¿Es accesible?",
    a: "La app de sala ha tenido un repaso de accesibilidad: títulos y regiones, controles con etiqueta, contraste, devolución del foco en los diálogos y un foco visible en el plano de sala, con pruebas automáticas en las pantallas de acceso. No hay una auditoría formal, así que cuéntanos lo que encuentres.",
  },
  {
    t: "Agentes",
    q: "¿Cómo lo opera un agente de IA?",
    a: "Con el servidor MCP incluido: el mismo catálogo de 21 herramientas que la API, expuesto por stdio. Está publicado en npm y en el registro oficial de MCP: npx -y @opencovers/mcp.",
  },
  {
    t: "Pagos",
    q: "¿Y los depósitos y pagos con tarjeta?",
    a: "Todavía no existen: OpenCovers no cobra depósitos ni pagos. Para 2027 hay prevista una decisión de diseño sobre cómo hacerlo. OpenCovers no cobra comisión ni guarda datos de tarjeta.",
  },
  {
    t: "Precio",
    q: "¿Cuánto cuesta?",
    a: "El motor y la app son gratis y open source: los instalas tú y no pagas nada. OpenCovers Cloud es el servicio que los opera por ti, y es de pago. Todavía no está abierto: hay hasta tres plazas de local fundador, con precio de fundador o sin coste a cambio de participar. Sin cifras todavía. Está explicado en la página para restaurantes.",
  },
];

const commands = `git clone ${REPO}.git
cd OpenCovers
docker compose up -d
pnpm install
pnpm db:migrate
pnpm dev`;

const mcpInstall = `claude mcp add opencovers \\
  --env OPENCOVERS_API_KEY=tu-clave \\
  --env OPENCOVERS_BASE_URL=https://demo.opencovers.dev \\
  -- npx -y @opencovers/mcp`;

const sqlRule = `ALTER TABLE "table_allocations"
  ADD CONSTRAINT "table_allocations_no_overlap"
  EXCLUDE USING gist (
    "venue_id" WITH =,
    "table_id" WITH =,
    tstzrange("starts_at", "ends_at", '[)') WITH &&
  ) WHERE ("active");`;

const curlCreate = `curl -X POST "$API/v1/venues/$VENUE/reservations" \\
  -H "apikey: $KEY" \\
  -H "Idempotency-Key: $(uuidgen)" \\
  -H "content-type: application/json" \\
  -d '{"date":"2026-12-12","time":"21:00","partySize":4}'`;

const errorShape = `HTTP 409
{ "code": "slot_taken", "message": "…", "retryable": false }`;

const { facts } = status;

/* ------------------------------------------------------------------ app */

export default function App() {
  return (
    <>
      <a className="skip" href="#contenido">Saltar al contenido</a>
      <Nav />
      <main id="contenido" tabIndex={-1}>
        <Hero />
        <Proof />
        <Try />
        <Integrate />
        <Inside />
        <Status />
        <Next />
        <Faq />
        <Start />
      </main>
      <Footer />
    </>
  );
}

function Table() {
  const chairs = Array.from({ length: 8 }, (_, i) => i * 45);
  const plates = Array.from({ length: 8 }, (_, i) => i * 45 + 22.5);
  return (
    <svg viewBox="0 0 1000 1000" aria-hidden>
      <circle cx="500" cy="500" r="300" fill="var(--accent)" />
      {plates.map((a) => (
        <circle key={a} r="46" fill="var(--bg)" transform={`rotate(${a} 500 500) translate(500 292)`} />
      ))}
      <circle cx="500" cy="500" r="64" fill="var(--bg)" />
      {chairs.map((a) => (
        <rect
          key={a}
          x="-80"
          y="-46"
          width="160"
          height="92"
          rx="30"
          fill="var(--accent)"
          transform={`rotate(${a} 500 500) translate(500 118)`}
        />
      ))}
    </svg>
  );
}

function Hero() {
  return (
    <section className="hero">
      <div className="copy">
        <h1>Tu libro de reservas es tuyo</h1>
        <p className="lead">Motor de reservas open source para restaurantes, con API y servidor MCP.</p>
        <div className="acts">
          {DEMO_URL && <a className="btn accent" href={DEMO_URL}>Probar la demo</a>}
          {!DEMO_URL && <a className="btn accent" href={`${REPO}#quick-start`}>Empieza ahora</a>}
          <a className="btn ghost" href={REPO}>Ver en GitHub</a>
        </div>
        <p className="status">
          Pre-alfa: ningún restaurante lo usa todavía.{DEMO_URL && " La demo es un restaurante de prueba con datos inventados: entras con tu email o con Google y se borra a los 14 días sin uso."}
        </p>
        <p className="door">
          ¿Tienes un restaurante? <a href="/restaurantes/">OpenCovers Cloud</a>
        </p>
      </div>
      <figure className="hero-shot">
        <div className="table-art"><Table /></div>
        <img
          src="/media/agenda-hero.webp"
          width={1160}
          height={500}
          alt="Agenda del día en la app de sala: las reservas de comida con su hora, el nombre, las personas, la mesa y el estado"
          fetchPriority="high"
          decoding="async"
        />
      </figure>
    </section>
  );
}

function Proof() {
  const items: [string, string][] = [
    [`${facts.conformancePass}/${facts.conformanceTotal}`, `casos de conformidad pasan y ${facts.conformancePartial} están a medias, con su motivo`],
    [String(facts.mcpTools), "herramientas MCP, publicadas en npm y en el registro oficial"],
    ["0", "dobles reservas: lo impide una restricción de PostgreSQL, no la aplicación"],
    ["Apache-2.0", "licencia libre, sin cuota. Lo lees, lo alojas y te vas"],
  ];
  return (
    <ul className="proof" aria-label="Datos verificables en el repositorio">
      {items.map(([k, v]) => (
        <li key={k}>
          <b>{k}</b>
          <span>{v}</span>
        </li>
      ))}
    </ul>
  );
}

/* The live thing: book table 4 and watch the database refuse a double booking. */
const SLOTS = [18, 19, 20, 21, 22];
type Booking = { start: number; who: string };
const fmt = (h: number) => `${h % 24}:00`;
const overlaps = (a: number, b: number) => Math.abs(a - b) < 2;
const START_MSG = "Marta ya tiene la mesa de 20:00 a 22:00. Elige una hora que se solape y pulsa reservar. Es una simulación en tu navegador de la regla que aplica PostgreSQL.";

function Try() {
  const initial: Booking[] = [{ start: 20, who: "Marta · 4" }];
  const [bookings, setBookings] = useState<Booking[]>(initial);
  const [sel, setSel] = useState<number>(19);
  const [state, setState] = useState<"free" | "ok" | "no">("free");
  const [msg, setMsg] = useState(START_MSG);

  const whoAt = (h: number) => bookings.find((b) => overlaps(b.start, h))?.who;

  const reserve = () => {
    const clash = bookings.find((b) => overlaps(b.start, sel));
    if (clash) {
      setState("no");
      setMsg(`Rechazada: la mesa 4 ya está ocupada de ${fmt(clash.start)} a ${fmt(clash.start + 2)}. En el motor real lo decide PostgreSQL, no la aplicación.`);
    } else {
      setBookings((b) => [...b, { start: sel, who: "Tú · 2" }]);
      setState("ok");
      setMsg(`Reserva guardada de ${fmt(sel)} a ${fmt(sel + 2)}. Prueba ahora a solapar otra hora.`);
    }
  };
  // A radio group takes one tab stop and moves with the arrow keys, Home and End.
  const onRadioKeys = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!(e.target as HTMLElement).matches('[role="radio"]')) return;
    const i = SLOTS.indexOf(sel);
    let n: number;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") n = (i + 1) % SLOTS.length;
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") n = (i - 1 + SLOTS.length) % SLOTS.length;
    else if (e.key === "Home") n = 0;
    else if (e.key === "End") n = SLOTS.length - 1;
    else return;
    e.preventDefault();
    setSel(SLOTS[n]);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[n]?.focus();
  };
  const reset = () => {
    setBookings(initial);
    setState("free");
    setSel(19);
    setMsg(START_MSG);
  };

  const word = state === "free" ? "libre" : state === "ok" ? "reservada" : "rechazada";

  return (
    <section id="prueba" className="try" data-state={state} aria-labelledby="try-h">
      <div className="copy">
        <SectionHead id="try-h">Intenta reservar la misma mesa dos veces</SectionHead>
        <p aria-live="polite" className="msg"><b>Mesa 4: {word}.</b> {msg}</p>
        <button className="again" type="button" onClick={reset}>Empezar de nuevo</button>
      </div>
      <div className="ctl" role="radiogroup" aria-label="Hora de la reserva, dos horas por reserva" onKeyDown={onRadioKeys}>
        {SLOTS.map((h) => {
          const who = whoAt(h);
          return (
            <button
              key={h}
              type="button"
              role="radio"
              aria-checked={sel === h}
              tabIndex={sel === h ? 0 : -1}
              data-taken={!!who}
              className="row"
              onClick={() => setSel(h)}
            >
              {fmt(h)} – {fmt(h + 2)}
              <span>{who ?? "libre"}</span>
            </button>
          );
        })}
        <button className="go" type="button" onClick={reserve}>Reservar mesa 4</button>
      </div>
    </section>
  );
}

function Code({ label, children }: { label: string; children: string }) {
  return (
    <pre tabIndex={0} aria-label={label}><code>{children}</code></pre>
  );
}

function Integrate() {
  return (
    <section id="integracion" className="integrate" aria-labelledby="integrate-h">
      <SectionHead id="integrate-h">Cómo se integra</SectionHead>
      <div className="proofs">
        <article>
          <div className="claim">
            <h3>La base de datos decide, no la aplicación.</h3>
            <p>
              Una restricción de exclusión GiST rechaza cualquier solapamiento de mesa, con cualquier número de escritores a la vez. Es la migración real del repositorio.
            </p>
          </div>
          <Code label="Restricción de exclusión de PostgreSQL contra el solape de mesas">{sqlRule}</Code>
        </article>
        <article>
          <div className="claim">
            <h3>Una API con contrato público.</h3>
            <p>
              Toda escritura lleva una clave de idempotencia y produce una versión monótona: reintentar tras un fallo no reserva dos veces. Si no queda mesa, el error dice si merece la pena reintentar. Hay webhooks firmados y un feed de eventos, y todos los puntos de entrada escriben por el mismo camino.
            </p>
            <p><a href={`${REPO}/blob/main/docs/contract/openapi.yaml`}>Ver el contrato OpenAPI</a></p>
          </div>
          <div className="pair">
            <Code label="Petición para crear una reserva con curl">{curlCreate}</Code>
            <Code label="Forma del error cuando la mesa ya no está libre">{errorShape}</Code>
          </div>
        </article>
        <article>
          <div className="claim">
            <h3>Tu agente de IA puede reservar.</h3>
            <p>
              El servidor MCP expone {facts.mcpTools} herramientas (<code>reservation.*</code>, <code>waitlist.*</code> y <code>venue.*</code>) a Claude, Cursor y otros hosts, también <code>reservation.availability_explain</code>, que explica por qué un hueco está cerrado. Corre en tu equipo y se instala con npx.
            </p>
            <p><a href={`${REPO}/blob/main/docs/contract/mcp.md`}>Ver el catálogo de herramientas</a></p>
          </div>
          <Code label="Comando para añadir el servidor MCP a Claude Code contra la demo">{mcpInstall}</Code>
        </article>
      </div>
    </section>
  );
}

function Inside() {
  return (
    <section id="dentro" className="inside" aria-labelledby="inside-h">
      <SectionHead id="inside-h">Lo que hay dentro</SectionHead>
      <ul>
        {screens.map((s) => (
          <li key={s.name}>
            <img src={s.img} alt={s.alt} loading="lazy" decoding="async" />
            <h3>{s.name}</h3>
            <p>{s.body}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

const firstSentence = (t: string) => t.split(/\.\s/)[0].replace(/\.$/, "");

function Status() {
  const areas = status.areas.map((a) => a.es);
  const works = areas.filter((a) => a.works && a.works !== "Ninguno.");
  const preview = areas.filter((a) => a.preview);
  const missing = areas.filter((a) => a.missing);
  return (
    <section id="estado" className="state" aria-labelledby="state-h">
      <SectionHead id="state-h">Dónde estamos hoy</SectionHead>
      <p className="lead">Verificado en el repositorio el {longDate(updatedAt)}. Pre-alfa: no es para las reservas de un restaurante real.</p>
      <div className="cols">
        <div>
          <h3>Funciona</h3>
          <ul>{works.map((a) => <li key={a.area}>{a.area}</li>)}</ul>
        </div>
        <div>
          <h3>En pruebas</h3>
          <ul>{preview.map((a) => <li key={a.area}>{a.area}</li>)}</ul>
        </div>
        <div>
          <h3>Sin construir</h3>
          <ul>{missing.map((a) => <li key={a.area}><b>{a.area}.</b> {firstSentence(a.missing)}</li>)}</ul>
        </div>
      </div>
      <p className="more"><a href="/hoja-de-ruta/#donde-estamos-hoy">Ver el detalle de cada área</a></p>
    </section>
  );
}

function Next() {
  return (
    <section id="hoja-de-ruta" className="next" aria-labelledby="next-h">
      <div className="road-row">
        <div>
          <SectionHead id="next-h">Hoja de ruta 2027</SectionHead>
          <p>Tres números, a cero, y así los publicamos. Cada compromiso tiene fecha, medida y prueba a la vista.</p>
          <ul className="counters">
            {counters.map((c) => (
              <li key={c.label}>
                <span className="v">{c.value}</span>
                <span className="l">{c.label}</span>
                <span className="o">{c.value} de {c.goal} · objetivo {c.goal} · suelo {c.floor}</span>
                {c.note && <span className="o">{c.note}</span>}
              </li>
            ))}
          </ul>
          <p><a className="btn" href="/hoja-de-ruta/">Ver la hoja de ruta 2027</a></p>
        </div>
        <div id="brigada" className="brig-row">
          <h3>La Brigada</h3>
          <p>
            En una cocina, la brigada es el equipo y cada persona tiene su partida. Aquí también: hay sitio para quien programa, traduce, prueba en su móvil o ha llevado una sala un viernes por la noche.
          </p>
          <p><a className="btn" href="/brigada/">Ver la Brigada</a></p>
        </div>
      </div>
    </section>
  );
}

function Faq() {
  return (
    <section id="faq" className="faq" aria-labelledby="faq-h">
      <SectionHead id="faq-h">Preguntas</SectionHead>
      <div className="list">
        {faqs.map((f) => (
          <details key={f.q}>
            <summary>{f.q}</summary>
            <p>{f.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function Start() {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(commands);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the commands stay selectable */
    }
  };
  return (
    <section id="empezar" className="start" aria-labelledby="start-h">
      <div className="l">
        <SectionHead id="start-h">Hazlo tuyo</SectionHead>
        <p>Clona el repositorio, levanta PostgreSQL con Docker y monta tu primer local. Necesitas Node.js 22.9+, pnpm y Docker.</p>
        <p className="acts">
          <a className="btn accent" href={`${REPO}#quick-start`}>Ir al repositorio</a>
          {DEMO_URL && <a className="btn ghost" href={DEMO_URL}>o prueba la demo</a>}
        </p>
      </div>
      <div className="r">
        <Code label="Comandos para empezar">{commands}</Code>
        <div className="acts">
          <button className="btn alt" type="button" onClick={copy}>{copied ? "Copiado" : "Copiar comandos"}</button>
          <small>API en :3000, web en :5173. Crea una cuenta y monta tu primer local.</small>
        </div>
      </div>
    </section>
  );
}
