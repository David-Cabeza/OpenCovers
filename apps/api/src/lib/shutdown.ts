import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { loggable } from "./loggable";

/**
 * The longest the process takes to leave once told to stop (ADR-0057). It stays under `stop_grace_period` in the
 * compose files, after which Docker kills the process.
 */
export const SHUTDOWN_DEADLINE_MS = 20_000;

export interface Shutdown {
  server: Server;
  /** Ends whatever would start new background work. */
  stop: () => void;
  /** Closes what the work used. Runs once nothing is left to do. */
  close: () => Promise<unknown>;
  deadlineMs?: number;
  exit?: (code: number) => void;
}

/**
 * Stops taking connections, lets every request and background job in flight finish, then closes.
 *
 * It does not count the work. Once the server and the timers are gone, the only things that keep Node's event loop
 * alive are the queries, sockets and timers of work in flight, so `beforeExit` means all of it has ended, mail and
 * webhooks started after their request answered included. The pool must not hold the loop while idle
 * (`allowExitOnIdle`), and a new timer or socket that lives as long as the process must be stopped in `stop`.
 */
export function shutDown({ server, stop, close, deadlineMs = SHUTDOWN_DEADLINE_MS, exit = process.exit }: Shutdown): void {
  console.log("stopping: finishing the work in flight");
  stop();
  // A request on a connection that is already open is still answered, and is the last one on it.
  server.prependListener("request", (_req: IncomingMessage, res: ServerResponse) => res.setHeader("connection", "close"));
  server.close();
  setInterval(() => server.closeIdleConnections(), 100).unref();
  setTimeout(() => {
    console.error(`stopping: work still running after ${deadlineMs} ms, leaving it`);
    exit(1);
  }, deadlineMs).unref();
  process.once("beforeExit", () => {
    close().then(
      () => console.log("stopped"),
      (err) => {
        console.error("stopping: the database pool did not close", loggable(err));
        process.exitCode = 1;
      },
    );
  });
}
