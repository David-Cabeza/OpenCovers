# Procedimiento ante violaciones de la seguridad de los datos

- Estado: borrador 2026-12, sin revisión de abogado. No es asesoramiento jurídico.
- Desarrolla la cláusula 11 del [contrato de encargo del tratamiento](contrato-encargo-tratamiento.md).
- Base: artículos 4.12, 28.3.f, 33 y 34 del RGPD, leídos en su texto público, y lo que hace hoy esta pila (`compose.prod.yaml`, [docs/hardening.md](../hardening.md), [docs/deploy.md](../deploy.md)).
- No afirma que seguirlo cumpla ninguna norma, ni que baste para recuperarse de un robo. Se ha ensayado con dos casos inventados (ver [Ensayo](#10-ensayo)).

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

Sin esto te atascas la noche de la fuga. Lo tienen el proveedor y la persona suplente, cada uno en su gestor de contraseñas:

- El registro de fugas, y la forma de abrirlo.
- El teléfono del restaurante, también de noche, y el nombre de quien decide allí. Va en el registro.
- La entrada al panel del proveedor del servidor, y dónde está allí el botón de apagar.
- La entrada al panel del DNS, al almacén de copias y a Resend.
- La entrada al servidor con `ssh operador@TU-SERVIDOR`: una llave SSH propia de cada persona y la contraseña de `operador`.
- La nota «OpenCovers configuración» ([instalar.md](../instalar.md), paso 15).
- La clave **privada** de las copias, la que empieza por `AGE-SECRET-KEY-1`.
- Un ordenador con Ubuntu que ya haya hecho el ensayo de restauración ([instalar.md](../instalar.md), paso 25). Desde él se bajan las copias.

Pregunta al restaurante si tiene certificado digital o Cl@ve. Sin uno de los dos no puede avisar a la Agencia por la web.

## Cómo se hace cada paso

**Dónde:** en el servidor, salvo que el paso diga otra cosa. Entra con `ssh operador@TU-SERVIDOR` y pega primero esta línea. Define `oc`, que usan todas las demás, y vale hasta que cierres la ventana. La primera vez pide la contraseña de `operador`.

```sh
oc() { sudo docker compose -f /srv/opencovers/compose.prod.yaml --env-file /srv/opencovers/.env.prod "$@"; }
```

### Paso 2. Guardar las pruebas

Hazlo antes del paso 3. Al cambiar una contraseña se borran las sesiones de esa cuenta, y al anular las claves se pierde quién creó cada una.

```sh
mkdir -p -m 700 ~/pruebas
oc exec -T db psql -U opencovers -d opencovers -c "select u.email as cuenta, to_char(s.created_at at time zone 'UTC' at time zone 'Europe/Madrid', 'DD-MM-YYYY HH24:MI') as entro, s.ip_address as ip, s.user_agent as navegador from session s join \"user\" u on u.id = s.user_id order by s.created_at" > ~/pruebas/sesiones.txt
oc exec -T db psql -U opencovers -d opencovers -c "select 'key_' || left(k.hash, 12) as clave, k.principal as nombre, k.role as permiso, coalesce(u.email, 'no consta') as la_creo, coalesce(v.name, g.venue_id) as local from api_keys k left join \"user\" u on u.id = k.created_by left join grants g on g.key_hash = k.hash left join venues v on v.id = g.venue_id order by 4, 1" -c "select coalesce(v.name, 'ninguno') as local, u.email as cuenta, m.role as permiso, to_char(u.created_at at time zone 'UTC' at time zone 'Europe/Madrid', 'DD-MM-YYYY HH24:MI') as cuenta_creada from \"user\" u left join venue_memberships m on m.user_id = u.id left join venues v on v.id = m.venue_id order by 1, 2" > ~/pruebas/accesos.txt
oc exec -T db psql -U opencovers -d opencovers -c "select v.name as local, to_char(a.occurred_at at time zone 'Europe/Madrid', 'DD-MM HH24:MI') as hora, case a.action when 'venue_exported' then 'SE LLEVÓ TODOS LOS DATOS DEL LOCAL' when 'guest_blocked' then 'bloqueó a un cliente' when 'guest_unblocked' then 'desbloqueó a un cliente' when 'retention_changed' then 'cambió el plazo de conservación de ' || a.retention_days_from || ' a ' || a.retention_days_to || ' días' when 'role_changed' then 'cambió un permiso' when 'member_removed' then 'quitó a alguien' when 'invited' then 'invitó a alguien' when 'redeemed' then 'alguien entró con una invitación' when 'invite_revoked' then 'anuló una invitación' when 'creator_transferred' then 'pasó el local a otra cuenta' when 'email_identity_confirmed' then 'confirmó desde dónde salen los correos' when 'password_reset' then 'contraseña cambiada desde el servidor' else a.action end as que, coalesce(u.email, 'no consta') as quien, t.email as a_quien from membership_audit a join venues v on v.id = a.venue_id left join \"user\" u on u.id = a.actor_user_id left join \"user\" t on t.id = a.target_user_id where a.occurred_at > now() - interval '30 days' order by 1, a.occurred_at desc" > ~/pruebas/cambios.txt
oc logs --no-color --timestamps api web db > ~/pruebas/registros.txt
cat ~/pruebas/sesiones.txt ~/pruebas/accesos.txt ~/pruebas/cambios.txt; ls -l ~/pruebas
```

**Debes ver:** cuatro tablas y, debajo, cuatro ficheros, ninguno con tamaño 0.

- La primera tabla son las sesiones abiertas: la cuenta, la hora de España, la dirección IP y el navegador.
- La segunda son las claves: quién creó cada una y en qué local vale. El nombre `key_...` es el que sale después en la lista de cambios del paso 7.
- La tercera son las cuentas que pueden entrar en cada local.
- La cuarta es qué se hizo con el equipo, los datos y los ajustes delicados, y quién. Hay que guardarla ahora: al borrar una cuenta se pierde su nombre.

La hora de `registros.txt` es UTC, una hora menos que en España en invierno y dos en verano.

Los ficheros llevan datos personales. Llévalos a tu ordenador y guárdalos cifrados con la ficha. **Dónde:** tu ordenador.

```sh
scp -r operador@TU-SERVIDOR:pruebas .
```

Después, en el servidor, bórralos con `rm -r ~/pruebas`.

No esperes encontrar ahí qué miró el intruso. El programa no apunta las entradas pasadas ni quién lee qué.

### Paso 3. Si es una cuenta

Un servidor puede tener más de un local, y la cuenta robada puede entrar en varios. Las órdenes de este paso miran todos a la vez. Lo que se hace en la aplicación se repite en cada local, eligiéndolo arriba.

1. **Contraseña nueva.** Pon el correo de la cuenta en lugar de `CORREO`.

   ```sh
   oc exec api pnpm -s password:reset CORREO
   ```

   Salen dos líneas con `.env not found`, que no son un error. Después pide dos veces la contraseña nueva, en inglés (`New password`, `The same password again`). No se ve al escribirla. Se cierran las sesiones de esa cuenta.

   **Debes ver:** `has a new password`.
2. **Equipo.** Lee al restaurante la tercera tabla del paso 2, local por local.

   Si hay una cuenta que nadie conoce, o de alguien que ya no trabaja allí, bórrala con su correo en lugar de `CORREO`. Sale de todos los locales y ya no puede entrar:

   ```sh
   oc exec -T db psql -U opencovers -d opencovers -c "delete from \"user\" where email = 'CORREO'"
   ```

   **Debes ver:** `DELETE 1`.

   Si alguien del restaurante tiene un permiso que no debe, cámbialo en **Equipo**, en cada local.

   Si el intruso quitó a la dueña, o le bajó el permiso, devuélvela como administradora. Pon su correo en lugar de `CORREO` y el nombre del local en lugar de `LOCAL`:

   ```sh
   oc exec -T db psql -U opencovers -d opencovers -c "insert into venue_memberships (user_id, venue_id, role) select u.id, v.id, 'admin' from \"user\" u, venues v where u.email = 'CORREO' and v.name = 'LOCAL' on conflict (user_id, venue_id) do update set role = 'admin'"
   ```

   **Debes ver:** `INSERT 0 1`. Con `INSERT 0 0`, el correo o el nombre no están bien escritos.
3. **Claves e invitaciones.** Esta orden anula todas las de la instalación, también las que no salen en la pantalla. Una invitación pendiente deja volver a entrar. Las integraciones del restaurante dejan de funcionar hasta que pongas claves nuevas.

   ```sh
   oc exec -T db psql -U opencovers -d opencovers -1 -c "delete from grants" -c "delete from api_keys" -c "update invitations set revoked_at = now() where redeemed_at is null and revoked_at is null"
   ```

   **Debes ver:** dos líneas que empiezan por `DELETE` y una por `UPDATE`.

   Entonces saca otra vez la tabla de cuentas:

   ```sh
   oc exec -T db psql -U opencovers -d opencovers -c "select coalesce(v.name, 'ninguno') as local, u.email as cuenta, m.role as permiso, to_char(u.created_at at time zone 'UTC' at time zone 'Europe/Madrid', 'DD-MM-YYYY HH24:MI') as cuenta_creada from \"user\" u left join venue_memberships m on m.user_id = u.id left join venues v on v.id = m.venue_id order by 1, 2"
   ```

   **Debes ver:** solo cuentas que el restaurante conoce. Si hay otra, repite los puntos 2 y 3 hasta que no salga ninguna.

   Después crea las claves nuevas en la aplicación, en **Ajustes** → **Desarrolladores** → **Nueva clave**, y pon cada una en su integración. Las invitaciones se vuelven a hacer en **Equipo**.
4. **Qué se llevó y qué cambió en el equipo.** Está en `cambios.txt`, la lista del paso 2, con todos los locales y los últimos 30 días.

   Si alguien se llevó los datos y no fue el restaurante, apúntalo en la ficha. Deshaz en la aplicación, en cada local, los bloqueos y el plazo de conservación que no cambiara el restaurante. El plazo corre prisa: si es más corto, el programa borra clientes solo.
5. **Avisos automáticos (webhooks).** No tienen pantalla. Esta orden los enseña:

   ```sh
   oc exec -T db psql -U opencovers -d opencovers -c "select w.id, v.name as local, w.url, w.created_at from webhook_endpoints w join venues v on v.id = w.venue_id"
   ```

   Si hay uno que el restaurante no conoce, bórralo con su `id` en lugar de `ID`:

   ```sh
   oc exec -T db psql -U opencovers -d opencovers -c "delete from webhook_endpoints where id = 'ID'"
   ```
6. **Enlaces de reserva.** Un enlace que el intruso sacara durante la fuga sigue valiendo hasta 48 horas después de la visita, aunque hayas hecho todo lo anterior. Con él se ve, se cambia y se cancela esa reserva. Esta orden enseña los que se han creado desde que entró. Pon la hora de España en lugar de `AAAA-MM-DD HH:MM`:

   ```sh
   oc exec -T db psql -U opencovers -d opencovers -c "select v.name as local, to_char(r.starts_at at time zone 'Europe/Madrid', 'DD-MM HH24:MI') as reserva, r.guest_name as cliente, to_char(l.created_at at time zone 'Europe/Madrid', 'DD-MM HH24:MI') as enlace_creado, case when exists (select 1 from idempotency_keys k where k.venue_id = l.venue_id and k.reservation_id = l.reservation_id and k.kind = 'self_service_link') then 'SÍ' else 'no' end as pedido_por_el_equipo from self_service_links l join reservations r on r.id = l.reservation_id join venues v on v.id = l.venue_id where l.revoked_at is null and l.expires_at > now() and l.created_at > timestamp 'AAAA-MM-DD HH:MM' at time zone 'Europe/Madrid' order by 5 desc, 4" | cat
   ```

   Los que dicen `SÍ` los pidió una cuenta del equipo o una clave, y la aplicación no tiene botón para eso: son los sospechosos. Los demás suelen ser de clientes que reservaron por la web.

   Para anular todos los de esa lista, con la misma hora:

   ```sh
   oc exec -T db psql -U opencovers -d opencovers -c "update self_service_links set revoked_at = now() where revoked_at is null and created_at > timestamp 'AAAA-MM-DD HH:MM' at time zone 'Europe/Madrid'"
   ```

   **Debes ver:** `UPDATE` y el número de enlaces. A esos clientes también se les apaga el suyo. Pueden pedir otro en la página de reservas, si el local tiene el correo encendido, o llamar.
7. **Ajustes del correo y del local.** Desde aquí se decide desde dónde salen los correos a los clientes y a quién llega el aviso de cada reserva nueva. Esta orden los enseña, un local por línea:

   ```sh
   oc exec -T db psql -U opencovers -d opencovers -c "select v.name as local, v.notice_address as direccion_de_avisos, v.from_email as direccion_de_envio, case when coalesce(v.resend_api_key, '') = '' then 'la de la instalación' else 'una propia del local' end as clave_de_resend, case when v.notifications_enabled then 'encendido' when not v.notifications_enabled then 'apagado' else 'por defecto' end as correo, o.privacy_notice_url as aviso_de_privacidad from venues v left join venue_online_booking o on o.venue_id = v.id order by 1" | cat
   ```

   Lee cada línea al restaurante. Lo que no reconozca, cámbialo en la aplicación, en ese local:

   - **Dirección de avisos** y **Dirección de envío** están en **Ajustes** → **General**. Pon las del restaurante y guarda.
   - Si dice `una propia del local`, no se puede ver cuál es. Pulsa **Quitar la clave guardada**, en la misma pantalla. Si el restaurante tiene su propia cuenta de Resend, que cree en ella una clave nueva y borre la antigua. Escribe la nueva en **Clave de API de Resend**.
   - El aviso de privacidad está en **Ajustes** → **En línea**.

   **Debes ver:** al repetir la orden, en cada local, solo lo que el restaurante reconoce. Si algo estaba cambiado, apunta en la ficha que los correos y avisos de esos días pudieron llegar a otra persona, con el nombre y el contacto de los clientes.

   Repasa también con el restaurante, en cada local, el horario, las mesas y el resto de **En línea**.
8. **Los días siguientes.** Mira cada mañana la lista de cambios del [paso 7](#paso-7-reparar), hasta dos días después de la última reserva que hubiera durante la fuga. Busca cancelaciones y cambios que el restaurante no reconozca, sobre todo los que dicen `con el enlace del cliente`. Llama al cliente si dudas.

### Paso 3. Si es el servidor entero

1. Apágalo desde el panel del proveedor. Apagar no borra nada. **No lo borres ni lo reinstales** hasta cerrar la ficha: su disco guarda las sesiones y los registros.
2. Llama al restaurante. Que apunte las reservas en papel y que pregunte por las alergias a quien llegue.
3. Cambia la contraseña del panel del proveedor y la del almacén de copias.
4. **Quita del almacén la llave del servidor.** El servidor entraba allí con una llave, y cambiar la contraseña no consta que la quite. Esta orden sustituye todas las llaves del almacén por la de tu ordenador ([documentación de Hetzner](https://docs.hetzner.com/storage/storage-box/backup-space-ssh-keys)). Pon el usuario del almacén en lugar de `uXXXXXX`. **Dónde:** el ordenador del ensayo de restauración.

   ```sh
   sudo scp -P 23 -i /etc/opencovers-drill/storagebox -o UserKnownHostsFile=/etc/opencovers-drill/known_hosts /etc/opencovers-drill/storagebox.pub uXXXXXX@uXXXXXX.your-storagebox.de:.ssh/authorized_keys
   sudo ssh -p 23 -i /etc/opencovers-drill/storagebox -o UserKnownHostsFile=/etc/opencovers-drill/known_hosts uXXXXXX@uXXXXXX.your-storagebox.de cat .ssh/authorized_keys
   sudo cat /etc/opencovers-drill/storagebox.pub
   ```

   **Debes ver:** dos líneas iguales, que empiezan por `ssh-ed25519`. La persona suplente tiene que volver a autorizar la suya ([instalar.md](../instalar.md), paso 25).
5. **Borra en Resend la clave del servidor.** Entra en `resend.com`, en **API Keys**, y en esa clave pulsa **More options** → **Remove API key**. Crear otra no apaga la anterior: vale hasta que se borra ([documentación de Resend](https://resend.com/docs/dashboard/api-keys/introduction)). Si un local usa su propia cuenta de Resend, su clave también estaba en el servidor: que haga lo mismo en ella.

Los puntos 4 y 5 salen de la documentación de esas empresas. No se han probado en un almacén ni en una cuenta reales.

### Paso 4. Contar a cuántas personas afecta

```sh
oc exec -T db psql -U opencovers -d opencovers -c "select (select count(*) from guests) as clientes, (select count(*) from reservations where guest_name <> '' or guest_contact <> '') as reservas, (select count(*) from reservations where dietary is not null) as reservas_con_alergias, (select count(*) from waitlist where guest_name <> '' or guest_contact <> '') as lista_de_espera, (select count(*) from \"user\") as cuentas_del_personal"
```

**Debes ver:** una fila con cinco números. Si no sabes qué se vio, cuenta con que se vio todo. Si el servidor está apagado, avisa sin los números y mándalos cuando recuperes la copia (paso 7).

Escribe el aviso con la plantilla de la [sección 6](#6-plantilla-de-aviso-al-restaurante). Si `reservas_con_alergias` no es 0, llama antes.

### Paso 5. El aviso a la Agencia

Lo manda el restaurante, desde [la página de la Agencia sobre brechas](https://www.aepd.es/derechos-y-deberes/cumple-tus-deberes/medidas-de-cumplimiento/brechas-de-datos-personales-notificacion). El primer aviso se puede modificar, en general, una sola vez ([guía de la Agencia](https://www.aepd.es/guias/guia-brechas-seguridad.pdf)): que espere a tener todo lo que falta, dentro de los 30 días hábiles. Si duda, la herramienta [Asesora Brecha](https://www.aepd.es/guias-y-herramientas/herramientas/asesora-brecha) le ayuda a decidir. Apunta en la ficha a qué hora lo supo el restaurante: desde ahí cuentan las 72 horas.

### Paso 6. El aviso a los clientes

El programa no manda un correo a todos los clientes. Esta orden saca la lista, con quién tenía alergias anotadas:

```sh
(umask 077; oc exec -T db psql -U opencovers -d opencovers --csv -c "select guest_name as nombre, guest_contact as contacto, bool_or(dietary is not null) as alergias from reservations where guest_contact <> '' group by 1, 2 union select guest_name, guest_contact, false from waitlist where guest_contact <> '' order by 3 desc, 1" > ~/clientes.csv); wc -l ~/clientes.csv
```

**Debes ver:** el número de líneas del fichero, una más que contactos. Pásalo al restaurante cifrado y borra tu copia y la del servidor. A quien solo dejó un teléfono hay que llamarle.

El mensaje dice qué ha pasado, qué puede pasarles, qué se ha hecho, qué pueden hacer ellos y con quién hablar en el restaurante (art. 34.2 RGPD). La herramienta [Comunica-Brecha](https://www.aepd.es/guias-y-herramientas/herramientas/comunica-brecha-rgpd) ayuda a decidir si hay que avisar.

### Paso 7. Reparar

**Si era una cuenta**, corrige con el restaurante las reservas cambiadas. Esta orden enseña los cambios de los últimos 7 días en todos los locales, el más nuevo primero:

```sh
oc exec -T db psql -U opencovers -d opencovers -c "select v.name as local, to_char(e.occurred_at at time zone 'Europe/Madrid', 'DD-MM HH24:MI') as hora, case e.type when 'created' then 'nueva' when 'modified' then 'cambiada' when 'cancelled' then 'CANCELADA' when 'erased' then 'datos borrados' when 'merged' then 'fichas unidas' when 'unmerged' then 'fichas separadas' when 'seated' then 'en la mesa' when 'attended' then 'vino' when 'no_show' then 'no vino' else e.type end as cambio, coalesce(u.email, e.actor, case e.channel when 'widget' then 'con el enlace del cliente' else 'el programa' end) as quien, r.guest_name as cliente, to_char(r.starts_at at time zone 'Europe/Madrid', 'DD-MM HH24:MI') as reserva from events e join venues v on v.id = e.venue_id left join \"user\" u on u.id = e.actor left join reservations r on r.id = e.reservation_id where e.occurred_at > now() - interval '7 days' order by e.occurred_at desc" | cat
```

En `quien`, lo que empieza por `key_` es una clave: la segunda tabla del paso 2 dice quién la creó. Una ristra larga de letras y números es una cuenta que ya has borrado. `con el enlace del cliente` es alguien que reservó por la web, o que usó el enlace de su reserva.

**Si era el servidor entero**, en este orden. La web queda cerrada hasta el punto 11. Seguir estos puntos no garantiza que la recuperación después de un robo sea completa.

1. **Servidor nuevo.** Contrátalo y pon en el DNS su dirección en los dos nombres.
2. **Instala** con [instalar.md](../instalar.md), «La vía corta», la misma versión o una más nueva. Crea contraseñas y claves nuevas, y una clave de Resend nueva. Usa las mismas claves **públicas** de copias y de bloqueo. No copies el `.env.prod` antiguo. **No crees ninguna cuenta ni ningún local**: vienen en la copia.
3. **Clientes bloqueados.** En el servidor nuevo, abre la configuración con `sudo nano /srv/opencovers/.env.prod`. Busca `# BLOCKLIST_KEY_PREVIOUS=`, quita la almohadilla y el espacio, y pon detrás del `=` el valor que tenía `BLOCKLIST_KEY` en tu nota «OpenCovers configuración». Guarda con Ctrl+O e Intro, y sal con Ctrl+X. Sin eso, los bloqueos dejan de funcionar.
4. **Cierra la web.** En el servidor nuevo, pega la línea de `oc` del principio y después:

   ```sh
   oc stop web api
   ```

   **Debes ver:** `Stopped` en los dos.
5. **Elige la copia y tráela.** **Dónde:** el ordenador del ensayo de restauración.

   ```sh
   caja() { sudo env RCLONE_CONFIG=/etc/opencovers-drill/rclone.conf rclone "$@"; }
   mkdir -p ~/recuperar && cd ~/recuperar
   caja lsf storagebox:opencovers | sort | sed -nE 's/^opencovers-(.{10})T(..)(..).*age$/\1 \2:\3 &/p' | while read -r dia hora nombre; do echo "$(TZ=Europe/Madrid date -d "$dia $hora UTC" '+%d-%m-%Y %H:%M')  $nombre"; done
   ```

   **Debes ver:** una línea por copia, con la hora de España delante y el nombre detrás. **La hora que lleva el nombre es UTC**, una hora menos que en España en invierno y dos en verano. Guíate por la de delante.

   Necesitas dos: la **buena**, que es la última con una hora anterior a la primera señal del intruso, y la **última** de todas, que solo sirve para saber qué se borró después. Si dudas de cuándo entró, elige una más antigua. Tráelas y llévalas al servidor nuevo, con sus nombres en lugar de `BUENA` y `ULTIMA`:

   ```sh
   caja copy storagebox:opencovers/BUENA . && caja copy storagebox:opencovers/ULTIMA .
   scp BUENA ULTIMA operador@TU-SERVIDOR:
   ```

   Si faltan copias, puede que las borrara el intruso. El almacén guarda las de los últimos días en `/home/.zfs/snapshot`, una carpeta por instantánea ([documentación de Hetzner](https://docs.hetzner.com/storage/storage-box/snapshots)). Se ven con `caja lsf storagebox:/home/.zfs/snapshot`.
6. **Recupera la buena.** **Dónde:** el servidor nuevo. Pega las dos primeras líneas. Después pega la tercera con el nombre de la copia en lugar de `BUENA`. Pide la clave **privada** de las copias, que no se ve al pegarla y no se guarda en el servidor.

   ```sh
   cd /srv/opencovers
   sudo true
   ```

   ```sh
   read -rsp 'Clave privada de las copias: ' privada && echo && printf '%s\n' "$privada" | sudo bash scripts/restore.sh -f compose.prod.yaml -e .env.prod -k - -L -i ~/BUENA; unset privada
   ```

   **Debes ver:** `restored in` y unos segundos, y debajo una lista en inglés, que son los puntos 7 a 9 de aquí. `-L` pone la copia en el sitio de la base de datos de la aplicación.
   **Si no:** no arranques nada. La última línea en inglés dice por qué, y [Restore](../hardening.md#restore) explica cada mensaje.
   - `no identity matched`: esa clave no es la de las copias. Repite con la buena.
   - `NOT CHANGED`: no se ha tocado nada. Corrige la causa y repite.
   - `the dump is of another instance`: alguien creó un local en el servidor nuevo. Borra esa base de datos, que está vacía, y repite: `oc exec -T db dropdb --force -U opencovers opencovers`.
7. **Saca la lista de lo borrado después.** Primero la última copia, en una base de datos aparte, con su nombre en lugar de `ULTIMA`:

   ```sh
   read -rsp 'Clave privada de las copias: ' privada && echo && printf '%s\n' "$privada" | sudo bash scripts/restore.sh -f compose.prod.yaml -e .env.prod -k - -n ultima -i ~/ULTIMA; unset privada
   ```

   **Debes ver:** otra vez `restored in`. Entonces saca la lista y borra esa base de datos:

   ```sh
   oc exec -T db psql -U opencovers -d ultima -Atc "select b.venue_id, b.subject_kind, b.subject_id, b.reason, to_char(b.blocked_at at time zone 'Europe/Madrid', 'YYYY-MM-DD HH24:MI:SS') from blocked_data b where b.subject_kind in ('guest', 'reservation', 'waitlist') and b.blocked_at > now() - interval '30 days' order by b.blocked_at" > ~/borrados.txt
   oc exec -T db dropdb -U opencovers ultima
   wc -l ~/borrados.txt
   ```

   Abre la lista con `nano ~/borrados.txt` y pega al final la que hay en el [registro de fugas](#9-registro-de-fugas). Da igual si se repiten líneas. Si no pudiste recuperar la última copia, vale con la del registro.
8. **Mira qué se va a borrar.** Arranca solo la API y pega el bloque entero:

   ```sh
   oc up -d --wait api
   clave=$(openssl rand -hex 32)
   huella=$(printf %s "$clave" | sha256sum | cut -d' ' -f1)
   oc exec -T db psql -U opencovers -d opencovers -q -1 -c "insert into api_keys (hash, principal, role) values ('$huella', 'repetir-borrados', 'admin')" -c "insert into grants (key_hash, venue_id) select '$huella', id from venues"
   con_lista() { { echo "create temp table lista (local text, tipo text, id text, motivo text, hora text); copy lista from stdin with (delimiter '|');"; grep -E '^[^|]+[|][^|]+[|][^|]+[|][^|]+[|][^|]+$' ~/borrados.txt; echo '\.'; echo "delete from lista l using blocked_data b where b.subject_kind = l.tipo and b.subject_id = l.id and b.reason = l.motivo and to_char(b.blocked_at at time zone 'Europe/Madrid', 'YYYY-MM-DD HH24:MI:SS') = l.hora; $2"; } | oc exec -T db psql -U opencovers -d opencovers -v ON_ERROR_STOP=1 -q $1; }
   enviar() { while IFS='|' read -r local cuerpo; do oc exec -T api node -e 'const [local, clave, body] = process.argv.slice(1); fetch("http://localhost:3000/v1/venues/" + local + "/erasure", { method: "POST", headers: { apikey: clave, "content-type": "application/json" }, body }).then(async (r) => { if (r.status !== 200) console.log("NO SE HA BORRADO", r.status, await r.text()); })' "$local" "$clave" "$cuerpo" < /dev/null; done; }
   con_lista "" "select left(hora, 13) || ' h' as cuando, count(distinct id) filter (where tipo = 'guest') as clientes, count(distinct id) filter (where tipo = 'reservation') as reservas, count(distinct id) filter (where tipo = 'waitlist') as lista_de_espera from lista where motivo in ('erasure', 'retention') group by 1 order by 1"
   ```

   **Debes ver:** una tabla con lo que se borró después de la copia, hora por hora. Enséñasela al restaurante. Si en una hora hay muchos más borrados de los que pidió, puede haberlos hecho el intruso: quita esas líneas con `nano ~/borrados.txt`. La hora es lo último de cada línea.
9. **Repite los borrados.** Pega el bloque entero:

   ```sh
   con_lista "" "update reservations r set owner_principal = 'lista-de-borrados' from lista l where l.tipo = 'reservation' and l.motivo = 'erasure' and l.id = r.id and not r.erased"
   oc exec -T db psql -U opencovers -d opencovers -Atc "select distinct venue_id, '{\"principal\":\"lista-de-borrados\"}' from reservations where owner_principal = 'lista-de-borrados' and not erased" | enviar
   con_lista "-At" "select distinct g.venue_id, json_build_object('guestId', g.id)::text from guests g join lista l on l.tipo = 'guest' and l.motivo <> 'rectification' and l.id = g.id where g.email is not null or g.phone is not null or g.name <> ''" | sort -u | enviar
   con_lista "-At" "select distinct w.venue_id, json_build_object('guestId', coalesce(nullif(w.contact_key, ''), w.guest_contact))::text from waitlist w join lista l on l.tipo = 'waitlist' and l.motivo = 'erasure' and l.id = w.id where w.guest_contact <> '' and not exists (select 1 from reservations r where r.venue_id = w.venue_id and not r.erased and r.contact_key = w.contact_key)" | enviar
   con_lista "-At" "select 'Quedan por borrar: ' || (select count(distinct r.id) from reservations r join lista l on l.tipo = 'reservation' and l.motivo = 'erasure' and l.id = r.id where not r.erased) + (select count(distinct g.id) from guests g join lista l on l.tipo = 'guest' and l.motivo <> 'rectification' and l.id = g.id where g.email is not null or g.phone is not null or g.name <> '') + (select count(distinct w.id) from waitlist w join lista l on l.tipo = 'waitlist' and l.motivo = 'erasure' and l.id = w.id)"
   con_lista "" "select distinct v.name as local, to_char(r.starts_at at time zone 'Europe/Madrid', 'DD-MM HH24:MI') as reserva, r.guest_name as cliente, case when r.dietary is not null then 'sí' else '' end as alergias, case when r.commentary <> '' then 'sí' else '' end as nota from reservations r join lista l on l.tipo = 'reservation' and l.id = r.id join venues v on v.id = r.venue_id where not r.erased and ((l.motivo in ('rectification', 'withdrawal') and (r.dietary is not null or r.commentary <> '')) or (l.motivo = 'retention' and r.dietary is not null and r.ends_at > now() - interval '7 days')) order by 1, 2"
   ```

   **Debes ver:** `Quedan por borrar: 0` y ninguna línea `NO SE HA BORRADO`. Si queda algo, pega otra vez el bloque.

   La tabla del final son reservas cuya nota o alergias se quitaron o se cambiaron después de la copia. Han vuelto como estaban. Apúntalas: se corrigen en el punto 11.

   Lo que cumplió su plazo de conservación después de la copia lo vuelve a borrar el programa solo, en la primera hora.
10. **Anula lo antiguo.** La copia trae las claves antiguas, que siguen abriendo. Saca primero las cuentas:

    ```sh
    oc exec -T db psql -U opencovers -d opencovers -c "select coalesce(v.name, 'ninguno') as local, u.email as cuenta, m.role as permiso from \"user\" u left join venue_memberships m on m.user_id = u.id left join venues v on v.id = m.venue_id order by 1, 2"
    ```

    Con esa tabla, haz los puntos 2, 3, 5 y 7 del [paso 3 de una cuenta](#paso-3-si-es-una-cuenta). Eso borra también la clave que acabas de crear. En los que piden entrar en la aplicación, espera al punto 11. Después pon otra contraseña a **cada** cuenta, con el punto 1 de ese paso. Reparte las contraseñas nuevas cuando hayas acabado. Las sesiones antiguas ya no valen en el servidor nuevo.
11. **Abre la web** con `oc up -d --wait`, entra y mira la agenda de hoy con el restaurante, en cada local.
    - Lo primero, lo que quedó pendiente del punto 10. Empieza por los ajustes del correo.
    - Avísale de qué horas faltan: las que van de la copia buena al apagado.
    - Corrige las reservas de la tabla del punto 9.
    - Pregúntale qué consentimientos se retiraron, a quién bloqueó o desbloqueó y si cambió el plazo de conservación desde la copia. Hay que repetirlo.
    - Si un local usa su propia cuenta de Resend, vuelve a poner su clave nueva en **Ajustes** → **General** → **Email**. La que trae la copia no se puede leer en el servidor nuevo, y sus correos no salen.
12. **Copias y alertas.** Ponlas otra vez ([instalar.md](../instalar.md), partes 4 y 5). En Healthchecks.io crea una comprobación nueva y borra la anterior: el servidor antiguo guardaba su dirección.
13. **Limpia.** En el servidor nuevo, `rm -f ~/borrados.txt ~/opencovers-*.dump.age`. En tu ordenador, `rm -rf ~/recuperar`.

Cierra la ficha cuando el restaurante trabaje con normalidad y esté apuntado lo que decidió. Entonces puedes borrar el servidor antiguo.

## Supuestos

1. El restaurante es el responsable y el proveedor de OpenCovers Cloud su encargado. Es un supuesto, no verificado ([ADR-0046](../adr/0046-allergies-on-for-real-guests.md), punto abierto 2).
2. El proveedor es una sola persona. Si no puede, responde la persona suplente, que ya está elegida.
3. Cada restaurante tiene su propio servidor. Un incidente en uno no alcanza los datos de otro, salvo que afecte a una cuenta o a una clave compartidas, como la del panel del proveedor.

## Abierto

1. Las alertas y el ensayo de restauración existen ([instalar.md](../instalar.md), partes 4 a 6), pero hay que ponerlos en cada instancia. Sin ellos, el proveedor puede tardar en enterarse.
2. Este procedimiento se ensaya también con el personal de cada restaurante ([ROADMAP.md](../../ROADMAP.md), "Pilot goals").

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

Notificar a la autoridad en 72 horas (art. 33.1) y comunicar a los interesados (art. 34) son deberes del restaurante. El proveedor no notifica en su nombre salvo que el restaurante se lo pida por escrito.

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
| Enlace de autogestión de un cliente filtrado | El personal emite uno nuevo para esa reserva, lo que revoca el anterior. | La orden del [paso 3](#paso-3-si-es-una-cuenta), punto 6, anula todos los creados desde una hora. Los enlaces caducan 48 horas después del final de la reserva. |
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
- Al restaurar una copia, las alergias vuelven al estado de esa copia. Lo que se cambió después se pierde. Lo que se borró después, a petición o por su plazo, reaparece hasta repetir los borrados ([paso 7](#paso-7-reparar), puntos 7 a 9).
- Al contar los afectados, el proveedor separa las reservas con alergias o dietas del resto.

## 9. Registro de fugas

Es un documento cifrado que está fuera del servidor, porque el servidor puede ser lo que se ha perdido. Lo abren el proveedor y la persona suplente. Tiene tres partes: los teléfonos de cada restaurante, la lista de borrados pedidos y una ficha por fuga.

**Lista de borrados pedidos.** La saca el programa, así que lleva también lo que borró él solo por su plazo. Cada línea tiene cinco datos: el identificador del local, si es una ficha de cliente, una reserva o una entrada de la lista de espera, su identificador, el motivo y la hora. No lleva nombres ni contactos. Cubre los últimos 30 días, lo mismo que duran las copias.

Sácala el día que se borre a alguien y, como mínimo, una vez a la semana, al ensayar la restauración. **Dónde:** el servidor, con la línea de `oc` ya pegada.

```sh
oc exec -T db psql -U opencovers -d opencovers -Atc "select b.venue_id, b.subject_kind, b.subject_id, b.reason, to_char(b.blocked_at at time zone 'Europe/Madrid', 'YYYY-MM-DD HH24:MI:SS') from blocked_data b where b.subject_kind in ('guest', 'reservation', 'waitlist') and b.blocked_at > now() - interval '30 days' order by b.blocked_at"
```

Pega en el registro lo que sale, en lugar de la lista anterior. Así nada queda allí más de 30 días. Hace falta el bloqueo encendido (`BLOCKING`), que es como se instala. Sin la lista no se pueden repetir los borrados hechos después de la última copia.

**Fichas.** El proveedor anota cada violación, también las que no se notifican a la autoridad (art. 33.5 RGPD). Cada ficha lleva:

- número de incidente y restaurante afectado;
- fechas y horas de lo ocurrido, de la detección y del aviso al restaurante, y la hora en que el restaurante lo supo;
- qué pasó y cómo se detectó;
- datos, interesados y registros afectados, con su número aproximado;
- consecuencias;
- medidas de contención y de corrección;
- qué decidió el restaurante sobre la notificación a la AEPD y a los interesados, y por qué;
- cierre y lo que se cambia para que no se repita.

El registro no guarda datos de los clientes: solo recuentos e identificadores. Las pruebas del paso 2 van aparte, también cifradas.

## 10. Ensayo

Hecho el 27-12-2026 en una copia local, con datos inventados y pegando las órdenes de este documento.

- **Cuenta robada.** Un servidor con dos locales. El intruso usó la cuenta de la dueña, se llevó los datos de un local, canceló una reserva y quitó a la dueña del otro. Al terminar los pasos ya no podía entrar, y la dueña entraba en los dos locales.
- **Servidor entero.** Una copia, varios borrados después (uno pedido, uno de dos fichas unidas, uno de un cliente que había cambiado de correo, uno de la lista de espera y uno por antigüedad), otra copia y una instalación nueva. Se repitieron los borrados y no se borró a nadie más. Al abrir la web no quedaba ninguna clave antigua.

No se ha probado: el panel del proveedor, el DNS, un servidor y un ordenador con Ubuntu, `scp`, un almacén y una cuenta de Resend reales, ni el formulario de la Agencia. En el ensayo, un programa de prueba hizo de `age`. El repositorio tiene programada cada semana una restauración de copias cifradas con `age`, con datos inventados (`.github/workflows/restore-drill.yml`).
