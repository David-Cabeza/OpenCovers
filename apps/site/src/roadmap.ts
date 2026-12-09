/** Quién tiene que moverse para que algo ocurra. "nada" = solo trabajo propio. */
export type Gate = "nada" | "propietario" | "un local" | "un tercero";

export type CommitmentState =
  | "sin empezar"
  | "en curso"
  | "condicionado"
  | "en riesgo"
  | "cumplido"
  | "no cumplido"
  | "recortado";

export type Evidence = { label: string; href: string };

/** Una enmienda nunca borra la fila: se añade debajo, con fecha y motivo. */
export type Amendment = { date: string; text: string };

export type Commitment = {
  id: string;
  quarter: "T1" | "T2" | "T3" | "T4";
  /** Fecha objetivo visible. Es un objetivo, nunca un hecho. */
  due: string;
  title: string;
  measure: string;
  gates: Gate[];
  ifMissed: string;
  state: CommitmentState;
  /** Obligatoria (al menos un enlace https) cuando state es "cumplido". En otros estados es solo avance. */
  evidence: Evidence[];
  amendments: Amendment[];
};

export type Counter = { label: string; value: number; goal: number; floor: number; note?: string };

export type Milestone = {
  name: string;
  when: string;
  commitment: string;
  story: string;
  headline: string;
  gates: Gate[];
};

export type Item = { text: string; done: string; gates: Gate[] };
export type Quarter = {
  key: "ahora" | "t1" | "t2" | "t3" | "t4";
  horizon: "Ahora" | "Siguiente" | "Después";
  when: string;
  motto: string;
  goal: string;
  items: Item[];
  note?: string;
};

export type Today = { area: string; works: string; preview: string; missing: string };

/** Se cambia en cada actualización mensual del cuadro. */
export const updatedAt = "2026-12-09";

export const northStar =
  "Que un restaurante dé un servicio completo con un software que puede leer, alojar y abandonar, y que cualquiera pueda comprobar que funciona.";

export const manifesto: string[] = [
  "Hoy ningún restaurante usa OpenCovers. Empezamos por ahí porque todo lo demás depende de que nos creas.",
  "Lo que sí existe es un motor que no deja reservar dos veces la misma mesa. Lo impide la base de datos, y la regla y su prueba están publicadas.",
  "En 2027 queremos que un local dé de cenar un sábado con este software. Después tres. Después diez.",
  "El libro de reservas es del local. Vive en una base de datos que el local controla, y puede llevárselo entero cuando quiera.",
  "Lo que la sala necesita para trabajar es abierto y gratuito, y lo seguirá siendo. Lo que cobramos, con OpenCovers Cloud, es operarlo por ti: alojamiento, copias, actualizaciones y soporte. El código es el mismo.",
  "Cada compromiso de esta página tiene fecha, medida y enlace a la prueba. Los que no cumplamos se quedan aquí, marcados, con el motivo.",
  "Ven a romperlo. Si lo consigues, lo publicamos con tu nombre y lo arreglamos.",
];

export const counters: Counter[] = [
  { label: "Locales en servicio", value: 0, goal: 10, floor: 3, note: "Servicios servidos sin doble reserva: 0" },
  { label: "Terceros que pasan el kit de conformidad", value: 0, goal: 3, floor: 1 },
  { label: "Personas de fuera acreditadas", value: 0, goal: 25, floor: 10 },
];

export const countersNote =
  "Los tres están a cero y así los publicamos. El primer número es el objetivo para el 15 de diciembre de 2027; el segundo, el suelo por debajo del cual diremos que el año no se cumplió. Un local está \"en servicio\" cuando lleva todas sus reservas aquí cuatro semanas seguidas, con acuerdo firmado y una restauración ensayada. La demo no cuenta.";

export const boardRule =
  "Un compromiso fallado se queda en el cuadro, con su causa. Puede recibir una sola fecha nueva. Si falla dos veces, se recorta o se retira aquí, a la vista. \"Cumplido\" exige un enlace a la prueba. Lo que depende de un local o de otra persona lo dice, y su fecha se mueve en público el día en que esa condición falla.";

