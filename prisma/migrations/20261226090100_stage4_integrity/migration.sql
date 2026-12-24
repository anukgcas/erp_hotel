-- Points, messages and acknowledgements are never edited or removed; a correction is a new entry.
CREATE TRIGGER reward_entry_append_only BEFORE UPDATE OR DELETE ON "RewardEntry" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER message_append_only BEFORE UPDATE OR DELETE ON "Message" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER case_note_append_only BEFORE UPDATE OR DELETE ON "CaseNote" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER announcement_ack_append_only BEFORE UPDATE OR DELETE ON "AnnouncementAck" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER offer_send_append_only BEFORE UPDATE OR DELETE ON "OfferSend" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER offer_redemption_append_only BEFORE UPDATE OR DELETE ON "OfferRedemption" FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER document_version_append_only BEFORE UPDATE OR DELETE ON "DocumentVersion" FOR EACH ROW EXECUTE FUNCTION forbid_change();
ALTER TABLE "RewardEntry" ADD CONSTRAINT reward_points_nonzero CHECK (points <> 0);
ALTER TABLE "Offer" ADD CONSTRAINT offer_dates CHECK ("validTo" >= "validFrom");
CREATE SEQUENCE seq_task START 1001;
CREATE SEQUENCE seq_case START 1001;
