-- AlterTable
ALTER TABLE "shipment_proofs" ADD COLUMN     "photo_version_id" TEXT;

-- AddForeignKey
ALTER TABLE "shipment_proofs" ADD CONSTRAINT "shipment_proofs_photo_version_id_fkey" FOREIGN KEY ("photo_version_id") REFERENCES "document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
