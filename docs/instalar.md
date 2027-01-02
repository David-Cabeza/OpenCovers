# Instalar tu instancia estable, paso a paso

## La vía corta: una sola orden

Instala OpenCovers en un servidor nuevo y, más adelante, lo actualiza. Pone siempre la **última versión publicada**, solo si ha pasado sus pruebas, y te dice cuál es antes de pedirte el sí. Nunca cambia la del servidor por una más antigua.

**Todavía no hay ninguna versión publicada que esta orden pueda poner.** Hace falta una que traiga este instalador y haya pasado sus pruebas, y ninguna de las publicadas hasta hoy lo cumple. La orden lo dice y se para sin instalar nada.

Necesitas:

- Un servidor **para OpenCovers solo**, con «Ubuntu 24.04» sin nada más (no «Ubuntu con Docker») y 4 GB de memoria o más. Si ya tiene otro Docker u otro programa abierto a internet, la orden se para antes de tocar nada.
- Que ese servidor no esté en Hetzner, si vas a guardar allí las copias (paso 4).
- Poder entrar en él con tu llave (paso 2).
- Dos direcciones de internet que lleven a su **IP pública** (paso 3). Es la que sale en el panel de tu proveedor.
- Si tu proveedor tiene un cortafuegos en su panel, los puertos 22, 80 y 443 abiertos en él. Eso la orden no lo puede mirar.

En tu ordenador con Ubuntu:

```sh
wget -qO instalar.sh https://raw.githubusercontent.com/David-Cabeza/OpenCovers/main/scripts/instalar.sh && bash instalar.sh TU-SERVIDOR
```

En un Mac:

```sh
curl -fsSLo instalar.sh https://raw.githubusercontent.com/David-Cabeza/OpenCovers/main/scripts/instalar.sh && bash instalar.sh TU-SERVIDOR
```

Cambia `TU-SERVIDOR` por la dirección de tu servidor. Si tu proveedor te da un usuario, ponlo delante, como `root@TU-SERVIDOR`. La misma orden te sirve siempre: al instalar se cierra la entrada con root, y desde entonces entra sola con «operador».

**Ten a mano**, en tu gestor de contraseñas:

- La frase de tu llave, si le pusiste una.
- Una contraseña nueva, de 12 letras o más, para administrar el servidor. Te la pedirá cada vez que actualices.
- La clave **pública** de las copias (`age1...`, paso 5) y la de datos borrados (`MCow...`, paso 6). Si aún no las tienes, créalas en un ordenador con Ubuntu.
- La clave de Resend (paso 7), si quieres que tus clientes reciban correos.

**Si dice que GitHub no contesta, que su respuesta no ha llegado bien o que no admite más consultas**, haz lo que diga y lanza la misma orden. GitHub limita cuántas veces por hora se le puede preguntar sin cuenta desde una misma conexión.

**Si se para**, haz lo que dice «Qué hacer». Casi siempre es lanzar la misma orden, que sigue desde donde quedó, también si cerraste la ventana. Si nadie puede reservar, lo dice la primera línea.

**Si se va la luz en la primera instalación**, lanza la misma orden. A veces la base de datos queda dañada y la orden no puede terminar ni saber si hay datos. **Si alguien ha llegado a abrir OpenCovers en ese servidor o ha recuperado ahí una copia de seguridad, o no lo sabes, no reinstales ni borres nada: pide ayuda.** Si seguro que no, empieza de cero: reinstala Ubuntu 24.04 desde el panel de tu proveedor y repite desde el principio. También puede salir si el servidor va lentísimo dos veces seguidas. **Con OpenCovers ya instalado** no hace falta: tras un apagón, la misma orden sigue desde donde quedó.

**Si te pide la clave pública de copias al actualizar**, es que en el servidor falta, está vacía o no es correcta. Pega la mitad `age1...` de tu gestor (paso 5). Sin ella no actualiza, porque nadie podría abrir la copia que hace antes. La aplicación sigue abierta.

**Mientras actualiza**, no toques el servidor. Durante uno o dos minutos nadie puede reservar, y puede llegarte un aviso de que la web no responde. Con el servidor muy cargado puede tardar bastante más: déjalo acabar. Si la versión nueva falla antes de abrirse, se queda la de antes con todos sus datos. Una vez abierta ya no vuelve atrás: si deja de responder, lanza la misma orden, que lo primero que hace es arrancarla. Si se repite, pide ayuda.

**Las copias que hace la actualización se borran a los 30 días**, también la última. Si en 30 días no actualizas ni has puesto las copias de cada hora, en el servidor no queda ninguna.

