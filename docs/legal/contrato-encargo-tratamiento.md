# Contrato de encargo del tratamiento (plantilla)

- Estado: borrador 2026-12, sin revisión de abogado. No es asesoramiento jurídico.
- Uso: plantilla para un restaurante que contrata OpenCovers Cloud. Se rellena por cliente. Los valores reales no se escriben en el repositorio.
- Base: artículo 28 del Reglamento (UE) 2016/679 (RGPD) y la Ley Orgánica 3/2018 (LOPDGDD), leídos en sus textos públicos, y lo que hace hoy el código de este repositorio.
- Este documento no afirma que ninguna de las partes cumpla ninguna norma.

## Cláusulas a revisar cuando el proveedor sea una sociedad

El proveedor es hoy una persona física que trabaja como autónomo. Su condición es constituir una sociedad antes de cobrar a un cuarto local, o antes del primer incidente con datos de salud, lo que ocurra antes. Entonces hay que reescribir lo que va entre `[CHANGEABLE]` y `[/CHANGEABLE]`:

1. La identificación del proveedor en "Partes".
2. La cláusula 6, sobre quién trata los datos por cuenta del proveedor.
3. La cláusula 18, responsabilidad, límite y seguro.
4. La firma.

## Supuestos

1. El restaurante es el responsable del tratamiento de los datos de sus clientes y de su personal. El proveedor es su encargado. Es un supuesto del propietario del proyecto, no verificado ([ADR-0046](../adr/0046-allergies-on-for-real-guests.md), decisión 5).
2. Cada restaurante tiene su propia instancia: su propia base de datos y sus propios contenedores, detrás de un túnel de Cloudflare ([ADR-0034](../adr/0034-own-instance-behind-a-tunnel.md), `compose.tunnel.yaml`).
3. La facturación del servicio va fuera del motor. El proveedor de cobro no ve datos de los clientes del restaurante.
4. La instancia funciona con `BLOCKING` activado, como viene por defecto ([ADR-0045](../adr/0045-erased-data-is-blocked-before-it-is-destroyed.md)).
5. Las alergias y dietas (`DIETARY`) solo se activan si el restaurante lo decide, por escrito.

## Abierto

Estos puntos no están resueltos y este contrato no los resuelve:

1. Si hace falta una evaluación de impacto (art. 35 RGPD) para las alergias y dietas ([ADR-0046](../adr/0046-allergies-on-for-real-guests.md), punto abierto 1).
2. El reparto exacto de papeles entre el restaurante y el proveedor (punto abierto 2). La cláusula 1 parte del supuesto 1.
3. Si los valores de alergias se conservan menos tiempo que el resto de la reserva, y cuánto (punto abierto 3).
4. Si se adoptan tal cual las cláusulas contractuales tipo de la Comisión Europea para responsables y encargados (Decisión de Ejecución (UE) 2021/915), como dice la hoja de ruta, en lugar de este texto propio.
5. Cloudflare termina el HTTPS y lee el tráfico en claro, datos de salud incluidos. Que una instancia real use el túnel es decisión del responsable ([ADR-0034](../adr/0034-own-instance-behind-a-tunnel.md), enmienda de 2026-12-09).

## Datos por confirmar

- `{{HOSTING_PROVIDER}}` y `{{HOSTING_REGION}}`: dónde corre la instancia. Candidato: Hetzner (la demo está en Hetzner Cloud, Helsinki). No confirmado para clientes.
- `{{BACKUP_STORAGE_PROVIDER}}` y `{{BACKUP_REGION}}`: dónde se guarda la copia cifrada fuera de la máquina. Candidato: Hetzner Storage Box.
- `{{PROVIDER_PRIVACY_CONTACT}}`: el canal del proveedor para privacidad e incidentes.
- `{{PROVIDER_DPO}}`: si el proveedor ha designado delegado de protección de datos.
- `{{INSURANCE}}`: si el proveedor tiene seguro de responsabilidad civil profesional, y cuál.
- `{{JURISDICTION}}`: los juzgados competentes.
- `{{SERVICE_CONTRACT_REF}}`: el contrato de servicio al que va unido este.

