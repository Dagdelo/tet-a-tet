-- tetatet-status D1 schema (D21). Idempotent: deploy.sh applies it on every deploy.
-- samples: one row per cron tick (minute), s = one status letter per component in COMPONENTS order (o ok, d degraded,
-- x down, u unknown). Kept 3 days; daily keeps the per-day counts for the 90-day bars (kept 120 days).
CREATE TABLE IF NOT EXISTS samples (tick INTEGER PRIMARY KEY, s TEXT);
CREATE TABLE IF NOT EXISTS current (
  id INTEGER PRIMARY KEY CHECK (id = 1), last_tick INTEGER NOT NULL, updated INTEGER NOT NULL,
  state TEXT NOT NULL, summary TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS daily (
  day TEXT NOT NULL, comp TEXT NOT NULL, ok INTEGER NOT NULL, degraded INTEGER NOT NULL, down INTEGER NOT NULL,
  unknown INTEGER NOT NULL, PRIMARY KEY (day, comp));
CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, impact TEXT NOT NULL, status TEXT NOT NULL, comps TEXT NOT NULL,
  auto INTEGER NOT NULL, started INTEGER NOT NULL, updated INTEGER NOT NULL, resolved INTEGER);
CREATE INDEX IF NOT EXISTS incidents_status ON incidents (status);
CREATE INDEX IF NOT EXISTS incidents_started ON incidents (started);
CREATE TABLE IF NOT EXISTS incident_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT, incident INTEGER NOT NULL, t INTEGER NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS incident_updates_incident ON incident_updates (incident);
CREATE TABLE IF NOT EXISTS heartbeat (
  id INTEGER PRIMARY KEY CHECK (id = 1), t INTEGER NOT NULL, received INTEGER NOT NULL, ok INTEGER NOT NULL,
  components TEXT NOT NULL, release TEXT);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, dedupe TEXT NOT NULL UNIQUE, title TEXT NOT NULL, body TEXT NOT NULL,
  priority INTEGER NOT NULL, tags TEXT NOT NULL, created INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL, sent_at INTEGER, state TEXT NOT NULL DEFAULT 'pending', error TEXT);
CREATE INDEX IF NOT EXISTS notifications_due ON notifications (state, next_at);
CREATE INDEX IF NOT EXISTS notifications_sent ON notifications (sent_at);
CREATE TABLE IF NOT EXISTS cache (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated INTEGER NOT NULL);
