# Subencargados de OpenCovers Cloud

- Estado: borrador 2026-12, sin revisión de abogado. No es asesoramiento jurídico.
- Acompaña al contrato de encargo del tratamiento, que se está rehaciendo sobre las cláusulas oficiales europeas.
- Las garantías de transferencia se toman de los textos públicos de cada empresa, como los resume la política de privacidad del sitio (`apps/site/public/privacidad.html`). El proveedor no las ha verificado más allá de esos textos.
- Esta lista no afirma que ningún subencargado cumpla ninguna norma.

## Dónde están los datos

Cada restaurante tiene su propia instalación. Las visitas llegan cifradas y directas a su servidor, sin otra empresa en medio que pueda leerlas. Las copias de seguridad salen ya cifradas y se guardan en una empresa distinta de la que aloja el servidor. El nombre y el país de las dos empresas se escriben aquí antes de firmar el contrato.

## Supuestos

1. El restaurante es el responsable y el proveedor de OpenCovers Cloud su encargado. Es un supuesto, no verificado ([ADR-0046](../adr/0046-allergies-on-for-real-guests.md), punto abierto 2).
2. La instalación usa `compose.prod.yaml`, donde el HTTPS termina en el propio servidor, y manda sus copias a otra empresa (`BACKUP_REMOTE`, [instalar.md](../instalar.md)). Con datos reales no se pone delante un túnel ni un intermediario que lea el tráfico ([ADR-0034](../adr/0034-own-instance-behind-a-tunnel.md#amendment-of-2026-12-27-no-tunnel-in-front-of-real-guest-data)).
3. La instancia no funciona en modo demo. Por eso no hay inicio de sesión con Google: el motor solo lo ofrece en modo demo ([docs/deploy.md](../deploy.md), variables `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`).

## Abierto

1. Si el correo sale por la cuenta de Resend de la instancia o por la del propio restaurante (ver la fila de Resend).

## Datos por confirmar

- `{{HOSTING_PROVIDER}}`, `{{HOSTING_REGION}}`.
- `{{BACKUP_STORAGE_PROVIDER}}`, `{{BACKUP_REGION}}`.
- `{{PAYMENT_PROVIDER}}`: quién cobra el servicio al restaurante.
- `{{MONITORING_PROVIDER}}`: los servicios de alertas de la instancia.

## Lista

| Subencargado | Qué hace | Datos que ve | Dónde | Garantía de transferencia | Estado |
| --- | --- | --- | --- | --- | --- |
| {{HOSTING_PROVIDER}} | Aloja el servidor de la instancia y su base de datos. | Todos los datos de la instalación, en el disco del servidor. | {{HOSTING_REGION}} | Ninguna si el centro está en el EEE. Por confirmar. | Se escribe antes de firmar el contrato. |
| {{BACKUP_STORAGE_PROVIDER}}. Nunca es la misma empresa que aloja el servidor. | Guarda la copia de la base de datos fuera del servidor. | Archivos cifrados con `age`. El proveedor del almacén no tiene la clave. La rotación los borra a los 30 días como máximo. | {{BACKUP_REGION}} | Ninguna si está en el EEE. Por confirmar. | Se escribe antes de firmar el contrato. |
| Resend | Envía los correos de las reservas a los clientes y los avisos al restaurante, si el restaurante activa el correo. | Dirección de destino y contenido: nombre del restaurante, fecha, hora, número de personas, enlaces de autogestión y, en el aviso al restaurante, el nombre del cliente. Nunca las alergias. | Envío desde la región UE (Irlanda). Empresa de Estados Unidos, con datos de cuenta allí. | Marco de Privacidad de Datos UE-EE. UU. y, si dejara de valer, cláusulas contractuales tipo, según sus textos. Su acuerdo de tratamiento forma parte de sus condiciones. | Confirmado si el correo sale por la cuenta de la instancia. Si el restaurante pone su propia clave de Resend ([ADR-0038](../adr/0038-the-config-says-which-mail-account-sends.md)), Resend es encargado directo del restaurante, no subencargado. |

## Lo que no es subencargado de los datos de los clientes

- **Google.** El inicio de sesión con Google solo existe en modo demo. Una instancia de OpenCovers Cloud no lo usa.
- **{{PAYMENT_PROVIDER}}, el cobro del servicio.** El enlace de pago cobra al restaurante. Solo ve los datos de facturación del restaurante, que el proveedor trata como responsable, no como encargado. Nunca ve datos de los clientes del restaurante. OpenCovers no cobra al comensal ni guarda datos de tarjeta.
- **GitHub.** Aloja el código y el sitio público. No recibe datos de ninguna instancia. Nadie debe poner datos personales en una incidencia pública.
- **El proveedor del asistente de IA** que el restaurante conecte por MCP o por su propia integración. Lo elige y lo contrata el restaurante.
- **Los destinos de webhooks** que el restaurante registra. Son destinatarios que elige el restaurante.
- **La empresa del DNS.** Dice en qué dirección está el servidor. El tráfico no pasa por ella. Si es Cloudflare, los dos nombres van en «Solo DNS».
- **Los servicios de alertas, {{MONITORING_PROVIDER}}.** Miran `/health/ready` y reciben un aviso cuando sale una copia. No ven datos de los clientes. Si vieran alguno, entrarían en esta lista con el aviso de abajo.

## Cómo se avisa de un cambio

1. El proveedor avisa al restaurante por escrito, a {{CLIENT_CONTACT}}, con **30 días** de antelación a un alta o a un cambio (valor propuesto). El aviso dice quién es, qué hace, qué datos ve, dónde y con qué garantía.
2. El mismo día actualiza este archivo y anota el cambio en el historial de abajo.
3. El restaurante puede oponerse en ese plazo, por escrito y con un motivo. Si no hay acuerdo, puede terminar el servicio sin penalización.
4. Si un subencargado deja de prestar el servicio de golpe o tiene una violación grave, el proveedor puede cambiarlo antes de los 30 días para proteger los datos (valor propuesto). Lo avisa en cuanto pueda, con el motivo, y el restaurante conserva su derecho de oposición.

## Historial

| Fecha | Cambio |
| --- | --- |
| 2026-12 | Primera versión del borrador. |
| 2026-12-27 | Ninguna empresa intermedia lee el tráfico: Cloudflare sale de la lista. Las copias van a una empresa distinta de la del servidor. |
