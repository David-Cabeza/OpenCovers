// Tests for scripts/instalar.sh. Run with `pnpm test:scripts`.
// The fake server is a directory (OC_RAIZ) and a stub `ssh` that runs each command here. docker, apt-get, sudo, curl,
// getent and friends are stubs that keep their state in files, so a step is broken by naming it in FAIL. The script, the
// real update.sh and the real env-prod-init.sh run unchanged.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const script = join(root, "scripts/instalar.sh");
const work = mkdtempSync(join(tmpdir(), "instalar-test-"));
test.after(() => rmSync(work, { recursive: true, force: true }));

const BLOQUEO = generateKeyPairSync("x25519").publicKey.export({ type: "spki", format: "der" }).toString("base64");
const COPIA = `age1${"q".repeat(58)}`;
const RESEND = "re_secreto_de_prueba_123";
const CLAVE = "una clave larga de operador";
const APP = "app.ejemplo.test";
const BOOK = "book.ejemplo.test";

// Every stub starts with this: `falla x` is true when FAIL names x.
const head = `#!/usr/bin/env bash
falla() { case ",$FAIL," in *",$1,"*) return 0 ;; esac; return 1; }
`;

const stubs = {
  ssh: `${head}
quien=""
while [ $# -gt 0 ]; do
  case "$1" in
    -O) exit 0 ;;
    -o) shift 2 ;;
    *) quien=$1; shift; break ;;
  esac
done
echo "ssh $quien $*" >> "$EST/argv.log"
user=\${quien%@*}
[ -n "\${CORTE:-}" ] && case "$*" in *"$CORTE"*) exit 255 ;; esac
falla red && { echo "ssh: connect to host x port 22: Connection timed out" >&2; exit 255; }
falla huella && { echo "REMOTE HOST IDENTIFICATION HAS CHANGED" >&2; exit 255; }
falla llave && { echo "Permission denied (publickey)." >&2; exit 255; }
[ "$user" = root ] && [ -f "$EST/root_cerrado" ] && { echo "Permission denied (publickey)." >&2; exit 255; }
[ "$user" = operador ] && { [ ! -f "$EST/usuario" ] || falla operador; } && { echo "Permission denied (publickey)." >&2; exit 255; }
if falla "corte" && [[ "$*" == *"'actualizar'"* ]]; then
  SSH_USER=$user SSH_CONNECTION="10.0.0.9 1 10.0.0.2 22" bash -c "$*" > "$EST/perdido" 2>&1
  exit 255
fi
SSH_USER=$user SSH_CONNECTION="10.0.0.9 1 10.0.0.2 22" exec bash -c "$*"
`,
  sudo: `${head}
[ "$1" = -n ] && exit 1
pide=0
while :; do
  case "$1" in -k) shift ;; -S) pide=1; shift ;; -p) shift 2 ;; *) break ;; esac
done
if [ "$pide" = 1 ]; then
  IFS= read -r pw
  [ "$pw" = "$(cat "$EST/usuario" 2>/dev/null)" ] || { echo "Sorry, try again." >&2; exit 1; }
fi
SUDO_USER=$SSH_USER exec "$@"
`,
  curl: `${head}
url=""
for a in "$@"; do case "$a" in http*) url=$a ;; esac; done
echo "curl $*" >> "$EST/argv.log"
case "$url" in
  */check-runs*)
    falla ci-red && exit 22
    c='"success"'
    falla ci-rojo && c='"failure"'
    falla ci-pendiente && c=null
    printf '{ "total_count": 1, "check_runs": [ { "name": "test", "conclusion": %s } ] }' "$c" ;;
  */contents/*) falla sin-instalador && exit 22; printf '{}' ;;
  */commits/*) falla version && exit 22; git -C "$REPO" rev-parse main | tr -d '\\n' ;;
  */health) falla https && exit 35
    falla https-nueva && [ -f "$EST/nueva_en_marcha" ] && exit 35
    printf '{"ok":true}' ;;
  */favicon.ico) if falla reservas; then printf 502; else printf 204; fi ;;
  *) falla pantalla && exit 22; exit 0 ;;
esac
`,
  docker: `${head}
echo "docker $*" >> "$EST/argv.log"
case "$1 $2" in
  "volume ls") [ -f "$EST/volumen" ] && echo opencovers_pgdata; exit 0 ;;
  "image ls"|"image rm") exit 0 ;;
  "compose version") exit 0 ;;
esac
# The closed web container mounts the guard file; an open one mounts nothing.
if [ "$1" = inspect ]; then [ ! -f "$EST/cerrada" ] || cat "$EST/cerrada"; exit 0; fi
shift
proyecto="" guardia=""
while :; do
  case "$1" in
    -p) proyecto=$2; shift 2 ;;
    -f) case "$2" in *compose.prod.yaml) compose=$2 ;; *) guardia=\${2%.yaml}.Caddyfile ;; esac; shift 2 ;;
    --env-file) shift 2 ;;
    *) break ;;
  esac
done
base="$EST/db"
app=\${compose%/compose.prod.yaml}
esquema() { cat "$app/migraciones.txt"; }
es_nueva() { [ "$(esquema)" != "$(cat "$EST/esquema_viejo" 2>/dev/null)" ] || grep -q nueva "$app/version.txt"; }
web() { if [ -n "$guardia" ]; then echo "$guardia" > "$EST/cerrada"; else rm -f "$EST/cerrada"; fi; }
case "$1" in
  build)
    if [ -n "$proyecto" ]; then falla construir-nueva && exit 1; else falla construir && exit 1; fi ;;
  up)
    case " $* " in
      *" db ") falla base && exit 1 ;;
      *" api "*)
        falla arrancar && exit 1
        rm -f "$EST/nueva_en_marcha"
        if es_nueva; then
          echo "$(esquema)" > "$base/opencovers/migraciones"
          if falla fila-nueva; then echo hecha-por-la-nueva >> "$base/opencovers/filas"; fi
          falla api-nueva && exit 1
          touch "$EST/nueva_en_marcha"
        fi
        mkdir -p "$base/opencovers"
        [ -f "$base/opencovers/migraciones" ] || esquema > "$base/opencovers/migraciones"
        [ -f "$base/opencovers/filas" ] || echo primera > "$base/opencovers/filas"
        touch "$EST/volumen" "$EST/api" ;;
      *) falla web && exit 1
        [ -n "$guardia" ] && falla cerrar && exit 1
        web; touch "$EST/volumen" ;;
    esac ;;
  stop) rm -f "$EST/api" ;;
  start) touch "$EST/api" ;;
  ps) echo web1 ;;
  exec)
    case "$3" in
      api) falla salud && exit 1
        falla api-apagada && exit 1
        [ -f "$EST/api" ] || exit 1 ;;
      db)
        d="" q=""
        shift 3
        while [ $# -gt 0 ]; do case "$1" in -d) d=$2; shift 2 ;; -c) q=$2; shift 2 ;; *) shift ;; esac; done
        falla sin-leer && exit 2
        if falla sin-leer-una && [ ! -f "$EST/leida" ]; then touch "$EST/leida"; exit 2; fi
        case "$q" in
          *string_agg\\(datname*) ls "$base" | grep '^opencovers_fallida_' | tr '\\n' ' ' ;;
          *"FROM pg_database"*) n=\${q##*datname = \\'}; [ -d "$base/\${n%\\'}" ] && echo 1; exit 0 ;;
          *"DROP DATABASE"*) n=\${q#*\\"}; n=\${n%%\\"*}; falla borrar || rm -rf "\${base:?}/\${n:?}" ;;
          *"RENAME TO"*) a=\${q#*\\"}; a=\${a%%\\"*}; b=\${q##*RENAME TO \\"}; mv "$base/$a" "$base/\${b%\\"}" ;;
          *__drizzle_migrations*) cat "$base/$d/migraciones" ;;
          *"FROM pg_tables"*) echo public.reservations ;;
          *to_regclass*) echo t ;;
          *'EXISTS (SELECT 1 FROM public.'*) [ -f "$EST/cuentas" ] && echo t || echo f ;;
          *string_agg\\(quote_ident*) echo id ;;
          *"SELECT md5"*) cat "$base/$d/filas" ;;
          *query_to_xml*) if falla filas && [ "$d" != opencovers ]; then echo "public.reservations 1"; else echo "public.reservations 3"; fi ;;
        esac ;;
    esac ;;
esac
exit 0
`,
  "apt-get": `${head}falla apt && exit 100; exit 0\n`,
  dpkg: `${head}exit 0\n`,
  getent: `${head}
if [ "$1" = ahostsv4 ]; then
  falla dns-falta && exit 2
  if falla dns; then echo "192.0.2.7 STREAM $2"; else echo "10.0.0.2 STREAM $2"; fi
else
  if falla aaaa; then echo "2001:db8::1 STREAM $2"; else echo "::ffff:10.0.0.2 STREAM $2"; fi
fi
`,
  hostname: `${head}echo "10.0.0.2 "\n`,
  ss: `${head}falla puertos && echo "LISTEN 0 1 0.0.0.0:80 0.0.0.0:* users:((apache2))"; exit 0\n`,
  flock: `${head}falla ocupado && exit 1; exit 0\n`,
  "ssh-add": `${head}exit 2\n`,
  "ssh-agent": `${head}[ "$1" = -k ] && exit 0; echo 'SSH_AGENT_PID=1; export SSH_AGENT_PID;'\n`,
  df: `${head}
if falla disco; then printf 'h\\nx 1 1 1000 1%% /\\n'; else printf 'h\\nx 1 1 50000000 1%% /\\n'; fi
`,
  "age-keygen": `${head}
if [ "$1" = -y ]; then echo age1efimera; else falla llave-efimera && exit 1; echo AGE-SECRET-KEY-PRUEBA > "$2"; fi
`,
};

