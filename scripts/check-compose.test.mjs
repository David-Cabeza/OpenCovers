// What the compose files must hold. Needs the Compose plugin. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { STACKS, composeConfig } from "./proxy-stack.mjs";

// The development database has a password that anyone can read in this file.
test("the development and test databases are published on the loopback interface only", () => {
  const compose = readFileSync(resolve(import.meta.dirname, "..", "compose.yaml"), "utf8");
  const ports = [...compose.matchAll(/^      - "([^"]*:5432)"$/gm)].map((m) => m[1]);
  assert.deepEqual(ports, ["127.0.0.1:5432:5432", "127.0.0.1:5433:5432"]);
});

for (const stack of STACKS) {
  test(`${stack.file}: the log of every service has a size limit, and the database logs no row`, () => {
    const { services } = composeConfig(stack);
    for (const [name, { logging }] of Object.entries(services)) {
      assert.deepEqual(logging, { driver: "json-file", options: { "max-size": "10m", "max-file": "3" } }, name);
    }
    assert.deepEqual(services.db.command, ["postgres", "-c", "log_error_verbosity=terse"]);
  });
}

test("the demo keeps the logs that the privacy page says", () => {
  const page = readFileSync(resolve(import.meta.dirname, "..", "apps/site/public/privacidad.html"), "utf8");
  const [, files, megabytes] = /hasta (\S+) archivos de (\d+) MB por contenedor/.exec(page.replace(/\s+/g, " "));
  const { services } = composeConfig(STACKS.find(({ file }) => file === "compose.demo.yaml"));
  for (const [name, { logging }] of Object.entries(services)) {
    assert.equal(logging.options["max-file"], { dos: "2", tres: "3", cuatro: "4", cinco: "5" }[files], name);
    assert.equal(logging.options["max-size"], `${megabytes}m`, name);
  }
});
