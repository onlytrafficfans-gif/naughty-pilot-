import express from "express";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createStore } from "./cockpit/store.mjs";
import { createCockpitRouter } from "./cockpit/router.mjs";
import { createFounderRouter } from "./founder/router.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function loadEnvLocal() {
  const p = path.join(root, ".env.local");
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)="?([^"]*)"?\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
export async function createLocalServer({ args = process.argv.slice(2) } = {}) {
  loadEnvLocal();
  const option = (name) => {
    const inline = args.find(v => v.startsWith(name + "="));
    if(inline) return inline.slice(name.length + 1);
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const port = Number(option("--port") ?? process.env.PORT ?? 4178);
  if(!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid server port.");
  const host = option("--host") || process.env.HOST || "127.0.0.1";
  const production = process.env.NODE_ENV === "production";
  const baseUrl =
    option("--public-url") ||
    process.env.NP_BASE_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    `http://127.0.0.1:${port}`;
  if (production && !baseUrl.startsWith("https://"))
    throw new Error("Production requires an HTTPS NP_BASE_URL.");
  const useSupabase = process.env.NP_BACKEND === 'supabase';
  if (process.env.VERCEL && !useSupabase) throw new Error('Vercel requires the Supabase backend.');
  const store = useSupabase ? null : createStore(
    process.env.NP_DB_PATH || path.join(root, ".data", "cockpit.sqlite"),
  );
  const app = express();
  app.disable("x-powered-by");
  if (process.env.NP_TRUST_PROXY_HOPS) {
    const hops = Number(process.env.NP_TRUST_PROXY_HOPS);
    if (!Number.isInteger(hops) || hops < 0 || hops > 10)
      throw new Error("NP_TRUST_PROXY_HOPS must be an integer from 0 to 10.");
    app.set("trust proxy", hops);
  }
  app.get("/healthz", (_req, res) => {
    if (useSupabase) return res.redirect(307, '/api/health');
    try {
      store.db.prepare("SELECT 1").get();
      res.set("Cache-Control", "no-store").json({ status: "ok" });
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });
  app.use(express.json({ limit: "16kb", verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); } }));
  const cockpitRouter = useSupabase ? createFounderRouter() : createCockpitRouter(store, {
    development: !production,
    baseUrl,
  });
  app.use(cockpitRouter);
  app.use("/api", (req, res) =>
    res.status(404).json({ error: "API route not found." }),
  );
  let vite;
  if (production || args.includes("--built")) {
    if(!fs.existsSync(path.join(root,"dist","index.html"))) throw new Error("Run npm run build before opening the built app.");
    app.use(express.static(path.join(root, "dist")));
    app.get(
      [
        "/",
        "/home",
        "/traffic",
        "/traffic-engine",
        "/content-studio",
        "/intelligence",
        "/campaigns",
        "/peer-swap",
        "/links",
        "/analytics",
        "/account",
        "/admin",
        "/templates",
        "/content-library",
        "/automation",
        "/subscriptions",
        "/settings",
      ],
      (req, res) => res.sendFile(path.join(root, "dist", "index.html")),
    );
  } else {
    const { createServer: createViteServer } = await import("vite");
    vite = await createViteServer({
      root,
      server: { middlewareMode: true, allowedHosts: ["terminal.local"], hmr: { port: port + 20000 } },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }
  const server = app.listen(port, host, () =>
    console.log(`Naughty Pilot cockpit listening on ${port}`),
  );
  const syncTimer = setInterval(
    () => cockpitRouter.syncDueAccounts?.().catch(() => {}),
    60000,
  );
  syncTimer.unref();
  server.on("close", () => clearInterval(syncTimer));
  const close = async () => {
    clearInterval(syncTimer);
    await new Promise((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    if (vite) await vite.close();
    store?.close();
  };
  return { app, server, store, close };
}