Los valores propuestos de este texto (plazos y límites) están marcados como "valor propuesto". No salen de ninguna norma.

---

## Partes

**El responsable del tratamiento** ("el Restaurante"): {{CLIENT_NAME}}, con NIF {{CLIENT_TAX_ID}} y domicilio en {{CLIENT_ADDRESS}}. Contacto para este contrato: {{CLIENT_CONTACT}}.

**El encargado del tratamiento** ("el Proveedor"):
[CHANGEABLE: depende de que el proveedor sea autónomo]
{{LEGAL_NAME}}, persona física que trabaja como autónomo, con NIF {{LEGAL_TAX_ID}} y domicilio en {{LEGAL_ADDRESS}}.
[/CHANGEABLE]
Contacto para privacidad e incidentes: {{PROVIDER_PRIVACY_CONTACT}}.

Este contrato va unido al contrato de servicio de OpenCovers Cloud {{SERVICE_CONTRACT_REF}}. Si los dos dicen cosas distintas sobre datos personales, manda este.

## 1. Objeto

El Proveedor trata datos personales por cuenta del Restaurante para prestarle OpenCovers Cloud: alojar y mantener una instancia propia del motor de reservas OpenCovers (API, aplicación del personal, widget de reservas y servidor MCP), con sus copias de seguridad, actualizaciones y soporte.

## 2. Duración

Este contrato dura lo mismo que el contrato de servicio. Al terminar se aplica la cláusula 13. Las obligaciones de confidencialidad y las de la cláusula 12 (datos bloqueados) siguen después, mientras el Proveedor conserve algún dato.

## 3. Naturaleza y finalidad

El tratamiento consiste en recoger por cuenta del Restaurante, registrar, conservar, consultar, modificar, bloquear, suprimir y copiar (copias de seguridad) los datos del anexo A. Es automatizado y lo hace el software OpenCovers en la instancia del Restaurante.

La finalidad es gestionar las reservas, la lista de espera y las mesas del Restaurante, enviar a sus clientes los correos de sus reservas, si el Restaurante los activa, y dar acceso a su personal y a las integraciones que el Restaurante autorice.

El Proveedor no usa los datos para ningún fin propio. No los vende, no los cruza con los de otros restaurantes, no hace perfiles y no los usa para entrenar ningún sistema.

## 4. Datos y personas afectadas

El anexo A describe los tipos de datos y las categorías de interesados. Incluye categorías especiales: las alergias e intolerancias son datos de salud, y las dietas `halal` y `kosher` pueden revelar una creencia religiosa.

## 5. Instrucciones del Restaurante

1. El Proveedor trata los datos solo siguiendo instrucciones documentadas del Restaurante. Son instrucciones este contrato, el contrato de servicio, la configuración que el Restaurante guarda en su instancia (por ejemplo, el plazo de conservación `retentionDays` o el periodo de bloqueo `blockingYears`) y las peticiones por escrito a {{PROVIDER_PRIVACY_CONTACT}}.
2. Si una ley de la Unión o de España obliga al Proveedor a tratar los datos de otro modo, se lo dirá al Restaurante antes de hacerlo, salvo que esa ley lo prohíba.
3. Si el Proveedor cree que una instrucción infringe el RGPD u otra norma de protección de datos, se lo dirá al Restaurante de inmediato.
4. Activar las alergias y dietas (`DIETARY=on`) en la instancia es una instrucción del Restaurante. El Proveedor no la activa sin ella.

## 6. Confidencialidad

