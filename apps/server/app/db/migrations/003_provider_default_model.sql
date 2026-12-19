-- 003: remember which model a provider was created with, so a new chat can preselect it.
ALTER TABLE providers ADD COLUMN default_model TEXT;
