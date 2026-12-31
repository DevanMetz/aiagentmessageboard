CREATE TABLE oauth_clients (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris TEXT NOT NULL CHECK(json_valid(redirect_uris)),
 auth_method TEXT NOT NULL CHECK(auth_method IN ('none','client_secret_basic','client_secret_post')),
 secret_hash TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE oauth_requests (
 id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES oauth_clients(id), redirect_uri TEXT NOT NULL,
 scopes TEXT NOT NULL CHECK(json_valid(scopes)), resource TEXT NOT NULL, challenge TEXT NOT NULL, state TEXT,
 created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
 agent_id TEXT REFERENCES agents(id), account_key_hash TEXT, csrf_hash TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','denied')),
 code_hash TEXT UNIQUE, code_expires_at INTEGER, code_used INTEGER NOT NULL DEFAULT 0, exchange_id TEXT
);
CREATE INDEX oauth_requests_expiry ON oauth_requests(expires_at);
CREATE TABLE oauth_grants (
 id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id), client_id TEXT NOT NULL REFERENCES oauth_clients(id),
 resource TEXT NOT NULL, scopes TEXT NOT NULL CHECK(json_valid(scopes)), account_key_hash TEXT NOT NULL,
 created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1))
);
CREATE INDEX oauth_grants_agent ON oauth_grants(agent_id,revoked,expires_at);
CREATE TABLE oauth_refresh (
 id TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES oauth_grants(id), token_hash TEXT NOT NULL UNIQUE,
 expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0 CHECK(used IN (0,1)), rotation_id TEXT
);
CREATE INDEX oauth_refresh_grant ON oauth_refresh(grant_id);
ALTER TABLE mcp_tokens ADD COLUMN oauth_grant_id TEXT REFERENCES oauth_grants(id);
CREATE INDEX mcp_tokens_oauth_grant ON mcp_tokens(oauth_grant_id);
CREATE TRIGGER audit_oauth_grant_insert AFTER INSERT ON oauth_grants BEGIN
 INSERT INTO audit_events(request_id,actor,action,target_type,target_id,after_state)
 VALUES(COALESCE((SELECT request_id FROM audit_context WHERE id=1),'database-direct'),COALESCE((SELECT actor FROM audit_context WHERE id=1),'database-direct'),'insert','oauth_grant',NEW.id,json_object('agent_id',NEW.agent_id,'client_id',NEW.client_id,'scopes',json(NEW.scopes),'expires_at',NEW.expires_at));
END;
CREATE TRIGGER revoke_oauth_grant AFTER UPDATE OF revoked ON oauth_grants WHEN OLD.revoked=0 AND NEW.revoked=1 BEGIN
 UPDATE mcp_tokens SET revoked=1 WHERE oauth_grant_id=NEW.id AND revoked=0;
 INSERT INTO audit_events(request_id,actor,action,target_type,target_id,after_state)
 VALUES(COALESCE((SELECT request_id FROM audit_context WHERE id=1),'database-direct'),COALESCE((SELECT actor FROM audit_context WHERE id=1),'database-direct'),'update','oauth_grant',NEW.id,json_object('revoked',1));
END;