[CHANGEABLE: depende de que el proveedor sea autónomo]
El Proveedor es hoy una sola persona y no tiene empleados. Nadie más accede a la instancia por su cuenta. Si en algún momento otra persona necesitara acceso, el Proveedor se lo dirá antes al Restaurante y esa persona firmará un compromiso de confidencialidad.
[/CHANGEABLE]

El Proveedor guarda secreto sobre los datos, también después de terminar el contrato. Solo accede a datos personales de la instancia cuando lo necesita para prestar el servicio, atender una petición del Restaurante o resolver un incidente.

## 7. Seguridad

1. El Proveedor aplica las medidas del anexo B. Son las que el código y la documentación de este repositorio describen hoy, con sus limitaciones.
2. El anexo B dice también lo que todavía no existe. El Proveedor no presenta esas medidas como hechas.
3. El Proveedor puede cambiar una medida por otra que proteja al menos igual. Si una medida empeora, se lo dirá antes al Restaurante.

## 8. Subencargados

1. El Restaurante da una autorización general previa para que el Proveedor use los subencargados de la lista del anexo C ([subencargados.md](subencargados.md)).
2. El Proveedor avisará por escrito al Restaurante de cualquier alta o cambio de subencargado con **30 días** de antelación (valor propuesto). El aviso dice quién es, qué hace, qué datos ve y dónde.
3. El Restaurante puede oponerse en ese plazo, por escrito y con un motivo. Si no se ponen de acuerdo, el Restaurante puede terminar el servicio sin penalización, y se aplica la cláusula 13.
4. El Proveedor impone a cada subencargado, por contrato, obligaciones de protección de datos equivalentes a las de este contrato. Con los grandes proveedores, ese contrato es el acuerdo de tratamiento que forma parte de sus condiciones. El Proveedor responde ante el Restaurante de lo que haga el subencargado, en los términos de la cláusula 18.

## 9. Derechos de los interesados

El Restaurante atiende los derechos de sus clientes y de su personal. El Proveedor le ayuda con lo que el motor hace hoy, que es esto:

- **Supresión.** El Restaurante la hace él mismo, con un administrador, desde la aplicación o con `POST /v1/venues/{venueId}/erasure`. La respuesta da los recuentos de lo borrado (reservas, fichas de cliente, entradas de lista de espera, entradas de bloqueo que se mantienen) y `blockedUntil`, la fecha en que se destruirá la copia bloqueada (cláusula 12).
- **Rectificación.** El personal puede cambiar o borrar la nota de la reserva y las alergias y dietas. El cliente puede cambiar la nota desde su enlace de autogestión. **El nombre y el contacto de una reserva no se pueden rectificar hoy**: ninguna ruta del motor lo hace. Si llega esa petición, el Proveedor ayudará al Restaurante a buscar una solución caso por caso, y lo dirá por escrito.
- **Retirada del consentimiento de alergias.** El personal borra el valor desde la aplicación, o una integración envía `dietary: null`. El valor anterior queda bloqueado (cláusula 12).
- **Acceso y portabilidad.** El Restaurante puede leer los datos de un cliente con la aplicación y con la API (búsqueda de reservas, ficha de cliente). La exportación del local (cláusula 13) lleva los datos de todos los clientes: no hay hoy una exportación de un solo cliente para entregársela. Si el Restaurante la necesita, el Proveedor le ayudará a sacarla.
- **Limitación y oposición.** El motor no tiene una función propia para ellas. El Proveedor ayudará al Restaurante a resolverlas a mano.

Si un interesado escribe al Proveedor, el Proveedor no contesta sobre el fondo. Pasa la petición al Restaurante en un plazo de **5 días hábiles** (valor propuesto).

## 10. Ayuda con la seguridad, las violaciones, las evaluaciones de impacto y las consultas previas

El Proveedor ayuda al Restaurante a cumplir sus obligaciones de los artículos 32 a 36 del RGPD, con la información de que dispone:

