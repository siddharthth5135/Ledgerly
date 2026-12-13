-- Allow local Demo mode (no NIC call) alongside sandbox and production.
ALTER TABLE owner_gst_api DROP CONSTRAINT IF EXISTS owner_gst_api_api_env_check;
ALTER TABLE owner_gst_api
  ADD CONSTRAINT owner_gst_api_api_env_check
  CHECK (api_env IN ('demo', 'sandbox', 'production'));
