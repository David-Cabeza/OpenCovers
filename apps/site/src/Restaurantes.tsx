import { REPO } from "./brigada-data";
import { DEMO_URL, H, HeadingShift, SectionHead } from "./chrome";
import { FoundingVenues } from "./Roadmap";

export const RESTAURANTES_PAGE = "/restaurantes/";

const includes = [
  "Una instancia propia, solo para tu local. Tus reservas no se mezclan con las de otro.",
  "Alta asistida, carga inicial y formación de sala.",
  "Copias de seguridad cifradas, actualizaciones y vigilancia del servicio, a nuestro cargo. Hay scripts para la copia cifrada de cada hora, para restaurarla, para ensayarlo y para avisar si una copia falla o no llega. Se ponen en cada instalación. Todavía no están en marcha. Ningún local recibe reservas reales sin una restauración ensayada y las alertas puestas en la suya.",
  "Un canal directo con horario escrito. Respondemos en ese horario, no a cualquier hora.",
  "La agenda del día, el plano de sala, la lista de espera y el widget de reservas para tu web, hoy en pruebas.",
  "Descargar desde la app todo lo que guarda tu local, en un fichero JSON. Lo hace un administrador.",
];

const steps = [
  { h: "Nos escribes", t: "Con el botón de más abajo o a locales@opencovers.dev. Cuéntanos cómo llevas hoy las reservas." },
  { h: "Hablamos veinte minutos", t: "Para ver si OpenCovers te sirve a ti y si tú nos sirves a nosotros. Un no a tiempo vale para los dos." },
  { h: "Lo acordamos por escrito", t: "Precio de fundador, o sin coste a cambio de participar. Antes de empezar sabes qué se aplicaría después." },
  { h: "Instalamos y vamos en paralelo", t: "Dos semanas con tu libro de siempre y OpenCovers a la vez. Si algo falla, el libro de siempre manda." },
];

const missing = [
  "Depósitos y pagos con tarjeta del comensal. OpenCovers no cobra al comensal ni guarda datos de tarjeta.",
  "Avisos por SMS o WhatsApp, recordatorios y un informe de ocupación más allá del ritmo del servicio.",
  "Conexión con tu TPV.",
  "Textos legales revisados por un abogado. Los de ahora se redactan con la ley y la guía de la AEPD, y son provisionales. Nadie firma el contrato de encargo sin que lo vea antes un abogado.",
];

const Lede = () => (
  <div className="top">
    <SectionHead id="cloud-t" Title="h1">OpenCovers Cloud</SectionHead>
    <p>
      El motor de reservas de OpenCovers, operado por nosotros. Tú atiendes la sala; nosotros lo hacemos funcionar.
    </p>
  </div>
);

export function Restaurantes() {
  return (
    <HeadingShift value={1}>
      <section id="cloud" className="brig" aria-labelledby="cloud-t">
        <Lede />
        <div className="sub warm">
          <H n={3}>Dónde estamos, antes de que sigas leyendo</H>
          <p>
            OpenCovers está en pre-alfa. OpenCovers Cloud no tiene alta inmediata, ni es para el servicio de esta noche. El alta es a petición, con plaza para hasta tres restaurantes fundadores y con nosotros al lado.
          </p>
          <p className="acts">
            <a className="btn accent" href="#como-se-entra">Cómo se entra</a>
            {DEMO_URL && <a className="btn ghost" href={DEMO_URL}>Probar la demo</a>}
          </p>
        </div>
        <div className="sub">
          <H n={3}>Qué es</H>
          <p>
            Es el mismo motor de reservas que puede instalar cualquiera, con el mismo código. Lo que cambia es quién lo hace funcionar. Si no quieres montar un servidor, lo hacemos nosotros. Si algún día prefieres llevártelo, puedes instalar tú esa misma versión, y es gratis.
          </p>
          <p>
            Una reserva no se puede hacer dos veces sobre la misma mesa a la misma hora: lo impide la base de datos, no la aplicación.
          </p>
        </div>
        <div className="sub green">
          <H n={3}>Qué incluye</H>
          <ul className="cards">
            {includes.map((t) => <li key={t}>{t}</li>)}
          </ul>
        </div>
        <div className="sub ink">
          <H n={3}>Qué todavía no hay</H>
          <p>Mejor que lo sepas ahora que descubrirlo en el servicio.</p>
          <ul>
            {missing.map((t) => <li key={t}>{t}</li>)}
          </ul>
          <p>
            El detalle, por orden y con su estado, está en la <a href="/hoja-de-ruta/">hoja de ruta</a>.
          </p>
        </div>
        <div className="sub">
          <H n={3}>Cómo funciona el alta</H>
          <ol className="cards">
            {steps.map((s) => <li key={s.h}><b>{s.h}.</b> {s.t}</li>)}
          </ol>
        </div>
        <div className="sub">
          <H n={3}>Tus datos y los de tus clientes</H>
          <p>
            Tú eres el responsable de los datos de tus clientes. Nosotros los tratamos por tu cuenta, y firmamos un contrato de encargo antes de empezar. Ese contrato se está rehaciendo sobre las cláusulas oficiales europeas. Hoy hay dos borradores públicos: <a href={`${REPO}/blob/main/docs/legal/subencargados.md`}>la lista de subencargados</a> y <a href={`${REPO}/blob/main/docs/legal/procedimiento-violaciones-seguridad.md`}>el procedimiento ante una violación de seguridad</a>. No los ha revisado un abogado, no prometemos que cumplan ninguna norma y tienen huecos por rellenar.
          </p>
          <p>
            Quién ve tus datos: cada restaurante tendrá su propia instalación. Las visitas llegarán cifradas y directas a su servidor, sin otra empresa en medio que pueda leerlas. Las copias de seguridad saldrán ya cifradas y se guardarán en una empresa distinta de la que aloja el servidor. El nombre y el país de las dos empresas se escriben en la lista de subencargados antes de firmar el contrato. Si activas el correo, sale por Resend, y nunca lleva alergias. La lista de subencargados lo dice con más detalle.
          </p>
          <p>
            Las alergias y dietas son datos de salud, y algunas dietas pueden indicar una creencia religiosa. Solo las anota el personal del local, después de preguntar al comensal con un texto aprobado y de que acepte. El comensal no las escribe en el widget y puede pedir que se borren. Ese texto no lo ha revisado un abogado, y siguen por decidir la evaluación de impacto, el reparto exacto de responsabilidades y cuánto tiempo se conserva el dato.
          </p>
          <p>
            El motor guarda lo mínimo que necesita una reserva. Si un cliente pide que lo borres, el motor lo hace. Con el bloqueo activado, como viene por defecto, te dice también hasta cuándo conserva una copia cifrada que solo abre un comando del operador. Léelo en las <a href="/estado/#faq">preguntas</a>.
          </p>
        </div>
        <div id="como-se-entra">
          <FoundingVenues id="entrar" />
        </div>
        <div className="sub green">
          <H n={3}>Si prefieres instalarlo tú</H>
          <p>
            El programa completo es gratis para cada restaurante, también si lo alojas tú, y su código está a la vista (FSL-1.1-ALv2 y Apache-2.0). Hace falta Node.js, pnpm y Docker, y alguien que lo mantenga.
          </p>
          <p className="acts">
            <a className="btn" href={`${REPO}#quick-start`}>Empieza ahora</a>
            <a className="btn ghost" href="/">Ver la web para desarrolladores</a>
          </p>
        </div>
      </section>
    </HeadingShift>
  );
}

