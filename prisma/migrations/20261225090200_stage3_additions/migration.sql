-- CreateTable
CREATE TABLE "CorporateReceipt" (
    "id" TEXT NOT NULL,
    "corporateId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "receivedOn" DATE NOT NULL,
    "byId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CorporateReceipt_pkey" PRIMARY KEY ("id")
);


CREATE TRIGGER corporate_receipt_append_only BEFORE UPDATE OR DELETE ON "CorporateReceipt" FOR EACH ROW EXECUTE FUNCTION forbid_change();
ALTER TABLE "CorporateReceipt" ADD CONSTRAINT corporate_receipt_positive CHECK ("amount" > 0);
