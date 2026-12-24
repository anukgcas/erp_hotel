-- Integrity rules enforced in the database, so no application bug or direct SQL edit can bypass them.

-- 1. Append-only tables: no UPDATE or DELETE ever.
CREATE FUNCTION forbid_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER activity_log_append_only BEFORE UPDATE OR DELETE ON "ActivityLog"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER setting_history_append_only BEFORE UPDATE OR DELETE ON "SettingHistory"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER activity_log_no_truncate BEFORE TRUNCATE ON "ActivityLog"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- 2. Hash chain on the activity log: each row's hash covers the previous row's hash.
CREATE FUNCTION activity_log_chain() RETURNS trigger AS $$
DECLARE prev text;
BEGIN
  PERFORM pg_advisory_xact_lock(727001);  -- serialise writers so the chain has no forks
  SELECT "hash" INTO prev FROM "ActivityLog" ORDER BY "id" DESC LIMIT 1;
  NEW."prevHash" := COALESCE(prev, '');
  NEW."hash" := encode(sha256(convert_to(
    NEW."prevHash" || '|' || NEW."id"::text || '|' || to_char(NEW."at" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') || '|' ||
    COALESCE(NEW."actorId",'') || '|' || NEW."action" || '|' || NEW."entity" || '|' ||
    COALESCE(NEW."entityId",'') || '|' || COALESCE(NEW."oldValue"::text,'') || '|' ||
    COALESCE(NEW."newValue"::text,'') || '|' || COALESCE(NEW."reason",''), 'UTF8')), 'hex');
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER activity_log_chain_trg BEFORE INSERT ON "ActivityLog"
  FOR EACH ROW EXECUTE FUNCTION activity_log_chain();

-- Verification helper: returns the id of the first broken row, or NULL if the chain is intact.
CREATE FUNCTION activity_log_first_break() RETURNS bigint AS $$
DECLARE r record; prev text := ''; expect text;
BEGIN
  FOR r IN SELECT * FROM "ActivityLog" ORDER BY "id" LOOP
    expect := encode(sha256(convert_to(
      prev || '|' || r."id"::text || '|' || to_char(r."at" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') || '|' ||
      COALESCE(r."actorId",'') || '|' || r."action" || '|' || r."entity" || '|' ||
      COALESCE(r."entityId",'') || '|' || COALESCE(r."oldValue"::text,'') || '|' ||
      COALESCE(r."newValue"::text,'') || '|' || COALESCE(r."reason",''), 'UTF8')), 'hex');
    IF r."prevHash" <> prev OR r."hash" <> expect THEN RETURN r."id"; END IF;
    prev := r."hash";
  END LOOP;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

-- 3. Approval steps: a decision is final, and nobody may decide their own request.
CREATE FUNCTION approval_step_guard() RETURNS trigger AS $$
DECLARE requester text;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'approval steps cannot be deleted'; END IF;
  IF OLD."status" <> 'PENDING' THEN RAISE EXCEPTION 'a decided approval step cannot be changed'; END IF;
  IF NEW."status" <> 'PENDING' THEN
    SELECT "requestedById" INTO requester FROM "ApprovalRequest" WHERE "id" = NEW."requestId";
    IF NEW."decidedById" IS NULL THEN RAISE EXCEPTION 'decision needs an approver'; END IF;
    IF NEW."decidedById" = requester THEN RAISE EXCEPTION 'nobody can approve their own request'; END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER approval_step_guard_trg BEFORE UPDATE OR DELETE ON "ApprovalStep"
  FOR EACH ROW EXECUTE FUNCTION approval_step_guard();

CREATE TRIGGER approval_request_no_delete BEFORE DELETE ON "ApprovalRequest"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