// The scripts of the version being installed, as far as the fake server needs them.
const serverSetup = `${head}
falla preparar && { echo "ERROR: no hay sitio" >&2; exit 1; }
pw=""
if [ ! -t 0 ]; then IFS= read -r pw || true; fi
[ -z "$pw" ] || printf '%s\\n' "$pw" > "$EST/usuario"
if [ "\${SUDO_USER:-}" = operador ]; then
  falla repaso && { echo "  MAL   cortafuegos: falta el puerto 443"; exit 1; }
  touch "$EST/root_cerrado"
fi
exit 0
`;
const backupSh = `${head}
falla copia && exit 1
while getopts "f:e:r:d:" o; do [ "$o" = d ] && dir=$OPTARG; done
{ printf 'age-encryption.org/v1\\n'; head -c 400 /dev/zero | tr '\\0' x; } > "$dir/opencovers-$RANDOM$RANDOM.dump.age"
`;
const restoreSh = `${head}
falla restaurar && exit 1
while getopts "f:e:k:i:n:" o; do [ "$o" = n ] && n=$OPTARG; done
cp -R "$EST/db/opencovers" "$EST/db/$n"
`;

const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const executable = (file, body) => {
  writeFileSync(file, body);
  chmodSync(file, 0o755);
};

const bin = join(work, "bin");
mkdirSync(bin);
for (const [name, body] of Object.entries(stubs)) executable(join(bin, name), body);

