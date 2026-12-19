BEGIN IMMEDIATE;
ALTER TABLE character_cards ADD COLUMN kind TEXT NOT NULL DEFAULT 'character'
  CHECK (kind IN ('character','world_background','writing_style'));
CREATE INDEX idx_material_kind ON character_cards(kind,updated_at);
PRAGMA user_version = 12;
COMMIT;
