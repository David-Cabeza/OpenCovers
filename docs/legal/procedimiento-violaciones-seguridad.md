# Procedimiento ante violaciones de la seguridad de los datos

- Estado: borrador 2026-12, sin revisión de abogado. No es asesoramiento jurídico.
- Desarrolla la cláusula 11 del [contrato de encargo del tratamiento](contrato-encargo-tratamiento.md).
- Base: artículos 4.12, 28.3.f, 33 y 34 del RGPD, leídos en su texto público, y lo que hace hoy esta pila (`compose.tunnel.yaml`, [docs/hardening.md](../hardening.md), [docs/deploy.md](../deploy.md)).
- No afirma que seguirlo cumpla ninguna norma. No se ha ensayado todavía.

## Supuestos

1. El restaurante es el responsable y el proveedor de OpenCovers Cloud su encargado. Es un supuesto, no verificado ([ADR-0046](../adr/0046-allergies-on-for-real-guests.md), punto abierto 2).
2. El proveedor es una sola persona. No hay guardia ni turno de respaldo.
3. Cada restaurante tiene su propia instancia. Un incidente en una instancia no alcanza los datos de otra, salvo que afecte a la máquina, a la cuenta de Cloudflare o a una clave compartidas.

## Abierto

1. Quién sustituye al proveedor si no está disponible: {{BACKUP_CONTACT}}. Hoy nadie.
2. Las alertas (A3) y el ensayo de restauración (A4) no existen. Hasta que existan, el proveedor puede tardar en enterarse de una caída o de una copia fallida.
3. Este procedimiento no se ha ensayado. Ensayarlo es un objetivo del piloto ([ROADMAP.md](../../ROADMAP.md), "Pilot goals").
4. Dónde se guarda el registro de incidentes: {{INCIDENT_REGISTER_LOCATION}}. Debe estar fuera de la instancia, porque la instancia puede ser lo que se ha perdido.

## 1. Qué es una violación

Toda violación de la seguridad que destruya, pierda o altere datos personales, o que permita comunicarlos o acceder a ellos sin autorización, por accidente o a propósito (art. 4.12 RGPD). Ejemplos en esta pila:

- **Confidencialidad**: una clave de API filtrada, una cuenta del personal en manos de otro, una copia de la base de datos sin cifrar fuera de su sitio, el servidor comprometido.
- **Integridad**: reservas o alergias cambiadas por quien no debía.
- **Disponibilidad**: la base de datos perdida sin copia que restaurar, o la instancia caída mientras el restaurante necesita sus reservas.

## 2. Papeles

| Quién | Qué hace |
| --- | --- |
| El proveedor (encargado) | Detecta, contiene, investiga, avisa al restaurante, le da la información y le ayuda a notificar. Anota el incidente. |
| El restaurante (responsable) | Decide si notifica a la AEPD y si comunica a los clientes afectados, y lo hace. Avisa al proveedor si se entera de algo. |

Notificar a la autoridad en 72 horas (art. 33.1) y comunicar a los interesados (art. 34) son deberes del restaurante. El proveedor no notifica en su nombre salvo que el restaurante se lo pida por escrito.

## 3. Cómo se detecta hoy

Lo que existe:

- `GET /health` responde `{"ok":true,"service":"opencovers"}`. Compose comprueba la salud de `api` y de `web`, y `docker compose ps` la muestra. Nada reinicia ni avisa cuando un servicio queda `unhealthy`. `GET /health/retention` responde `{"ok":true}`, o `503` con `{"ok":false}` si la última pasada de retención falló o no termina ninguna desde hace más de tres horas. Compose no lo consulta.
- La API escribe líneas de arranque y de error. No registra las peticiones. La retención anota `retention step failed` y `retention finished with N failed steps` cuando falla un paso.
- La copia de seguridad anota cada ejecución en `journalctl` o en su archivo de registro. Un fallo sale con un código distinto de cero.
- Cada apertura de datos bloqueados deja una fila en `blocked_data_access`.
- El registro de auditoría de miembros guarda invitaciones, bajas, cambios de rol y de creador.
- Avisos externos: el restaurante, un cliente, un subencargado o un informe de vulnerabilidad privado por GitHub ([SECURITY.md](../../SECURITY.md)).

Lo que no existe:

- **Alertas (A3, planificado).** Nada avisa de una caída ni de una copia fallida. La comprobación periódica del repositorio (`.github/workflows/uptime.yml`) vigila solo la demo, no las instancias de los clientes.
- **Ensayo de restauración (A4, planificado).** No hay todavía un tiempo de restauración medido.
- No se registran los inicios de sesión, las claves creadas ni las lecturas de datos.

Hasta que existan las alertas, el proveedor revisa a mano, como mínimo **una vez al día** (valor propuesto), la salud de cada instancia y el resultado de la última copia.