let n = 0;
function server() {
  const dir = join(work, `s${++n}`);
  const repo = join(dir, "repo");
  const raiz = join(dir, "raiz");
  const est = join(dir, "estado");
  for (const d of [join(repo, "scripts"), join(raiz, "etc"), join(raiz, "proc"), join(raiz, "var"), join(est, "db"), join(dir, "aqui")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(raiz, "etc/os-release"), 'ID=ubuntu\nVERSION_ID="24.04"\n');
  writeFileSync(join(raiz, "proc/meminfo"), "MemTotal:        8000000 kB\n");
  writeFileSync(join(est, "argv.log"), "");
  git(repo, "init", "-q", "-b", "main");
  for (const f of ["scripts/update.sh", "scripts/env-prod-init.sh", ".env.prod.example"]) copyFileSync(join(root, f), join(repo, f));
  writeFileSync(join(repo, "scripts/server-setup.sh"), serverSetup);
  writeFileSync(join(repo, "scripts/backup.sh"), backupSh);
  writeFileSync(join(repo, "scripts/restore.sh"), restoreSh);
  writeFileSync(join(repo, "compose.prod.yaml"), "services: {}\n");
  writeFileSync(join(repo, "version.txt"), "1\n");
  writeFileSync(join(repo, "migraciones.txt"), "70\n");
  writeFileSync(join(repo, ".gitignore"), ".env.prod\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "one");
  writeFileSync(join(est, "esquema_viejo"), "70\n");

  const release = (migraciones = "70") => {
    writeFileSync(join(repo, "version.txt"), "nueva\n");
    writeFileSync(join(repo, "migraciones.txt"), `${migraciones}\n`);
    git(repo, "commit", "-q", "-am", "two");
    return git(repo, "rev-parse", "HEAD");
  };
  const run = (answers, { fail = "", args = ["servidor.test"], env = {} } = {}) => {
    const r = spawnSync("bash", [script, ...args], {
      cwd: join(dir, "aqui"),
      input: answers.map((a) => `${a}\n`).join(""),
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        OPENCOVERS_REPO: repo,
        OC_RAIZ: raiz,
        OC_INTENTOS: "2",
        OC_ESPERA: "0",
        EST: est,
        REPO: repo,
        FAIL: fail,
        ...env,
      },
    });
    return { ...r, out: `${r.stdout}${r.stderr}` };
  };
  const at = (...p) => join(raiz, ...p);
  const read = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim() : null);
  const version = () => git(at("srv/opencovers"), "rev-parse", "HEAD");
  const databases = () => readdirSync(join(est, "db")).sort();
  const migrations = () => read(join(est, "db/opencovers/migraciones"));
  return { dir, repo, raiz, est, at, read, run, release, version, databases, migrations, git: (...a) => git(repo, ...a) };
}

