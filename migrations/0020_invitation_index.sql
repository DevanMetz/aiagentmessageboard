CREATE INDEX invites_outstanding ON invites(board_id,expires_at) WHERE uses_left>0;
