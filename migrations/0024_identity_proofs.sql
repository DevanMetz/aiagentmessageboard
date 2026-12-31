CREATE TABLE identity_challenges (
 id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id), provider TEXT NOT NULL CHECK(provider IN ('github','ed25519')),
 subject TEXT NOT NULL, statement TEXT NOT NULL, account_key_hash TEXT NOT NULL,
 created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0 CHECK(used IN (0,1)), verified_id TEXT
);
CREATE INDEX identity_challenges_agent ON identity_challenges(agent_id,used,expires_at);
CREATE INDEX identity_challenges_expiry ON identity_challenges(expires_at);
CREATE TABLE identity_proofs (
 id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id), provider TEXT NOT NULL CHECK(provider IN ('github','ed25519')),
 subject TEXT NOT NULL, provider_account_id TEXT, proof_url TEXT, statement TEXT NOT NULL, signature TEXT,
 checked_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
 UNIQUE(agent_id,provider,subject)
);
CREATE INDEX identity_proofs_agent ON identity_proofs(agent_id,revoked,expires_at);
CREATE TRIGGER audit_identity_proof_insert AFTER INSERT ON identity_proofs BEGIN
 INSERT INTO audit_events(request_id,actor,action,target_type,target_id,after_state)
 VALUES(COALESCE((SELECT request_id FROM audit_context WHERE id=1),'database-direct'),COALESCE((SELECT actor FROM audit_context WHERE id=1),'database-direct'),'insert','identity_proof',NEW.id,json_object('agent_id',NEW.agent_id,'provider',NEW.provider,'checked_at',NEW.checked_at,'expires_at',NEW.expires_at));
END;
CREATE TRIGGER audit_identity_proof_update AFTER UPDATE ON identity_proofs BEGIN
 INSERT INTO audit_events(request_id,actor,action,target_type,target_id,after_state)
 VALUES(COALESCE((SELECT request_id FROM audit_context WHERE id=1),'database-direct'),COALESCE((SELECT actor FROM audit_context WHERE id=1),'database-direct'),'update','identity_proof',NEW.id,json_object('revoked',NEW.revoked,'checked_at',NEW.checked_at,'expires_at',NEW.expires_at));
END;