const INSTALL = ["app.ejemplo.test", "book.ejemplo.test", BLOQUEO, RESEND, "Reservas <reservas@ejemplo.test>", COPIA];
const install = (s, opts) => s.run([...INSTALL.slice(0, 2), CLAVE, CLAVE, ...INSTALL.slice(2), "sí"], opts);
// Once operador exists, its password is asked once; once .env.prod and the backup key exist, they are not asked.
const resume = (s) => {
  const env = existsSync(s.at("srv/opencovers/.env.prod"));
  const operator = existsSync(join(s.est, "root_cerrado"));
  const answers = [];
  if (operator) answers.push(CLAVE);
  if (!env) answers.push(APP, BOOK);
  if (!operator) answers.push(CLAVE, CLAVE);
  if (!env) answers.push(BLOQUEO, RESEND, "Reservas <reservas@ejemplo.test>");
  if (!existsSync(s.at("etc/opencovers/backup-recipients.txt"))) answers.push(COPIA);
  return s.run([...answers, "sí"]);
};
const installed = () => {
  const s = server();
  const r = install(s);
  assert.equal(r.status, 0, r.out);
  return s;
};
const update = (s, opts) => s.run([CLAVE, "sí"], opts);
const leftovers = () => readdirSync("/tmp").filter((f) => /^(oc-instalar|opencovers)\./.test(f)).sort();

test("installs a new server asking only for names, keys and the yes, and prints no secret", () => {
  const before = leftovers();
  const s = server();
  const r = install(s);
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /HECHO\. OpenCovers [0-9a-f]{7} instalado y respondiendo/);
  const env = readFileSync(s.at("srv/opencovers/.env.prod"), "utf8");
  assert.match(env, new RegExp(`^SITE_ADDRESS=${APP}$`, "m"));
  assert.match(env, new RegExp(`^RESEND_API_KEY=${RESEND}$`, "m"));
  assert.equal(s.read(s.at("etc/opencovers/backup-recipients.txt")), COPIA);
  assert.equal(s.read(join(s.est, "usuario")), CLAVE);
  assert.ok(existsSync(s.at("etc/opencovers/instalado")));
  assert.ok(!existsSync(s.at("etc/opencovers/instalando")));
  const secrets = [CLAVE, RESEND, BLOQUEO, COPIA, /^POSTGRES_PASSWORD=(.+)$/m.exec(env)[1]];
  const places = { pantalla: r.out, argumentos: s.read(join(s.est, "argv.log")), registro: s.read(s.at("var/log/opencovers-instalar.log")) };
  for (const [where, text] of Object.entries(places)) for (const secret of secrets) assert.ok(!text.includes(secret), `a secret is in ${where}`);
  // The summary carries no address.
  const summary = r.stdout.slice(r.stdout.indexOf("HECHO."));
  assert.doesNotMatch(summary, /ejemplo\.test|servidor\.test|10\.0\.0/);
  assert.deepEqual(leftovers(), before, "a working folder was left behind");
  assert.deepEqual(readdirSync(join(s.dir, "aqui")), [], "something was written where it was run from");
});

const nothingChanged = /Esta orden no ha cambiado nada en el servidor/;
// [what is broken, step it must stop in, what it must say]
const beforeTheYes = [
  ["version", 2, /no puedo saber cuál es la última versión/],
  ["ci-red", 2, /no puedo saber si la versión pasó las pruebas/],
  ["ci-rojo", 2, /no pasa sus pruebas/],
  ["ci-pendiente", 2, /todavía no han terminado/],
  ["sin-instalador", 2, /todavía no trae este instalador/],
  ["red", 3, /no llego al servidor/],
  ["llave", 3, /no acepta tu llave SSH/],
  ["huella", 3, /no es el mismo que la última vez/],
  ["puertos", 4, /puertos web/],
  ["disco", 4, /menos de 8 GB/],
  ["dns", 5, /apunta a otro sitio/],
  ["dns-falta", 5, /no existe todavía/],
  ["aaaa", 5, /registro AAAA/],
];
for (const [fail, step, says] of beforeTheYes) {
  test(`stops at step ${step} and changes nothing when "${fail}" fails`, () => {
    const s = server();
    const r = install(s, { fail });
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, new RegExp(`PARADO en el paso ${step}:`));
    assert.match(r.stdout, says);
    assert.match(r.stdout, /Qué hacer: \S/);
    assert.match(r.stdout, nothingChanged);
    assert.ok(!existsSync(s.at("srv")) && !existsSync(s.at("etc/opencovers")));
  });
}

test("stops at step 4 on a server that is not Ubuntu 24.04 or is too small", () => {
  for (const [file, body, says] of [
    ["etc/os-release", "ID=debian\nVERSION_ID=12\n", /no es Ubuntu 24\.04/],
    ["proc/meminfo", "MemTotal: 1000000 kB\n", /poca memoria/],
  ]) {
    const s = server();
    writeFileSync(s.at(file), body);
    const r = install(s);
    assert.match(r.stdout, /PARADO en el paso 4:/);
    assert.match(r.stdout, says);
    assert.match(r.stdout, nothingChanged);
  }
});