## 4. Pasos y plazos

El reloj empieza cuando el proveedor tiene una certeza razonable de que ha ocurrido una violación que afecta a datos personales. Investigar si ha ocurrido no debe alargarse para retrasar el aviso.

| Paso | Qué | Plazo |
| --- | --- | --- |
| 0 | Abrir la entrada en el registro de incidentes con la hora de detección. | En cuanto se detecta. |
| 1 | Contener (sección 7). | De inmediato, en paralelo con lo demás. |
| 2 | Evaluar: qué datos, qué interesados, cuántos, desde cuándo, si hay alergias. | Mientras se contiene. |
| 3 | Avisar al restaurante con lo que se sepa (sección 5). Si hay alergias o puede haber daño físico, también por teléfono. | Sin dilación indebida y como máximo **24 horas** desde la detección (valor propuesto; es una estimación, no sale de ninguna norma). |
| 4 | Completar la información por fases, cada vez que se sepa algo nuevo. | Cada **24 horas** hasta cerrar, o antes (valor propuesto). |
| 5 | Ayudar al restaurante con su notificación a la AEPD y, si la hace, con la comunicación a los clientes: datos, borradores, recuentos. | Para que el restaurante llegue a sus 72 horas, contadas desde que él tiene conocimiento. |
| 6 | Recuperar el servicio y comprobar los datos restaurados. | Según el incidente. |
| 7 | Cerrar: causa, medidas para que no se repita, entrada completa en el registro. Enviar un resumen al restaurante. | En **30 días** desde la detección (valor propuesto). |

## 5. Qué recibe el restaurante

Lo que pide el artículo 33.3 del RGPD, para que el restaurante pueda notificar:

1. La naturaleza de la violación: qué pasó, cuándo, cómo se detectó.
2. Las categorías y el número aproximado de interesados (clientes, personal) y de registros afectados (reservas, fichas, entradas de lista de espera, alergias).
3. El nombre y el contacto del proveedor: {{LEGAL_NAME}}, {{PROVIDER_PRIVACY_CONTACT}}.
4. Las consecuencias probables.
5. Las medidas tomadas o propuestas para resolverla y reducir sus efectos.

Además: si hay datos de salud o que revelen creencias, si los datos estaban cifrados (copias, datos bloqueados) o en claro, qué subencargados intervienen, y qué falta por saber.

## 6. Plantilla de aviso al restaurante

```text
Asunto: Aviso de violación de seguridad de datos personales, OpenCovers Cloud, {{CLIENT_NAME}}, [número de incidente]

Hola:

Te aviso, como encargado del tratamiento, de una violación de la seguridad que afecta a datos de tu restaurante.

Detectada: [fecha y hora, zona horaria]. Ocurrida: [fecha y hora, o "aún no se sabe"].

Qué ha pasado: [descripción breve y sin tecnicismos].

Datos afectados: [categorías: nombre, contacto, reservas, notas, alergias y dietas, cuentas del personal]. Alergias o dietas afectadas: [sí, no, aún no se sabe].
Personas afectadas: [número aproximado de clientes y de personal].
Registros afectados: [número aproximado].
Los datos estaban: [en claro, cifrados, sellados].

Consecuencias probables: [por ejemplo, que alguien conozca el contacto de tus clientes, o que falten reservas de esta noche].

Lo que ya hemos hecho: [medidas].
Lo que proponemos: [medidas].
Lo que aún no sabemos: [lista]. Te escribiré de nuevo antes de [fecha y hora].

Notificar a la Agencia Española de Protección de Datos es decisión tuya y tienes 72 horas desde que conoces la violación (art. 33 RGPD). Si hay alto riesgo para tus clientes, también debes comunicárselo (art. 34). Te preparo los datos y un borrador si me lo pides.

Contacto: {{LEGAL_NAME}}, {{PROVIDER_PRIVACY_CONTACT}}.
```

## 7. Contención en esta pila

`dc` es `docker compose --env-file .env.tunnel -f compose.tunnel.yaml`, como en [docs/deploy.md](../deploy.md).

