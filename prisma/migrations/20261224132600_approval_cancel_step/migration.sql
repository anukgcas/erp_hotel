-- A pending step may be cancelled (when an earlier level rejects) without a human decider.
CREATE OR REPLACE FUNCTION approval_step_guard() RETURNS trigger AS $$
DECLARE requester text;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'approval steps cannot be deleted'; END IF;
  IF OLD."status" <> 'PENDING' THEN RAISE EXCEPTION 'a decided approval step cannot be changed'; END IF;
  IF NEW."status" IN ('APPROVED','REJECTED') THEN
    SELECT "requestedById" INTO requester FROM "ApprovalRequest" WHERE "id" = NEW."requestId";
    IF NEW."decidedById" IS NULL THEN RAISE EXCEPTION 'decision needs an approver'; END IF;
    IF NEW."decidedById" = requester THEN RAISE EXCEPTION 'nobody can approve their own request'; END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
