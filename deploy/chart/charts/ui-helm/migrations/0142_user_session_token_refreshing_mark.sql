-- 0142_user_session_token_refreshing_mark: the refreshing mark of a session's token row, set in a write of its own before a refresh request leaves and carrying its deadline (the time it was set plus the request's timeout plus one minute), so a refresh cut short by a stopped process is told apart from one still in flight (FR-393, FR-440).

ALTER TABLE pipeline.user_session_tokens
  ADD COLUMN IF NOT EXISTS refreshing_until TIMESTAMPTZ;
