BEGIN IMMEDIATE;
CREATE TABLE character_cards_new (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  content TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'character'
    CHECK (kind IN ('character','world_background','writing_style','guidance'))
);
INSERT INTO character_cards_new (id, name, content, tags_json, revision, created_at, updated_at, kind)
SELECT id, name, content, tags_json, revision, created_at, updated_at, kind FROM character_cards;
DROP TABLE character_cards;
ALTER TABLE character_cards_new RENAME TO character_cards;
CREATE INDEX idx_material_kind ON character_cards(kind, updated_at);
COMMIT;
