// pnpm --filter @opencovers/api password:reset EMAIL
// The operator gives a person who forgot their password a new one (ADR-0066). It asks for the password in the terminal
// and never shows it, takes it from no argument, variable or pipe, and prints no secret. Exit 0 when the password
// changed, 1 when it did not, 2 on a usage error.
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { auth } from "../lib/auth";
import { loggable } from "../lib/loggable";
import { findPasswordAccount, resetPassword } from "../lib/password-reset";
import { db } from "./client";

function fail(code: 1 | 2, message: string): never {
  console.error(`password:reset: ${message}`);
  process.exit(code);
}

/** Asks twice in the terminal without an echo. One interface for every question, so the echo stays off between them. */
async function newPassword(min: number, max: number): Promise<string> {
  const nowhere = new Writable({ write: (_chunk, _encoding, done) => done() });
  const terminal = createInterface({ input: process.stdin, output: nowhere, terminal: true, historySize: 0 });
  const cancelled = () => fail(1, "cancelled, nothing changed");
  terminal.on("close", cancelled);
  const ask = (question: string) =>
    new Promise<string>((resolve) => {
      process.stderr.write(question);
      terminal.question("", (answer) => {
        process.stderr.write("\n");
        resolve(answer);
      });
    });
  for (;;) {
    const password = await ask("New password (nothing shows while you type): ");
    if (password.length < min || password.length > max) {
      console.error(`It must have ${min} to ${max} characters. Try again.`);
    } else if ((await ask("The same password again: ")) !== password) {
      console.error("The two are different. Try again.");
    } else {
      terminal.off("close", cancelled);
      terminal.close();
      return password;
    }
  }
}

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const email = args[0]?.trim();
if (args.length !== 1 || !email) fail(2, "usage: pnpm --filter @opencovers/api password:reset EMAIL");

try {
  const found = await findPasswordAccount(db, email);
  if (!found.ok) {
    const why = found.code === "no_account" ? `no account has the email ${email}` : `${email} does not sign in with a password`;
    fail(1, `${why}, nothing changed`);
  }
  if (!process.stdin.isTTY) fail(2, "it asks for the password in a terminal: run it by hand, with no pipe and no -T");
  const { hash, config } = (await auth.$context).password;
  const password = await newPassword(config.minPasswordLength, config.maxPasswordLength);
  const done = await resetPassword(db, found.userId, await hash(password));
  if (!done) fail(1, `${email} no longer signs in with a password, nothing changed`);
  console.log(
    `password:reset: ${email} has a new password. ${done.sessions} open sessions closed. Recorded in the audit log of ${done.venues} venues.`,
  );
  process.exit(0);
} catch (error) {
  console.error("password:reset: failed. Run it again.", loggable(error));
  process.exit(1);
}
