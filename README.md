# Tenant Eligibility Engine

Needs Node 23.6 or newer (runs TypeScript directly). The HTTP API uses Express. Run `npm install` first. Design: [DESIGN.md](DESIGN.md).

```bash
npm run quote    # samples/input.json -> the output in samples/output.json
npm test
npm run bench
npm start        # http://127.0.0.1:3000 (PORT to change)
```

Sample input:

```json
{ "fico_score": 675, "property_price": 380000, "tenure_years": 3 }
```

Sample output:

```json
{
  "matches": { "fico": ["F1", "F2"], "price": ["P1", "P2"], "tenure": ["T2"] },
  "final_multiplier": 0.97,
  "original_price": 380000,
  "discounted_price": 368600
}
```

## HTTP

```bash
curl -X POST http://127.0.0.1:3000/quote -d @samples/input.json
curl http://127.0.0.1:3000/config
```

`PUT /config` takes a complete config (same shape as `config/rules.json`) and swaps it in atomically. It has no authentication, so the server listens on loopback only.