| Situación | Qué hacer | Fuente y límites |
| --- | --- | --- |
| Clave de API filtrada | Revocarla en la aplicación del personal (Setup, API keys) o con `DELETE /v1/venues/{venueId}/keys`. Crear otra y cambiarla en la integración. | [docs/hardening.md](../hardening.md), "Rotate an API key". |
| Cuenta del personal comprometida | Quitar al miembro: revoca sus claves y, si no tiene otro local, sus sesiones. Revisar después la lista de claves y de webhooks, porque las antiguas no tienen creador conocido. | Hardening, hueco 5. |
| Hay que cerrar todas las sesiones | Cambiar `BETTER_AUTH_SECRET` y reiniciar la API. Todo el personal vuelve a entrar. | Hardening. No se ha probado en el repositorio. |
| Abuso del widget de reservas | Rotar la clave del widget o desactivar la reserva en línea en los ajustes del local. | No cierra los enlaces de autogestión ya enviados. |
| Enlace de autogestión de un cliente filtrado | El personal emite uno nuevo para esa reserva, lo que revoca el anterior. | No hay revocación masiva. Los enlaces caducan 48 horas después del final de la reserva. |
| Secreto de un webhook filtrado | Borrar el destino y registrarlo de nuevo, lo que genera otro secreto. | [docs/contract/webhooks.md](../contract/webhooks.md). |
| `BLOCKLIST_KEY` filtrada | Poner una nueva y la anterior en `BLOCKLIST_KEY_PREVIOUS` durante la rotación. | Hardening, "Secrets". |
| `TUNNEL_TOKEN` filtrado | Borrar la ruta o el túnel en Cloudflare para cortar el tráfico, crear otro y poner el token nuevo. | Los pasos del panel de Cloudflare no se han probado. |
| Contraseña de la base de datos filtrada | Cambiarla con `ALTER USER` y en el archivo de entorno, y reiniciar la API. | Hardening. La base no publica puerto. |
| Servidor comprometido | Cortar el túnel en Cloudflare. Guardar lo que sirva de prueba. Montar otra máquina y restaurar en ella, con `scripts/restore.sh -L`, una copia de **antes** de que entraran: cierra los accesos que la copia trae. Una copia hecha después no es de fiar: puede ejecutar código al recuperarse, y ningún programa la limpia. Si no hay ninguna de antes, no poner ninguna: instalar de nuevo, vacío, y volver a escribir las próximas reservas, leídas de la copia en un equipo aparte y sin red que después se borra. Repetir las supresiones hechas desde esa copia y cambiar todos los secretos. | Hardening, "Restore" y "A copy you cannot trust". Sin ensayo medido todavía (A4). |
| Base de datos perdida o dañada | Restaurar la última copia sana. Con copias cada hora se pierde como mucho 1 hora de datos, si las últimas copias salieron bien; el objetivo es restaurar en 30 minutos. Repetir las supresiones hechas desde la copia y anotarlo en el registro del local. | Hardening, "Backups" y "Restore". |
| Clave privada de las copias (`age`) filtrada | Crear otro par, cambiar la clave pública del archivo de destinatarios y borrar las copias cifradas con la antigua. Si no se borran, caducan a los 30 días. | Hardening, "Backups". |
| Clave privada del almacén bloqueado filtrada | Crear otro par y poner la nueva clave pública en `BLOCKING_PUBLIC_KEY`. Las filas ya selladas siguen abriéndose con la antigua: ninguna orden las vuelve a sellar. Para leerlas hace falta además la base de datos. | [ADR-0045](../adr/0045-erased-data-is-blocked-before-it-is-destroyed.md), hardening, "Blocked data". Hueco: no hay orden para volver a sellar. |
| Fallo en un subencargado | Pedirle la información de su incidente y pasarla al restaurante. | [subencargados.md](subencargados.md). |

## 8. Datos de salud y alergias

- Si la violación alcanza las alergias o dietas, se trata como de riesgo alto mientras no se demuestre lo contrario: son datos de salud y algunas dietas pueden revelar una creencia religiosa.
- El valor nunca está en eventos, webhooks, correos ni registros. Una fuga por esas vías no lo incluye. Una fuga de la base de datos, del servidor o del tráfico en Cloudflare sí puede incluirlo.
- Si se pierden o se alteran alergias (integridad o disponibilidad), el riesgo es físico. El proveedor llama al restaurante de inmediato, sin esperar al aviso escrito, para que la cocina pregunte de nuevo a los clientes de las próximas reservas.
- Al restaurar una copia, las alergias vuelven al estado de esa copia. Lo que se cambió después se pierde, y lo que se borró después reaparece hasta repetir las supresiones.
- Al contar los afectados, el proveedor separa las reservas con alergias o dietas del resto.

## 9. Registro de incidentes

El proveedor anota cada violación, también las que no se notifican a la autoridad (art. 33.5 RGPD), en {{INCIDENT_REGISTER_LOCATION}}. Cada entrada lleva:

- número de incidente y restaurante afectado;
- fechas y horas de lo ocurrido, de la detección y del aviso al restaurante;
- qué pasó y cómo se detectó;
- datos, interesados y registros afectados, con su número aproximado;
- consecuencias;
- medidas de contención y de corrección;
- qué decidió el restaurante sobre la notificación a la AEPD y a los interesados, y por qué;
- cierre y lo que se cambia para que no se repita.

El registro no guarda datos de los clientes: solo recuentos e identificadores.