export const boardWarning =
  "Pendiente incómodo: la demo está abierta con unas condiciones y un aviso de privacidad que no ha revisado un abogado. El 3 de diciembre de 2026 decidimos no encargar esa revisión.";

const ADR_0014 = "https://github.com/David-Cabeza/OpenCovers/blob/main/docs/adr/0014-remote-mcp-oauth.md";

export const commitments: Commitment[] = [
  {
    id: "C1",
    quarter: "T1",
    due: "31 mar",
    title: "La base aguanta datos reales",
    measure:
      "Restauración ensayada cada semana y publicada; tormenta nocturna de 10.000 escrituras sin un solape; tres navegadores en las pruebas; versiones con marcha atrás; instancia estable por versión etiquetada.",
    gates: ["propietario"],
    ifMissed: "No se abre ningún piloto y se congela toda función nueva.",
    state: "sin empezar",
    evidence: [],
    amendments: [{ date: "2026-12-03", text: "La tormenta nocturna, los tres navegadores y la marcha atrás dejan de cerrar la Puerta del Sábado y pasan a objetivos del piloto. El compromiso y su fecha no cambian." }],
  },
  {
    id: "C2",
    quarter: "T1",
    due: "15 ene · 31 mar",
    title: "La revisión legal deja de ser una pregunta",
    measure:
      "15 ene: encargada, o escrito aquí que no se encarga y qué queda apagado. 31 mar: textos revisados aplicados.",
    gates: ["propietario"],
    ifMissed:
      "La demo sigue diciendo \"textos sin revisar\", ningún local entra con datos reales y el Primer Servicio mueve su fecha ese día.",
    state: "recortado",
    evidence: [],
    amendments: [{ date: "2026-12-03", text: "No se encargará una revisión profesional, así que no habrá textos revisados que aplicar. Los avisos se escriben desde la norma y la guía de la AEPD. Queda apagado: peticiones de reseña, captación de contactos, la pregunta de consentimiento, el enlace dentro del email de confirmación y, por ahora, los recordatorios." }, { date: "2026-12-09", text: "Las alergias y dietas con clientes reales dejan de estar apagadas en OpenCovers Cloud: las anota el personal con el permiso del comensal y un texto versionado (ADR-0046). Sin revisión de un abogado, y con la evaluación de impacto, el reparto de responsabilidades y la conservación por decidir." }],
  },
  {
    id: "C3",
    quarter: "T1",
    due: "1 mar a 30 abr",
    title: "La Prueba del Doble",
    measure:
      "Dos meses para que cualquiera intente una doble reserva. Resultados y medición de carga publicados antes del 15 may.",
    gates: ["propietario"],
    ifMissed: "Se mueve con C1. Si alguien lo rompe, se publica con su nombre y se arregla.",
    state: "sin empezar",
    evidence: [],
    amendments: [],
  },
  {
    id: "C4",
    quarter: "T2",
    due: "31 mar · 30 jun",
    title: "La puerta de agentes, completa",
    measure:
      "MCP remoto con permiso y revocación, y aislamiento entre locales probado. A 30 jun, un cliente que no es nuestro completa una reserva.",
    gates: ["un tercero"],
    ifMissed: "Sigue apagado y lo decimos.",
    state: "en curso",
    evidence: [{ label: "Avance: la parte 1 está fusionada y apagada por defecto (ADR-0014)", href: ADR_0014 }],
    amendments: [],
  },
  {
    id: "C5",
    quarter: "T2",
    due: "30 jun",
    title: "Primer Servicio",
    measure:
      "Un restaurante, cuatro semanas en solitario tras dos en paralelo, cero dobles reservas e informe público de incidencias.",
    gates: ["un local"],
    ifMissed:
      "Desde julio, el tiempo de producto va a conseguir el piloto. Sin acuerdo firmado a 30 jun, el objetivo de diez locales baja a tres.",
    state: "condicionado",
    evidence: [],
    amendments: [{ date: "2026-12-03", text: "Deja de depender de una revisión legal. Sigue haciendo falta cumplir la Puerta del Sábado." }],
  },
  {
    id: "C6",
    quarter: "T2",
    due: "30 jun · 30 sep",
    title: "Contrato 1.0 y kit de conformidad",
    measure:
      "Contrato con versión, registro de cambios y política de cambios incompatibles; un comando que examina cualquier instalación. A 30 sep, un tercero lo pasa sin ayuda.",
    gates: ["un tercero"],
    ifMissed: "El contrato sigue en 0.x y no pedimos a nadie que integre contra él.",
    state: "sin empezar",
    evidence: [],
    amendments: [{ date: "2026-12-03", text: "Deja de depender de una revisión legal. Los casos a medias que la esperaban necesitan una decisión del propietario." }],
  },
  {
    id: "C7",
    quarter: "T2",
    due: "30 jun · 15 dic",
    title: "La Brigada",
    measure:
      "10 personas de fuera acreditadas a 30 jun; 25 a 15 dic, con un segundo revisor habitual. Todo el año, primera respuesta de una persona en 48 horas.",
    gates: ["un tercero", "propietario"],
    ifMissed: "Publicamos dónde se cayó la gente y cambiamos las tareas. El plazo no se rebaja en silencio.",
    state: "sin empezar",
    evidence: [],
    amendments: [],
  },
  {
    id: "C8",
    quarter: "T3",
    due: "30 sep",
    title: "Tres locales y Sin el Autor",
    measure:
      "Tres locales en servicio, uno operado un mes por otra persona. Informe público de OpenCovers Cloud: los costes reales de operar los locales fundadores y el precio que resulta.",
    gates: ["un local", "un tercero"],
    ifMissed:
      "No entra ningún local más hasta publicar por qué. La decisión se publica ese día con los datos que haya.",
    state: "sin empezar",
    evidence: [],
    amendments: [{ date: "2026-12-03", text: "Deja de depender de una revisión legal." }],
  },
  {
    id: "C9",
    quarter: "T3",
    due: "30 sep",
    title: "Que nos revise alguien de fuera",
    measure:
      "Revisión de seguridad externa con informe público. De pago o por pares en abierto; diremos cuál.",
    gates: ["un tercero", "propietario"],
    ifMissed: "Se publica que no se hizo. Sin ella no hay beta.",
    state: "sin empezar",
    evidence: [],
    amendments: [],
  },
  {
    id: "C10",
    quarter: "T4",
    due: "15 dic",
    title: "Diez locales y beta",
    measure:
      "Objetivo de diez locales, tres operados por otros. Beta solo si todos sus criterios se cumplen a la vez.",
    gates: ["un local", "un tercero", "propietario"],
    ifMissed: "Seguimos diciendo pre-alfa y publicamos qué faltó, criterio por criterio.",
    state: "sin empezar",
    evidence: [],
    amendments: [{ date: "2026-12-03", text: "Deja de depender de una revisión legal." }],
  },
];