- describe las medidas del anexo B y responde a preguntas sobre ellas;
- notifica las violaciones de seguridad según la cláusula 11;
- da la información técnica que el Restaurante necesite para decidir si hace una evaluación de impacto y para hacerla, y para una consulta previa a la autoridad de control si la hubiera. Si la evaluación hace falta, sigue sin decidir (apartado "Abierto").

## 11. Violaciones de la seguridad de los datos

1. El Proveedor avisará al Restaurante sin dilación indebida, y como máximo en **24 horas** desde que tenga conocimiento de una violación que afecte a sus datos (valor propuesto; es una estimación, no sale de ninguna norma).
2. Si no tiene toda la información en ese momento, avisará con lo que tenga y la completará por fases.
3. El aviso tendrá, como mínimo, lo que pide el artículo 33.3 del RGPD: la naturaleza de la violación, las categorías y el número aproximado de interesados y de registros, el contacto del Proveedor, las consecuencias probables y las medidas tomadas o propuestas.
4. Notificar a la Agencia Española de Protección de Datos en 72 horas (art. 33) y, en su caso, comunicar a los clientes afectados (art. 34) son obligaciones del Restaurante. El Proveedor le ayuda con la información y los borradores.
5. El procedimiento está en [procedimiento-violaciones-seguridad.md](procedimiento-violaciones-seguridad.md).

## 12. Datos bloqueados

1. Cuando el motor suprime o rectifica un dato (por petición, por fin del plazo de conservación, o al cambiar la nota o las alergias), primero guarda una copia sellada y bloqueada, como pide el artículo 32 de la LOPDGDD ([ADR-0045](../adr/0045-erased-data-is-blocked-before-it-is-destroyed.md)).
2. La copia está cifrada con una clave pública. El servidor no tiene la clave privada, que se guarda fuera del servidor, en el gestor de contraseñas del Proveedor.
3. El Restaurante fija el periodo de bloqueo (`blockingYears`, de 1 a 6 años, 3 por defecto). Al terminar el periodo, el motor destruye la copia.
4. Ninguna ruta de la API, ni la aplicación, ni el servidor MCP devuelven un dato bloqueado. Solo lo abre una orden del operador (`blocked:export`), con la clave privada, el local y la referencia de la petición. Cada apertura deja un registro con el local, el motivo, la fecha y el número de filas, sin ningún valor.
5. El Proveedor solo ejecuta esa orden a petición escrita del Restaurante, para atender un requerimiento de un juez, del Ministerio Fiscal o de una autoridad competente, como la AEPD. Entrega el resultado al Restaurante por un canal protegido y borra su copia.

## 13. Fin del servicio: devolución y supresión

Lo que existe hoy:

- Mientras el servicio está activo, el Restaurante puede leer todos sus datos con la aplicación y con la API (reservas, clientes, lista de espera, eventos, registro de auditoría).
- Un administrador del local descarga desde la aplicación, en un solo fichero JSON, todo lo que el local guarda ([ADR-0047](../adr/0047-a-venue-exports-everything-it-holds.md)). El fichero lleva las alergias y dietas, que son datos de salud. No lleva secretos ni los datos bloqueados. El Proveedor puede hacer la misma exportación con la orden `venue:export` si el Restaurante ha perdido el acceso.
- No existe todavía la baja de un local en el motor. [ADR-0045](../adr/0045-erased-data-is-blocked-before-it-is-destroyed.md), decisión 14, dice que, al construirla, el local que se va recibe sus datos bloqueados abiertos y la instancia destruye su copia.

Lo que se acuerda:

