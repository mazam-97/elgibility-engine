# Tenant Eligibility Engine: Design

## 1. Approach
Everything is data: an **attribute** (name, applicant input field) holds **rules** `{id, min, max, multiplier?, tier?, requires?}`. Adding "number of pets" is a config change, not a code change.

A request (a) orders attributes by their `requires` dependencies (done once, at load), (b) finds the ranges containing each value (inclusive), (c) drops rules whose prerequisites did not match (FICO needs a matched price tier; tenure needs a matched FICO rule), (d) picks multipliers and computes `price × multiplier`, rounded to cents.

## 2. Growth
Each attribute has its own interval tree (ranges sorted by `min`, each node storing the subtree's largest `max`). With *A* attributes, *n* rules in one and *k* ranges containing the value:

- Query: O(min(n, (k+1) log n)) per attribute, summed over *A*. Build: O(n log n). Memory: O(n).
- More rules barely matter: p50 went from 2 µs to 5 µs from 100 to 100,000 rules per attribute (4 attributes, k≈3).
- More **overlap** is the real cost, because every match must be returned: k≈100 took 24 µs, k≈1,000 took 230 µs.

## 3. Overlapping matches
Rules without a multiplier are eligibility rules: all matches are reported. Among qualifying multiplier rules **of one attribute, only one applies**: the highest multiplier (smallest discount), ties by id. Across attributes, multipliers multiply.

**Assumption to confirm:** in the worked example, tenure 3 matches both T2 (0.97) and T3 (0.95), and both prerequisites (F1, F2) are met, yet only T2 is expected. "Smallest discount wins" reproduces this and never over-discounts. It is one setting (`overlapPolicy`) if the business means otherwise. I also read `"fico": "f1"` as the rule F1, and `property_tier` as a prerequisite on the price tier.

## 4. Live updates
The live config is an immutable snapshot. An update validates and indexes a new one, then swaps one reference. Each request reads that reference once, so it sees wholly old or wholly new rules, with no locks. Invalid updates (bad range, duplicate id, dangling or circular `requires`) are rejected and the old snapshot stays. Updates replace the whole config, so related edits land together.

## 5. Performance and tradeoffs
At 1,000 req/s, engine time of 5 µs per request is under 1% of one core. HTTP test (Express, Apple M4, client on the same machine, about 7,500 rules, 10,000 requests, 10 full config updates): no errors, p50 0.5 ms, p99 8 ms, max 17 ms.

| Choice | Gain | Cost |
|---|---|---|
| Full rebuild per update | Simple, atomic | Blocks the Node event loop: about 30 ms at 40,000 rules, 300 ms at 400,000. For large, frequent updates, build in a worker or rebuild only changed attributes. |
| Interval tree, not linear scan | Stays fast into thousands of rules | More code; a scan would be fine below a few hundred |
| Interval tree, not precomputed segments | O(n) memory under heavy overlap | Slightly slower lookups |
| In-memory, single process | No network hop | Config is lost on restart and is per instance |

**For production:** keep versioned config in a database, have each stateless instance poll or subscribe and swap, return the version with each quote for audit (instances may briefly differ), and authenticate the update endpoint.