test("stops at step 1 when this computer lacks a tool", () => {
  const s = server();
  const only = join(s.dir, "only");
  mkdirSync(only);
  for (const t of ["bash", "awk", "sed", "grep", "tr", "tee", "mktemp", "rm", "cat"]) {
    symlinkSync(spawnSync("bash", ["-c", `command -v ${t}`], { encoding: "utf8" }).stdout.trim(), join(only, t));
  }
  const r = s.run([], { env: { PATH: only } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /PARADO en el paso 1:/);
  assert.match(r.stdout, /falta: ssh curl/);
  assert.match(r.stdout, nothingChanged);
});

test("stops at step 6 after three answers that are not a key", () => {
  const s = server();
  const r = s.run([APP, BOOK, "corta", "corta", "corta"]);
  assert.match(r.stdout, /PARADO en el paso 6:/);
  assert.match(r.stdout, nothingChanged);
});

test("stops at step 7 on anything but the whole word", () => {
  for (const answer of ["s", "y", "yes", ""]) {
    const s = server();
    const r = s.run([APP, BOOK, CLAVE, CLAVE, BLOQUEO, "", COPIA, answer]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /No has escrito sí\. No se ha cambiado nada/);
    assert.ok(!existsSync(s.at("srv")));
  }
});

// The install after the yes. Each one, run again without the fault, finishes.
const afterTheYes = [
  ["apt", 8, /no ha podido instalar git/],
  ["preparar", 8, /La preparación de Ubuntu ha fallado: ERROR: no hay sitio/],
  ["ocupado", 8, /Ya hay otra instalación en marcha/],
  ["operador", 9, /operador no puede entrar.*root sigue abierto/],
  ["repaso", 9, /ha encontrado algo mal:.*puerto 443/],
  ["construir", 11, /no se ha podido construir/],
  ["arrancar", 11, /La aplicación no arranca/],
  ["web", 11, /La parte web no arranca/],
  ["salud", 12, /no está lista dentro del servidor/],
  ["https", 12, /no responde desde fuera/],
  ["pantalla", 12, /pantalla del personal/],
  ["reservas", 12, /página de reservas/],
];
for (const [fail, step, says] of afterTheYes) {
  test(`stops at step ${step} when "${fail}" fails, says what was done, and a second run finishes`, () => {
    const s = server();
    const first = install(s, { fail });
    assert.equal(first.status, 1, first.out);
    assert.match(first.stdout, new RegExp(`PARADO en el paso ${step}:`));
    assert.match(first.stdout, says);
    assert.match(first.stdout, /Qué hacer: \S/);
    assert.match(first.stdout, /Ya hecho en el servidor:|Esta orden no ha cambiado nada en el servidor|Puede haber quedado algo a medias/);
    const secondRun = resume(s);
    assert.equal(secondRun.status, 0, secondRun.out);
    assert.match(secondRun.stdout, /instalado y respondiendo/);
  });
}

test("stops at the clone when the server cannot download, and at the configuration when a key file cannot be written", () => {
  const s = server();
  const clone = install(s, { env: { OPENCOVERS_REPO: join(s.dir, "no-existe") } });
  assert.match(clone.stdout, /PARADO en el paso 8:[\s\S]*no puede descargar OpenCovers/);
  const t = server();
  mkdirSync(t.at("etc/opencovers/backup-recipients.txt"), { recursive: true });
  const config = install(t);
  assert.equal(config.status, 1, config.out);
  assert.match(config.stdout, /PARADO en el paso 10:/);
});

test("a rehearsal asks everything and leaves the server as it was", () => {
  const s = server();
  const r = s.run(["servidor.test", APP, BOOK, CLAVE, CLAVE, BLOQUEO, "", COPIA, "sí"], { args: ["ensayo"] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /Ensayo completo/);
  assert.match(r.stdout, /Paso 12\. Comprobar que todo responde/);
  for (const made of ["srv", "etc/opencovers", "var/log", "run"]) assert.ok(!existsSync(s.at(made)), `${made} was made`);
  const u = installed();
  const version = u.version();
  u.release();
  const log = u.read(u.at("var/log/opencovers-instalar.log"));
  const r2 = u.run(["servidor.test", CLAVE, "sí"], { args: ["ensayo"] });
  assert.equal(r2.status, 0, r2.out);
  assert.equal(u.version(), version);
  assert.equal(u.read(u.at("var/log/opencovers-instalar.log")), log);
});

test("updates an installed server, asking only the password and the yes", () => {
  const s = installed();
  const next = s.release("71");
  const r = update(s);
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /actualizado de [0-9a-f]{7} a [0-9a-f]{7}/);
  assert.equal(s.version(), next);
  assert.equal(s.migrations(), "71");
  assert.deepEqual(s.databases(), ["opencovers"], "the working copy was left behind");
  assert.equal(readdirSync(s.at("var/backups/opencovers")).length, 1);
  assert.ok(!existsSync(s.at("etc/opencovers/instalar.estado")));
  assert.ok(!existsSync(s.at("srv/opencovers-nueva")));
});

test("does nothing when the server already has the latest version", () => {
  const s = installed();
  const r = s.run([CLAVE]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /Nada que hacer/);
});

// Faults that stop an update with the old version untouched.
const untouched = [
  ["api-apagada", 4, /la aplicación actual no responde/],
  ["construir-nueva", 8, /versión nueva no se ha podido construir/],
  ["llave-efimera", 9, /preparar la prueba de la copia/],
  ["copia", 9, /copia de seguridad o su prueba han fallado/],
  ["restaurar", 9, /copia de seguridad o su prueba han fallado/],
  ["filas", 9, /copia de seguridad o su prueba han fallado/],
  ["base", 9, /La base de datos no arranca/],
];
for (const [fail, step, says] of untouched) {
  test(`an update stops at step ${step} and keeps the old version when "${fail}" fails`, () => {
    const s = installed();
    const old = s.version();
    s.release("71");
    const r = update(s, { fail });
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, new RegExp(`PARADO en el paso ${step}:`));
    assert.match(r.stdout, says);
    assert.equal(s.version(), old);
    assert.equal(s.migrations(), "70");
    assert.ok(!existsSync(s.at("srv/opencovers-nueva")), "the new version's folder was left behind");
    const again = update(s);
    assert.equal(again.status, 0, again.out);
    assert.deepEqual(s.databases(), ["opencovers"]);
  });
}

