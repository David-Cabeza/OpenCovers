// Starts the TypeScript server the way the image does (`tsx src/index.ts`), in its own process, on a free port.
import { spawn } from "node:child_process";
import { resolve } from "node:path";

const API = resolve(import.meta.dirname, "../..");
const DIE_WITH_PARENT = resolve(import.meta.dirname, "die-with-parent.ts");
const PRELOAD = resolve(import.meta.dirname, "server-preload.ts");

export interface Drained {
  locks: string[];
  sends: string[];
}

export interface Server {
  url: string;
  /** What the preload's guards saw since the last call. Empty without the preload. */
  drain(): Promise<Drained>;
  stop(): Promise<void>;
}

export async function startServer(env: NodeJS.ProcessEnv, { preload = true } = {}): Promise<Server> {
  const preloads = ["tsx", DIE_WITH_PARENT, ...(preload ? [PRELOAD] : [])];
  const args = [...preloads.flatMap((module) => ["--import", module]), "src/index.ts"];
  const child = spawn(process.execPath, args, { cwd: API, env: { ...env, PORT: "0" }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  const exited = new Promise<void>((done) => child.once("exit", () => done()));
  child.stderr!.pipe(process.stderr, { end: false });

  const port = await new Promise<string>((ready, failed) => {
    let output = "";
    let errors = "";
    child.stderr!.on("data", (chunk) => void (errors += chunk));
    child.stdout!.on("data", (chunk) => {
      output += chunk;
      const found = /listening on port (\d+)/.exec(output);
      if (found) ready(found[1]!);
    });
    child.once("exit", (code) => failed(new Error(`the server exited with ${code} before it listened:\n${errors}`)));
  });
  // Nothing reads the rest of its output, and a full pipe would stop the server.
  child.stdout!.removeAllListeners("data").resume();

  return {
    url: `http://localhost:${port}`,
    drain: () =>
      new Promise<Drained>((done, failed) => {
        if (!preload) return done({ locks: [], sends: [] });
        if (child.exitCode !== null) return failed(new Error(`the server exited with ${child.exitCode}`));
        child.once("message", (message) => done(message as Drained));
        child.send("drain");
      }),
    stop: async () => {
      child.kill();
      await exited;
    },
  };
}
