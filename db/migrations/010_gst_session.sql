-- Short-lived NIC session (encrypted) and document type for credit / debit notes.
-- Passwords stay in the columns from 009. These columns hold the AuthToken and Sek only.

ALTER TABLE owner_gst_api
  ADD COLUMN IF NOT EXISTS einv_token_enc TEXT,
  ADD COLUMN IF NOT EXISTS einv_sek_enc TEXT,
  ADD COLUMN IF NOT EXISTS einv_token_expiry TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ewb_token_enc TEXT,
  ADD COLUMN IF NOT EXISTS ewb_sek_enc TEXT,
  ADD COLUMN IF NOT EXISTS ewb_token_expiry TIMESTAMPTZ;

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS doc_type TEXT NOT NULL DEFAULT 'INV',
  ADD COLUMN IF NOT EXISTS irn_status TEXT,
  ADD COLUMN IF NOT EXISTS irn_cancelled_at TIMESTAMPTZ;

ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_doc_type_chk;
ALTER TABLE invoices
  ADD CONSTRAINT invoices_doc_type_chk CHECK (doc_type IN ('INV', 'CRN', 'DBN'));
