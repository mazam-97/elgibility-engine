import { readFileSync } from "node:fs";
import express, { type ErrorRequestHandler } from "express";
import { Engine, ValidationError } from "./engine.ts";

const rules = new URL("../config/rules.json", import.meta.url);
const engine = new Engine(JSON.parse(readFileSync(rules, "utf8")));
export const app = express();
app.disable("x-powered-by");
// Every body is treated as JSON, so `curl -d` works without a header.
app.use(express.json({ limit: "5mb", type: () => true }));

app.post("/quote", (request, response) => {
  response.json(engine.quote(request.body));
});

app.get("/config", (_request, response) => {
  const { version, config } = engine.snapshot;
  response.json({ version, config });
});

app.put("/config", (request, response) => {
  response.json({ version: engine.replace(request.body) });
});

app.use((_request, response) => {
  response.status(404).json({ error: "not found" });
});

const onError: ErrorRequestHandler = (error, _request, response, _next) => {
  if (error instanceof ValidationError) {
    response.status(400).json({ error: error.message });
  } else if (error.type === "entity.parse.failed") {
    response.status(400).json({ error: "body must be valid JSON" });
  } else if (error.type === "entity.too.large") {
    response.status(413).json({ error: "body too large" });
  } else {
    // body-parser errors carry their own 4xx status.
    const status = error.status >= 400 && error.status < 500 ? error.status : 500;
    if (status === 500) console.error(error);
    response.status(status).json({ error: status === 500 ? "internal error" : error.message });
  }
};
app.use(onError);

// Skipped when a test imports this file.
if (import.meta.main) {
  const port = Number(process.env.PORT ?? 3000);
  // Loopback only: PUT /config has no authentication.
  app.listen(port, "127.0.0.1", (error) => {
    if (error) throw error;
    console.log(`listening on http://127.0.0.1:${port}`);
  });
}