**Un restaurante real no abre sin las copias de cada hora puestas ([parte 4](#parte-4-la-copia-de-cada-hora)) y una recuperación probada ([parte 6](#parte-6-ensayo-de-restauración)).** Recién instalado es normal que aún no haya ninguna copia.

**Si al actualizar sale «AVISO: NO TIENES UNA COPIA DE SEGURIDAD BUENA DE LAS ÚLTIMAS 24 HORAS»**, o que no se sabe si la tienes, la actualización sigue igual, pero haz lo que dice el aviso. Sale al empezar y al acabar. Cuenta la última copia de cada hora que terminó del todo, también su envío fuera del servidor. La que hace la propia actualización no cuenta.

Para probar sin cambiar nada: `bash instalar.sh ensayo`. Al terminar de instalar, la pantalla dice qué hacer después.

---

El resto de la guía es el camino paso a paso. Con la vía corta te ahorras los pasos 9, 10, 13, 14 y 16.

> **Solo para el camino paso a paso: qué versión hace falta.** Esta guía necesita una versión de OpenCovers **posterior a la v0.3.4**. La v0.3.4 no trae `scripts/drill.sh`, los scripts de instalación de esta guía ni el aviso cuando una copia falla. Mientras esa versión no exista, haz solo las partes 1 y 2 (preparativos y servidor), que funcionan desde `main`. **No instales la aplicación hasta que la versión esté publicada.**

Para un servidor con Ubuntu 24.04. Empieza con **datos inventados**: un restaurante real no abre sin las partes 4 a 6. Los detalles técnicos están en [deploy.md](deploy.md) y [hardening.md](hardening.md); aquí solo van los pasos.

## Cómo leer esta guía

- Haz un paso cada vez y en orden. Cada paso dice **dónde** se hace, **qué** copiar, **qué debes ver** y qué hacer **si no** lo ves.
- **Cómo pegar:** copia el bloque gris entero, pégalo en la terminal (en Windows Terminal, con clic derecho o Ctrl+V; si avisa de que vas a pegar varias líneas, acepta) y pulsa **Intro**. Las órdenes se ejecutan una detrás de otra.
- **Las órdenes `ssh` van solas** en su bloque. Pégala, espera a que aparezca la línea del servidor (acaba en `#` o `$`) y solo entonces pega el bloque siguiente.
- **Cambia los valores de ejemplo** por los tuyos:

  | En la guía | Es |
  | --- | --- |
  | `TU-SERVIDOR` | la dirección de tu servidor, la que te da Contabo |
  | `app.example.com` | el dominio de la aplicación del personal |
  | `book.example.com` | el dominio donde reservan los clientes |
  | `uXXXXXX` | tu usuario de la Storage Box |
  | `age1...` | la mitad pública de tu clave de copias |
  | `vX.Y.Z` | la versión que instalas |

- **Ningún secreto va a un chat**, ni a un correo, ni a una captura de pantalla. Van a tu gestor de contraseñas y a ningún otro sitio. Si pides ayuda y pegas lo que sale en pantalla, quita antes las contraseñas y claves.
- «Tu ordenador» es un ordenador con **Ubuntu 24.04**. En Windows sirve la aplicación «Ubuntu 24.04» (WSL).

---

## Parte 1. Lo que hay que tener antes

### Paso 1. Prepara tu ordenador

**Dónde:** tu ordenador.

```sh
sudo apt update
sudo apt install -y age openssl git rclone curl openssh-client netcat-openbsd bind9-dnsutils docker.io docker-compose-v2 docker-buildx
sudo docker run --rm hello-world
```

**Debes ver:** al final, `Hello from Docker!`.
**Si no:** si dice `Cannot connect to the Docker daemon`, ejecuta `sudo systemctl start docker` y repite la última línea.

### Paso 2. Comprueba tu llave SSH

El servidor ya solo deja entrar con llave.

**Dónde:** la terminal desde la que entras al servidor.

```sh
ssh root@TU-SERVIDOR true && echo "Entro con mi llave"
```

La primera vez pregunta `Are you sure you want to continue connecting (yes/no/[fingerprint])?`: escribe `yes` y pulsa Intro. Si pide la frase de paso de tu llave, es la tuya, no la del servidor.

**Debes ver:** `Entro con mi llave`, sin que pida contraseña del servidor.
**Si no:** no sigas. Sin esa llave no podrás hacer la parte 2.

Guarda en tu gestor de contraseñas una copia de la llave **privada** (normalmente el fichero `~/.ssh/id_ed25519`) y su frase de paso. La pública (`.pub`) no es secreta.

### Paso 3. Dos nombres de dominio

**Dónde:** el navegador, en el panel DNS de tu dominio.

Crea dos registros de tipo **A**, los dos con la dirección de tu servidor: `app.example.com` y `book.example.com`.

- **No crees registros AAAA** (IPv6) para estos dos nombres. Con AAAA, todos los visitantes por IPv6 parecerían el mismo y compartirían los límites contra abusos.
- Si el DNS está en Cloudflare, pon los dos en **«Solo DNS»** (la nube gris), no «Proxied».

**Dónde:** tu ordenador, unos minutos después.

```sh
dig +short A app.example.com; dig +short A book.example.com
dig +short AAAA app.example.com; dig +short AAAA book.example.com
```

**Debes ver:** la dirección de tu servidor dos veces, y nada más.
**Si no:** si sale vacío, espera y repite. Si salen otras direcciones, el registro sigue en «Proxied» o apunta mal.

### Paso 4. La Storage Box de Hetzner

Aquí van las copias. Nunca en la empresa que aloja tu servidor, que en esta guía es Contabo: si fallara, perderías el servidor y las copias a la vez.

**Si tu servidor también está en Hetzner, esta Storage Box no te sirve:** las copias tienen que ir a otra empresa, y esta guía no explica ninguna otra. Pon el servidor en otra empresa antes de instalar, o pide ayuda para mudarlo si ya lo has hecho. Los guiones admiten otro almacén por SFTP, pero no está probado: si lo intentas, que lo haga alguien que sepa ([Backups](hardening.md#backups)).

**Dónde:** el navegador, en `console.hetzner.com`.

1. **Storage Boxes** → **Create Storage Box**.
2. Tipo **BX11** (1 TB, el más pequeño; el 23-12-2026 costaba 3,20 € al mes sin IVA). Ubicación: Alemania o Finlandia.
3. Acceso: **contraseña**. Genérala en tu gestor de contraseñas y guárdala. No hace falta añadir llaves ahora.
4. Activa **SSH Support** y **External Reachability**.
5. Cuando exista, apunta el usuario (`uXXXXXX`).
6. En **Snapshots**, activa las automáticas: **diarias**, con un máximo de **7**. Así, si alguien entra en tu servidor y borra las copias, puedes recuperar las de los últimos días. Las copias se guardan 23 días y con esos 7 nada dura más de 30. No hagas instantáneas manuales: no se borran solas.

**Debes ver:** la Storage Box en la lista, con SSH y acceso externo activados.

### Paso 5. El par de claves de las copias

La mitad pública cifra las copias en el servidor. La privada las abre, y **nunca** va al servidor.

**Si ya creaste este par** (está en tu gestor o en una carpeta como `opencovers-claves`, con un fichero `publicas.txt`), usa ese y salta al paso 6: un par nuevo no abre las copias hechas con el anterior.

**Dónde:** tu ordenador.

```sh
age-keygen
```

**Debes ver:** una línea `# public key: age1...` y otra que empieza por `AGE-SECRET-KEY-1`.
Guarda **las dos** en tu gestor de contraseñas, con el nombre «OpenCovers clave de copias». Después escribe `clear` para borrar la pantalla. Si pierdes la privada, las copias no se pueden abrir nunca más.

### Paso 6. El par de claves de bloqueo

Sirve para los datos de clientes borrados que la ley obliga a conservar bloqueados ([para qué sirve](deploy.md#blocking-key)). Es **distinto** del par anterior.

**Si ya creaste este par**, usa ese y salta al paso 7. La pública es la línea `BORRADOS:` de `publicas.txt`, sin la palabra `BORRADOS:`.

**Dónde:** tu ordenador.

```sh
cd "$(mktemp -d)"
openssl genpkey -algorithm X25519 -out blocking-private.pem
openssl pkey -in blocking-private.pem -pubout -outform DER | base64 -w0; echo
cat blocking-private.pem
```

**Debes ver:** primero una línea que empieza por `MCowBQYDK2VuAyEA` (la **pública**) y después tres líneas, con una en medio que empieza por `MC4CAQAwBQYDK2Vu` (la **privada**).
Guárdalas las dos en tu gestor, como «OpenCovers clave de bloqueo». Cuando estén guardadas:

```sh
shred -u blocking-private.pem; cd; clear
```

### Paso 7. Resend, para el correo

**Dónde:** el navegador, en `resend.com`.

1. Crea la cuenta y, en **Domains**, añade tu dominio (o un subdominio, como `correo.example.com`).
2. Copia en tu DNS los registros que Resend te muestre y espera a que el dominio ponga **Verified**.
3. **Deja apagado el seguimiento de clics y aperturas.** Viene apagado: en la página del dominio, pestaña **Configuration**, «Enable tracking metrics» debe estar sin configurar. El correo de confirmación puede llevar un enlace que abre la reserva del cliente, y con el seguimiento encendido ese enlace pasaría por los servidores de Resend. Lo comprobarás con un correo real en el paso 17.
4. En **API Keys**, crea una clave con permiso **Sending access** y solo para ese dominio. Guárdala en tu gestor. Empieza por `re_`.

**Debes ver:** el dominio «Verified» y la clave guardada.

---

## Parte 2. El servidor

### Paso 8. Doble factor en el panel de Contabo

**Dónde:** el navegador, en el panel de cliente de Contabo.

Entra en **Customer details**, baja hasta **2-factor authentication for the customer control panel** y actívalo con una aplicación de códigos en tu móvil ([instrucciones de Contabo](https://contabo.com/blog/kb/103000305452-how-do-i-change-my-2-factor-authentication-settings/)).

**Debes ver:** la próxima vez que entres, te pide un código.
Guarda el **código de recuperación** en tu gestor.

### Paso 9. Primera pasada: preparar el servidor

**Dónde:** tu ordenador, para entrar en el servidor:

```sh
ssh root@TU-SERVIDOR
```

**Dónde:** ya en el servidor (la línea empieza por `root@`):

```sh
apt-get update && apt-get install -y git
[ -d /srv/opencovers ] || git clone https://github.com/David-Cabeza/OpenCovers.git /srv/opencovers
bash /srv/opencovers/scripts/server-setup.sh
```

El script actualiza Ubuntu, crea el usuario `operador`, deja el cortafuegos con solo SSH, 80 y 443, activa las actualizaciones automáticas con reinicio a las 05:00 (hora de España) e instala Docker. Tarda unos minutos. Te pedirá una contraseña para `operador`: genérala en tu gestor de contraseñas. Al escribirla no se ve.

**Debes ver:** al final, `FALTA UN PASO`.
**Si no:** lee la línea que empieza por `ERROR` y las de encima. El script se puede repetir sin miedo, también si el servidor se reinició o se cortó la conexión a medias: entra otra vez y vuelve a pegar el bloque. Si dice que no encuentra tu llave, no ha cambiado nada.

Si tu restaurante está en otra zona horaria, añade por ejemplo `-z Atlantic/Canary` al final de la última línea. El servidor la recuerda: no hay que repetirla después.

### Paso 10. Segunda pasada: entrar con el usuario nuevo

**No cierres la ventana del paso 9.** Es tu salvavidas si algo sale mal.

**Dónde:** una ventana **nueva** de tu ordenador:

```sh
ssh operador@TU-SERVIDOR
```

**Dónde:** ya en el servidor (la línea empieza por `operador@`). Pedirá la contraseña de `operador`:

```sh
sudo bash /srv/opencovers/scripts/server-setup.sh
```

**Debes ver:** una lista de líneas `BIEN` y al final `Todo bien.` Puede salir un `AVISO` de que hay que reiniciar; lo harás en el paso 12.
**Si no:** si `ssh operador@...` no entra, vuelve a la primera ventana y repite el paso 9. Si sale alguna línea `MAL`, no sigas.

Comprueba que root ya no entra. **Dónde:** tu ordenador.

```sh
ssh root@TU-SERVIDOR true
```

**Debes ver:** `Permission denied (publickey)`. Ahora puedes cerrar la primera ventana.

### Paso 11. Apagar el VNC en Contabo

El VNC es una pantalla remota del servidor que no usa tu llave.

**Dónde:** el navegador: **Servers & Hosting** → **VPS/VDS** → **More** (los tres puntos) → **VNC control** → desactivarlo → **Confirm** ([instrucciones de Contabo](https://help.contabo.com/en/support/solutions/articles/103000337806-how-do-i-enable-disable-vnc-for-my-server-)).

**Debes ver:** VNC desactivado.
Si algún día no puedes entrar por SSH, vuelve a activarlo desde el panel: es tu puerta de emergencia, con el usuario `operador` y su contraseña.

### Paso 12. Reiniciar y comprobar

**Dónde:** el servidor.

```sh
sudo reboot
```

Se cierra la conexión. Espera dos minutos y, desde tu ordenador, entra otra vez:

```sh
ssh operador@TU-SERVIDOR
```

Y ya en el servidor:

```sh
sudo bash /srv/opencovers/scripts/server-setup.sh --check
```

**Debes ver:** `Todo bien.`

### Qué queda abierto de verdad

**Docker abre sus puertos por delante del cortafuegos.** Si un programa dentro de Docker publica un puerto, se ve desde internet aunque el cortafuegos diga que no. La aplicación solo publica el 80 y el 443; la base de datos y la API no se publican. No añadas líneas `ports:` a ningún fichero. Si cambias algo, ejecuta `sudo bash /srv/opencovers/scripts/server-setup.sh --check`: marca `MAL` si Docker publica algún puerto de más, y `AVISO` si el cortafuegos deja entrar por algún puerto que no sea SSH, 80 o 443.

**Dónde:** tu ordenador. Repítelo después del paso 16.

```sh
for p in 22 80 443 3000 5432; do nc -4 -z -w 3 TU-SERVIDOR $p 2>/dev/null && echo "$p abierto" || echo "$p cerrado"; done
```

**Debes ver ahora:** `22 abierto` y el resto cerrados (en 80 y 443 todavía no hay nada escuchando). **Después del paso 16:** 22, 80 y 443 abiertos; **3000 y 5432 siempre cerrados**.

---

## Parte 3. Instalar la aplicación

### Paso 13. Elegir la versión

Se instala una versión publicada (una etiqueta), no `main`.

**Dónde:** el servidor.

```sh
cd /srv/opencovers
sudo git fetch --tags
sudo git tag --list 'v[0-9]*' --sort=-v:refname | head -3
```

Toma la primera de la lista, que tiene que ser **posterior a la v0.3.4**, y ponla en lugar de `vX.Y.Z`:

```sh
sudo git checkout --detach vX.Y.Z
ls scripts/drill.sh scripts/env-prod-init.sh scripts/backup-setup.sh
```

**Debes ver:** los tres nombres, sin errores.
**Si no:** si dice `No such file`, esa versión es demasiado antigua. No instales y pide una versión nueva.

### Paso 14. Crear la configuración

**Dónde:** el servidor, en `/srv/opencovers`.

```sh
cd /srv/opencovers
sudo bash scripts/env-prod-init.sh
```

Te pregunta, en orden: los dos dominios, la mitad **pública** de la clave de bloqueo (paso 6), la clave de Resend (paso 7; no la dejes vacía, o no saldrá ningún correo) y el remitente, por ejemplo `Reservas <reservas@example.com>`. Las demás claves las genera él en el servidor.

**Debes ver:** `Escrito /srv/opencovers/.env.prod`.
**Si no:** el mensaje `ERROR` dice qué respuesta está mal. No ha escrito nada: repítelo.

### Paso 15. Guardar la configuración

Sin estas claves, una copia restaurada no sirve del todo.

**Dónde:** el servidor. Se entra con `ssh operador@TU-SERVIDOR`.

```sh
cd /srv/opencovers
sudo cat .env.prod
```

Copia **todo** lo que sale en una nota segura de tu gestor de contraseñas («OpenCovers configuración») y después escribe `clear`.

### Paso 16. Arrancar

**Dónde:** el servidor. La primera vez tarda unos diez minutos.

```sh
cd /srv/opencovers
sudo docker compose -f compose.prod.yaml --env-file .env.prod up -d --build
sudo docker compose -f compose.prod.yaml --env-file .env.prod ps
curl -fsS https://app.example.com/health
```

**Debes ver:** tres servicios (`api`, `db`, `web`) en `healthy` (si alguno dice `starting`, espera un minuto y repite la segunda línea), y `{"ok":true,"service":"opencovers"}`.
**Si no:** si `curl` habla de certificado o no conecta, revisa el paso 3 (registros A, «Solo DNS») y mira `sudo docker compose -f compose.prod.yaml --env-file .env.prod logs web | tail -20`. Si `api` se reinicia, mira lo mismo con `logs api`.

### Paso 17. Crear tu cuenta y tu restaurante **ahora**, y recibir el primer correo

**La primera cuenta que se crea es la del dueño.** No dejes este paso para luego.

**Dónde:** el navegador, en `https://app.example.com`.

**La cuenta y el restaurante**

1. Pulsa la pestaña **Registrarse**, rellena tus datos con una contraseña nueva (guárdala en tu gestor) y pulsa **Crear cuenta**.
2. Pulsa **Crear tu primer local**, pon el nombre y la zona horaria, y pulsa **Crear local**.
3. En **Ajustes** → **Sala**, crea las **mesas** y los **servicios** (comidas, cenas). Usa datos inventados.
4. En **Ajustes** → **General** → **Reservas**, escribe en **Dirección de avisos** un correo tuyo, activa **Aceptar reservas** y pulsa **Guardar ajustes**.

**Lo que hace falta para que salgan los correos.** Sin estos tres campos y la confirmación, las reservas se guardan pero **no se envía ningún correo**, y la aplicación no avisa al reservar.

5. En **Ajustes** → **En línea** → reserva en línea, rellena estos tres, aunque la pantalla diga «Opcional»:
   - **Nombre del responsable**: tu nombre o el de tu empresa.
   - **Contacto para el cliente**: un correo tuyo.
   - **Dirección del aviso de privacidad**: la dirección `https://` de tu aviso. Para las pruebas con datos inventados vale cualquier página tuya; antes de recibir clientes de verdad tiene que ser el aviso real.
6. En la misma pantalla, activa **Aceptar reservas en línea** y pulsa **Guardar reserva en línea**.
7. Vuelve a **Ajustes** → **General** → **Email**. Deja **Email a los clientes** en «Por defecto» y pulsa **Confirmar remitente e identidad**.

**Debes ver:** «Se está enviando email a los clientes.»
**Si no:**
- Si sale «El remitente o los datos de contacto han cambiado…», pulsa otra vez **Confirmar remitente e identidad**.
- Si no aparece el botón, debajo de «Falta para el valor por defecto» dice qué queda por rellenar. Si falta el **Remitente**, la clave de Resend no está en la configuración: ve al final de esta guía, [Cambiar la clave de Resend](#cambiar-la-clave-de-resend).

**Una reserva de prueba, hasta que el correo llegue**

8. En **Ajustes** → **En línea**, copia la **Clave pública de reservas** (empieza por `pk_`). Tu página de reservas es `https://book.example.com/w/` seguido de esa clave. Ábrela.
9. Haz una reserva poniendo **tu propio correo** como cliente.

**Debes ver:** la reserva en la agenda **y, en la bandeja de entrada de tu correo, dos mensajes**: la confirmación para el cliente y el aviso de reserva nueva. Que la aplicación diga que está enviando no basta: hasta que los correos no estén en tu bandeja, este paso no está hecho.
Si la confirmación lleva un enlace para ver o cancelar la reserva, pasa el ratón por encima (o mantén el dedo): tiene que empezar por `https://book.example.com/`. Si empieza por otra cosa, el seguimiento de Resend está encendido: apágalo (paso 7).

**Si no llegan**, en este orden:

1. Mira la carpeta de **spam**.
2. En `resend.com`, lista **Emails**. Si están ahí, Resend dice qué pasó con cada uno (por ejemplo, `Bounced` si la dirección está mal). Si dice `Delivered`, búscalos en tu correo.
3. Si la lista está vacía, mira en el servidor qué dijo la aplicación al enviar:

```sh
cd /srv/opencovers
sudo docker compose -f compose.prod.yaml --env-file .env.prod logs api | grep -iE 'notification|email' | tail -5
```

   Si no sale nada, la aplicación no intentó enviar: repite el paso 7 de esta lista y haz otra reserva. Si sale `failed`, el motivo va al lado: una clave mal copiada o un remitente de un dominio que Resend no ha verificado son los habituales.

**Para acabar:** abre `https://app.example.com` en una ventana privada e intenta registrar otra cuenta. **Debe** negarse (el mensaje sale en inglés).

---

## Parte 4. La copia de cada hora

Un restaurante real no abre sin esto puesto y sin haber probado a recuperar una copia (parte 6).

### Paso 18. El vigilante de las copias (Healthchecks.io)

El plan gratuito (Hobbyist) avisa por correo y por aplicaciones como Telegram. **No incluye SMS, WhatsApp ni llamadas**, y no tiene aplicación propia: para el móvil usa Telegram.

**Dónde:** el navegador, en `healthchecks.io`.

1. Crea la cuenta con tu correo.
2. Crea una comprobación (**Add Check**) llamada «Copias OpenCovers». En su horario (**Schedule**) elige **Simple**: **Period** 1 hora y **Grace Time** 30 minutos.
3. En **Integrations**, deja el correo y añade **Telegram** (instala Telegram en el móvil y sigue lo que te pide). En la comprobación, deja las dos activadas.
4. Copia su dirección de aviso (**ping URL**). Guárdala en tu gestor: quien la tenga puede fingir que tus copias van bien.

La dirección para «va bien» es esa. La de «falla» es la misma acabada en `/fail`.

### Paso 19. Configurar la copia

**Dónde:** el servidor, en `/srv/opencovers`.

```sh
cd /srv/opencovers
sudo bash scripts/backup-setup.sh -u uXXXXXX -r age1...
```

Cuando pregunte, pega la dirección de «va bien» y después la de «falla». No se ven al pegarlas.

**Debes ver:** una línea para autorizar la llave, que empieza por `sudo sh -c`. **Cópiala del terminal y ejecútala.** Pide la contraseña de la Storage Box (el script ya ha comprobado que la Storage Box es la de Hetzner).
**Debes ver:** un mensaje de que la llave se ha instalado.
**Si no:** `ERROR: ... no responde en el puerto 23` significa que falta **SSH Support** o **External Reachability** (paso 4). Si habla de la huella, no sigas y pide ayuda.

### Paso 20. Hacer la primera copia

**Dónde:** el servidor.

```sh
sudo systemctl start opencovers-backup
sudo journalctl -u opencovers-backup -n 8 --no-pager
sudo sh -c 'RCLONE_CONFIG=/etc/opencovers/rclone.conf rclone lsl storagebox:opencovers'
```

**Debes ver:** `backup: done` y, en la última orden, un fichero `opencovers-...dump.age`. En Healthchecks.io la comprobación se pone en verde.
**Si no:** la línea `ERROR` del registro dice qué falló. Si la Storage Box rechaza la llave (`unable to authenticate`), repite la línea `sudo sh -c` del paso 19.

A partir de ahora hay una copia sola cada hora, en el minuto 20. Lo compruebas con `systemctl list-timers --no-pager opencovers-backup.timer`.

### Paso 21. Provocar una copia fallida

**Dónde:** el servidor, en `/srv/opencovers`. No toca los datos: pide una base de datos que no existe.

```sh
cd /srv/opencovers
sudo sh -c 'set -a; . /etc/opencovers/backup.env; DB_NAME=no_existe scripts/backup.sh -f compose.prod.yaml -e .env.prod -r /etc/opencovers/backup-recipients.txt -d /var/backups/opencovers'
```

**Debes ver:** `ERROR: pg_dump or age failed` y, en uno o dos minutos, **el aviso en el correo y en Telegram**.
**Si no llega el aviso:** revisa en Healthchecks.io que las integraciones están activadas en la comprobación, y que pegaste la dirección acabada en `/fail` (repite el paso 19).

Para volver a verde: `sudo systemctl start opencovers-backup`. Debe llegarte el aviso de que vuelve a estar bien.

### Paso 22. Provocar una copia que no llega

**Dónde:** el navegador. En Healthchecks.io, cambia un momento **Period** a 5 minutos y **Grace Time** a 5 minutos. Puede ponerse en rojo al guardar, sin avisar.

**Dónde:** el servidor. Ahora, después de cambiar el horario, para el reloj y haz una última copia:

```sh
sudo systemctl stop opencovers-backup.timer
sudo systemctl start opencovers-backup
```

**Debes ver:** unos diez minutos después, el aviso de que está caída. Después déjalo como estaba:

```sh
sudo systemctl start opencovers-backup.timer
sudo systemctl start opencovers-backup
```

Y en Healthchecks.io vuelve a **Period** 1 hora y **Grace Time** 30 minutos. **No te saltes esto.**

---

## Parte 5. Vigilar la web desde fuera (UptimeRobot)

### Paso 23. Dar de alta los vigilantes

El plan gratuito mira cada 5 minutos y avisa por **correo** y por **notificación en el móvil** con su aplicación. **No incluye SMS ni llamadas** (se compran aparte).

**Dónde:** el navegador, en `uptimerobot.com`, y tu móvil.

1. Crea la cuenta.
2. Instala la aplicación **UptimeRobot** en el móvil, entra con esa cuenta y **permite las notificaciones**.
3. Crea estos cuatro vigilantes, y en cada uno marca tu correo y **Push** como destinos del aviso:

   | Tipo | Dirección | Qué se exige |
   | --- | --- | --- |
   | Keyword | `https://app.example.com/health/ready` | avisar si **no** aparece `"ok":true` |
   | Keyword | `https://app.example.com/health/retention` | avisar si **no** aparece `"ok":true` |
   | HTTP(s) | `https://app.example.com/` | responde |
   | HTTP(s) | `https://book.example.com/favicon.ico` | responde |

   Las dos primeras van **sin barra al final**: `/health/ready/` devuelve la propia web con un `200`, y un vigilante que no exija `"ok":true` seguiría en verde con la base de datos caída.

   El primero es el que más importa. También avisa si una actualización se quedó a mitad, por un apagón por ejemplo: la web se ve, pero nadie puede reservar. Se arregla lanzando otra vez la orden de instalar y actualizar.

4. En un vigilante, usa **Test notification**.

**Debes ver:** los cuatro en verde («Up») y la notificación de prueba en el móvil.

### Paso 24. Provocar una caída

Hazlo fuera del horario de servicio (entre las 00:00 y las 12:00).

**Dónde:** el servidor, en `/srv/opencovers`.

```sh
cd /srv/opencovers
sudo docker compose -f compose.prod.yaml --env-file .env.prod stop web
```

**Debes ver:** en unos 5 o 10 minutos, **correo y notificación** de que la web está caída. Entonces:

```sh
cd /srv/opencovers
sudo docker compose -f compose.prod.yaml --env-file .env.prod start web
```

**Debes ver:** el aviso de que ha vuelto, y los cuatro en verde.
**Si no llega el aviso:** en cada vigilante, comprueba que **Push** y el correo están marcados.

---

## Parte 6. Ensayo de restauración

Una copia solo vale si se puede recuperar. Este ensayo se hace en **tu ordenador, nunca en el servidor**, porque necesita la clave privada. Hazlo ahora y después **cada lunes**. Si un lunes falla o no lo haces, el vigilante te avisa ese mismo día. Hay una excepción: si la comprobación ya estaba en rojo, no hay un segundo aviso. Después de cada aviso, haz un ensayo bueno para ponerla en verde.

### Paso 25. El vigilante del ensayo

**Dónde:** el navegador, en `healthchecks.io`, con la cuenta del paso 18.

1. Crea otra comprobación (**Add Check**) llamada «Ensayo OpenCovers».
2. En su horario (**Schedule**) elige **Cron**: en **Cron Expression** pon `0 0 * * 1`, en **Time Zone** tu zona horaria (por ejemplo `Europe/Madrid`) y en **Grace Time** 20 horas. Significa: si el lunes a las 20:00 no ha llegado un ensayo bueno, avisa.
3. Deja activadas las mismas dos integraciones: el correo y Telegram.
4. Copia su dirección de aviso (**ping URL**) y guárdala en tu gestor. Como en las copias, la de «falla» es la misma acabada en `/fail`.

**El vigilante no vigila hasta que le llega el primer aviso.** Haz el paso 26 entero antes de darlo por puesto.

### Paso 26. Preparar tu ordenador para el ensayo

`drill-box.sh`, el guion de este ensayo, está en las versiones **posteriores a la v0.3.4**: la v0.3.4 no lo trae. Mientras no haya una publicada, los pasos 26 a 29 no se pueden seguir desde una versión.

**Dónde:** el servidor, para saber qué versión tienes:

```sh
cd /srv/opencovers && sudo git describe --tags
```

**Dónde:** tu ordenador, con esa misma versión:

```sh
[ -d ~/opencovers-ensayo ] || git clone https://github.com/David-Cabeza/OpenCovers.git ~/opencovers-ensayo
cd ~/opencovers-ensayo
git fetch --tags
git checkout --detach vX.Y.Z
sudo bash scripts/drill-box.sh -u uXXXXXX
```

La primera vez termina con `ERROR: no puedo leer las copias` y antes muestra una línea `sudo sh -c ...`. Ejecútala (pide la contraseña de la Storage Box) y repite la última orden.

Después pide las dos direcciones del paso 25: la de «va bien» y la de «falla». No se ven al pegarlas, y solo las pide esta vez: quedan guardadas en tu ordenador. Si no las pide, la versión que has puesto es anterior a este aviso: actualiza el servidor y repite con la versión nueva.

**Debes ver:** `Escribe` la clave privada de copias (la línea `AGE-SECRET-KEY-1...` del paso 5; no se ve al pegarla) y, al final, una línea con `"result":"pass"` y `drill: pass`. En Healthchecks.io, «Ensayo OpenCovers» se pone en verde.
**Si no:** `"result":"fail"` trae el motivo en `"reason"`. «No hay ninguna copia de las últimas 3 horas» significa que las copias no están llegando: vuelve al paso 20. Si el fallo no se entiende, pide ayuda pegando **solo** esa línea (no lleva datos de clientes ni claves).

El script borra al terminar la base de datos y las copias que ha bajado. La clave privada no se guarda en ningún fichero.

### Paso 27. Provocar un ensayo que falla

**Dónde:** tu ordenador.

```sh
sudo bash ~/opencovers-ensayo/scripts/drill-box.sh -u uXXXXXX
```

Cuando pida la clave privada de copias, pulsa **Intro** sin pegar nada.

**Debes ver:** `ERROR: eso no es la mitad privada de la clave de copias` y, en uno o dos minutos, **el aviso en el correo y en Telegram**.
**Si no llega el aviso:** lo más probable es que las direcciones estén mal. Bórralas y ejecuta otra vez la orden de arriba, que las vuelve a pedir:

```sh
sudo rm /etc/opencovers-drill/drill.env
```

Para volver a verde, ejecuta otra vez la orden de arriba y pega la clave. Debe llegarte el aviso de que vuelve a estar bien. No dejes la comprobación en rojo: mientras lo esté, Healthchecks.io no vuelve a avisar.

### Paso 28. Provocar un ensayo que no llega

**Dónde:** el navegador, en `healthchecks.io`. En «Ensayo OpenCovers», cambia un momento su horario a **Simple**, con **Period** 5 minutos y **Grace Time** 5 minutos. Puede ponerse en rojo al guardar, sin avisar.

**Dónde:** tu ordenador. Ahora, después de cambiar el horario, haz un ensayo bueno:

```sh
sudo bash ~/opencovers-ensayo/scripts/drill-box.sh -u uXXXXXX
```

Cuando acabe en `drill: pass`, no hagas nada más y espera.

**Debes ver:** unos diez minutos después, **el aviso de que está caída**, en el correo y en Telegram.

**Dónde:** el navegador. Vuelve a poner el horario como en el paso 25: **Cron**, `0 0 * * 1`, tu zona horaria y **Grace Time** 20 horas. **No te saltes esto.**

**Dónde:** tu ordenador. Haz otro ensayo bueno, para que vuelva a verde:

```sh
sudo bash ~/opencovers-ensayo/scripts/drill-box.sh -u uXXXXXX
```

### Paso 29. Abrir una vez los datos bloqueados

Primero crea algo bloqueado. **Dónde:** el navegador, en **Agenda**. En una reserva de prueba, pulsa los tres puntos (**⋯**) → **Editar detalles**, escribe una **Nota** y pulsa **Guardar**. Entra otra vez, **cambia** la nota y vuelve a guardar: la nota antigua queda sellada.

**Dónde:** el servidor. Fuerza una copia y apunta el identificador del restaurante:

```sh
cd /srv/opencovers
sudo systemctl start opencovers-backup
sudo docker compose -f compose.prod.yaml --env-file .env.prod exec db psql -U opencovers -Atc 'select id, name from venues'
```

**Dónde:** tu ordenador, con ese identificador en lugar de `VENUE_ID`. La primera vez tarda varios minutos.

```sh
cd ~/opencovers-ensayo
sudo bash scripts/drill-box.sh -u uXXXXXX -b VENUE_ID
```

Te pide la clave privada de copias y después la línea de la clave de bloqueo que empieza por `MC4CAQAwBQYDK2Vu`.

**Debes ver:** `blocked:export: 1 rows opened` (o más filas) `..., access recorded`. Los datos no se muestran ni se guardan.
**Si no:** `none opened with this key` significa que la clave privada no es la pareja de la pública que pusiste en el paso 14. Arréglalo antes de seguir.

---

## Parte 7. La lista antes de dar el piloto por listo

Es la [lista de hardening.md](hardening.md#checklist-before-the-first-real-venue), con cómo comprobar cada punto. Las órdenes `sudo` son en el servidor. Pega primero este bloque, que te lleva a la carpeta y define `oc` como atajo:

```sh
cd /srv/opencovers
alias oc='sudo docker compose -f compose.prod.yaml --env-file .env.prod'
```

| Punto | Cómo | Debes ver |
| --- | --- | --- |
| Claves al azar, fichero privado y fuera de git | `sudo stat -c '%a %U' .env.prod` y `sudo git status --porcelain` | `600 root`, y la segunda no escribe nada |
| El dominio de reservas no enseña la aplicación | `curl -s -o /dev/null -w '%{http_code}\n' https://book.example.com/` | `404` |
| La aplicación no enseña la página de reservas | `curl -s -o /dev/null -w '%{http_code}\n' https://app.example.com/w/pk_prueba` | `404` |
| HTTPS y cabeceras | `curl -sI https://app.example.com/` | `200` y líneas `strict-transport-security`, `x-frame-options`, `content-security-policy` |
| Solo `web` publica puertos | `oc ps` | puertos `->` solo en `web` (80 y 443); los tres `healthy` |
| La API ve la dirección de cada visitante | `oc exec api printenv TRUST_PROXY` | `true` |
| Solo el dueño tiene cuenta | `oc exec api printenv SIGNUP` | `first-user` |
| Avisos de fuentes no seguras apagados | `oc exec api printenv WEBHOOK_ALLOW_INSECURE` | nada |
| Copias de cada hora, fuera del servidor, y una recuperación probada. Sin las dos cosas, un restaurante real no abre | pasos 20 y 26 | hechos |
| Alguien se entera el mismo día si el ensayo del lunes falla o no se hace. Excepción: si la comprobación ya estaba en rojo, no hay segundo aviso; hay que ponerla en verde | pasos 27 y 28 | los dos avisos, en el correo y en Telegram |
| Clave de bloqueo y apertura de prueba | pasos 6 y 29 | hechos |

Y el límite de intentos de entrada, desde tu ordenador (después **no entres en la aplicación durante 15 minutos**):

```sh
for i in $(seq 31); do curl -s -o /dev/null -w '%{http_code}\n' https://app.example.com/api/auth/sign-in/email -H 'Origin: https://app.example.com' -H 'Content-Type: application/json' -d '{"email":"nadie@example.com","password":"incorrecta-12345"}'; done | sort | uniq -c
```

**Debes ver:** unas `30` respuestas `401` y al menos una `429` (si acabas de entrar en la aplicación, serán algo menos de 30). Si no sale ninguna `429`, el límite no está funcionando.

A mano, en la aplicación: cada clave de agente con el permiso más bajo que sirva y un nombre reconocible; el plazo de conservación de datos puesto; y leídos todos los textos que el restaurante envía a sus clientes.

---

## El día a día

**El servidor se reinicia solo** a las 05:00 cuando una actualización lo pide, y la aplicación vuelve sola.

**Si te llega un aviso de la web** (UptimeRobot) mientras actualizas, espera a que la orden termine. Si la orden se paró a mitad, repítela: es lo que vuelve a abrir la web, y las órdenes de aquí abajo no lo hacen. En los demás casos, entra en el servidor y pega:

```sh
cd /srv/opencovers
sudo bash scripts/server-setup.sh --check
sudo docker compose -f compose.prod.yaml --env-file .env.prod ps
```

Si algún servicio no está `healthy`, arráncalos:

```sh
cd /srv/opencovers
sudo docker compose -f compose.prod.yaml --env-file .env.prod up -d
```

Si sigue igual, pide ayuda con lo que sale aquí (puede llevar datos de clientes: con datos inventados no hay problema):

```sh
cd /srv/opencovers
sudo docker compose -f compose.prod.yaml --env-file .env.prod logs --tail 30 api web db
```

**Si te llega un aviso de las copias** (Healthchecks.io): `sudo journalctl -u opencovers-backup -n 20 --no-pager`. Un fallo suelto hacia las 06:00 puede ser una actualización de Docker y arreglarse solo a la hora siguiente.

**Si te llega un aviso del ensayo** (Healthchecks.io, «Ensayo OpenCovers»), haz el ensayo en tu ordenador. Si falla, la línea `"reason"` dice por qué.

```sh
sudo bash ~/opencovers-ensayo/scripts/drill-box.sh -u uXXXXXX
```

Una copia que no se puede recuperar es como no tener copia: arréglalo ese día.

**Actualizar a una versión nueva.** Si instalaste con [la orden de arriba](#la-vía-corta-una-sola-orden), usa siempre esa misma orden; la única excepción es un arreglo urgente publicado aparte, que se explica justo debajo. Si lo hiciste paso a paso, usa esto, que hace antes una copia y se para si no puede:

```sh
cd /srv/opencovers
sudo git fetch --tags
sudo sh -c 'set -a; . /etc/opencovers/backup.env; scripts/update.sh -f compose.prod.yaml -e .env.prod -r /etc/opencovers/backup-recipients.txt -d /var/backups/opencovers vX.Y.Z'
```

**Debes ver:** `update: updated: ...`.

No pulses Ctrl-C ni cierres la terminal durante la actualización. Si se ha cortado, no vuelvas atrás ni restaures la copia, aunque lo diga la pantalla: perderías las reservas hechas desde entonces. Espera un minuto y repite la misma orden. Si acaba en error, espera un minuto y repítela una vez más. Ha terminado cuando dice `updated:`.

No lances dos actualizaciones a la vez. Si pasa, una puede fallar y decir que vuelvas atrás: no vuelvas atrás, deja acabar a la otra. Si esa también falla, repite la orden, sola.

Si falla sin que se haya cortado, el mensaje de la primera vez dice cómo volver atrás. Si se cortó y también falla la última repetición, no vuelvas atrás: pide ayuda. Si se ha cortado y contesta siempre `the working tree has uncommitted changes`, repetir no lo arregla. No guardes en git, borres ni deshagas nada a mano, aunque lo diga la pantalla: [pide ayuda](https://github.com/David-Cabeza/OpenCovers/issues) con el formulario «Bug», que necesita una cuenta de GitHub. Esa página es pública: no pongas datos de clientes, contraseñas ni la dirección de tu servidor.

Cuando haya terminado, haz en tu ordenador `git fetch --tags && git checkout --detach vX.Y.Z` para el ensayo. Más en [Updating a pinned instance](deploy.md#updating-a-pinned-instance).

**Un arreglo urgente publicado aparte.** Las versiones para la orden de una sola línea las publicamos normalmente desde `main`: es costumbre nuestra, la orden no lo comprueba. Ella mira solo la versión más alta y pide que traiga el instalador y haya pasado sus pruebas en GitHub. Un arreglo publicado desde otra rama no suele cumplirlo: entonces la orden no busca una anterior, en un servidor que no lo tenga se para sin actualizar, y tampoco instala servidores nuevos.

**Lo normal es esperar.** El arreglo entra también en `main`, desde ahí se publica una versión con un número más alto y la pones con la misma orden.

**Si no puede esperar, ponlo a mano.** Necesitas las copias de cada hora puestas ([parte 4](#parte-4-la-copia-de-cada-hora)) y que la versión del arreglo contenga la que tienes. Compruébalo en el servidor, con la versión del arreglo en lugar de `vX.Y.Z`:

```sh
cd /srv/opencovers
sudo git fetch --tags
sudo git merge-base --is-ancestor HEAD vX.Y.Z && echo "La contiene"
```

**Debes ver:** `La contiene`. **Si no**, no la pongas y pide ayuda. Si sale, ponla con las órdenes para actualizar de aquí arriba.

Si no sale `update: updated`, no lances la orden de una sola línea para ver cómo ha quedado: puede decir «Nada que hacer» con la versión de antes todavía en marcha. Pide ayuda.

Después, la orden de una sola línea no vuelve a actualizar ese servidor hasta que salga una versión que contenga ese arreglo, normalmente desde `main`: no basta con haber copiado el cambio, hay que traer su rama con un merge. Si antes sale una sin él, la orden lo dice, no cambia la aplicación y te manda pedir ayuda.

Poner un arreglo a mano solo está ensayado sin servidor, sin construir las imágenes y con una copia de seguridad fingida: eso queda pendiente de probar.

**Si hay que recuperar de verdad** una copia, sigue [Restore](hardening.md#restore), incluido el paso de repetir los borrados de datos hechos después de la copia. Al acabar nadie puede entrar con su contraseña de antes: la orden imprime un enlace para la persona dueña, que entra con él y vuelve a invitar al equipo desde **Equipo**. Las reservas y los clientes vuelven como estaban en la copia: lo que se reservó, cambió o canceló después no está, y la guía dice dónde buscarlo. Los pasos están en [Access after a restore](hardening.md#access-after-a-restore).

### Alguien del equipo ha olvidado su contraseña

Entra en el servidor desde tu ordenador con `ssh operador@TU-SERVIDOR`, como en el paso 10. Ya en el servidor, pega esto con su correo en lugar de `CORREO`. Lo primero que pide es la contraseña de `operador`. Después pide dos veces la contraseña nueva de esa persona, de 8 letras o más. Ninguna se ve al escribirla:

```sh
sudo docker compose -f /srv/opencovers/compose.prod.yaml --env-file /srv/opencovers/.env.prod exec api pnpm -s password:reset CORREO
```

Antes de la pregunta salen dos líneas con `.env not found`. No son un error.

**Debes ver:** `has a new password`. Ya puede entrar. Se cierran sus sesiones abiertas, sus permisos no cambian y el día queda apuntado en **Equipo**. Las claves de API que creó siguen valiendo. Si sale `no account has the email`, nadie tiene cuenta con ese correo.

### Cambiar la clave de Resend

En el servidor, abre la configuración:

```sh
sudo nano /srv/opencovers/.env.prod
```

Pon la clave en la línea `RESEND_API_KEY=` y el remitente en `RESEND_FROM_EMAIL=`, entre comillas, por ejemplo `RESEND_FROM_EMAIL="Reservas <reservas@example.com>"`. Guarda con Ctrl+O e Intro, sal con Ctrl+X y arranca otra vez:

```sh
cd /srv/opencovers
sudo docker compose -f compose.prod.yaml --env-file .env.prod up -d
```

Actualiza la copia de la configuración en tu gestor de contraseñas (paso 15).
