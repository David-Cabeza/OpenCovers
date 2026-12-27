// An admin downloads the venue's data from Settings > General and the file is complete.
import { readFileSync } from "node:fs";
import path from "node:path";
import { run, WEB } from "../harness.mjs";

await run("export", async ({ page, step, log, answer, dir, reply }) => {
  await step("open settings", async () => {
    await page.goto(`${WEB}/?view=setup`);
    await page.getByRole("button", { name: "Exportar datos" }).waitFor();
  });
  await step("confirm and download a complete file", async () => {
    await page.getByRole("button", { name: "Exportar datos" }).tap();
    const download = page.waitForEvent("download");
    await reply(page.getByRole("button", { name: "Descargar", exact: true }));
    const file = path.join(dir, "export.json");
    await (await download).saveAs(file);
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (data.complete !== true) throw new Error("the file does not end with complete: true");
    const summary = `${readFileSync(file).length} bytes, keys: ${Object.keys(data).join(", ")}`;
    log(`     ${summary}`);
    answer("the downloaded file, read back from disk", `complete: ${data.complete}\n${summary}`);
  });
});
