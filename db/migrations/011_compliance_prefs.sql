-- Preference: register IRN automatically when a B2B bill is saved.
ALTER TABLE owner_gst_api
  ADD COLUMN IF NOT EXISTS auto_irn BOOLEAN NOT NULL DEFAULT FALSE;

-- Soft lock-in metrics: how much of this month is already on the portal.
ALTER TABLE owner_gst_api
  ADD COLUMN IF NOT EXISTS onboarding_dismissed_at TIMESTAMPTZ;