export const milestones: Milestone[] = [
  {
    name: "La Prueba del Doble",
    when: "Objetivo: del 1 de marzo al 30 de abril de 2027",
    commitment: "C3",
    story:
      "Dos meses con una instancia pública abierta para que cualquiera intente reservar dos veces la misma mesa. Las reglas y el método están publicados, los datos son inventados y la misma tormenta de escrituras corre cada noche con su semilla a la vista.",
    headline:
      "Si aguanta, contaremos cuánta gente lo intentó. Si alguien lo rompe, contaremos cómo, con su nombre, y cómo se arregló.",
    gates: ["propietario"],
  },
  {
    name: "Primer Servicio",
    when: "Objetivo: junio de 2027",
    commitment: "C5",
    story:
      "La primera noche en que un restaurante trabaja solo con OpenCovers, sin libro paralelo. Antes, dos semanas con dos libros. La meta es llegar además con una semana de ensayo, un simulacro de caída con el personal y una hoja de servicio impresa en la barra.",
    headline: "Publicaremos el informe completo, incidencias incluidas. El nombre del local, solo si quiere.",
    gates: ["un local"],
  },
  {
    name: "Sin el Autor",
    when: "Objetivo: tercer trimestre de 2027",
    commitment: "C8",
    story:
      "Un local trabaja un mes entero en una instancia que ha instalado, actualizado y restaurado alguien que no es quien creó el proyecto, sin que este toque nada.",
    headline:
      "Es la prueba de que autohospedable es verdad. Publicaremos el informe de tropiezos de esa persona, entero.",
    gates: ["un local", "un tercero"],
  },
];

