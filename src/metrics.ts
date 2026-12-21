const HTTP_BUCKETS = [0.0001, 0.00025, 0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.5, 1];
const QUOTE_BUCKETS = [0.000005, 0.00001, 0.000025, 0.00005, 0.0001, 0.00025, 0.0005, 0.001, 0.005, 0.01];

class Histogram {
  readonly bounds: readonly number[];
  readonly counts: number[];
  sum = 0;
  count = 0;

  constructor(bounds: readonly number[]) {
    this.bounds = bounds;
    this.counts = new Array(bounds.length + 1).fill(0);
  }

  observe(valueSeconds: number): void {
    this.sum += valueSeconds;
    this.count += 1;
    for (let i = 0; i < this.bounds.length; i++) {
      if (valueSeconds <= this.bounds[i]) {
        this.counts[i] += 1;
        return;
      }
    }
    this.counts[this.bounds.length] += 1;
  }

  render(name: string, labelPrefix: string): string[] {
    const lines: string[] = [];
    let cumulative = 0;
    for (let i = 0; i < this.bounds.length; i++) {
      cumulative += this.counts[i];
      const labels = labelPrefix ? `${labelPrefix},le="${this.bounds[i]}"` : `le="${this.bounds[i]}"`;
      lines.push(`${name}_bucket{${labels}} ${cumulative}`);
    }
    cumulative += this.counts[this.bounds.length];
    const infLabels = labelPrefix ? `${labelPrefix},le="+Inf"` : `le="+Inf"`;
    lines.push(`${name}_bucket{${infLabels}} ${cumulative}`);
    const baseLabels = labelPrefix ? `{${labelPrefix}}` : "";
    lines.push(`${name}_sum${baseLabels} ${this.sum}`);
    lines.push(`${name}_count${baseLabels} ${this.count}`);
    return lines;
  }
}

export class MetricsRegistry {
  readonly #httpCounts = new Map<string, number>();
  readonly #httpDurations = new Map<string, Histogram>();
  readonly #quoteDuration = new Histogram(QUOTE_BUCKETS);
  #quoteEvaluations = 0;
  readonly #configUpdates = new Map<string, number>();
  readonly #configRollbacks = new Map<string, number>();

  recordHttpRequest(method: string, route: string, status: number, durationSeconds: number): void {
    const key = `${method}\0${route}\0${status}`;
    this.#httpCounts.set(key, (this.#httpCounts.get(key) ?? 0) + 1);
    let hist = this.#httpDurations.get(route);
    if (!hist) {
      hist = new Histogram(HTTP_BUCKETS);
      this.#httpDurations.set(route, hist);
    }
    hist.observe(durationSeconds);
  }

  recordQuoteEvaluation(durationSeconds: number): void {
    this.#quoteEvaluations += 1;
    this.#quoteDuration.observe(durationSeconds);
  }

  recordConfigUpdate(result: "ok" | "conflict" | "invalid"): void {
    this.#configUpdates.set(result, (this.#configUpdates.get(result) ?? 0) + 1);
  }

  recordConfigRollback(result: "ok" | "not_found"): void {
    this.#configRollbacks.set(result, (this.#configRollbacks.get(result) ?? 0) + 1);
  }

  render(configVersion: number, ruleCount: number): string {
    const lines: string[] = [
      "# HELP http_requests_total Total HTTP requests handled.",
      "# TYPE http_requests_total counter",
    ];
    for (const [key, value] of this.#httpCounts) {
      const [method, route, status] = key.split("\0");
      lines.push(`http_requests_total{method="${method}",route="${route}",status="${status}"} ${value}`);
    }

    lines.push(
      "# HELP http_request_duration_seconds HTTP request duration in seconds.",
      "# TYPE http_request_duration_seconds histogram"
    );
    for (const [route, hist] of this.#httpDurations) {
      lines.push(...hist.render("http_request_duration_seconds", `route="${route}"`));
    }

    lines.push(
      "# HELP eligibility_quote_evaluations_total Total quote evaluations executed.",
      "# TYPE eligibility_quote_evaluations_total counter",
      `eligibility_quote_evaluations_total ${this.#quoteEvaluations}`,
      "# HELP eligibility_quote_duration_seconds Pure engine quote evaluation latency in seconds.",
      "# TYPE eligibility_quote_duration_seconds histogram",
      ...this.#quoteDuration.render("eligibility_quote_duration_seconds", ""),
      "# HELP eligibility_config_version Active configuration version.",
      "# TYPE eligibility_config_version gauge",
      `eligibility_config_version ${configVersion}`,
      "# HELP eligibility_config_rules_total Total rules loaded in the active snapshot.",
      "# TYPE eligibility_config_rules_total gauge",
      `eligibility_config_rules_total ${ruleCount}`,
      "# HELP eligibility_config_updates_total Total PUT /config outcomes.",
      "# TYPE eligibility_config_updates_total counter"
    );
    for (const result of ["ok", "conflict", "invalid"] as const) {
      lines.push(`eligibility_config_updates_total{result="${result}"} ${this.#configUpdates.get(result) ?? 0}`);
    }

    lines.push(
      "# HELP eligibility_config_rollbacks_total Total POST /config/rollback outcomes.",
      "# TYPE eligibility_config_rollbacks_total counter"
    );
    for (const result of ["ok", "not_found"] as const) {
      lines.push(`eligibility_config_rollbacks_total{result="${result}"} ${this.#configRollbacks.get(result) ?? 0}`);
    }

    return `${lines.join("\n")}\n`;
  }
}
