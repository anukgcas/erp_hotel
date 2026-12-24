-- Stage 3 rules enforced by the database itself.

-- 1. Books, receipts and raw attendance can never be edited or deleted. A correction is a new row.
CREATE TRIGGER voucher_append_only BEFORE UPDATE OR DELETE ON "Voucher" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER voucher_line_append_only BEFORE UPDATE OR DELETE ON "VoucherLine" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER grn_append_only BEFORE UPDATE OR DELETE ON "Grn" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER grn_line_append_only BEFORE UPDATE OR DELETE ON "GrnLine" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER item_price_append_only BEFORE UPDATE OR DELETE ON "ItemPrice" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER material_issue_append_only BEFORE UPDATE OR DELETE ON "MaterialIssue" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER attendance_punch_append_only BEFORE UPDATE OR DELETE ON "AttendancePunch" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER rent_payment_append_only BEFORE UPDATE OR DELETE ON "RentPayment" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER ota_payout_append_only BEFORE UPDATE OR DELETE ON "OtaPayout" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER expense_append_only BEFORE DELETE ON "Expense" FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- 2. Every voucher balances (debits = credits), checked when the transaction commits.
ALTER TABLE "VoucherLine" ADD CONSTRAINT voucher_line_sides CHECK ("debit" >= 0 AND "credit" >= 0 AND ("debit" > 0) <> ("credit" > 0));
CREATE FUNCTION voucher_must_balance() RETURNS trigger AS $$
DECLARE d numeric; c numeric;
BEGIN
  SELECT COALESCE(SUM("debit"),0), COALESCE(SUM("credit"),0) INTO d, c FROM "VoucherLine" WHERE "voucherId" = NEW."voucherId";
  IF d <> c THEN RAISE EXCEPTION 'voucher does not balance: debit % credit %', d, c; END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER voucher_balanced AFTER INSERT ON "VoucherLine" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION voucher_must_balance();

-- 3. A voucher can reverse only one earlier voucher, and never itself.
ALTER TABLE "Voucher" ADD CONSTRAINT voucher_not_self_reversal CHECK ("reversesId" IS NULL OR "reversesId" <> "id");

-- 4. Quantities and amounts make sense.
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT po_line_qty CHECK ("qty" > 0 AND "receivedQty" >= 0 AND "receivedQty" <= "qty");
ALTER TABLE "MaterialRequestLine" ADD CONSTRAINT mr_line_qty CHECK ("qty" > 0 AND "issuedQty" >= 0 AND "issuedQty" <= "qty");
ALTER TABLE "VendorPayment" ADD CONSTRAINT vendor_payment_positive CHECK ("amount" > 0);
ALTER TABLE "Expense" ADD CONSTRAINT expense_positive CHECK ("amount" > 0 AND "taxAmount" >= 0);
ALTER TABLE "RentPayment" ADD CONSTRAINT rent_payment_positive CHECK ("amount" > 0);
ALTER TABLE "RentalAgreement" ADD CONSTRAINT rental_dates CHECK ("endDate" > "startDate");

-- 5. Payslips are frozen once management approves the month.
CREATE FUNCTION payslip_frozen() RETURNS trigger AS $$
DECLARE st text; rid text;
BEGIN
  rid := COALESCE(NEW."runId", OLD."runId");
  SELECT "status" INTO st FROM "PayrollRun" WHERE "id" = rid;
  IF st IN ('APPROVED','PAID') THEN RAISE EXCEPTION 'payroll for this month is approved: payslips cannot change'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER payslip_frozen_guard BEFORE INSERT OR UPDATE OR DELETE ON "Payslip" FOR EACH ROW EXECUTE FUNCTION payslip_frozen();

-- 6. Human-readable numbers.
CREATE SEQUENCE seq_mr START 1001;
CREATE SEQUENCE seq_po START 1001;
CREATE SEQUENCE seq_grn START 1001;
CREATE SEQUENCE seq_voucher START 1001;
CREATE SEQUENCE seq_expense START 1001;
CREATE SEQUENCE seq_vpay START 1001;
CREATE SEQUENCE seq_agreement START 1001;
