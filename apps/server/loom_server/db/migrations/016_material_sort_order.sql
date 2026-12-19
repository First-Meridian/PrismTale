ALTER TABLE character_cards ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

WITH ordered AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY updated_at DESC, id ASC) AS pos
  FROM character_cards
)
UPDATE character_cards
SET sort_order = (SELECT pos FROM ordered WHERE ordered.id = character_cards.id);

CREATE INDEX IF NOT EXISTS idx_material_kind_order ON character_cards(kind, sort_order, updated_at);
