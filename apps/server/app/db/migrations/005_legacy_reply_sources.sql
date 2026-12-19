UPDATE messages SET meta_json = json_set(
  COALESCE(meta_json, '{}'),
  '$.provider_id', (SELECT provider_id FROM sessions WHERE id = messages.session_id),
  '$.provider_name', (SELECT p.name FROM providers p JOIN sessions s ON s.provider_id = p.id WHERE s.id = messages.session_id)
) WHERE role = 'assistant' AND json_extract(meta_json, '$.provider_id') IS NULL;
PRAGMA user_version = 5;
