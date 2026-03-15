-- Context system: persistent living summaries above raw nodes

CREATE TABLE IF NOT EXISTS mb_contexts (
  name TEXT PRIMARY KEY,
  context_type TEXT NOT NULL DEFAULT 'thematic',
  content TEXT NOT NULL DEFAULT '',
  pending_updates JSONB,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  embedding vector(1024),
  last_touched TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mb_contexts_type ON mb_contexts(context_type);
CREATE INDEX IF NOT EXISTS idx_mb_contexts_last_touched ON mb_contexts(last_touched);
CREATE INDEX IF NOT EXISTS idx_mb_contexts_pinned ON mb_contexts(pinned);
CREATE INDEX IF NOT EXISTS idx_mb_contexts_embedding ON mb_contexts USING hnsw (embedding vector_cosine_ops);
