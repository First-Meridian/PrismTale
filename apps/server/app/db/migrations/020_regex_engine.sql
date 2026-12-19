-- V2 Milestone B: Activate & upgrade multi-scope ST Regex engine on top of 001_init's regex_rules table.

ALTER TABLE regex_rules ADD COLUMN owner_kind TEXT NOT NULL DEFAULT 'global';
ALTER TABLE regex_rules ADD COLUMN owner_id TEXT;
ALTER TABLE regex_rules ADD COLUMN trim_strings_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE regex_rules ADD COLUMN markdown_only INTEGER NOT NULL DEFAULT 0;
ALTER TABLE regex_rules ADD COLUMN prompt_only INTEGER NOT NULL DEFAULT 0;
ALTER TABLE regex_rules ADD COLUMN run_on_edit INTEGER NOT NULL DEFAULT 0;
ALTER TABLE regex_rules ADD COLUMN substitute_regex INTEGER NOT NULL DEFAULT 0;
ALTER TABLE regex_rules ADD COLUMN min_depth INTEGER;
ALTER TABLE regex_rules ADD COLUMN max_depth INTEGER;
ALTER TABLE regex_rules ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE regex_rules ADD COLUMN folder TEXT NOT NULL DEFAULT '';
ALTER TABLE regex_rules ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE regex_rules ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_regex_rules_owner ON regex_rules(owner_kind, owner_id, sort_order);