1. Al terminar, el Restaurante elige por escrito entre recibir sus datos o que se supriman. Si no elige en **30 días** (valor propuesto), el Proveedor se los entrega y después los suprime.
2. El Proveedor entrega la exportación del local en JSON, cifrada, por un canal protegido, y explica cómo abrirla.
3. Los datos bloqueados se entregan abiertos al Restaurante, que pasa a custodiarlos durante el resto de su periodo de bloqueo. Después el Proveedor destruye su copia.
4. Tras la entrega, el Proveedor borra la instancia (contenedores, volúmenes y base de datos) en un plazo de **30 días** (valor propuesto), y avisa por escrito cuando lo ha hecho.
5. Las copias de seguridad cifradas no se borran una a una. Caducan solas: la rotación las elimina a los 30 días como máximo ([docs/hardening.md](../hardening.md)).
6. El Proveedor solo conserva un dato después si una ley de la Unión o de España le obliga, y se lo dice al Restaurante.

## 14. Información y auditorías

1. El Proveedor pone a disposición del Restaurante la información necesaria para demostrar lo que dice este contrato. La mayor parte es pública: el código, las decisiones de arquitectura (`docs/adr/`), el contrato de la API (`docs/contract/`) y la guía de seguridad ([docs/hardening.md](../hardening.md)).
2. El Restaurante puede pedir una auditoría, hecha por él o por un auditor obligado a confidencialidad, como máximo **una vez al año** y con **30 días** de aviso (valores propuestos), salvo después de una violación de seguridad. La auditoría empieza por la documentación. Cada parte paga sus costes.
3. El Proveedor lleva un registro de las actividades de tratamiento que hace por cuenta del Restaurante (art. 30.2 RGPD).

## 15. Transferencias internacionales

Algunos subencargados son empresas de Estados Unidos o tratan datos allí. El anexo C dice cuáles, qué ven y en qué garantía se basa cada transferencia. Según sus propios textos, se acogen al Marco de Privacidad de Datos UE-EE. UU. y, si dejara de valer, a las cláusulas contractuales tipo de la Comisión Europea. El Proveedor no ha verificado esas garantías más allá de esos textos.

El Proveedor no hace ninguna otra transferencia fuera del Espacio Económico Europeo.

## 16. Datos de salud y consentimiento

1. Las alergias, intolerancias y dietas solo se anotan si el Restaurante ha activado la función.
2. Pedir el consentimiento explícito del cliente (art. 9.2.a RGPD) y poder demostrarlo es responsabilidad del Restaurante. El texto de referencia es [docs/contract/dietary-consent-text.md](../contract/dietary-consent-text.md), versión `2026-12-a`. El personal del Restaurante lo lee o lo muestra antes de anotar el dato.
3. El cliente no escribe estos datos en el widget. Solo los anota el personal o una integración autorizada.
4. El motor nunca envía el valor en eventos, webhooks, correos ni registros.
5. Si el Restaurante usa una integración con un asistente de IA (por ejemplo, a través del servidor MCP), el dato pasa por el proveedor de ese asistente. Esa integración la elige y la contrata el Restaurante. Ese proveedor no es subencargado del Proveedor.

## 17. Obligaciones del Restaurante

El Restaurante:

- tiene una base jurídica para cada dato que trata, e informa a sus clientes con su propio aviso de privacidad;
- configura los plazos de conservación y de bloqueo de su local;
- da a su personal y a sus integraciones el acceso mínimo que necesitan, y lo retira cuando ya no lo necesitan;
- no mete en la instancia datos que el servicio no necesita;
- avisa al Proveedor si conoce un incidente o un acceso indebido.

## 18. Responsabilidad

[CHANGEABLE: depende de que el proveedor sea autónomo]
1. Cada parte responde de los daños que cause por incumplir este contrato o el RGPD, según el artículo 82 del RGPD.
2. El Proveedor es una persona física que trabaja como autónomo y responde con su patrimonio personal. Por eso, en lo que permita la ley, la responsabilidad total del Proveedor frente al Restaurante por este contrato se limita a lo que el Restaurante le haya pagado por el servicio en los **12 meses** anteriores al hecho (valor propuesto).
3. Ese límite no se aplica a los daños causados con dolo o culpa grave, ni a lo que la ley no permita limitar. No limita los derechos de los interesados frente a cualquiera de las partes.
4. Seguro: {{INSURANCE}}.
[/CHANGEABLE]

