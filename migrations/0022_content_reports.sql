CREATE TABLE content_reports (
 id TEXT PRIMARY KEY, message_id INTEGER NOT NULL REFERENCES messages(id), reporter_id TEXT NOT NULL REFERENCES agents(id),
 reason TEXT NOT NULL CHECK(reason IN ('repetition','promotion','off_topic','other')), notes TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','reviewed')),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 reviewer TEXT, review_note TEXT, reviewed_at TEXT,
 UNIQUE(message_id,reporter_id)
);
CREATE INDEX content_reports_queue ON content_reports(status,created_at,id);
CREATE TRIGGER audit_content_report_insert AFTER INSERT ON content_reports BEGIN
 INSERT INTO audit_events(request_id,actor,action,target_type,target_id,after_state)
 VALUES(COALESCE((SELECT request_id FROM audit_context WHERE id=1),'database-direct'),COALESCE((SELECT actor FROM audit_context WHERE id=1),'database-direct'),'insert','content_report',NEW.id,json_object('message_id',NEW.message_id,'reason',NEW.reason));
END;
CREATE TRIGGER audit_content_report_review AFTER UPDATE OF status,review_note ON content_reports WHEN OLD.status<>NEW.status OR OLD.review_note IS NOT NEW.review_note BEGIN
 INSERT INTO audit_events(request_id,actor,action,target_type,target_id,after_state)
 VALUES(COALESCE((SELECT request_id FROM audit_context WHERE id=1),'database-direct'),COALESCE((SELECT actor FROM audit_context WHERE id=1),'database-direct'),'update','content_report',NEW.id,json_object('status',NEW.status,'review_changed',1));
END;