export const quarters: Quarter[] = [
  {
    key: "ahora",
    horizon: "Ahora",
    when: "Final de 2026",
    motto: "Decidir y abrir la cocina",
    goal: "Tomar las decisiones de las que cuelga el año y dejar tareas reales para quien llegue.",
    items: [
      { text: "Avisos escritos desde la norma", done: "Cada aviso que lee un comensal sigue la tabla por capas de la AEPD y cita su fuente.", gates: ["nada"] },
      { text: "Un servidor para la instancia estable", done: "Hay una máquina aparte de la demo lista para versiones etiquetadas.", gates: ["propietario"] },
      { text: "Fallar con seguridad", done: "Una operación atascada no puede bloquear las reservas de un local sin límite de tiempo.", gates: ["nada"] },
      { text: "MCP remoto: permisos y pantalla de consentimiento", done: "Un agente pide permiso y el local lo concede o lo revoca.", gates: ["nada"] },
      { text: "Tareas reservadas para personas", done: "La Brigada tiene sus partidas, sus etiquetas y una ruta de diez minutos.", gates: ["propietario"] },
    ],
  },
  {
    key: "t1",
    horizon: "Siguiente",
    when: "Enero a marzo de 2027",
    motto: "Demuéstralo",
    goal: "Que cualquiera pueda comprobar lo que afirmamos, y que la pila esté lista para los datos de un local.",
    items: [
      { text: "La Puerta del Sábado, parte técnica", done: "Todo lo de la lista de más abajo está en verde, y se ve cada semana.", gates: ["propietario"] },
      { text: "MCP remoto completo", done: "Un agente alojado reserva con permiso, y ninguna vía deja leer otro local.", gates: ["nada"] },
      { text: "El comensal, informado", done: "El widget dice quién es el responsable, cómo contactarle y dónde está su aviso.", gates: ["nada"] },
      { text: "Centro de confianza", done: "Cada afirmación sobre datos y seguridad lleva al lado su prueba, o dice \"sin revisar\".", gates: ["nada"] },
      { text: "Mover una reserva a otro día", done: "La sala cambia fecha y hora sin cancelar y volver a crear.", gates: ["nada"] },
      { text: "Ficha de cliente en la app de sala", done: "La sala ve quién viene y su historial.", gates: ["nada"] },
      { text: "Hoja de servicio", done: "La lista del turno llega lista para imprimir antes de abrir.", gates: ["nada"] },
      { text: "Se abre La Prueba del Doble", done: "La instancia estable queda abierta al reto, con las reglas publicadas.", gates: ["propietario"] },
    ],
  },
  {
    key: "t2",
    horizon: "Siguiente",
    when: "Abril a junio de 2027",
    motto: "Úsalo de verdad",
    goal: "Un local real en servicio y un contrato que se puede versionar.",
    items: [
      { text: "Acuerdo con el primer local", done: "Firmado, con las cláusulas tipo de la Comisión Europea: quién responde de los datos, horario de soporte y cómo se sale.", gates: ["un local"] },
      { text: "Primer Servicio", done: "Cuatro semanas seguidas en solitario, sin una doble reserva.", gates: ["un local"] },
      { text: "Importador", done: "El fichero de reservas del local entra, y repetir la carga no duplica.", gates: ["un local"] },
      { text: "Contrato 1.0 y kit de conformidad", done: "Un comando examina cualquier instalación y dice qué casos pasa.", gates: ["nada"] },
      { text: "Disponibilidad medida", done: "La instancia estable publica su objetivo del 99,5 % mensual y sus incidentes.", gates: ["nada"] },
      { text: "Recordatorio y reconfirmación", done: "Construidos y apagados, con el consentimiento comprobado antes de cada envío. Por ahora no se construyen.", gates: ["propietario"] },
      { text: "Informes", done: "Cubiertos, no presentados, cancelaciones, origen y antelación, con exportación.", gates: ["nada"] },
      { text: "Lista de espera pública", done: "El local la enciende en Ajustes; el comensal se apunta informado, sin casilla obligatoria, y recibe aviso cuando hay mesa.", gates: ["nada"] },
      { text: "Instálalo sin nosotros", done: "Alguien de fuera instala de cero y otra persona restaura una copia, con sus informes.", gates: ["un tercero"] },
    ],
    note: "Desde el 1 de julio de 2027 no empezamos ninguna función nueva que no haya pedido un local o un integrador. La fiabilidad, la seguridad y el contrato no esperan a nadie.",
  },
  {
    key: "t3",
    horizon: "Después",
    when: "Julio a septiembre de 2027",
    motto: "Que no dependa de nosotros",
    goal: "Que el proyecto funcione sin que su autor toque nada.",
    items: [
      { text: "Informe del primer piloto", done: "Publicado: qué funcionó, qué falló y qué echó en falta el local.", gates: ["un local"] },
      { text: "Segundo y tercer local", done: "En servicio, con un alta que se hace en menos de dos horas siguiendo la guía.", gates: ["un local"] },
      { text: "Sin el Autor", done: "Un mes de servicio en una instancia que opera otra persona.", gates: ["un tercero"] },
      { text: "Revisión de seguridad externa", done: "Informe público, y sus hallazgos como tareas abiertas.", gates: ["un tercero"] },
      { text: "Costes y precio de OpenCovers Cloud", done: "Publicados el 30 de septiembre, con los costes reales de operar los locales fundadores.", gates: ["propietario"] },
      { text: "Los cinco catálogos pendientes del widget", done: "Catalán, francés, alemán, italiano y portugués, revisados por un nativo. Es una mejora: para mostrar un idioma basta una traducción fiel.", gates: ["un tercero"] },
      { text: "Depósito con la cuenta del propio local", done: "Solo si un local en servicio lo pide: cobra y devuelve un depósito sin que guardemos una tarjeta.", gates: ["propietario", "un local"] },
    ],
  },
  {
    key: "t4",
    horizon: "Después",
    when: "Octubre a diciembre de 2027",
    motto: "Diez mesas puestas",
    goal: "Llegar al número sin bajar ninguna puerta.",
    items: [
      { text: "Locales cuatro a diez", done: "En servicio, sin bajar ninguna puerta para llegar al número.", gates: ["un local"] },
      { text: "Actualizar sin cortar el servicio", done: "Dos procesos y un despliegue que no pierde ninguna reserva.", gates: ["nada"] },
      { text: "Beta", done: "Solo si se cumple todo a la vez: tres locales o más y uno sin el autor, ningún caso de conformidad a medias, restauración ensayada en cada instancia, contrato 1.0, cero dobles reservas, revisión externa hecha.", gates: ["propietario"] },
      { text: "Informe anual y hoja de ruta 2028", done: "Los cuatro trimestres, con lo fallado. El 2028 se escribe con los informes de los locales.", gates: ["propietario"] },
    ],
  },
];

