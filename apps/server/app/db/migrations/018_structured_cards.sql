-- V2 Milestone A: Structured Character Cards (CCv2/CCv3), local avatar storage & soft delete.
ALTER TABLE character_cards ADD COLUMN avatar_path TEXT;
ALTER TABLE character_cards ADD COLUMN card_spec TEXT NOT NULL DEFAULT 'native';
ALTER TABLE character_cards ADD COLUMN card_data_json TEXT;
ALTER TABLE character_cards ADD COLUMN deleted_at INTEGER;
