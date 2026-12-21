-- CreateTable
CREATE TABLE IF NOT EXISTS "config_versions" (
    "version" BIGSERIAL NOT NULL,
    "config" JSONB NOT NULL,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "config_versions_pkey" PRIMARY KEY ("version")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "active_config" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "version" BIGINT NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "active_config_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "active_config_single_row" CHECK ("id" = 1)
);

-- AddForeignKey
ALTER TABLE "active_config"
    ADD CONSTRAINT "active_config_version_fkey"
    FOREIGN KEY ("version") REFERENCES "config_versions"("version")
    ON DELETE RESTRICT ON UPDATE CASCADE;