export const saturdayGateIntro =
  "Ningún dato real de un comensal entra en ninguna instancia hasta que todo esto sea verdad a la vez. Es una puerta, no una fecha: si falta una línea, el piloto espera y aquí lo decimos. El 3 de diciembre de 2026 la estrechamos a lo que pide la ley, lo que necesita la seguridad y la exportación del local; el resto son objetivos del piloto.";

export const saturdayGate: { group: string; items: string[] }[] = [
  {
    group: "Que no se pierda el libro",
    items: [
      "Copia cifrada fuera de la máquina y una restauración automática cada semana, con su duración publicada.",
      "Una instancia para el piloto, aparte de la demo, con imágenes etiquetadas que no corren como administrador.",
    ],
  },
  {
    group: "Que la regla aguante",
    items: [
      "Pruebas que enfrentan altas, cambios y cancelaciones sobre la misma mesa y sobre el tope de sobreventa.",
      "Límites de tiempo, parada ordenada, comprobación de salud contra la base de datos y límite de peticiones a las escrituras con clave.",
      "La lista de comprobación previa al primer local, completa.",
    ],
  },
  {
    group: "Que nos enteremos",
    items: [
      "Una alerta cuando algo cae, cuando falla la copia o cuando caduca el certificado.",
      "Registros sin emails, teléfonos ni nombres, con un test que los busca.",
    ],
  },
  {
    group: "Que los datos estén en regla",
    items: [
      "El comensal sabe quién es el responsable, cómo contactarle y dónde está su aviso (art. 13 del RGPD).",
      "Si alojamos los datos de un local, contrato de encargo firmado con las cláusulas tipo de la Comisión Europea (art. 28.3).",
      "Procedimiento de brechas por escrito (art. 33).",
      "Al borrar, los datos quedan bloqueados como pide la ley española (art. 32 de la LOPDGDD). Está por diseñar.",
      "Las alergias y dietas son datos de salud. Solo las anota el personal, con el permiso del comensal y con un texto versionado.",
      "Ningún profesional ha revisado esto, y lo decimos.",
    ],
  },
  {
    group: "Que el local pueda irse con su libro",
    items: ["El local puede exportar todo lo que guarda."],
  },
  {
    group: "Objetivos del piloto, a 30 de junio de 2027 (no cierran la puerta)",
    items: [
      "El widget y el enlace del comensal, recorridos en Chromium, Safari y Firefox en cada cambio.",
      "Una tormenta aleatoria de escrituras cada noche y versiones que se pueden deshacer sin restaurar un volcado.",
      "Hoja de servicio impresa antes de cada turno, un simulacro de caída con el personal y el procedimiento de brechas ensayado.",
      "Ningún despliegue de jueves a domingo y horario de soporte por escrito.",
      "Mover una reserva a otro día desde todas las puertas: faltan las herramientas MCP.",
    ],
  },
];