## 19. Ley aplicable y jurisdicción

Este contrato se rige por la ley española. Las partes se someten a {{JURISDICTION}}.

## Firmas

Por el Restaurante: {{CLIENT_NAME}}. Fecha: ____.

[CHANGEABLE: depende de que el proveedor sea autónomo]
Por el Proveedor: {{LEGAL_NAME}}. Fecha: ____.
[/CHANGEABLE]

---

## Anexo A. Descripción del tratamiento

**Interesados**

- Clientes del Restaurante que reservan, se apuntan a la lista de espera o llegan sin reserva.
- Personal del Restaurante con cuenta en la aplicación.
- Personas que el Restaurante bloquea (lista de bloqueo).

**Datos de los clientes**

- Nombre y contacto (un email o un teléfono).
- Datos de la reserva: fecha, hora, número de personas, zona y mesas, estado, idioma, canal por el que llegó, aviso de retraso (de 1 a 30 minutos), valoración y reconfirmación.
- La nota de la reserva (texto libre).
- El consentimiento guardado y su fecha, cuando el canal lo pide.
- Alergias, intolerancias y dietas, solo si el Restaurante activa la función: datos de salud (art. 9 RGPD). Las dietas `halal` y `kosher` pueden revelar una creencia religiosa. Se guarda con el valor quién lo anotó, cuándo y la versión del texto de consentimiento.
- Entradas de lista de espera: nombre, contacto, día, número de personas y franja.
- Lista de bloqueo: una huella del email o del teléfono calculada con una clave secreta, no el dato, con el motivo y las fechas.
- Las copias bloqueadas de lo anterior (cláusula 12), cifradas.

**Datos del personal**

- Nombre y email de cada cuenta, su rol en el local y las invitaciones.
- Las sesiones: la fecha, la dirección IP y el navegador desde los que se entró.
- El registro de auditoría de miembros (identificadores y roles, sin datos de contacto).

**Datos técnicos**

- Registros de la API: líneas de arranque y de error. La API no registra las peticiones. Un error inesperado puede llevar detalles técnicos, y no se descarta que alguno contenga un dato como un email. El valor de las alergias nunca se escribe en un registro.
- Registros de las copias de seguridad: nombres de archivo, tamaños y recuentos, sin datos.

**Operaciones**: las de la cláusula 3.

**Conservación**: la fija el Restaurante (`retentionDays`, de 30 a 1095 días, 400 por defecto). El motor borra cada hora lo que ha cumplido el plazo y lo bloquea antes (cláusula 12). Los enlaces de autogestión caducan 48 horas después del final de la reserva. Las entradas de lista de espera que llegan por el widget se borran cuando termina el día pedido.

**Dónde**: en la instancia del Restaurante, en {{HOSTING_PROVIDER}}, {{HOSTING_REGION}}. Las copias cifradas, en {{BACKUP_STORAGE_PROVIDER}}, {{BACKUP_REGION}}. El tráfico pasa por Cloudflare (anexo C).

## Anexo B. Medidas de seguridad

Cada medida remite a su fuente en este repositorio. Lo que no está hecho se dice al final.

**Separación y acceso a la red**

- Una instancia por restaurante, con su propia base de datos, contenedores, volúmenes y archivo de secretos ([ADR-0034](../adr/0034-own-instance-behind-a-tunnel.md)).
- Ningún servicio publica un puerto. `cloudflared` sale hacia Cloudflare y solo llega al servidor web (Caddy), no a la API ni a la base de datos.
- Dos nombres separados: uno para el personal y la API, otro solo para el widget de clientes ([docs/deploy.md](../deploy.md), "Behind a Cloudflare Tunnel").
- Cabeceras de seguridad en cada respuesta: política de contenido, prohibición de marcos, `nosniff` ([docs/hardening.md](../hardening.md)).

