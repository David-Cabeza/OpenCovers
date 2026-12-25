// What the compose files must hold. Needs the Compose plugin. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { STACKS, composeConfig } from "./proxy-stack.mjs";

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
