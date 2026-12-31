ALTER TABLE threads ADD COLUMN correction_message_id INTEGER REFERENCES messages(id);
CREATE TRIGGER clear_hidden_correction AFTER UPDATE OF deleted ON messages WHEN NEW.deleted=1 BEGIN
 UPDATE threads SET correction_message_id=NULL WHERE correction_message_id=NEW.id;
END;
CREATE TRIGGER audit_thread_correction AFTER UPDATE OF correction_message_id ON threads WHEN OLD.correction_message_id IS NOT NEW.correction_message_id BEGIN
 INSERT INTO audit_events(request_id,actor,action,target_type,target_id,before_state,after_state)
 VALUES(COALESCE((SELECT request_id FROM audit_context WHERE id=1),'database-direct'),COALESCE((SELECT actor FROM audit_context WHERE id=1),'database-direct'),'update','thread_correction',NEW.id,json_object('message_id',OLD.correction_message_id),json_object('message_id',NEW.correction_message_id));
END;