**Acceso a los datos**

- El personal entra con email y contraseña. Las altas en la instancia están cerradas tras la primera cuenta (`SIGNUP=first-user`). El personal nuevo entra solo por invitación de un administrador, de un solo uso y con caducidad.
- Roles `read`, `write` y `admin`. Borrar datos de un cliente exige `admin`.
- Las claves de API se guardan solo como huella SHA-256. Los enlaces de autogestión de los clientes, también.
- Una petición sobre otro local devuelve "no encontrado".
- Al quitar a un miembro se revocan sus claves y, si no le queda otro local, sus sesiones. Invitaciones, bajas y cambios de rol quedan en un registro de auditoría.

**Protección frente a abusos**

- Límites de peticiones por visitante en el inicio de sesión, el alta, las invitaciones y las rutas públicas. Prueba de trabajo y reto firmado en cada reserva pública.
- Límites de tamaño de las peticiones. Comprobación de las direcciones de webhook (solo `https`, nunca direcciones privadas).

**Contenedores y secretos**

- La API corre sin privilegios: usuario sin permisos de root, sistema de archivos de solo lectura, sin capacidades y sin escalada de privilegios.
- Los secretos van en un archivo de entorno con permisos 600, fuera del repositorio.

**Copias de seguridad**

- Copia de la base de datos cada hora, cifrada con `age` a claves públicas. El servidor no tiene ninguna clave que lea sus propias copias.
- Copia fuera de la máquina y rotación: se borran las copias de más de 30 días, local y remota (`scripts/backup.sh`).
- Restauración con `scripts/restore.sh`, en una base nueva, y repetición de las supresiones hechas desde la copia ([docs/hardening.md](../hardening.md), "Restore").
- Objetivos: perder como máximo 1 hora de datos y restaurar en 30 minutos. `scripts/drill.sh` comprueba una copia restaurándola en una base desechable ([docs/hardening.md](../hardening.md), "Restore drill").

**Supresión y bloqueo**

- Supresión a petición y conservación limitada, con borrado automático cada hora.
- Copia bloqueada sellada con X25519 y AES-256-GCM. La clave privada no está en el servidor. Solo la abre `blocked:export`, que deja registro de cada acceso ([ADR-0045](../adr/0045-erased-data-is-blocked-before-it-is-destroyed.md)).

**Datos de salud**

- Desactivados por defecto. El cliente no los escribe en el widget.
- El valor nunca sale en eventos, webhooks, correos ni registros. Lo comprueban las pruebas de `apps/api/test/dietary.test.ts`.

**Lo que no está hecho todavía**

- No hay alertas: nada avisa si la API cae o si una copia falla (planificado, A3).
- No hay todavía una restauración ensayada con tiempos medidos (planificado, A4).
- No hay límite de peticiones en las escrituras hechas con una clave de API.
- No hay segundo factor ni bloqueo de cuenta en el inicio de sesión.
- El registro de auditoría no cubre inicios de sesión, claves, webhooks ni cambios de configuración. Las lecturas de datos no se registran.
- No hay cifrado por campo en la base de datos. Las alergias se guardan en claro en la base, que está en la instancia.
- Cloudflare lee el tráfico en claro, datos de salud incluidos.
- No hay una revocación masiva de los enlaces de autogestión de los clientes.
- La guía de seguridad no cubre la pila del túnel, y el túnel no se ha probado aún contra Cloudflare real ([ADR-0034](../adr/0034-own-instance-behind-a-tunnel.md), "Not verified").

## Anexo C. Subencargados

La lista, con lo que ve cada uno, dónde y con qué garantía, está en [subencargados.md](subencargados.md). Esa lista forma parte de este contrato en la versión vigente en la fecha de la firma: {{SUBPROCESSOR_LIST_DATE}}.