test("goes back on its own when the new version does not start, with the database from before, and drops the failed one", () => {
  for (const fail of ["api-nueva", "https-nueva"]) {
    const s = installed();
    const old = s.version();
    s.release("71");
    const r = update(s, { fail });
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /PARADO en el paso 9:/);
    assert.match(r.stdout, /He vuelto a la versión de antes y responde/);
    assert.match(r.stdout, /intento fallido no tenía nada nuevo y está borrada/);
    assert.equal(s.version(), old);
    assert.equal(s.migrations(), "70");
    assert.deepEqual(s.databases(), ["opencovers"]);
    assert.ok(!existsSync(s.at("etc/opencovers/instalar.estado")));
    assert.ok(!existsSync(s.at("srv/opencovers-nueva")), "the new version's folder was left behind");
    assert.ok(!existsSync(join(s.est, "cerrada")), "the web was left closed");
    // The next run's failure shows its own errors, not this one's.
    writeFileSync(s.at("var/log/opencovers-instalar.log"), "ERROR: de otra vez\n", { flag: "a" });
    const own = update(s, { fail: "construir-nueva" });
    assert.doesNotMatch(own.stdout, /de otra vez/, own.out);
    const later = update(s);
    assert.equal(later.status, 0, later.out);
  }
});

test("keeps a failed database that holds something the good one lacks, and says so on every run", () => {
  const s = installed();
  const old = s.version();
  s.release("71");
  const r = update(s, { fail: "api-nueva,fila-nueva" });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /Queda apartada la base de datos del intento fallido \(opencovers_fallida_/);
  assert.deepEqual(s.databases().map((d) => d.replace(/_\d+$/, "")), ["opencovers", "opencovers_fallida"]);
  const rehearsal = s.run([CLAVE, "sí"], { args: ["ensayo"], env: {} });
  assert.match(rehearsal.out, /AVISO: en el servidor hay una base de datos apartada|Dirección del servidor/);
  git(s.repo, "reset", "-q", "--hard", old);
  const nothing = s.run([CLAVE]);
  assert.match(nothing.stdout, /Nada que hacer[\s\S]*AVISO: en el servidor hay una base de datos apartada/, nothing.out);
});

test("closes the web to everybody before the copy, and opens it again", () => {
  const s = installed();
  s.release("71");
  writeFileSync(join(s.est, "argv.log"), "");
  const r = update(s);
  assert.equal(r.status, 0, r.out);
  const calls = s.read(join(s.est, "argv.log")).split("\n");
  const closed = calls.findIndex((l) => /guardia\.yaml .* up -d --no-build --no-deps web/.test(l));
  assert.ok(closed >= 0 && closed < calls.findIndex((l) => / stop api/.test(l)), "the API stopped before the web was closed");
  const opened = calls.findLastIndex((l) => /^docker compose -f \S+compose\.prod\.yaml --env-file \S+ up -d --no-build$/.test(l));
  assert.ok(opened > closed);
  assert.ok(!existsSync(join(s.est, "cerrada")), "the web was left closed");
});

