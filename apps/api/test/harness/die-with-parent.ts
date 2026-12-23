// Loaded into every server a test starts. A Vitest that is killed runs no after hook, so the server ends itself when
// the channel to its parent closes, and takes the clock file with it.
import { rmSync } from "node:fs";

const clockFile = process.env.OPENCOVERS_TEST_CLOCK_FILE;
process.on("disconnect", () => {
  if (clockFile) rmSync(clockFile, { force: true });
  process.exit();
});
process.channel?.unref();