export const today: Today[] = [
  { area: "Reservas y disponibilidad", works: "Crear, modificar, cancelar y sentar. Mover una reserva a otra fecha, hora o zona desde la agenda de la sala o por la API. La base de datos rechaza la doble reserva. Política de reserva por local y explicación de por qué un hueco está cerrado.", preview: "", missing: "Mover una reserva desde las herramientas MCP. Ver en la sala dónde estaba antes (la API ya lo guarda)." },
  { area: "Mesas y sala", works: "Zonas, combinaciones, asignación automática, plano y editor visual, vista previa al servicio y su impresión.", preview: "", missing: "" },
  { area: "Aviso de retraso", works: "Una integración, como un agente de chat o un conserje, avisa de 1 a 30 minutos de retraso de un comensal; la agenda muestra la hora prevista y el personal lo marca como visto. El motor solo lo guarda: no retiene ni libera la mesa.", preview: "", missing: "Ninguna promesa al comensal de que la mesa se guarda." },
  { area: "Clientes", works: "Una ficha por local emparejada por email o teléfono, fusión y lista de bloqueados, por API.", preview: "", missing: "Pantalla en la app de sala." },
  { area: "Lista de espera y sin reserva", works: "En la app de sala.", preview: "La lista pública: construida, apagada por defecto en cada local y encendida en los restaurantes de prueba nuevos de la demo; textos sin revisión de abogado.", missing: "Aviso de mesa lista." },
  { area: "Cara al comensal", works: "", preview: "Widget de reservas y enlace para ver, cambiar o cancelar. Antes de enviar sus datos, el widget muestra quién es el responsable y, si el local los ha puesto, cómo contactarle y dónde está su aviso. Siete idiomas, de los que español e inglés están revisados.", missing: "El enlace dentro del email, sin decidir; revisión nativa de los otros catálogos; pruebas en navegadores reales." },
  { area: "Mensajes", works: "", preview: "Emails de confirmación, cambio, cancelación y reenvío del enlace: solo en español, texto provisional sin revisión profesional. Salen por defecto cuando un administrador del local confirma el remitente y la identidad; el local puede encenderlos o apagarlos. Cada email al comensal termina con un pie fijo: quién responde de sus datos y cómo contactarlo, por qué le escribimos, para qué se usan sus datos, cómo pedir acceso, rectificación o supresión y cómo oponerse, y el enlace al aviso de privacidad del local. Es un texto provisional, escrito a partir de la ley y de la guía de la AEPD, sin revisión profesional.", missing: "Recordatorio, baja por STOP, SMS y WhatsApp." },
  { area: "No presentados y pagos", works: "Estados de la reserva y estado de reconfirmación, puestos a mano.", preview: "", missing: "Reconfirmación por el comensal, depósitos y garantía con tarjeta." },
  { area: "Agentes e integraciones", works: "API documentada, webhooks firmados, feed de eventos y servidor MCP con 21 herramientas, publicado en npm.", preview: "MCP remoto: la primera de sus tres partes, apagada.", missing: "El punto de entrada /mcp, contrato con versión, kit de conformidad, instancia estable para integradores." },
  { area: "Informes", works: "Una vista de ritmo.", preview: "", missing: "Cubiertos, no presentados, origen y exportaciones." },
  { area: "Varios locales", works: "Locales aislados entre sí. Equipo con invitaciones, roles y registro de auditoría.", preview: "", missing: "Panel de grupo." },
  { area: "Privacidad", works: "Borrado con recuento, retención automática con un plazo que un administrador del local ajusta en la app de sala, consentimiento por reserva. Bloqueo al borrar: lo que se borra o se corrige se guarda sellado durante el plazo de bloqueo del local, que un administrador ajusta, y solo lo abre un comando del operador (ADR-0045).", preview: "", missing: "Centro de confianza." },
  { area: "Operación", works: "Despliegue con Docker Compose en una orden y demo pública con datos inventados. Imagen de la API sin root. Copias cifradas cada 4 horas, con un script de restauración.", preview: "", missing: "Restauración ensayada cada semana, alertas, marcha atrás." },
  { area: "Comunidad", works: "Guía de contribución, gobernanza, política de seguridad.", preview: "", missing: "Ninguna contribución externa acreditada todavía." },
  { area: "Locales en servicio", works: "Ninguno.", preview: "", missing: "El primero." },
];

