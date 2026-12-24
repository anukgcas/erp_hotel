-- Stage 2 rules enforced by the database itself.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 1. The same room can never be held twice for overlapping dates (bookings AND repairs share this table).
ALTER TABLE "RoomHold" ADD CONSTRAINT room_hold_dates_valid CHECK ("endDate" > "startDate");
ALTER TABLE "RoomHold" ADD CONSTRAINT room_hold_no_overlap
  EXCLUDE USING gist ("roomId" WITH =, daterange("startDate", "endDate", '[)') WITH &&) WHERE ("active");

-- 2. Money rows are positive and append-only.
ALTER TABLE "Payment" ADD CONSTRAINT payment_amount_positive CHECK ("amount" > 0);
CREATE TRIGGER folio_line_append_only BEFORE UPDATE OR DELETE ON "FolioLine" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER payment_append_only BEFORE UPDATE OR DELETE ON "Payment" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER stock_ledger_append_only BEFORE UPDATE OR DELETE ON "StockLedger" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER channel_rate_change_append_only BEFORE UPDATE OR DELETE ON "ChannelRateChange" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER linen_movement_append_only BEFORE UPDATE OR DELETE ON "LinenMovement" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER bar_variance_append_only BEFORE UPDATE OR DELETE ON "BarVarianceLine" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER bill_adjustment_append_only BEFORE UPDATE OR DELETE ON "BillAdjustment" FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- 3. A closed guest bill accepts no more lines or payments.
CREATE FUNCTION folio_must_be_open() RETURNS trigger AS $$
DECLARE st text;
BEGIN
  IF NEW."folioId" IS NULL THEN RETURN NEW; END IF;
  SELECT "status"::text INTO st FROM "Folio" WHERE "id" = NEW."folioId";
  IF st <> 'OPEN' THEN RAISE EXCEPTION 'folio is closed: no new entries allowed'; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER folio_line_open BEFORE INSERT ON "FolioLine" FOR EACH ROW EXECUTE FUNCTION folio_must_be_open();
CREATE TRIGGER payment_folio_open BEFORE INSERT ON "Payment" FOR EACH ROW EXECUTE FUNCTION folio_must_be_open();

-- 4. Only one open cash shift per desk.
CREATE UNIQUE INDEX cash_shift_one_open_per_desk ON "CashShift" ("desk") WHERE "status" = 'OPEN';

-- 5. One housekeeping task per room (or area) per type per day.
CREATE UNIQUE INDEX hk_task_room_unique ON "HkTask" ("type", "roomId", "date") WHERE "roomId" IS NOT NULL;
CREATE UNIQUE INDEX hk_task_area_unique ON "HkTask" ("type", "area", "date") WHERE "area" IS NOT NULL;

-- 6. Human-readable numbers.
CREATE SEQUENCE seq_booking START 1001;
CREATE SEQUENCE seq_folio START 1001;
CREATE SEQUENCE seq_receipt START 1001;
CREATE SEQUENCE seq_bill START 1001;
CREATE SEQUENCE seq_order START 1001;
CREATE SEQUENCE seq_ticket START 1001;
CREATE SEQUENCE seq_transfer START 1001;
