// Vite dev server for the staff app with the proxy pointed at this verification's API port.
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.env.ROOT;
const web = path.join(root, "apps/web");
const require = createRequire(path.join(web, "package.json"));
const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);

const api = `http://localhost:${process.env.API_PORT}`;
const port = Number(process.env.WEB_PORT);
const proxy = Object.fromEntries(["/api", "/v1", "^/w/", "^/r(?:/waitlist)?(?:\\?|$)"].map((key) => [key, api]));
const server = await createServer({ root: web, server: { port, strictPort: true, proxy } });
await server.listen();
console.log(`web ready on ${port}`);