export const todayLegend = "124 de los 133 casos de conformidad pasan y 9 están a medias, y decimos por qué. Uno de los que están a medias es alergias y dietas: está en la API y en la app de sala, apagado por defecto, y falta en las herramientas MCP. La demo lo tiene encendido, solo para datos inventados. Con comensales reales se encenderá solo en OpenCovers Cloud, con un texto de consentimiento aprobado el 9 de diciembre de 2026. No lo ha revisado un abogado y quedan por decidir la evaluación de impacto, el reparto de responsabilidades y el plazo de conservación.";

export const notPlanned: string[] = [
  "Paridad de funciones con las plataformas consolidadas. Llevan años de oficio en depósitos, marketing a clientes, integraciones de TPV y soporte a escala. Igualamos solo lo que la sala usa en cada servicio.",
  "Decir que hay pagos. 2027 trae la decisión de diseño y, como mucho, un depósito con un local voluntario y su propia cuenta.",
  "Marketing a clientes. Segmentos, campañas, recuperación, cumpleaños, encuestas que derivan a reseñas y tarjetas regalo chocan con la regla de guardar el dato mínimo.",
  "Clientes compartidos entre locales, comedor privado y eventos con entrada.",
  "Pases de Wallet, registro de temas, modo PWA y plugins que ejecutan código.",
  "IA propia. Ni voz, ni predicción de no presentados. La puerta para agentes deja entrar la de otros.",
  "Un marketplace para consumidores. Necesita una gran audiencia y acuerdos comerciales.",
  "Enriquecer fichas con datos de consumo de terceros. Es un dato que un motor abierto no debería poseer.",
  "Sacar reservas de otras plataformas con el acceso del local. Rompe sus condiciones de uso.",
  "Cobro con hardware y telefonía alojada. Piden dispositivos, licencias de pago y costes por minuto.",
  "Certificaciones de seguridad. Las tiene quien opera el servicio, no el código. Documentamos cómo autohospedar con seguridad.",
  "Alta en autoservicio de OpenCovers Cloud. En 2027 el alta es asistida y solo para hasta tres locales fundadores; para el resto, importadores, datos de ejemplo y documentación.",
];

