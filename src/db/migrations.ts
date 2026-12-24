/**
 * 手写迁移：不依赖 drizzle-kit 与 babel inline-import，运行时按版本号顺序执行。
 * 新增表结构时在数组末尾追加 { version: N, sql }，不得修改已发布的条目。
 */
export type Migration = { version: number; sql: string };

const INIT_SQL = `
CREATE TABLE IF NOT EXISTS works (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  genre TEXT,
  premise TEXT,
  style_json TEXT,
  hard_rules_json TEXT,
  target_words_per_chapter INTEGER DEFAULT 3000,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS volumes (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  title TEXT,
  arc_goal TEXT,
  summary TEXT,
  target_chapters INTEGER,
  state TEXT DEFAULT 'planned'
);
CREATE INDEX IF NOT EXISTS idx_volumes_work ON volumes(work_id, idx);

CREATE TABLE IF NOT EXISTS chapters (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  volume_id TEXT REFERENCES volumes(id) ON DELETE SET NULL,
  idx INTEGER NOT NULL,
  title TEXT,
  status TEXT NOT NULL DEFAULT 'planned',
  current_revision_id TEXT,
  canonical_revision_id TEXT,
  word_count INTEGER DEFAULT 0,
  landed_at INTEGER,
  qa_passed_at INTEGER,
  UNIQUE(work_id, idx)
);
CREATE INDEX IF NOT EXISTS idx_chapters_work ON chapters(work_id, idx);
CREATE INDEX IF NOT EXISTS idx_chapters_status ON chapters(work_id, status);

CREATE TABLE IF NOT EXISTS chapter_blueprints (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  goal TEXT NOT NULL,
  scene_beats_json TEXT NOT NULL,
  must_appear_json TEXT,
  pov_entity_id TEXT,
  forbidden_json TEXT,
  target_words INTEGER,
  created_at INTEGER NOT NULL,
  is_active INTEGER DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_blueprints_chapter ON chapter_blueprints(chapter_id, is_active);

CREATE TABLE IF NOT EXISTS chapter_revisions (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source TEXT NOT NULL,
  parent_revision_id TEXT,
  changes_json TEXT,
  gate_report_id TEXT,
  ai_flavor_hits INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE(chapter_id, version)
);
CREATE INDEX IF NOT EXISTS idx_revisions_chapter ON chapter_revisions(chapter_id, version);

CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  aliases_json TEXT,
  profile_json TEXT,
  status TEXT DEFAULT 'active',
  first_chapter_idx INTEGER,
  is_canonical INTEGER DEFAULT 1,
  UNIQUE(work_id, kind, name)
);
CREATE INDEX IF NOT EXISTS idx_entities_work_kind ON entities(work_id, kind);

CREATE TABLE IF NOT EXISTS entity_states (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  dim TEXT NOT NULL,
  field TEXT NOT NULL,
  value_json TEXT NOT NULL,
  chapter_idx INTEGER NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL,
  UNIQUE(entity_id, dim, field)
);
CREATE INDEX IF NOT EXISTS idx_states_entity ON entity_states(entity_id);
CREATE INDEX IF NOT EXISTS idx_states_chapter ON entity_states(chapter_idx);

CREATE TABLE IF NOT EXISTS fact_snapshots (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  as_of_chapter_idx INTEGER NOT NULL,
  as_of_chapter_id TEXT,
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  size_bytes INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE(work_id, as_of_chapter_idx)
);

CREATE TABLE IF NOT EXISTS change_sets (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL,
  revision_id TEXT,
  payload_json TEXT NOT NULL,
  applied_ops_json TEXT,
  status TEXT NOT NULL,
  gate_report_id TEXT,
  applied_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_changesets_chapter ON change_sets(chapter_id, status);

CREATE TABLE IF NOT EXISTS foreshadows (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  tier INTEGER DEFAULT 2,
  setup_chapter_idx INTEGER,
  payoff_chapter_idx INTEGER,
  status TEXT NOT NULL DEFAULT 'setup',
  note TEXT,
  UNIQUE(work_id, code)
);
CREATE INDEX IF NOT EXISTS idx_foreshadows_work ON foreshadows(work_id, status);

CREATE TABLE IF NOT EXISTS gate_reports (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL,
  revision_id TEXT,
  phase TEXT NOT NULL,
  passed INTEGER NOT NULL,
  failures_json TEXT,
  metrics_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gate_chapter ON gate_reports(chapter_id, phase);

CREATE TABLE IF NOT EXISTS qa_jobs (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER DEFAULT 0,
  payload_json TEXT,
  result_json TEXT,
  created_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_qajobs_status ON qa_jobs(status, created_at);

CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL,
  chapter_id TEXT,
  chapter_idx INTEGER,
  kind TEXT NOT NULL,
  label TEXT,
  file_uri TEXT NOT NULL,
  row_counts_json TEXT,
  size_bytes INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_checkpoints_work ON checkpoints(work_id, created_at);

CREATE TABLE IF NOT EXISTS tool_policies (
  tool_name TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'ask',
  scope TEXT NOT NULL DEFAULT 'global',
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS tool_calls (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  role TEXT,
  tool_name TEXT NOT NULL,
  args_json TEXT,
  result_json TEXT,
  decision TEXT,
  status TEXT,
  duration_ms INTEGER,
  error TEXT,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_toolcalls_session ON tool_calls(session_id, created_at);

CREATE TABLE IF NOT EXISTS pipeline_runs (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  attempt INTEGER DEFAULT 0,
  status TEXT NOT NULL,
  error_json TEXT,
  started_at INTEGER,
  finished_at INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  work_id TEXT,
  chapter_id TEXT,
  role TEXT,
  provider_id TEXT,
  model TEXT,
  input_tokens INTEGER DEFAULT 0,
  output_tokens INTEGER DEFAULT 0,
  created_at INTEGER,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT,
  tool_calls_json TEXT,
  tool_call_id TEXT,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, seq);

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  ref_id TEXT,
  level TEXT NOT NULL,
  content TEXT NOT NULL,
  tags_json TEXT,
  chapter_idx INTEGER,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_notes_work ON notes(work_id, scope, level);

CREATE TABLE IF NOT EXISTS prompt_files (
  role TEXT NOT NULL,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  is_active INTEGER DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (role, version)
);
`;

