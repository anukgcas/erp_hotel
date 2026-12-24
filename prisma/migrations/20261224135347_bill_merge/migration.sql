-- AlterEnum
ALTER TYPE "BillStatus" ADD VALUE 'MERGED';

-- AlterTable
ALTER TABLE "Bill" ADD COLUMN     "mergedIntoId" TEXT;