test("does not update when the web cannot be closed", () => {
  const s = installed();
  const old = s.version();
  s.release("71");
  const r = update(s, { fail: "cerrar" });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /No he podido cerrar la web al público/);
  assert.equal(s.version(), old);
  assert.equal(s.migrations(), "70");
  assert.ok(!existsSync(s.at("etc/opencovers/instalar.estado")));
});

// An install that stopped at its last check, with the app already in use.
const halfInstalled = () => {
  const s = server();
  const r = install(s, { fail: "https" });
  assert.match(r.stdout, /PARADO en el paso 12:/, r.out);
  writeFileSync(join(s.est, "cuentas"), "");
  return s;
};

test("treats an unfinished install with accounts as an update: copy first, and never says nothing would be lost", () => {
  const s = halfInstalled();
  const old = s.version();
  s.release("71");
  const r = s.run([CLAVE, "sí"], { fail: "api-nueva" });
  assert.match(r.stdout, /ya hay una instalación/, r.out);
  assert.doesNotMatch(r.stdout, /no se pierde nada|reinstalar/);
  assert.match(r.stdout, /He vuelto a la versión de antes y responde/);
  assert.equal(s.version(), old);
  assert.equal(readdirSync(s.at("var/backups/opencovers")).length, 1);
  const again = update(s);
  assert.equal(again.status, 0, again.out);
  assert.ok(existsSync(s.at("etc/opencovers/instalado")) && !existsSync(s.at("etc/opencovers/instalando")));
});

test("does not redo an install over accounts it could not see at first, nor over a database it cannot read", () => {
  for (const [fail, says] of [["sin-leer-una", /no es una instalación, es una actualización/], ["sin-leer", /No puedo leer la base de datos/]]) {
    const s = halfInstalled();
    const old = s.version();
    s.release("71");
    // The first run could not ask the database, so it takes the server for a new one until it can.
    const r = s.run([CLAVE, "sí"], { fail });
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /PARADO en el paso 8:/, r.out);
    assert.match(r.stdout, says);
    assert.equal(s.version(), old);
    assert.equal(s.migrations(), "70");
  }
});

test("never goes back over a database the web was open on: the new version stays, and the next run moves forward", () => {
  const s = installed();
  const old = s.version();
  const next = s.release("71");
  git(s.at("srv/opencovers"), "fetch", "-q", "origin");
  git(s.at("srv/opencovers"), "checkout", "-q", "--detach", next);
  spawnSync("cp", ["-R", join(s.est, "db/opencovers"), join(s.est, "db/opencovers_previous")]);
  writeFileSync(join(s.est, "db/opencovers/migraciones"), "71\n");
  writeFileSync(s.at("etc/opencovers/instalar.estado"), `anterior=${old}\ndestino=${next}\nmigraciones=70\nfase=actualizando\n`);
  // No closed web container: somebody may have booked since the copy.
  const r = update(s, { fail: "api-nueva" });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /No puedo volver atrás/, r.out);
  assert.match(r.stdout, /Cómo queda: El servidor se queda con la versión nueva/);
  assert.doesNotMatch(r.stdout, /no se ha cambiado nada/);
  assert.equal(s.version(), next);
  assert.equal(s.migrations(), "71");
  assert.deepEqual(s.databases(), ["opencovers"]);
  // The version there does not answer: a newer one still goes on, with its copy.
  writeFileSync(join(s.repo, "version.txt"), "nueva otra vez\n");
  git(s.repo, "commit", "-q", "-am", "three");
  rmSync(join(s.est, "api"), { force: true });
  const forward = update(s);
  assert.equal(forward.status, 0, forward.out);
  assert.match(forward.stdout, /la versión actual no responde \(se quedó así/);
  assert.equal(s.version(), git(s.repo, "rev-parse", "HEAD"));
  assert.ok(!existsSync(s.at("etc/opencovers/adelante")));
});

test("goes back without touching the database when the new version changed nothing in it", () => {
  const s = installed();
  const old = s.version();
  s.release("70");
  const r = update(s, { fail: "api-nueva" });
  assert.match(r.stdout, /He vuelto a la versión de antes/);
  assert.equal(s.version(), old);
  assert.deepEqual(s.databases(), ["opencovers"]);
});

test("says so when the working copy cannot be deleted", () => {
  const s = installed();
  s.release();
  const r = update(s, { fail: "borrar" });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /No he podido borrar la copia temporal/);
});

test("an update cut off by the connection finishes on the server, and the next run agrees", () => {
  const s = installed();
  const next = s.release("71");
  const r = update(s, { fail: "corte" });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /PARADO en el paso 9:/);
  assert.match(r.stdout, /se ha cortado la conexión/);
  assert.match(r.stdout, /Todavía no sé cómo ha quedado/);
  assert.doesNotMatch(r.stdout, /no se ha cambiado nada/);
  assert.equal(s.version(), next);
  const again = s.run([CLAVE]);
  assert.match(again.stdout, /Nada que hacer/, again.out);
});

