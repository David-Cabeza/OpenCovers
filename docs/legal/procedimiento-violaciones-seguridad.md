# Procedimiento ante violaciones de la seguridad de los datos

- Estado: borrador 2026-12, sin revisión de abogado. No es asesoramiento jurídico.
- Desarrolla la cláusula 11 del [contrato de encargo del tratamiento](contrato-encargo-tratamiento.md).
- Base: artículos 4.12, 28.3.f, 33 y 34 del RGPD, leídos en su texto público, y lo que hace hoy esta pila (`compose.prod.yaml`, [docs/hardening.md](../hardening.md), [docs/deploy.md](../deploy.md)).
- No afirma que seguirlo cumpla ninguna norma. Se ha ensayado con dos casos inventados (ver [Ensayo](#10-ensayo)).

## Si hay una fuga de datos

1. Apunta la hora y abre una ficha en [el registro de fugas](#9-registro-de-fugas).
2. Guarda las pruebas: la lista de sesiones abiertas y los registros. Hazlo en minutos. Si el intruso sigue dentro, corta primero.
3. Corta.
   - Si es una cuenta, ponle otra contraseña. Anula todas las claves de acceso del local y crea otras, porque la pantalla no dice quién creó cada una. Mira si hay gente nueva en el equipo.
   - Si es el servidor entero, apágalo desde el panel del proveedor y llama al restaurante: se queda sin agenda.
4. Avisa al restaurante cuanto antes, como máximo en 24 horas (plazo nuestro, no de la ley). Dile qué ha pasado, qué datos y cuántas personas, qué puede pasar y qué has hecho. Si no sabes qué se vio, díselo. Si hay alergias, llama.
5. El restaurante decide si avisa a la Agencia Española de Protección de Datos. Tiene 72 horas desde que lo sabe, contando noches y festivos. Solo se libra si es improbable que haya riesgo para las personas. Se hace en la web de la Agencia, con certificado digital o Cl@ve. Si le faltan datos, manda un primer aviso y lo completa en 30 días hábiles. Si se pasa de las 72 horas, avisa igual y explica por qué.
6. Si el riesgo para sus clientes es alto, el restaurante también les avisa a ellos, sin demora y con palabras claras. Si hay alergias, cuenta con que lo es.
7. Repara. Si has recuperado una copia de seguridad, repite los borrados hechos desde entonces. Cierra la ficha. Se apuntan todas las fugas, también las que no se notifican.

## Ten esto antes

Sin esto te atascas la noche de la fuga. Lo tienen el proveedor y la persona suplente:

- El registro de fugas, y la forma de abrirlo.
- El teléfono del restaurante, también de noche, y el nombre de quien decide allí. Va en el registro.
- La entrada al panel del proveedor del servidor, y dónde está allí el botón de apagar.
- La entrada al servidor, con `ssh operador@TU-SERVIDOR`, y el gestor de contraseñas con las claves de la instalación ([instalar.md](../instalar.md)).

Pregunta al restaurante si tiene certificado digital o Cl@ve. Sin uno de los dos no puede avisar a la Agencia por la web.

## Cómo se hace cada paso

**Dónde:** en el servidor, salvo que el paso diga otra cosa. Pega primero esta línea. Define `oc`, que usan todas las demás, y vale hasta que cierres la ventana. La primera vez pide la contraseña de `operador`.

```sh
oc() { sudo docker compose -f /srv/opencovers/compose.prod.yaml --env-file /srv/opencovers/.env.prod "$@"; }
```

### Paso 2. Guardar las pruebas

Hazlo antes de cambiar una contraseña: al cambiarla se borran las sesiones de esa cuenta.

```sh
mkdir -p -m 700 ~/pruebas
oc exec -T db psql -U opencovers -d opencovers -c "select u.email as cuenta, to_char(s.created_at at time zone 'UTC' at time zone 'Europe/Madrid', 'DD-MM-YYYY HH24:MI') as entro, s.ip_address as ip, s.user_agent as navegador from session s join \"user\" u on u.id = s.user_id order by s.created_at" > ~/pruebas/sesiones.txt
oc logs --no-color --timestamps api web db > ~/pruebas/registros.txt
cat ~/pruebas/sesiones.txt; ls -l ~/pruebas
```

**Debes ver:** una fila por sesión, con la cuenta, la hora de España, la dirección IP y el navegador. Debajo, los dos ficheros, ninguno con tamaño 0. La hora de `registros.txt` es UTC, una hora menos que en España en invierno y dos en verano.

Los dos ficheros llevan datos personales. Llévalos a tu ordenador y guárdalos cifrados con la ficha. **Dónde:** tu ordenador.

```sh
scp -r operador@TU-SERVIDOR:pruebas .
```

Después, en el servidor, bórralos con `rm -r ~/pruebas`.

No esperes encontrar ahí qué miró el intruso. El programa no apunta las entradas pasadas ni quién lee qué.

### Paso 3. Si es una cuenta

1. **Contraseña nueva.** Pon el correo de la cuenta en lugar de `CORREO`. La contraseña no se ve al escribirla. Se cierran las sesiones de esa cuenta.

   ```sh
   oc exec api pnpm -s password:reset CORREO
   ```

   **Debes ver:** `has a new password`.
2. **Claves.** Esta orden anula todas las claves de la instalación, también las que no salen en la pantalla. Las integraciones del restaurante dejan de funcionar hasta que pongas claves nuevas.

   ```sh
   oc exec -T db psql -U opencovers -d opencovers -1 -c "delete from grants" -c "delete from api_keys"
   ```

   **Debes ver:** dos líneas que empiezan por `DELETE`. Crea las nuevas en la aplicación, en **Ajustes** → **Desarrolladores** → **Nueva clave**, y pon cada una en su integración.
3. **Equipo.** En la aplicación, en **Equipo**, mira con el restaurante **Miembros** y también **Invitaciones**. Quita a quien no conozca y revoca las invitaciones que no haya hecho: una invitación pendiente deja volver a entrar.
4. **Registro de auditoría**, en la misma pantalla. Si sale «Datos del local exportados» y no fue el restaurante, el intruso se llevó todos los datos. Apúntalo en la ficha.
5. **Avisos automáticos (webhooks).** No tienen pantalla. Esta orden los enseña:

   ```sh
   oc exec -T db psql -U opencovers -d opencovers -c "select id, url, created_at from webhook_endpoints"
   ```

   Si hay uno que el restaurante no conoce, bórralo con su `id` en lugar de `ID`:

   ```sh
   oc exec -T db psql -U opencovers -d opencovers -c "delete from webhook_endpoints where id = 'ID'"
   ```

### Paso 3. Si es el servidor entero

1. Apágalo desde el panel del proveedor. Apagar no borra nada. **No lo borres ni lo reinstales** hasta cerrar la ficha: su disco guarda las sesiones y los registros.
2. Llama al restaurante. Que apunte las reservas en papel y que pregunte por las alergias a quien llegue.
3. Cambia la contraseña del panel del proveedor y la del almacén de copias. El servidor tenía una llave para entrar en ese almacén.

### Paso 4. Contar a cuántas personas afecta

```sh
oc exec -T db psql -U opencovers -d opencovers -c "select (select count(*) from guests) as clientes, (select count(*) from reservations where guest_name <> '' or guest_contact <> '') as reservas, (select count(*) from reservations where dietary is not null) as reservas_con_alergias, (select count(*) from waitlist where guest_name <> '' or guest_contact <> '') as lista_de_espera, (select count(*) from \"user\") as cuentas_del_personal"
```

**Debes ver:** una fila con cinco números. Si no sabes qué se vio, cuenta con que se vio todo. Si el servidor está apagado, avisa sin los números y mándalos cuando recuperes la copia (paso 7).

Escribe el aviso con la plantilla de la [sección 6](#6-plantilla-de-aviso-al-restaurante). Si `reservas_con_alergias` no es 0, llama antes.

### Paso 5. El aviso a la Agencia

Lo manda el restaurante, desde [la página de la Agencia sobre brechas](https://www.aepd.es/derechos-y-deberes/cumple-tus-deberes/medidas-de-cumplimiento/brechas-de-datos-personales-notificacion). Si duda, la herramienta [Asesora Brecha](https://www.aepd.es/guias-y-herramientas/herramientas/asesora-brecha) le ayuda a decidir. Apunta en la ficha a qué hora lo supo el restaurante: desde ahí cuentan las 72 horas.

### Paso 6. El aviso a los clientes

El programa no manda un correo a todos los clientes. Esta orden saca la lista, con quién tenía alergias anotadas:

```sh
(umask 077; oc exec -T db psql -U opencovers -d opencovers --csv -c "select guest_name as nombre, guest_contact as contacto, bool_or(dietary is not null) as alergias from reservations where guest_contact <> '' group by 1, 2 union select guest_name, guest_contact, false from waitlist where guest_contact <> '' order by 3 desc, 1" > ~/clientes.csv); wc -l ~/clientes.csv
```

**Debes ver:** el número de líneas del fichero, una más que contactos. Pásalo al restaurante cifrado y borra tu copia y la del servidor. A quien solo dejó un teléfono hay que llamarle.

El mensaje dice qué ha pasado, qué puede pasarles, qué se ha hecho, qué pueden hacer ellos y con quién hablar en el restaurante (art. 34.2 RGPD). La herramienta [Comunica-Brecha](https://www.aepd.es/guias-y-herramientas/herramientas/comunica-brecha-rgpd) ayuda a decidir si hay que avisar.

### Paso 7. Reparar

**Si era una cuenta**, corrige con el restaurante las reservas cambiadas. Esta orden enseña los cambios de los últimos 7 días, el más nuevo primero, con la cuenta o la clave que hizo cada uno:

```sh
oc exec -T db psql -U opencovers -d opencovers -c "select to_char(e.occurred_at at time zone 'Europe/Madrid', 'DD-MM HH24:MI') as hora, e.type as cambio, coalesce(u.email, e.actor) as quien, r.guest_name as cliente, to_char(r.starts_at at time zone 'Europe/Madrid', 'DD-MM HH24:MI') as reserva from events e left join \"user\" u on u.id = e.actor left join reservations r on r.id = e.reservation_id where e.occurred_at > now() - interval '7 days' order by e.occurred_at desc" | cat
```

**Si era el servidor entero**, en este orden:

1. Contrata un servidor nuevo y pon en el DNS su dirección en los dos nombres.
2. Instálalo con [instalar.md](../instalar.md). Crea contraseñas y claves nuevas. No copies el `.env.prod` antiguo. Usa la misma clave pública de bloqueo, y una clave de Resend nueva.
3. Si el restaurante tenía clientes bloqueados, pon la `BLOCKLIST_KEY` antigua en la línea `BLOCKLIST_KEY_PREVIOUS=` del `.env.prod` nuevo. Sin ella, esos bloqueos dejan de funcionar.
4. Cierra la web con `oc stop web`. Así nadie entra mientras recuperas los datos.
5. Recupera la última copia **anterior** al intruso con [Restore](../hardening.md#restore). Al acabar, arranca solo la API con `oc up -d --wait api`. No abras la web todavía.
6. Repite los borrados. Vuelven con la copia, en claro. Pega este bloque una vez:

   ```sh
   clave=$(openssl rand -hex 32)
   huella=$(printf %s "$clave" | sha256sum | cut -d' ' -f1)
   oc exec -T db psql -U opencovers -d opencovers -1 -c "insert into api_keys (hash, principal, role) values ('$huella', 'repetir-borrados', 'admin')" -c "insert into grants (key_hash, venue_id) select '$huella', id from venues"
   borrar() { oc exec -T api node -e 'const [local, clave, cliente] = process.argv.slice(1); fetch("http://localhost:3000/v1/venues/" + local + "/erasure", { method: "POST", headers: { apikey: clave, "content-type": "application/json" }, body: JSON.stringify({ guestId: cliente }) }).then(async (r) => console.log(r.status, await r.text()))' "$1" "$clave" "$2"; }
   ```

   Después, una línea por cada borrado de la lista del registro que sea posterior a la copia, con el identificador del local y el del cliente, o su contacto:

   ```sh
   borrar LOCAL CLIENTE
   ```

   **Debes ver:** `200` y algún número mayor que 0. Si todos son 0, no ha borrado a nadie: revisa el dato y repite. El identificador del local sale con `oc exec -T db psql -U opencovers -d opencovers -c "select id, name from venues"`.
7. Pregunta al restaurante qué borró por su cuenta desde esa copia, y repítelo igual.
8. Anula todas las claves, como en el paso 3. La copia trae las antiguas, que siguen abriendo, y la que acabas de crear.
9. Pon otra contraseña a cada cuenta, con `password:reset`. Salen con `oc exec -T db psql -U opencovers -d opencovers -c 'select email from "user"'`. Las sesiones antiguas ya no valen en el servidor nuevo.
10. Abre la web con `oc up -d --wait`, entra y mira la agenda de hoy con el restaurante. Avísale de qué horas faltan: las que van de la copia al apagado.
11. Pon otra vez las copias y las alertas ([instalar.md](../instalar.md), partes 4 y 5).

Cierra la ficha cuando el restaurante trabaje con normalidad y esté apuntado lo que decidió. Entonces puedes borrar el servidor antiguo.

## Supuestos

1. El restaurante es el responsable y el proveedor de OpenCovers Cloud su encargado. Es un supuesto, no verificado ([ADR-0046](../adr/0046-allergies-on-for-real-guests.md), punto abierto 2).
2. El proveedor es una sola persona. Si no puede, responde la persona suplente, que ya está elegida.
3. Cada restaurante tiene su propio servidor. Un incidente en uno no alcanza los datos de otro, salvo que afecte a una cuenta o a una clave compartidas, como la del panel del proveedor.

## Abierto

1. Las alertas y el ensayo de restauración existen ([instalar.md](../instalar.md), partes 4 a 6), pero hay que ponerlos en cada instancia. Sin ellos, el proveedor puede tardar en enterarse.
2. Falta ensayar este procedimiento con un restaurante. Es un objetivo del piloto ([ROADMAP.md](../../ROADMAP.md), "Pilot goals").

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
| La persona suplente | Hace lo del proveedor cuando el proveedor no puede. |

Notificar a la autoridad en 72 horas (art. 33.1) y comunicar a los interesados (art. 34) son deberes del restaurante. El proveedor no notifica en su nombre: el contrato deja ese aviso en el restaurante.

## 3. Cómo se detecta hoy

Lo que existe:

- `GET /health` responde `{"ok":true,"service":"opencovers"}`. Compose comprueba la salud de `api` y de `web`, y `docker compose ps` la muestra. Nada reinicia ni avisa cuando un servicio queda `unhealthy`. `GET /health/retention` responde `{"ok":true}`, o `503` con `{"ok":false}` si la última pasada de retención falló o no termina ninguna desde hace más de tres horas. `GET /health/ready` responde `503` si la base de datos no puede atender. Compose no consulta ninguna de las dos.
- La API escribe líneas de arranque y de error. No registra las peticiones. La retención anota `retention step failed` y `retention finished with N failed steps` cuando falla un paso.
- La copia de seguridad anota cada ejecución en `journalctl` o en su archivo de registro. Un fallo sale con un código distinto de cero.
- Cada apertura de datos bloqueados deja una fila en `blocked_data_access`.
- El registro de auditoría guarda invitaciones, bajas, cambios de rol y de creador, contraseñas cambiadas por quien gestiona el servidor, exportaciones del local, bloqueos de clientes y cambios del plazo de conservación.
- **Alertas**, si se han puesto: avisan de una copia que falla o que no llega y de una web caída ([instalar.md](../instalar.md), partes 4 y 5). La comprobación periódica del repositorio (`.github/workflows/uptime.yml`) no mira las instancias de los clientes.
- Avisos externos: el restaurante, un cliente, un subencargado o un informe de vulnerabilidad privado por GitHub ([SECURITY.md](../../SECURITY.md)).

Lo que no existe:

- No se registran los inicios de sesión, las claves creadas ni las lecturas de datos. Las sesiones abiertas sí se ven (paso 2).
- Nada avisa de una entrada sospechosa.

Donde no estén puestas las alertas, el proveedor revisa a mano, como mínimo **una vez al día** (valor propuesto), la salud de cada instancia y el resultado de la última copia.

## 4. Plazos

El reloj empieza cuando el proveedor tiene una certeza razonable de que ha ocurrido una violación que afecta a datos personales. Investigar si ha ocurrido no debe alargarse para retrasar el aviso.

| Orden | Qué | Plazo |
| --- | --- | --- |
| 1 | Abrir la ficha en el registro de fugas con la hora de detección. | En cuanto se detecta. |
| 2 | Guardar las pruebas. | En minutos. Si el intruso sigue dentro, después de contener. |
| 3 | Contener ([paso 3](#paso-3-si-es-una-cuenta) y sección 7). | De inmediato. |
| 4 | Evaluar: qué datos, qué interesados, cuántos, desde cuándo, si hay alergias. | Mientras se contiene. |
| 5 | Avisar al restaurante con lo que se sepa (sección 5). Si hay alergias o puede haber daño físico, también por teléfono. | Sin dilación indebida y como máximo en **24 horas** (plazo nuestro, no de la ley). |
| 6 | Completar la información por fases, cada vez que se sepa algo nuevo. | Cada **24 horas** hasta cerrar, o antes (valor propuesto). |
| 7 | Ayudar al restaurante con su notificación a la AEPD y, si la hace, con la comunicación a los clientes: datos, borradores, recuentos. | Para que el restaurante llegue a sus 72 horas, contadas desde que él tiene conocimiento. |
| 8 | Recuperar el servicio y comprobar los datos restaurados. | Según el incidente. |
| 9 | Cerrar: causa, medidas para que no se repita, entrada completa en el registro. Enviar un resumen al restaurante. | En **30 días** desde la detección (valor propuesto). |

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

Para una cuenta del personal o el servidor entero, sigue el [paso 3](#paso-3-si-es-una-cuenta). Esta tabla es para lo demás.

| Situación | Qué hacer | Fuente y límites |
| --- | --- | --- |
| Clave de API filtrada | Revocarla en la aplicación del personal (Ajustes, Desarrolladores) o con `DELETE /v1/venues/{venueId}/keys`. Crear otra y cambiarla en la integración. | [docs/hardening.md](../hardening.md), "Rotate an API key". |
| Hay que cerrar todas las sesiones | Cambiar `BETTER_AUTH_SECRET` en `.env.prod` y aplicarlo con `oc up -d api`. Todo el personal vuelve a entrar. | Hardening, "Rotate `BETTER_AUTH_SECRET`". |
| Abuso del widget de reservas | Rotar la clave del widget o desactivar la reserva en línea en los ajustes del local. | No cierra los enlaces de autogestión ya enviados. |
| Enlace de autogestión de un cliente filtrado | El personal emite uno nuevo para esa reserva, lo que revoca el anterior. | No hay revocación masiva. Los enlaces caducan 48 horas después del final de la reserva. |
| Secreto de un webhook filtrado | Borrar el destino y registrarlo de nuevo, lo que genera otro secreto. | [docs/contract/webhooks.md](../contract/webhooks.md). |
| `BLOCKLIST_KEY` filtrada | Poner una nueva y la anterior en `BLOCKLIST_KEY_PREVIOUS` durante la rotación. | Hardening, "Secrets". |
| Contraseña de la base de datos filtrada | Cambiarla con `ALTER USER` y en el archivo de entorno, y aplicarlo con `oc up -d api`. | Hardening. La base no publica puerto. |
| Base de datos perdida o dañada | Restaurar la última copia sana. Con copias cada hora se pierde como mucho 1 hora de datos, si las últimas copias salieron bien; el objetivo es restaurar en 30 minutos. Repetir los borrados hechos desde la copia ([paso 7](#paso-7-reparar)) y anotarlo en el registro de fugas. | Hardening, "Backups" y "Restore". |
| Clave privada de las copias (`age`) filtrada | Crear otro par, cambiar la clave pública del archivo de destinatarios y borrar las copias cifradas con la antigua. Si no se borran, caducan a los 30 días. | Hardening, "Backups". |
| Clave privada del almacén bloqueado filtrada | Crear otro par y poner la nueva clave pública en `BLOCKING_PUBLIC_KEY`. Las filas ya selladas siguen abriéndose con la antigua: ninguna orden las vuelve a sellar. Para leerlas hace falta además la base de datos. | [ADR-0045](../adr/0045-erased-data-is-blocked-before-it-is-destroyed.md), hardening, "Blocked data". Hueco: no hay orden para volver a sellar. |
| Fallo en un subencargado | Pedirle la información de su incidente y pasarla al restaurante. | [subencargados.md](subencargados.md). |

## 8. Datos de salud y alergias

- Si la violación alcanza las alergias o dietas, se trata como de riesgo alto mientras no se demuestre lo contrario: son datos de salud y algunas dietas pueden revelar una creencia religiosa.
- El valor nunca está en eventos, webhooks, correos ni registros. Una fuga por esas vías no lo incluye. Una fuga de la base de datos, del servidor o de una cuenta del personal sí puede incluirlo.
- Si se pierden o se alteran alergias (integridad o disponibilidad), el riesgo es físico. El proveedor llama al restaurante de inmediato, sin esperar al aviso escrito, para que la cocina pregunte de nuevo a los clientes de las próximas reservas.
- Al restaurar una copia, las alergias vuelven al estado de esa copia. Lo que se cambió después se pierde, y lo que se borró después reaparece hasta repetir las supresiones.
- Al contar los afectados, el proveedor separa las reservas con alergias o dietas del resto.

## 9. Registro de fugas

Es un documento cifrado que está fuera del servidor, porque el servidor puede ser lo que se ha perdido. Lo abren el proveedor y la persona suplente. Tiene tres partes: los teléfonos de cada restaurante, la lista de borrados pedidos y una ficha por fuga.

**Lista de borrados pedidos.** Una línea por cada cliente borrado: la fecha y la hora, el identificador del local y el del cliente, o su contacto. Se apunta el día que se borra. Sin ella no se pueden repetir los borrados al recuperar una copia.

**Fichas.** El proveedor anota cada violación, también las que no se notifican a la autoridad (art. 33.5 RGPD). Cada ficha lleva:

- número de incidente y restaurante afectado;
- fechas y horas de lo ocurrido, de la detección y del aviso al restaurante, y la hora en que el restaurante lo supo;
- qué pasó y cómo se detectó;
- datos, interesados y registros afectados, con su número aproximado;
- consecuencias;
- medidas de contención y de corrección;
- qué decidió el restaurante sobre la notificación a la AEPD y a los interesados, y por qué;
- cierre y lo que se cambia para que no se repita.

Las fichas no guardan datos de los clientes: solo recuentos e identificadores. Las pruebas del paso 2 van aparte, también cifradas.

## 10. Ensayo

El 27-12-2026 se siguieron estos pasos con dos casos inventados, una cuenta de administrador robada y un servidor entero, en una copia de `compose.prod.yaml` con datos inventados. Las órdenes de este documento se ejecutaron tal como están escritas, con la dirección de esa copia. La única que no se ejecutó es `scp`.

No se han probado el panel del proveedor, el cambio de DNS, un servidor con Ubuntu ni el formulario de la Agencia. La copia de ese ensayo no iba cifrada. El repositorio prueba cada semana la recuperación de copias cifradas, con datos inventados (`.github/workflows/restore-drill.yml`).
