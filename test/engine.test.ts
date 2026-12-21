import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { Engine, ValidationError, type Config } from "../src/engine.ts";
import { IntervalIndex } from "../src/interval-index.ts";
import { app } from "../src/server.ts";

const load = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const rules = (): Config => load("../config/rules.json");
const applicant = { fico_score: 675, property_price: 380000, tenure_years: 3 };

test("worked example", () => {
  assert.deepEqual(new Engine(rules()).quote(applicant), load("../samples/output.json"));
});

test("bounds are inclusive", () => {
  const engine = new Engine(rules());
  const fico = (fico_score: number) => engine.quote({ ...applicant, fico_score }).matches.fico;
  assert.deepEqual(fico(619), []);
  assert.deepEqual(fico(620), ["F1"]);
  assert.deepEqual(fico(679), ["F1", "F2"]);
  assert.deepEqual(fico(680), ["F2"]);
});

test("overlap policy picks which multiplier applies", () => {
  const engine = new Engine({ ...rules(), overlapPolicy: "lowest" });
  assert.equal(engine.quote(applicant).final_multiplier, 0.95);
});

test("a new attribute is configuration only, and multiplies", () => {
  const config = rules();
  config.attributes.push({ name: "pets", input: "pets", rules: [{ id: "N1", min: 1, max: 2, multiplier: 1.05 }] });
  const quote = new Engine(config).quote({ ...applicant, pets: 1 });
  assert.equal(quote.final_multiplier, 1.0185);
  assert.equal(quote.discounted_price, 387030);
});

test("missing attribute matches nothing, and so do rules depending on it", () => {
  const quote = new Engine(rules()).quote({ property_price: 380000, tenure_years: 3 });
  assert.deepEqual(quote.matches.tenure, []);
  assert.equal(quote.final_multiplier, 1);
});

test("rejected update leaves the live config untouched", () => {
  const engine = new Engine(rules());
  const bad = rules();
  bad.attributes[0].rules.shift(); // T1 and T2 still require F1
  assert.throws(() => engine.replace(bad), ValidationError);
  assert.equal(engine.snapshot.version, 1);
  assert.equal(engine.quote(applicant).final_multiplier, 0.97);
});

test("editing the caller's object does not affect the live snapshot", () => {
  const config = rules();
  const engine = new Engine(config);
  config.attributes[2].rules[1].multiplier = 0.5;
  assert.equal(engine.quote(applicant).final_multiplier, 0.97);
});

test("cycles and bad ranges are rejected", () => {
  const cyclic = rules();
  cyclic.attributes[1].rules[0].requires = { tenure: ["T1"] };
  assert.throws(() => new Engine(cyclic), /circular/);
  const inverted = rules();
  inverted.attributes[0].rules[0].min = 900;
  assert.throws(() => new Engine(inverted), /min <= max/);
});

test("zod validation catches invalid config and applicant inputs", () => {
  const dupAttr = rules();
  dupAttr.attributes.push({ ...dupAttr.attributes[0] });
  assert.throws(() => new Engine(dupAttr), /duplicate attribute fico/);

  const dupRule = rules();
  dupRule.attributes[0].rules.push({ ...dupRule.attributes[0].rules[0] });
  assert.throws(() => new Engine(dupRule), /duplicate rule id F1/);

  const badMult = rules();
  badMult.attributes[2].rules[0].multiplier = 0;
  assert.throws(() => new Engine(badMult), ValidationError);

  const nonFinite = rules();
  nonFinite.attributes[0].rules[0].max = Infinity;
  assert.throws(() => new Engine(nonFinite), ValidationError);

  const engine = new Engine(rules());
  assert.throws(() => engine.quote({}), ValidationError);
  assert.throws(() => engine.quote({ ...applicant, property_price: -1 }), ValidationError);
  assert.throws(() => engine.quote({ ...applicant, fico_score: "675" }), ValidationError);
  assert.throws(() => engine.quote(null as unknown as Record<string, unknown>), ValidationError);
});

test("interval index agrees with a linear scan", () => {
  let seed = 1;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (const size of [0, 1, 2, 7, 500]) {
    const ranges = Array.from({ length: size }, (_, id) => {
      const min = random(1000);
      return { id, min, max: min + random(200) };
    });
    const index = new IntervalIndex(ranges);
    for (let value = -1; value <= 1201; value++) {
      const expected = ranges.filter((r) => r.min <= value && value <= r.max).map((r) => r.id);
      assert.deepEqual(index.query(value).map((r) => r.id).sort((a, b) => a - b), expected);
    }
  }
});

test("HTTP: quote, live update, bad input", async (t) => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body: string) => {
    const response = await fetch(base + path, { method, body });
    return { status: response.status, body: (await response.json()) as any };
  };

  assert.equal((await call("POST", "/quote", JSON.stringify(applicant))).body.discounted_price, 368600);
  const next = rules();
  next.attributes[2].rules[1].multiplier = 0.9;
  next.overlapPolicy = "lowest";
  assert.equal((await call("PUT", "/config", JSON.stringify(next))).body.version, 2);
  assert.equal((await call("POST", "/quote", JSON.stringify(applicant))).body.final_multiplier, 0.9);
  assert.equal((await call("POST", "/quote", "{oops")).status, 400);
  assert.equal((await call("PUT", "/config", "null")).status, 400);
  assert.equal((await call("POST", "/quote", "")).status, 400);
  assert.equal((await call("POST", "/quote", " ".repeat(6 * 1024 * 1024))).status, 413);
  assert.equal((await call("POST", "/nope", "{}")).status, 404);
});
