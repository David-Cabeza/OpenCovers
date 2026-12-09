# Subencargados de OpenCovers Cloud

- Estado: borrador 2026-12, sin revisión de abogado. No es asesoramiento jurídico.
- Es el anexo C del [contrato de encargo del tratamiento](contrato-encargo-tratamiento.md).
- Las garantías de transferencia se toman de los textos públicos de cada empresa, como los resume la política de privacidad del sitio (`apps/site/public/privacidad.html`). El proveedor no las ha verificado más allá de esos textos.
- Esta lista no afirma que ningún subencargado cumpla ninguna norma.

## Supuestos

1. El restaurante es el responsable y el proveedor de OpenCovers Cloud su encargado. Es un supuesto, no verificado ([ADR-0046](../adr/0046-allergies-on-for-real-guests.md), punto abierto 2).
2. Cada restaurante tiene una instancia propia detrás de un túnel de Cloudflare ([ADR-0034](../adr/0034-own-instance-behind-a-tunnel.md)).
3. La instancia no funciona en modo demo. Por eso no hay inicio de sesión con Google: el motor solo lo ofrece en modo demo ([docs/deploy.md](../deploy.md), variables `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`).

## Abierto

1. El alojamiento y el almacén de copias de los clientes no están elegidos. Hetzner y una Hetzner Storage Box son candidatos.
2. Si se puede limitar a la UE el tratamiento del tráfico en Cloudflare con el plan que se use. No comprobado.
3. Si el correo sale por la cuenta de Resend de la instancia o por la del propio restaurante (ver la fila de Resend).

## Datos por confirmar

- `{{HOSTING_PROVIDER}}`, `{{HOSTING_REGION}}`.
- `{{BACKUP_STORAGE_PROVIDER}}`, `{{BACKUP_REGION}}`.
- `{{PAYMENT_PROVIDER}}`: quién cobra el servicio al restaurante.
- `{{CLOUDFLARE_PLAN}}`: el plan de Cloudflare de la zona y si ofrece alguna opción de región.
- `{{MONITORING_PROVIDER}}`: el servicio de alertas, cuando exista (planificado, A3).

## Lista

| Subencargado | Qué hace | Datos que ve | Dónde | Garantía de transferencia | Estado |
| --- | --- | --- | --- | --- | --- |
| {{HOSTING_PROVIDER}} (candidato: Hetzner) | Aloja el servidor de la instancia y su base de datos. | Todos los datos del anexo A, en el disco del servidor. | {{HOSTING_REGION}}. La demo del proyecto está en Hetzner Cloud, Helsinki (Finlandia). | Ninguna si el centro está en el EEE. Por confirmar. | Candidato |
| {{BACKUP_STORAGE_PROVIDER}} (candidato: Hetzner Storage Box) | Guarda la copia de la base de datos fuera de la máquina. | Archivos cifrados con `age`. El proveedor del almacén no tiene la clave. Se borran a los 30 días. | {{BACKUP_REGION}} | Ninguna si está en el EEE. Por confirmar. | Candidato |
| Cloudflare | Túnel, DNS y HTTPS de los dos nombres de la instancia. | Todo el tráfico, en claro: contraseñas, cookies de sesión, claves de API, datos de los clientes y alergias. Lo dice [ADR-0034](../adr/0034-own-instance-behind-a-tunnel.md). | Red global de Cloudflare. Empresa de Estados Unidos. | Marco de Privacidad de Datos UE-EE. UU. y, si dejara de valer, cláusulas contractuales tipo, según sus textos. Su acuerdo de tratamiento forma parte de sus condiciones. | Confirmado por el diseño de la instancia. Pendiente la decisión del responsable (contrato, "Abierto", punto 5). |
| Resend | Envía los correos de las reservas a los clientes y los avisos al restaurante, si el restaurante activa el correo. | Dirección de destino y contenido: nombre del restaurante, fecha, hora, número de personas, enlaces de autogestión y, en el aviso al restaurante, el nombre del cliente. Nunca las alergias. | Envío desde la región UE (Irlanda). Empresa de Estados Unidos, con datos de cuenta allí. | Marco de Privacidad de Datos UE-EE. UU. y, si dejara de valer, cláusulas contractuales tipo, según sus textos. Su acuerdo de tratamiento forma parte de sus condiciones. | Confirmado si el correo sale por la cuenta de la instancia. Si el restaurante pone su propia clave de Resend ([ADR-0038](../adr/0038-the-config-says-which-mail-account-sends.md)), Resend es encargado directo del restaurante, no subencargado. |

## Lo que no es subencargado de los datos de los clientes

- **Google.** El inicio de sesión con Google solo existe en modo demo. Una instancia de OpenCovers Cloud no lo usa.
- **{{PAYMENT_PROVIDER}}, el cobro del servicio.** El enlace de pago cobra al restaurante. Solo ve los datos de facturación del restaurante, que el proveedor trata como responsable, no como encargado. Nunca ve datos de los clientes del restaurante. OpenCovers no cobra al comensal ni guarda datos de tarjeta.
- **GitHub.** Aloja el código y el sitio público. No recibe datos de ninguna instancia. Nadie debe poner datos personales en una incidencia pública.
- **El proveedor del asistente de IA** que el restaurante conecte por MCP o por su propia integración. Lo elige y lo contrata el restaurante.
- **Los destinos de webhooks** que el restaurante registra. Son destinatarios que elige el restaurante.
- **El servicio de alertas**, cuando exista (A3). Si solo comprueba `/health`, no ve datos personales. Si viera alguno, entrará en esta lista con el aviso de abajo.

## Cómo se avisa de un cambio

1. El proveedor avisa al restaurante por escrito, a {{CLIENT_CONTACT}}, con **30 días** de antelación a un alta o a un cambio (valor propuesto). El aviso dice quién es, qué hace, qué datos ve, dónde y con qué garantía.
2. El mismo día actualiza este archivo y anota el cambio en el historial de abajo.
3. El restaurante puede oponerse en ese plazo, por escrito y con un motivo. Si no hay acuerdo, puede terminar el servicio sin penalización (cláusula 8 del contrato).
4. Si un subencargado deja de prestar el servicio de golpe o tiene una violación grave, el proveedor puede cambiarlo antes de los 30 días para proteger los datos (valor propuesto). Lo avisa en cuanto pueda, con el motivo, y el restaurante conserva su derecho de oposición.
5. Que un candidato pase a confirmado cuenta como alta y sigue este procedimiento.

## Historial

| Fecha | Cambio |
| --- | --- |
| 2026-12 | Primera versión del borrador. |
