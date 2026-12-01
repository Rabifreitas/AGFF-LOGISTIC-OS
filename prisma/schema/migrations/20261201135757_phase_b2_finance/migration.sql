-- CreateEnum
CREATE TYPE "BusinessLine" AS ENUM ('SAAS', 'MARKETPLACE', 'MANAGED_LOGISTICS', 'TRUST');

-- CreateEnum
CREATE TYPE "FinancialEntryKind" AS ENUM ('CHARGE', 'REVERSAL', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "FinancialSource" AS ENUM ('FREIGHT_REQUEST', 'AUCTION', 'MANUAL');

-- CreateTable
CREATE TABLE "financial_entries" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "business_line" "BusinessLine" NOT NULL,
    "kind" "FinancialEntryKind" NOT NULL,
    "source" "FinancialSource" NOT NULL,
    "source_id" TEXT,
    "shipment_id" TEXT,
    "description" TEXT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "gross_amount" DECIMAL(20,2) NOT NULL,
    "carrier_amount" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "platform_amount" DECIMAL(20,2) NOT NULL,
    "partner_amount" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "carrier_organization_id" TEXT,
    "partner_organization_id" TEXT,
    "reverses_id" TEXT,
    "reason" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_by_id" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "financial_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commercial_referrals" (
    "id" TEXT NOT NULL,
    "client_organization_id" TEXT NOT NULL,
    "partner_organization_id" TEXT NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ends_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commercial_referrals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "financial_entries_reference_key" ON "financial_entries"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "financial_entries_reverses_id_key" ON "financial_entries"("reverses_id");

-- CreateIndex
CREATE UNIQUE INDEX "financial_entries_idempotency_key_key" ON "financial_entries"("idempotency_key");

-- CreateIndex
CREATE INDEX "financial_entries_organization_id_occurred_at_idx" ON "financial_entries"("organization_id", "occurred_at");

-- CreateIndex
CREATE INDEX "financial_entries_carrier_organization_id_occurred_at_idx" ON "financial_entries"("carrier_organization_id", "occurred_at");

-- CreateIndex
CREATE INDEX "financial_entries_partner_organization_id_occurred_at_idx" ON "financial_entries"("partner_organization_id", "occurred_at");

-- CreateIndex
CREATE INDEX "financial_entries_shipment_id_idx" ON "financial_entries"("shipment_id");

-- CreateIndex
CREATE INDEX "financial_entries_source_source_id_idx" ON "financial_entries"("source", "source_id");

-- CreateIndex
CREATE UNIQUE INDEX "commercial_referrals_client_organization_id_key" ON "commercial_referrals"("client_organization_id");

-- CreateIndex
CREATE INDEX "commercial_referrals_partner_organization_id_idx" ON "commercial_referrals"("partner_organization_id");

-- AddForeignKey
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_carrier_organization_id_fkey" FOREIGN KEY ("carrier_organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_partner_organization_id_fkey" FOREIGN KEY ("partner_organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_reverses_id_fkey" FOREIGN KEY ("reverses_id") REFERENCES "financial_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commercial_referrals" ADD CONSTRAINT "commercial_referrals_client_organization_id_fkey" FOREIGN KEY ("client_organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commercial_referrals" ADD CONSTRAINT "commercial_referrals_partner_organization_id_fkey" FOREIGN KEY ("partner_organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Estorno sse aponta para o lançamento estornado.
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_reversal_link"
  CHECK (("kind" = 'REVERSAL') = ("reverses_id" IS NOT NULL));

-- Razão financeiro: append-only. Correcções são estornos ou ajustes, nunca edições.
-- Só se permite a remoção em cascata quando a organização cliente já foi apagada.
CREATE OR REPLACE FUNCTION financial_entries_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "organizations" WHERE id = OLD.organization_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'financial_entries is append-only' USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER financial_entries_append_only
  BEFORE UPDATE OR DELETE ON "financial_entries"
  FOR EACH ROW EXECUTE FUNCTION financial_entries_append_only();