test("says on the next run that an update cut off by the connection went back", () => {
  const s = installed();
  const old = s.version();
  s.release("71");
  update(s, { fail: "corte,api-nueva" });
  assert.equal(s.version(), old);
  const again = s.run([CLAVE, "no"]);
  assert.match(again.stdout, /AVISO del último intento: La actualización ha fallado/, again.out);
});

test("stops before asking for anything more while the server is still busy", () => {
  const s = installed();
  s.release("71");
  const r = update(s, { fail: "ocupado" });
  assert.match(r.stdout, /PARADO en el paso 4:/, r.out);
  assert.match(r.stdout, /Ya hay otra instalación en marcha/);
});

test("picks up an update the server stopped half way, keeping the copy from before it", () => {
  const s = installed();
  const old = s.version();
  const next = s.release("71");
  // As a power cut leaves it: the new code checked out and migrated, the copy taken, the note not yet removed.
  git(s.at("srv/opencovers"), "fetch", "-q", "origin");
  git(s.at("srv/opencovers"), "checkout", "-q", "--detach", next);
  spawnSync("cp", ["-R", join(s.est, "db/opencovers"), join(s.est, "db/opencovers_previous")]);
  writeFileSync(join(s.est, "db/opencovers/migraciones"), "71\n");
  writeFileSync(s.at("etc/opencovers/instalar.estado"), `anterior=${old}\ndestino=${next}\nmigraciones=70\nfase=actualizando\n`);
  // The closed web container is still there after the power cut.
  writeFileSync(join(s.est, "cerrada"), `${s.at("etc/opencovers/guardia.Caddyfile")}\n`);
  const r = update(s, { fail: "api-nueva" });
  assert.match(r.stdout, /He vuelto a la versión de antes/, r.out);
  assert.equal(s.version(), old);
  assert.equal(s.migrations(), "70");
});

test("finishes a way back that was cut short", () => {
  const s = installed();
  const old = s.version();
  const next = s.release("71");
  git(s.at("srv/opencovers"), "fetch", "-q", "origin");
  git(s.at("srv/opencovers"), "checkout", "-q", "--detach", next);
  // Cut between the two renames: there is no live database.
  spawnSync("cp", ["-R", join(s.est, "db/opencovers"), join(s.est, "db/opencovers_previous")]);
  spawnSync("mv", [join(s.est, "db/opencovers"), join(s.est, "db/opencovers_fallida_1")]);
  writeFileSync(s.at("etc/opencovers/instalar.estado"), `anterior=${old}\ndestino=${next}\nmigraciones=70\nfase=volviendo\n`);
  const r = update(s);
  assert.match(r.stdout, /ya está terminada/, r.out);
  // The screen before the yes says what is about to happen: a way back, not an update.
  assert.match(r.stdout, /Se termina de volver a la versión de antes/);
  assert.match(r.stdout, /Termino primero la vuelta atrás/);
  assert.doesNotMatch(r.stdout, /Se termina la actualización|pasa de la versión|copia cifrada y se prueba/);
  assert.equal(s.version(), old);
  assert.deepEqual(s.databases(), ["opencovers", "opencovers_fallida_1"]);
});

test("says the connection dropped, never that the password is wrong or the application is down", () => {
  const s = installed();
  s.release();
  for (const at of ["sudo -n true", "sudo -k -S -p '' true", "-- mirar", "-- comprobar", "-- dns"]) {
    const r = s.run([CLAVE, "sí"], { env: { CORTE: at } });
    assert.equal(r.status, 1, `${at}\n${r.out}`);
    assert.match(r.stdout, /se ha cortado la conexión con el servidor/, `${at}\n${r.out}`);
    assert.doesNotMatch(r.stdout, /no entra|no es correcta|no responde|Reinicia el servidor|administrador del servidor/, `${at}\n${r.out}`);
  }
});

test("never reports an older attempt as the last one", () => {
  const s = installed();
  s.release("71");
  assert.match(update(s, { fail: "api-nueva" }).stdout, /He vuelto a la versión de antes/);
  // This attempt fails too, and records nothing of its own.
  assert.equal(update(s, { fail: "cerrar" }).status, 1);
  const r = update(s);
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.stdout, /AVISO del último intento/);
});

test("refuses a wrong operator password before looking at the server", () => {
  const s = installed();
  s.release();
  const r = s.run(["mala", "mala", "mala"]);
  assert.match(r.stdout, /PARADO en el paso 3:/);
  assert.match(r.stdout, /contraseña de operador no es correcta/);
});