export const MIGRATIONS: Migration[] = [
  { version: 1, sql: INIT_SQL },
  {
    version: 2,
    sql: `
CREATE TABLE IF NOT EXISTS work_states (
  work_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  chapter_idx INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (work_id, key)
);
`,
  },
  {
    version: 3,
    sql: `
CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  base_url TEXT,
  model TEXT NOT NULL,
  is_active INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_providers_active ON providers(is_active);
`,
  },
  {
    version: 4,
    sql: `
CREATE TABLE IF NOT EXISTS work_states_v2 (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  chapter_idx INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT INTO work_states_v2 (id, work_id, key, value_json, chapter_idx, updated_at)
  SELECT 'ws_' || work_id || '_' || key, work_id, key, value_json, chapter_idx, updated_at
  FROM work_states;
DROP TABLE work_states;
ALTER TABLE work_states_v2 RENAME TO work_states;
CREATE INDEX IF NOT EXISTS idx_work_states_lookup ON work_states(work_id, key, chapter_idx);
`,
  },
  {
    version: 5,
    sql: `
CREATE TABLE IF NOT EXISTS entity_states_v2 (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  dim TEXT NOT NULL,
  field TEXT NOT NULL,
  value_json TEXT NOT NULL,
  chapter_idx INTEGER NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);
INSERT INTO entity_states_v2 (id, entity_id, dim, field, value_json, chapter_idx, updated_by, updated_at)
  SELECT id, entity_id, dim, field, value_json, chapter_idx, updated_by, updated_at FROM entity_states;
DROP TABLE entity_states;
ALTER TABLE entity_states_v2 RENAME TO entity_states;
CREATE INDEX IF NOT EXISTS idx_states_entity ON entity_states(entity_id, dim, field, chapter_idx);
CREATE INDEX IF NOT EXISTS idx_states_chapter ON entity_states(chapter_idx);
`,
  },
  {
    version: 6,
    sql: `
CREATE UNIQUE INDEX IF NOT EXISTS idx_states_unique
  ON entity_states(entity_id, dim, field, chapter_idx);
`,
  },
  {
    version: 7,
    sql: `
ALTER TABLE pipeline_runs ADD COLUMN input_manifest_json TEXT;
ALTER TABLE pipeline_runs ADD COLUMN input_hash TEXT;

CREATE TABLE IF NOT EXISTS exemptions (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  signature TEXT NOT NULL,
  code TEXT NOT NULL,
  field TEXT,
  reason TEXT NOT NULL,
  chapter_from INTEGER,
  chapter_to INTEGER,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  UNIQUE(work_id, signature)
);
CREATE INDEX IF NOT EXISTS idx_exemptions_work ON exemptions(work_id, code);
`,
  },
  {
    version: 8,
    sql: `
ALTER TABLE providers ADD COLUMN context_window INTEGER;
ALTER TABLE providers ADD COLUMN max_output_tokens INTEGER;
`,
  },
  {
    version: 9,
    sql: `
ALTER TABLE providers ADD COLUMN role_models_json TEXT;
`,
  },
  {
    version: 10,
    sql: `
ALTER TABLE works ADD COLUMN protagonist TEXT;
ALTER TABLE works ADD COLUMN inspiration TEXT;
ALTER TABLE works ADD COLUMN plan_chapters INTEGER;
ALTER TABLE works ADD COLUMN narrative_person TEXT;
ALTER TABLE works ADD COLUMN narrative_voice TEXT;
ALTER TABLE works ADD COLUMN style_sample TEXT;
`,
  },
  {
    version: 11,
    sql: `
ALTER TABLE chapter_blueprints ADD COLUMN entities_json TEXT;
`,
  },
  {
    version: 12,
    sql: `
ALTER TABLE works ADD COLUMN genre_pack_id TEXT;
`,
  },
  {
    version: 13,
    sql: `
ALTER TABLE works ADD COLUMN goal TEXT;
ALTER TABLE works ADD COLUMN goal_paused INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    version: 14,
    sql: `
ALTER TABLE works ADD COLUMN is_short INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    version: 15,
    sql: `
CREATE TABLE IF NOT EXISTS chapter_costs (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  chapter_idx INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 1,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chapter_costs_work ON chapter_costs(work_id, chapter_idx);
`,
  },
  {
    version: 16,
    sql: `
ALTER TABLE chapter_costs ADD COLUMN tokens_estimated INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    version: 17,
    sql: `
CREATE TABLE IF NOT EXISTS work_skills (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_work_skills_role ON work_skills(work_id, role, enabled);
`,
  },
  {
    version: 18,
    sql: `
CREATE TABLE IF NOT EXISTS anti_ai_rules (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL,
  name TEXT NOT NULL,
  avoid TEXT NOT NULL,
  fix_hint TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'word',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_anti_ai_rules_work ON anti_ai_rules(work_id, enabled);
`,
  },
  {
    version: 19,
    sql: `
CREATE TABLE IF NOT EXISTS workflow_instances (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  status TEXT NOT NULL,
  blockers_json TEXT,
  next_action TEXT,
  updated_at INTEGER NOT NULL,
  UNIQUE(work_id)
);
CREATE INDEX IF NOT EXISTS idx_workflow_stage ON workflow_instances(stage, status);

CREATE TABLE IF NOT EXISTS creation_plans (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  evidence_json TEXT,
  base_version INTEGER,
  created_at INTEGER NOT NULL,
  adopted_at INTEGER,
  UNIQUE(work_id, stage, version)
);
CREATE INDEX IF NOT EXISTS idx_creation_plans_active ON creation_plans(work_id, stage, status);

CREATE TABLE IF NOT EXISTS story_promises (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  target_chapter INTEGER,
  status TEXT NOT NULL DEFAULT 'open',
  evidence_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_story_promises_status ON story_promises(work_id, status, target_chapter);

CREATE TABLE IF NOT EXISTS reference_sources (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  rights TEXT NOT NULL,
  format TEXT NOT NULL,
  content_text TEXT,
  chapter_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reference_sources_work ON reference_sources(work_id, created_at);

CREATE TABLE IF NOT EXISTS reference_insights (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES reference_sources(id) ON DELETE CASCADE,
  dimension TEXT NOT NULL,
  rule TEXT NOT NULL,
  evidence_quote TEXT NOT NULL,
  evidence_location TEXT,
  weight REAL NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reference_insights_dim ON reference_insights(work_id, dimension, enabled);

CREATE TABLE IF NOT EXISTS decision_policies (
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  step TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'auto',
  timeout_ms INTEGER NOT NULL DEFAULT 600000,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(work_id, step)
);

CREATE TABLE IF NOT EXISTS change_proposals (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  step TEXT NOT NULL,
  chapter_id TEXT,
  payload_json TEXT NOT NULL,
  base_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  deadline_at INTEGER,
  decision_source TEXT,
  result_json TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_change_proposals_pending
  ON change_proposals(work_id, status, deadline_at);

CREATE TABLE IF NOT EXISTS semantic_chunks (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  chapter_idx INTEGER,
  text TEXT NOT NULL,
  evidence_json TEXT,
  content_hash TEXT NOT NULL,
  embedding_json TEXT,
  embedding_model TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_semantic_chunks_lookup
  ON semantic_chunks(work_id, scope, source_kind, chapter_idx);
CREATE UNIQUE INDEX IF NOT EXISTS idx_semantic_chunks_source
  ON semantic_chunks(work_id, scope, source_kind, source_id, version);
`,
  },
];

export const DEFAULT_TOOL_POLICIES: { toolName: string; mode: string }[] = [
  { toolName: 'read_work_brief', mode: 'allow' },
  { toolName: 'read_blueprint', mode: 'allow' },
  { toolName: 'read_fact_snapshot', mode: 'allow' },
  { toolName: 'read_prev_chapter_tail', mode: 'allow' },
  { toolName: 'read_digest_chain', mode: 'allow' },
  { toolName: 'read_entity', mode: 'allow' },
  { toolName: 'list_foreshadows', mode: 'allow' },
  { toolName: 'search_notes', mode: 'allow' },
  { toolName: 'read_story_promises', mode: 'allow' },
  { toolName: 'read_reference_rules', mode: 'allow' },
  { toolName: 'search_semantic_context', mode: 'allow' },
  { toolName: 'read_chapter_revision', mode: 'allow' },
  { toolName: 'save_note', mode: 'allow' },
  { toolName: 'submit_gate_opinion', mode: 'allow' },
  { toolName: 'write_blueprint', mode: 'ask' },
  { toolName: 'write_chapter_draft', mode: 'ask' },
  { toolName: 'submit_chapter_output', mode: 'allow' },
  { toolName: 'update_fact', mode: 'ask' },
  { toolName: 'upsert_entity', mode: 'ask' },
  { toolName: 'set_foreshadow', mode: 'ask' },
  { toolName: 'update_work_setting', mode: 'ask' },
  { toolName: 'update_entity_profile', mode: 'ask' },
  { toolName: 'rewrite_chapter', mode: 'ask' },
  { toolName: 'delegate_subagent', mode: 'ask' },
  { toolName: 'commit_chapter', mode: 'deny' },
  { toolName: 'create_checkpoint', mode: 'deny' },
  { toolName: 'restore_checkpoint', mode: 'deny' },
  { toolName: 'rebuild_snapshot', mode: 'deny' },
];
