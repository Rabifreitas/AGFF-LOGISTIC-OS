-- CreateEnum
CREATE TYPE "OperationStatus" AS ENUM ('OPEN', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "OperationPartyRole" AS ENUM ('SHIPPER', 'CONSIGNEE', 'CARRIER', 'FORWARDER', 'CUSTOMS_BROKER', 'AGENT', 'INSURER', 'OTHER');

-- CreateEnum
CREATE TYPE "OperationPartyStatus" AS ENUM ('INVITED', 'ACCEPTED', 'DECLINED', 'REVOKED');

-- CreateEnum
CREATE TYPE "ProofKind" AS ENUM ('PICKUP', 'DELIVERY');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ShipmentStatus" ADD VALUE 'CONFIRMED';
ALTER TYPE "ShipmentStatus" ADD VALUE 'PICKUP';
ALTER TYPE "ShipmentStatus" ADD VALUE 'ARRIVED';
ALTER TYPE "ShipmentStatus" ADD VALUE 'CLOSED';
ALTER TYPE "ShipmentStatus" ADD VALUE 'ON_HOLD';
ALTER TYPE "ShipmentStatus" ADD VALUE 'EXCEPTION';
ALTER TYPE "ShipmentStatus" ADD VALUE 'DISPUTED';

-- AlterTable
ALTER TABLE "shipments" ADD COLUMN     "operation_id" TEXT,
ADD COLUMN     "resume_status" "ShipmentStatus";

-- CreateTable
CREATE TABLE "logistics_operations" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "OperationStatus" NOT NULL DEFAULT 'OPEN',
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "logistics_operations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operation_parties" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "operation_id" TEXT NOT NULL,
    "party_organization_id" TEXT NOT NULL,
    "role" "OperationPartyRole" NOT NULL,
    "status" "OperationPartyStatus" NOT NULL DEFAULT 'INVITED',
    "invited_by_id" TEXT,
    "responded_by_id" TEXT,
    "responded_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "operation_parties_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_proofs" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "kind" "ProofKind" NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "recorded_by_id" TEXT,
    "driver_user_id" TEXT,
    "recipient_name" TEXT,
    "recipient_code_verified" BOOLEAN NOT NULL DEFAULT false,
    "signature_data_url" TEXT,
    "photo_document_id" TEXT,
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "accuracy_m" INTEGER,
    "notes" TEXT,
    "supersedes_id" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "content_hash" CHAR(64) NOT NULL,

    CONSTRAINT "shipment_proofs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "logistics_operations_organization_id_status_idx" ON "logistics_operations"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "logistics_operations_organization_id_reference_key" ON "logistics_operations"("organization_id", "reference");

-- CreateIndex
CREATE INDEX "operation_parties_party_organization_id_status_idx" ON "operation_parties"("party_organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "operation_parties_operation_id_party_organization_id_key" ON "operation_parties"("operation_id", "party_organization_id");

-- CreateIndex
CREATE INDEX "shipment_proofs_organization_id_shipment_id_idx" ON "shipment_proofs"("organization_id", "shipment_id");

-- CreateIndex
CREATE INDEX "shipments_operation_id_idx" ON "shipments"("operation_id");

-- AddForeignKey
ALTER TABLE "logistics_operations" ADD CONSTRAINT "logistics_operations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operation_parties" ADD CONSTRAINT "operation_parties_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operation_parties" ADD CONSTRAINT "operation_parties_party_organization_id_fkey" FOREIGN KEY ("party_organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operation_parties" ADD CONSTRAINT "operation_parties_operation_id_fkey" FOREIGN KEY ("operation_id") REFERENCES "logistics_operations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_proofs" ADD CONSTRAINT "shipment_proofs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_proofs" ADD CONSTRAINT "shipment_proofs_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_proofs" ADD CONSTRAINT "shipment_proofs_photo_document_id_fkey" FOREIGN KEY ("photo_document_id") REFERENCES "documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_proofs" ADD CONSTRAINT "shipment_proofs_supersedes_id_fkey" FOREIGN KEY ("supersedes_id") REFERENCES "shipment_proofs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_operation_id_fkey" FOREIGN KEY ("operation_id") REFERENCES "logistics_operations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Provas de recolha/entrega: append-only. Correcções são novas provas.
-- Só se permite a remoção em cascata quando a expedição ou a organização já foram apagadas.
CREATE OR REPLACE FUNCTION shipment_proofs_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM "shipments" WHERE id = OLD.shipment_id)
       OR NOT EXISTS (SELECT 1 FROM "organizations" WHERE id = OLD.organization_id) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'shipment_proofs is append-only' USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER shipment_proofs_append_only
  BEFORE UPDATE OR DELETE ON "shipment_proofs"
  FOR EACH ROW EXECUTE FUNCTION shipment_proofs_append_only();
