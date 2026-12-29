CREATE TABLE ui_references (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  aspect TEXT NOT NULL,
  notes TEXT NOT NULL,
  link TEXT NOT NULL,
  image TEXT
);

CREATE INDEX ui_references_file ON ui_references(file_id);