export const whyNotEstablished =
  "Si hoy necesitas depósitos, un CRM completo, soporte por teléfono o un portal que te traiga comensales, las plataformas consolidadas lo hacen bien y nosotros todavía no. OpenCovers es para quien pone otra cosa primero: que el libro viva en su propia base de datos, poder leer el código que decide una reserva, y abrir la puerta a cualquier web, TPV o agente sin esperar a que entre en el plan de producto de otro.";

export const foundingVenues = {
  title: "Buscamos los primeros locales de OpenCovers Cloud",
  lead: "OpenCovers Cloud es el servicio que opera OpenCovers por ti: alojamiento, copias, actualizaciones y soporte. Todavía no está abierto a cualquiera ni es para tu servicio de esta noche. Buscamos hasta tres restaurantes que quieran ser los primeros, con nosotros al lado.",
  blocks: [
    { h: "A quién buscamos", t: "Un local independiente, de una sala, que hoy lleva las reservas en un libro, una hoja de cálculo, por teléfono o con un programa con el que no está contento, con el dueño o el encargado en sala, y que no necesita garantía con tarjeta para funcionar." },
    { h: "Qué ofrecemos", t: "Alta asistida, carga inicial y formación de sala. Una instancia propia que operamos nosotros, con copia diaria. Un canal directo con horario escrito. Tus peticiones ordenan esta hoja de ruta. Tus datos, exportados cuando quieras." },
    { h: "Cómo se entra", t: "De una de dos formas, que acordamos por escrito antes de empezar. Con un precio de fundador. O sin coste, a cambio de participar: probar funciones que aún están en desarrollo, darnos tu opinión y aceptar que puede haber incidencias, que resolvemos lo antes posible. En los dos casos te decimos por escrito qué se aplicaría después." },
    { h: "Qué pedimos", t: "Dos semanas con dos libros en paralelo. Una persona de contacto y quince minutos a la semana. Permiso para publicar el informe de incidencias, sin datos personales." },
    { h: "Qué no prometemos", t: "Atención a cualquier hora, funciones con fecha, ni disponibilidad garantizada. Sí prometemos avisar con tres meses de cualquier cambio, y que la versión que instalas tú seguirá siendo gratuita." },
  ],
  closing: "No empezaremos hasta que haya un acuerdo firmado. Los textos legales son provisionales y no los ha revisado ningún abogado, y no prometemos que cumplan ninguna norma. Cuando lo estén, lo diremos aquí. Tu nombre no aparece en ningún sitio sin tu permiso.",
  /** Buzón propio y mensaje preparado (mailto). La web no recoge ni envía datos: lo que se escribe sale del programa de email de quien escribe. */
  contact: {
    address: "locales@opencovers.dev",
    subject: "Local fundador: quiero saber más",
    body: [
      "Hola, soy de un restaurante y me interesa ser local fundador de OpenCovers Cloud.",
      "",
      "Nombre del local y ciudad:",
      "Tipo de cocina y número aproximado de cubiertos por servicio:",
      "Cómo llevas hoy las reservas (libro, hoja de cálculo, teléfono, otro programa):",
      "Qué te haría más falta para probarlo:",
      "Mejor forma y hora para hablar:",
      "",
      "Entiendo que OpenCovers está en fase pre-alfa y que no empezaréis hasta tener un acuerdo firmado, y que los textos legales son provisionales y no los ha revisado ningún abogado.",
    ].join("\n"),
    note: "Esta página no recoge datos: el botón abre tu programa de email con un mensaje preparado y lo que escribas sale de tu email, no de la web. Solo lo leerá el mantenedor y lo usaremos únicamente para responderte sobre este programa. Si prefieres no dar datos del local, escribe solo \"quiero saber más\".",
  },
};
