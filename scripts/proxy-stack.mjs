// What the Caddy checks share: the image the web service is built on, and that service as each compose stack runs it.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const root = resolve(import.meta.dirname, "..");
const dockerfile = readFileSync(resolve(root, "apps/web/Dockerfile"), "utf8");
const imageName = /^FROM (caddy:\S+)$/m.exec(dockerfile)[1];
const caddyfilePath = /^COPY apps\/web\/Caddyfile (\S+)$/m.exec(dockerfile)[1];

export const STAFF = "staff.test";
export const WIDGET = "book.test";

export const STACKS = [
  { file: "compose.prod.yaml", env: { SITE_ADDRESS: `http://${STAFF}`, WIDGET_ADDRESS: `http://${WIDGET}` } },
  { file: "compose.demo.yaml", env: { SITE_ADDRESS: `http://${STAFF}`, WIDGET_ADDRESS: `http://${WIDGET}` } },
  // The tunnel stack fixes SITE_ADDRESS and adds http:// to a bare widget host.
  { file: "compose.tunnel.yaml", env: { WIDGET_ADDRESS: WIDGET } },
];

export const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** The image the web service is built on. Docker Hub refuses pulls past a quota, so a public mirror stands by. */
export function image() {
  for (const name of [imageName, `mirror.gcr.io/library/${imageName}`]) {
    if (spawnSync("docker", ["image", "inspect", name]).status === 0) return name;
    if (spawnSync("docker", ["pull", "--quiet", name], { stdio: "inherit" }).status === 0) return name;
  }
  throw new Error(`cannot pull ${imageName}`);
}

/** The stack as Compose resolves it. */
export function composeConfig({ file, env }) {
  const out = execFileSync("docker", ["compose", "--env-file", "/dev/null", "-f", file, "config", "--format", "json"], {
    cwd: root,
    encoding: "utf8",
    // Nothing from the caller's shell but what Docker needs, so a stray SITE_ADDRESS cannot change the run.
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}),
      POSTGRES_PASSWORD: "unused",
      BETTER_AUTH_SECRET: "unused",
      BLOCKLIST_KEY: "unused",
      TUNNEL_TOKEN: "unused",
      PUBLIC_URL: `https://${STAFF}`,
      MCP_REMOTE: "experimental",
      ...env,
    },
  });
  return JSON.parse(out);
}

/** The `web` service of the stack: its environment, its command and the config files it mounts. */
export function webService(stack) {
  const config = composeConfig(stack);
  const web = config.services.web;
  return {
    command: web.command ?? [],
    // `config` writes a literal `$` as `$$`, for the output to be read by Compose again.
    environment: Object.fromEntries(Object.entries(web.environment).map(([name, value]) => [name, value.replaceAll("$$", "$")])),
    mounts: (web.configs ?? []).map(({ source, target }) => [config.configs[source].file, target]),
  };
}

/**
 * Runs the stack's Caddy, its API replaced by `upstream` (host and port) and its options rewritten by `rewrite`.
 * Returns the published port of the staff and widget sites and a reader of its log.
 */
export function startProxy(used, stack, name, { upstream, rewrite = (value) => value, dockerArgs = [] }) {
  const { command, environment, mounts } = webService(stack);
  const value = rewrite((environment.API_UPSTREAM ?? "api:3000").replace("api:3000", upstream));
  docker(
    "run", "-d", "--name", name, "-p", "127.0.0.1::80", ...dockerArgs,
    ...Object.entries({ ...environment, API_UPSTREAM: value }).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
    ...[[resolve(root, "apps/web/Caddyfile"), caddyfilePath], ...mounts].flatMap(([from, to]) => ["-v", `${from}:${to}:ro`]),
    used, ...command,
  );
  const port = Number(docker("port", name, "80/tcp").trim().split(":").at(-1));
  const logs = () => {
    const run = spawnSync("docker", ["logs", name], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    return run.stdout + run.stderr;
  };
  return { port, logs };
}
