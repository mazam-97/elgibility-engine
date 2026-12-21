import { PrismaClient, type Prisma } from "@prisma/client";
import type { Config } from "./engine.ts";

export interface StoredConfig {
  version: number;
  config: Config;
  createdBy: string | null;
  createdAt: string;
}

export interface ConfigVersionSummary {
  version: number;
  createdBy: string | null;
  createdAt: string;
  active: boolean;
}

export type SaveConfigResult =
  | { status: "ok"; version: number }
  | { status: "conflict"; current: number; expected: number };

export type RollbackResult =
  | { status: "ok"; version: number; config: Config }
  | { status: "not_found" };

export interface ConfigStore {
  loadActive(): Promise<StoredConfig | null>;
  seedIfEmpty(config: Config, createdBy: string): Promise<StoredConfig>;
  saveConfig(config: Config, options: { expectedVersion?: number; createdBy?: string }): Promise<SaveConfigResult>;
  listVersions(limit?: number): Promise<ConfigVersionSummary[]>;
  rollback(targetVersion: number): Promise<RollbackResult>;
  close(): Promise<void>;
}

export class PrismaConfigStore implements ConfigStore {
  readonly #prisma: PrismaClient;

  constructor(prisma: PrismaClient = new PrismaClient()) {
    this.#prisma = prisma;
  }

  async loadActive(): Promise<StoredConfig | null> {
    const active = await this.#prisma.activeConfig.findUnique({
      where: { id: 1 },
      include: { configVersion: true },
    });
    if (!active) return null;
    const row = active.configVersion;
    return {
      version: Number(row.version),
      config: row.config as Config,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async seedIfEmpty(config: Config, createdBy: string): Promise<StoredConfig> {
    return this.#prisma.$transaction(async (tx) => {
      const existing = await tx.activeConfig.findUnique({
        where: { id: 1 },
        include: { configVersion: true },
      });
      if (existing) {
        const row = existing.configVersion;
        return {
          version: Number(row.version),
          config: row.config as Config,
          createdBy: row.createdBy,
          createdAt: row.createdAt.toISOString(),
        };
      }
      const created = await tx.configVersion.create({
        data: { config: config as Prisma.InputJsonValue, createdBy },
      });
      await tx.activeConfig.upsert({
        where: { id: 1 },
        create: { id: 1, version: created.version },
        update: { version: created.version },
      });
      return {
        version: Number(created.version),
        config: created.config as Config,
        createdBy: created.createdBy,
        createdAt: created.createdAt.toISOString(),
      };
    });
  }

  async saveConfig(
    config: Config,
    options: { expectedVersion?: number; createdBy?: string }
  ): Promise<SaveConfigResult> {
    return this.#prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ version: bigint }>>`
        SELECT version FROM active_config WHERE id = 1 FOR UPDATE
      `;
      const current = rows[0] ? Number(rows[0].version) : 0;
      if (options.expectedVersion !== undefined && current !== options.expectedVersion) {
        return { status: "conflict", current, expected: options.expectedVersion };
      }

      const created = await tx.configVersion.create({
        data: {
          config: config as Prisma.InputJsonValue,
          createdBy: options.createdBy ?? "admin",
        },
      });
      await tx.activeConfig.upsert({
        where: { id: 1 },
        create: { id: 1, version: created.version },
        update: { version: created.version },
      });
      const version = Number(created.version);
      await tx.$executeRaw`SELECT pg_notify('config_updated', ${String(version)})`;
      return { status: "ok", version };
    });
  }

  async listVersions(limit = 50): Promise<ConfigVersionSummary[]> {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 200);
    const [active, rows] = await Promise.all([
      this.#prisma.activeConfig.findUnique({ where: { id: 1 } }),
      this.#prisma.configVersion.findMany({
        orderBy: { version: "desc" },
        take: safeLimit,
        select: { version: true, createdBy: true, createdAt: true },
      }),
    ]);
    const activeVersion = active ? Number(active.version) : -1;
    return rows.map((row) => ({
      version: Number(row.version),
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      active: Number(row.version) === activeVersion,
    }));
  }

  async rollback(targetVersion: number): Promise<RollbackResult> {
    return this.#prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT version FROM active_config WHERE id = 1 FOR UPDATE`;
      const target = await tx.configVersion.findUnique({
        where: { version: BigInt(targetVersion) },
      });
      if (!target) return { status: "not_found" };
      await tx.activeConfig.upsert({
        where: { id: 1 },
        create: { id: 1, version: target.version },
        update: { version: target.version },
      });
      const version = Number(target.version);
      await tx.$executeRaw`SELECT pg_notify('config_updated', ${String(version)})`;
      return { status: "ok", version, config: target.config as Config };
    });
  }

  async close(): Promise<void> {
    await this.#prisma.$disconnect();
  }
}
