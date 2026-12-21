import { z } from "zod";
import { IntervalIndex } from "./interval-index.ts";

export const RuleSchema = z
  .object({
    id: z.string(),
    min: z.number(),
    max: z.number(),
    /** Present only on rules that change the price. */
    multiplier: z.number().positive().optional(),
    /** Label other rules can depend on, e.g. "entry". */
    tier: z.string().optional(),
    /** attribute -> rule ids or tiers; at least one per attribute must have matched. */
    requires: z.record(z.string(), z.array(z.string()).min(1)).optional(),
  })
  .refine((r) => r.min <= r.max, {
    message: "need finite min <= max",
  });

export const AttributeSchema = z.object({
  name: z.string(),
  /** Field of the applicant that this attribute's ranges apply to. */
  input: z.string(),
  rules: z.array(RuleSchema),
});

export const ConfigSchema = z
  .object({
    /** Field of the applicant holding the price to discount. */
    priceInput: z.string(),
    /** Which multiplier wins when several rules of one attribute qualify. */
    overlapPolicy: z.enum(["highest", "lowest"]),
    attributes: z.array(AttributeSchema),
  })
  .superRefine((config, ctx) => {
    const keys = new Map<string, Set<string>>();
    for (let ai = 0; ai < config.attributes.length; ai++) {
      const a = config.attributes[ai];
      if (keys.has(a.name)) {
        ctx.addIssue({
          code: "custom",
          path: ["attributes", ai, "name"],
          message: `duplicate attribute ${a.name}`,
        });
        continue;
      }
      const ids = new Set<string>();
      const known = new Set<string>();
      for (let ri = 0; ri < a.rules.length; ri++) {
        const r = a.rules[ri];
        if (ids.has(r.id)) {
          ctx.addIssue({
            code: "custom",
            path: ["attributes", ai, "rules", ri, "id"],
            message: `${a.name}: duplicate rule id ${r.id}`,
          });
        }
        ids.add(r.id);
        known.add(r.id);
        if (r.tier !== undefined) known.add(r.tier);
      }
      keys.set(a.name, known);
    }

    for (let ai = 0; ai < config.attributes.length; ai++) {
      const a = config.attributes[ai];
      for (let ri = 0; ri < a.rules.length; ri++) {
        const r = a.rules[ri];
        if (r.requires === undefined) continue;
        for (const [name, wanted] of Object.entries(r.requires)) {
          const known = keys.get(name);
          for (let ki = 0; ki < wanted.length; ki++) {
            const key = wanted[ki];
            if (!known?.has(key)) {
              ctx.addIssue({
                code: "custom",
                path: ["attributes", ai, "rules", ri, "requires", name, ki],
                message: `${r.id}: requires unknown ${name} "${key}"`,
              });
            }
          }
        }
      }
    }
  });

export type Rule = z.infer<typeof RuleSchema>;
export type Attribute = z.infer<typeof AttributeSchema>;
export type Config = z.infer<typeof ConfigSchema>;

export interface Quote {
  matches: Record<string, string[]>;
  final_multiplier: number;
  original_price: number;
  discounted_price: number;
}

export type Applicant = Record<string, unknown>;

export class ValidationError extends Error {}

interface CompiledAttribute {
  attribute: Attribute;
  index: IntervalIndex<Rule>;
}

/** An immutable, fully validated version of the configuration. */
export interface Snapshot {
  version: number;
  config: Config;
  /** Ordered so that every attribute comes after the ones it requires. */
  attributes: CompiledAttribute[];
  applicantSchema: z.ZodType<Applicant>;
}

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => (issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
      .join("; ");
    throw new ValidationError(message);
  }
  return result.data;
}

function buildApplicantSchema(config: Config): z.ZodType<Applicant> {
  const shape: Record<string, z.ZodType> = {
    [config.priceInput]: z.number().nonnegative(),
  };
  for (const attribute of config.attributes) {
    if (attribute.input === config.priceInput) continue;
    shape[attribute.input] = z.number().optional();
  }
  return z.object(shape);
}

