import { readFileSync } from "node:fs";
import express, { type ErrorRequestHandler } from "express";
import { requireAdminToken } from "./auth.ts";
import { PrismaConfigStore, type ConfigStore } from "./db.ts";
import { Engine, ValidationError, compile, type Config } from "./engine.ts";

export interface AppOptions {
  engine: Engine;
  store?: ConfigStore;
  adminToken?: string;
}

function parseIfMatch(header: string | undefined): { ok: true; version: number | undefined } | { ok: false; error: string } {
  if (header === undefined) return { ok: true, version: undefined };
  const trimmed = header.trim().replace(/^W\//, "").replace(/^"|"$/g, "");
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: "If-Match must be a version number" };
  }
  return { ok: true, version: Number(trimmed) };
}

export function createApp({ engine, store, adminToken }: AppOptions) {
  const app = express();
  app.disable("x-powered-by");
  const auth = requireAdminToken(adminToken);

  app.get("/healthz", (_request, response) => {
    response.json({
      status: "ok",
      version: engine.snapshot.version,
      db: store ? "connected" : "disabled",
    });
  });

  // Every body on JSON endpoints is treated as JSON so `curl -d` works without a header.
  const jsonBody = express.json({ limit: "5mb", type: () => true });

  app.post("/quote", jsonBody, (request, response) => {
    const snapshot = engine.snapshot;
    response.setHeader("X-Config-Version", String(snapshot.version));
    response.json(engine.quote(request.body));
  });

  app.get("/config", auth, (_request, response) => {
    const { version, config } = engine.snapshot;
    response.setHeader("ETag", `"${version}"`);
    response.json({ version, config });
  });

  app.get("/config/versions", auth, async (request, response) => {
    if (!store) {
      response.status(501).json({ error: "database store not configured" });
      return;
    }
    const rawLimit = Number(request.query.limit ?? 50);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
    response.json({ versions: await store.listVersions(limit) });
  });

  app.post("/config/validate", auth, jsonBody, (request, response) => {
    const snapshot = compile(request.body, 0);
    const ruleCount = snapshot.attributes.reduce((sum, a) => sum + a.attribute.rules.length, 0);
    response.json({ valid: true, attributes: snapshot.attributes.length, rules: ruleCount });
  });

  app.put("/config", auth, jsonBody, async (request, response) => {
    const parsedMatch = parseIfMatch(request.header("if-match"));
    if (!parsedMatch.ok) {
      response.status(400).json({ error: parsedMatch.error });
      return;
    }
    // Validate and compile before touching the DB so bad configs never persist.
    const candidate = compile(request.body, 0);

    if (store) {
      const saved = await store.saveConfig(candidate.config, {
        expectedVersion: parsedMatch.version,
        createdBy: request.header("x-actor") ?? "admin",
      });
      if (saved.status === "conflict") {
        response.status(409).json({
          error: `version conflict: expected ${saved.expected}, current ${saved.current}`,
        });
        return;
      }
      engine.applyVersion(candidate.config, saved.version);
      response.setHeader("ETag", `"${saved.version}"`);
      response.json({ version: saved.version });
      return;
    }

    if (parsedMatch.version !== undefined && engine.snapshot.version !== parsedMatch.version) {
      response.status(409).json({
        error: `version conflict: expected ${parsedMatch.version}, current ${engine.snapshot.version}`,
      });
      return;
    }
    const version = engine.replace(candidate.config);
    response.setHeader("ETag", `"${version}"`);
    response.json({ version });
  });

  app.post("/config/rollback", auth, jsonBody, async (request, response) => {
    if (!store) {
      response.status(501).json({ error: "database store not configured" });
      return;
    }
    const version = request.body?.version;
    if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
      response.status(400).json({ error: "version must be a positive integer" });
      return;
    }
    const result = await store.rollback(version);
    if (result.status === "not_found") {
      response.status(404).json({ error: `version ${version} not found` });
      return;
    }
    engine.applyVersion(result.config, result.version);
    response.setHeader("ETag", `"${result.version}"`);
    response.json({ version: result.version });
  });

  app.use((_request, response) => {
    response.status(404).json({ error: "not found" });
  });

  const onError: ErrorRequestHandler = (error, _request, response, _next) => {
    if (error instanceof ValidationError) {
      response.status(400).json({ error: error.message });
    } else if (error?.type === "entity.parse.failed") {
      response.status(400).json({ error: "body must be valid JSON" });
    } else if (error?.type === "entity.too.large") {
      response.status(413).json({ error: "body too large" });
    } else {
      const status = typeof error?.status === "number" && error.status >= 400 && error.status < 500 ? error.status : 500;
      if (status === 500) console.error(error);
      response.status(status).json({ error: status === 500 ? "internal error" : error.message });
    }
  };
  app.use(onError);

  return app;
}

async function start(): Promise<void> {
  const rawPort = process.env.PORT ?? "3000";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`invalid PORT "${rawPort}": expected 0..65535`);
  }
  const host = process.env.HOST ?? "127.0.0.1";
  const rulesPath = process.env.RULES_PATH ?? new URL("../config/rules.json", import.meta.url);
  const seedConfig = JSON.parse(readFileSync(rulesPath, "utf8")) as Config;

  const adminToken = process.env.ADMIN_TOKEN;
  if (!adminToken) {
    throw new Error("ADMIN_TOKEN environment variable is required");
  }

  let store: ConfigStore | undefined;
  let engine: Engine;
  if (process.env.DATABASE_URL) {
    store = new PrismaConfigStore();
    const active = await store.seedIfEmpty(seedConfig, "seed");
    engine = new Engine(active.config);
    engine.applyVersion(active.config, active.version);
  } else {
    engine = new Engine(seedConfig);
  }

  const app = createApp({ engine, store, adminToken });
  const server = app.listen(port, host, (error) => {
    if (error) throw error;
    console.log(`listening on http://${host}:${port} (db=${store ? "postgres" : "memory"}, version=${engine.snapshot.version})`);
  });

  // Periodically sync if another replica updated active_config in Postgres.
  const pollTimer = store
    ? setInterval(async () => {
        try {
          const active = await store!.loadActive();
          if (active && active.version !== engine.snapshot.version) {
            engine.applyVersion(active.config, active.version);
            console.log(`synced config version ${active.version} from database`);
          }
        } catch (err) {
          console.error("config sync poll failed:", err);
        }
      }, Number(process.env.CONFIG_POLL_MS ?? 2000))
    : undefined;

  const shutdown = () => {
    if (pollTimer) clearInterval(pollTimer);
    server.close(async () => {
      await store?.close();
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (import.meta.main) {
  start().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
