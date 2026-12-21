import { Engine, type Config } from "./engine.ts";

let seed = 42;
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;

/** `overlap` is the average number of ranges containing any one value. */
function config(rulesPerAttribute: number, overlap: number): Config {
  const span = 1_000_000;
  const width = Math.floor((span * overlap) / rulesPerAttribute);
  return {
    priceInput: "price",
    overlapPolicy: "highest",
    attributes: ["price", "fico", "tenure", "pets"].map((name) => ({
      name,
      input: name,
      rules: Array.from({ length: rulesPerAttribute }, (_, i) => {
        const min = random(span);
        return { id: `${name}${i}`, min, max: min + width, multiplier: 0.9 + random(100) / 1000 };
      }),
    })),
  };
}

console.log("rules/attr  overlap  build ms  p50 us  p99 us");
for (const [size, overlap] of [[100, 3], [1000, 3], [10000, 3], [100000, 3], [10000, 100], [10000, 1000]]) {
  const rules = config(size, overlap);
  let start = performance.now();
  const engine = new Engine(rules);
  const build = performance.now() - start;

  const times: number[] = [];
  for (let i = 0; i < 5000; i++) {
    const applicant = { price: random(1e6), fico: random(1e6), tenure: random(1e6), pets: random(1e6) };
    start = performance.now();
    engine.quote(applicant);
    times.push((performance.now() - start) * 1000);
  }
  times.sort((a, b) => a - b);
  const cells = [size, overlap, build.toFixed(1), times[2500].toFixed(1), times[4950].toFixed(1)];
  console.log(cells.map((c, i) => String(c).padStart([10, 7, 8, 6, 6][i])).join("  "));
}