function dependencyOrder(attributes: Attribute[]): Attribute[] {
  const byName = new Map(attributes.map((a) => [a.name, a]));
  const ordered = new Set<Attribute>();
  const visiting = new Set<Attribute>();
  const visit = (a: Attribute): void => {
    if (ordered.has(a)) return;
    if (visiting.has(a)) throw new ValidationError(`circular requires involving ${a.name}`);
    visiting.add(a);
    for (const r of a.rules) {
      for (const name of Object.keys(r.requires ?? {})) visit(byName.get(name)!);
    }
    ordered.add(a);
  };
  attributes.forEach(visit);
  return [...ordered];
}

export function compile(input: Config, version: number): Snapshot {
  // Parsing creates fresh objects/arrays, so callers cannot mutate a live snapshot.
  const config = parseOrThrow(ConfigSchema, input);
  const attributes = dependencyOrder(config.attributes).map((attribute) => ({
    attribute,
    index: new IntervalIndex(attribute.rules),
  }));
  return { version, config, attributes, applicantSchema: buildApplicantSchema(config) };
}

export function evaluate(snapshot: Snapshot, applicant: Applicant): Quote {
  const { config } = snapshot;
  const parsed = parseOrThrow(snapshot.applicantSchema, applicant);
  const price = parsed[config.priceInput] as number;

  const matches = new Map<string, string[]>();
  const satisfied = new Map<string, Set<string>>();
  let multiplier = 1;

  for (const { attribute, index } of snapshot.attributes) {
    const value = parsed[attribute.input] as number | undefined;

    const qualified = (value === undefined ? [] : index.query(value as number)).filter((r) =>
      Object.entries(r.requires ?? {}).every(([name, wanted]) => wanted.some((key) => satisfied.get(name)!.has(key))),
    );
    satisfied.set(attribute.name, new Set(qualified.flatMap((r) => (r.tier === undefined ? [r.id] : [r.id, r.tier]))));

    const sign = config.overlapPolicy === "highest" ? 1 : -1;
    let winner: Rule | undefined;
    for (const rule of qualified) {
      if (rule.multiplier === undefined) continue;
      const better = winner === undefined ? 1 : sign * (rule.multiplier - winner.multiplier!);
      if (better > 0 || (better === 0 && rule.id < winner!.id)) winner = rule;
    }
    if (winner) multiplier *= winner.multiplier!;

    // Report every eligibility rule, but only the pricing rule that was applied.
    const reported = qualified.filter((r) => r.multiplier === undefined || r === winner);
    matches.set(attribute.name, reported.map((r) => r.id).sort());
  }

  multiplier = Math.round(multiplier * 1e6) / 1e6;
  return {
    matches: Object.fromEntries(config.attributes.map((a) => [a.name, matches.get(a.name)!])),
    final_multiplier: multiplier,
    original_price: price,
    discounted_price: Math.round(price * multiplier * 100) / 100,
  };
}

/**
 * Holds the live snapshot. Updates build a new snapshot off to the side and swap
 * one reference, so a request sees either the old or the new config, never a mix.
 */
export class Engine {
  #snapshot: Snapshot;

  constructor(config: Config) {
    this.#snapshot = compile(config, 1);
  }

  get snapshot(): Snapshot {
    return this.#snapshot;
  }

  /** All or nothing: an invalid config throws and the current one stays live. */
  replace(config: Config): number {
    this.#snapshot = compile(config, this.#snapshot.version + 1);
    return this.#snapshot.version;
  }

  /** Apply an already-persisted config version atomically (e.g. from DB sync or rollback). */
  applyVersion(config: Config, version: number): Snapshot {
    const next = compile(config, version);
    this.#snapshot = next;
    return next;
  }

  quote(applicant: Applicant): Quote {
    return evaluate(this.#snapshot, applicant);
  }
}
