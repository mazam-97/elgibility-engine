# Tenant Eligibility Engine

Needs Node 23.6 or newer (runs TypeScript directly). Uses Express, Zod, and Prisma (PostgreSQL) for config persistence/versioning, while keeping `POST /quote` 100% in-memory. Design: [DESIGN.md](DESIGN.md).

```bash
npm install
npx prisma generate
npm test
npm run typecheck
npm run bench
npm run quote    # samples/input.json -> the output in samples/output.json
```

## Run with Docker (App + Postgres + Prometheus + Grafana)

```bash
cp .env.example .env
# Edit ADMIN_TOKEN and GRAFANA_ADMIN_PASSWORD in .env before running in shared environments.
docker compose up --build
```

- App: `http://127.0.0.1:3000` (metrics at `/metrics`)
- Prometheus: `http://127.0.0.1:9090`
- Grafana: `http://127.0.0.1:3001` (default `admin` / `admin`, auto-provisioned **Eligibility Engine** dashboard)

The container automatically runs `prisma migrate deploy` on startup and seeds `config/rules.json` as version `1` if the database is empty.

## Local Server

```bash
export ADMIN_TOKEN=dev-secret
# Optional: set DATABASE_URL to enable Postgres persistence & rollback
npm start        # http://127.0.0.1:3000 (HOST / PORT to change)
```

## HTTP API

Public endpoints:

```bash
curl http://127.0.0.1:3000/healthz
curl -X POST http://127.0.0.1:3000/quote -d @samples/input.json
```

Admin endpoints (require `Authorization: Bearer $ADMIN_TOKEN`):

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" http://127.0.0.1:3000/config
curl -H "Authorization: Bearer $ADMIN_TOKEN" http://127.0.0.1:3000/config/versions
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" http://127.0.0.1:3000/config/validate -d @config/rules.json
curl -X PUT  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'If-Match: "1"' http://127.0.0.1:3000/config -d @config/rules.json
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" http://127.0.0.1:3000/config/rollback -d '{"version":1}'
```

- `POST /quote` returns `X-Config-Version` header and never hits the database.
- `GET /config` and `PUT /config` return `ETag: "<version>"`. Passing `If-Match: "<version>"` enables optimistic concurrency (`409 Conflict` on mismatch).
- `PUT /config` validates/compiles before persisting, writes inside a transaction, and broadcasts `pg_notify('config_updated', ...)`.
