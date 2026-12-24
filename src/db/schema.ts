import { integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const works = sqliteTable('works', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  genre: text('genre'),
  premise: text('premise'),
  protagonist: text('protagonist'),
  inspiration: text('inspiration'),
  planChapters: integer('plan_chapters'),
  narrativePerson: text('narrative_person').default('third'),
  narrativeVoice: text('narrative_voice').default('limited'),
  styleSample: text('style_sample'),
  genrePackId: text('genre_pack_id'),
  goal: text('goal'),
  goalPaused: integer('goal_paused').notNull().default(0),
  isShort: integer('is_short').notNull().default(0),
  styleJson: text('style_json'),
  hardRulesJson: text('hard_rules_json'),
  targetWordsPerChapter: integer('target_words_per_chapter').default(3000),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const volumes = sqliteTable('volumes', {
  id: text('id').primaryKey(),
  workId: text('work_id')
    .notNull()
    .references(() => works.id, { onDelete: 'cascade' }),
  idx: integer('idx').notNull(),
  title: text('title'),
  arcGoal: text('arc_goal'),
  summary: text('summary'),
  targetChapters: integer('target_chapters'),
  state: text('state').default('planned'),
});

export const chapters = sqliteTable('chapters', {
  id: text('id').primaryKey(),
  workId: text('work_id')
    .notNull()
    .references(() => works.id, { onDelete: 'cascade' }),
  volumeId: text('volume_id').references(() => volumes.id, { onDelete: 'set null' }),
  idx: integer('idx').notNull(),
  title: text('title'),
  status: text('status').notNull().default('planned'),
  currentRevisionId: text('current_revision_id'),
  canonicalRevisionId: text('canonical_revision_id'),
  wordCount: integer('word_count').default(0),
  landedAt: integer('landed_at'),
  qaPassedAt: integer('qa_passed_at'),
});

export const chapterBlueprints = sqliteTable('chapter_blueprints', {
  id: text('id').primaryKey(),
  chapterId: text('chapter_id')
    .notNull()
    .references(() => chapters.id, { onDelete: 'cascade' }),
  version: integer('version').notNull().default(1),
  goal: text('goal').notNull(),
  sceneBeatsJson: text('scene_beats_json').notNull(),
  mustAppearJson: text('must_appear_json'),
  entitiesJson: text('entities_json'),
  povEntityId: text('pov_entity_id'),
  forbiddenJson: text('forbidden_json'),
  targetWords: integer('target_words'),
  createdAt: integer('created_at').notNull(),
  isActive: integer('is_active').default(1),
});

export const chapterRevisions = sqliteTable('chapter_revisions', {
  id: text('id').primaryKey(),
  chapterId: text('chapter_id')
    .notNull()
    .references(() => chapters.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  content: text('content').notNull(),
  contentHash: text('content_hash').notNull(),
  source: text('source').notNull(),
  parentRevisionId: text('parent_revision_id'),
  changesJson: text('changes_json'),
  gateReportId: text('gate_report_id'),
  aiFlavorHits: integer('ai_flavor_hits'),
  createdAt: integer('created_at').notNull(),
});

export const entities = sqliteTable('entities', {
  id: text('id').primaryKey(),
  workId: text('work_id')
    .notNull()
    .references(() => works.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  aliasesJson: text('aliases_json'),
  profileJson: text('profile_json'),
  status: text('status').default('active'),
  firstChapterIdx: integer('first_chapter_idx'),
  isCanonical: integer('is_canonical').default(1),
});

export const entityStates = sqliteTable('entity_states', {
  id: text('id').primaryKey(),
  entityId: text('entity_id')
    .notNull()
    .references(() => entities.id, { onDelete: 'cascade' }),
  dim: text('dim').notNull(),
  field: text('field').notNull(),
  valueJson: text('value_json').notNull(),
  chapterIdx: integer('chapter_idx').notNull(),
  updatedBy: text('updated_by'),
  updatedAt: integer('updated_at').notNull(),
});

export const factSnapshots = sqliteTable('fact_snapshots', {
  id: text('id').primaryKey(),
  workId: text('work_id')
    .notNull()
    .references(() => works.id, { onDelete: 'cascade' }),
  asOfChapterIdx: integer('as_of_chapter_idx').notNull(),
  asOfChapterId: text('as_of_chapter_id'),
  payloadJson: text('payload_json').notNull(),
  payloadHash: text('payload_hash').notNull(),
  sizeBytes: integer('size_bytes'),
  createdAt: integer('created_at').notNull(),
});

export const changeSets = sqliteTable('change_sets', {
  id: text('id').primaryKey(),
  chapterId: text('chapter_id').notNull(),
  revisionId: text('revision_id'),
  payloadJson: text('payload_json').notNull(),
  appliedOpsJson: text('applied_ops_json'),
  status: text('status').notNull(),
  gateReportId: text('gate_report_id'),
  appliedAt: integer('applied_at'),
});

export const foreshadows = sqliteTable('foreshadows', {
  id: text('id').primaryKey(),
  workId: text('work_id')
    .notNull()
    .references(() => works.id, { onDelete: 'cascade' }),
  code: text('code').notNull(),
  tier: integer('tier').default(2),
  setupChapterIdx: integer('setup_chapter_idx'),
  payoffChapterIdx: integer('payoff_chapter_idx'),
  status: text('status').notNull().default('setup'),
  note: text('note'),
});

export const gateReports = sqliteTable('gate_reports', {
  id: text('id').primaryKey(),
  chapterId: text('chapter_id').notNull(),
  revisionId: text('revision_id'),
  phase: text('phase').notNull(),
  passed: integer('passed').notNull(),
  failuresJson: text('failures_json'),
  metricsJson: text('metrics_json'),
  createdAt: integer('created_at').notNull(),
});

export const qaJobs = sqliteTable('qa_jobs', {
  id: text('id').primaryKey(),
  workId: text('work_id').notNull(),
  chapterId: text('chapter_id').notNull(),
  kind: text('kind').notNull(),
  status: text('status').notNull().default('queued'),
  attempts: integer('attempts').default(0),
  payloadJson: text('payload_json'),
  resultJson: text('result_json'),
  createdAt: integer('created_at'),
  finishedAt: integer('finished_at'),
});

export const checkpoints = sqliteTable('checkpoints', {
  id: text('id').primaryKey(),
  workId: text('work_id').notNull(),
  chapterId: text('chapter_id'),
  chapterIdx: integer('chapter_idx'),
  kind: text('kind').notNull(),
  label: text('label'),
  fileUri: text('file_uri').notNull(),
  rowCountsJson: text('row_counts_json'),
  sizeBytes: integer('size_bytes'),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at'),
});

export const toolPolicies = sqliteTable('tool_policies', {
  toolName: text('tool_name').primaryKey(),
  mode: text('mode').notNull().default('ask'),
  scope: text('scope').notNull().default('global'),
  updatedAt: integer('updated_at'),
});

export const toolCalls = sqliteTable('tool_calls', {
  id: text('id').primaryKey(),
  sessionId: text('session_id'),
  role: text('role'),
  toolName: text('tool_name').notNull(),
  argsJson: text('args_json'),
  resultJson: text('result_json'),
  decision: text('decision'),
  status: text('status'),
  durationMs: integer('duration_ms'),
  error: text('error'),
  createdAt: integer('created_at'),
});

export const pipelineRuns = sqliteTable('pipeline_runs', {
  id: text('id').primaryKey(),
  chapterId: text('chapter_id').notNull(),
  stage: text('stage').notNull(),
  attempt: integer('attempt').default(0),
  status: text('status').notNull(),
  inputManifestJson: text('input_manifest_json'),
  inputHash: text('input_hash'),
  errorJson: text('error_json'),
  startedAt: integer('started_at'),
  finishedAt: integer('finished_at'),
});

export const exemptions = sqliteTable(
  'exemptions',
  {
    id: text('id').primaryKey(),
    workId: text('work_id')
      .notNull()
      .references(() => works.id, { onDelete: 'cascade' }),
    signature: text('signature').notNull(),
    code: text('code').notNull(),
    field: text('field'),
    reason: text('reason').notNull(),
    chapterFrom: integer('chapter_from'),
    chapterTo: integer('chapter_to'),
    createdAt: integer('created_at').notNull(),
    revokedAt: integer('revoked_at'),
  },
  (table) => [uniqueIndex('idx_exemptions_signature').on(table.workId, table.signature)]
);

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  workId: text('work_id'),
  chapterId: text('chapter_id'),
  role: text('role'),
  providerId: text('provider_id'),
  model: text('model'),
  inputTokens: integer('input_tokens').default(0),
  outputTokens: integer('output_tokens').default(0),
  createdAt: integer('created_at'),
  updatedAt: integer('updated_at'),
});

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull(),
  seq: integer('seq').notNull(),
  role: text('role').notNull(),
  content: text('content'),
  toolCallsJson: text('tool_calls_json'),
  toolCallId: text('tool_call_id'),
  createdAt: integer('created_at'),
});

export const notes = sqliteTable('notes', {
  id: text('id').primaryKey(),
  workId: text('work_id').notNull(),
  scope: text('scope').notNull(),
  refId: text('ref_id'),
  level: text('level').notNull(),
  content: text('content').notNull(),
  tagsJson: text('tags_json'),
  chapterIdx: integer('chapter_idx'),
  createdAt: integer('created_at'),
});

export const workStates = sqliteTable('work_states', {
  id: text('id').primaryKey(),
  workId: text('work_id').notNull(),
  key: text('key').notNull(),
  valueJson: text('value_json').notNull(),
  chapterIdx: integer('chapter_idx').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const chapterCosts = sqliteTable('chapter_costs', {
  id: text('id').primaryKey(),
  workId: text('work_id').notNull(),
  chapterId: text('chapter_id').notNull(),
  chapterIdx: integer('chapter_idx').notNull(),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  attempts: integer('attempts').notNull().default(1),
  durationMs: integer('duration_ms').notNull().default(0),
  /** 1 表示上游未上报 usage 或明显偏低，tokens 由字数估算。 */
  tokensEstimated: integer('tokens_estimated').notNull().default(0),
  createdAt: integer('created_at').notNull(),
});

export const providers = sqliteTable('providers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  kind: text('kind').notNull(),
  baseUrl: text('base_url'),
  model: text('model').notNull(),
  contextWindow: integer('context_window'),
  maxOutputTokens: integer('max_output_tokens'),
  roleModelsJson: text('role_models_json'),
  isActive: integer('is_active').default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const promptFiles = sqliteTable(
  'prompt_files',
  {
    role: text('role').notNull(),
    version: integer('version').notNull(),
    content: text('content').notNull(),
    isActive: integer('is_active').default(1),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.role, table.version] })]
);

// 写作 Skill：导入的提示词包，按阶段（planner/writer/critic/polisher）绑定，追加到该阶段提示词。
export const workSkills = sqliteTable('work_skills', {
  id: text('id').primaryKey(),
  workId: text('work_id').notNull(),
  name: text('name').notNull(),
  role: text('role').notNull(),
  content: text('content').notNull(),
  enabled: integer('enabled').notNull().default(1),
  createdAt: integer('created_at').notNull(),
});

// 结构化反 AI 规则：用户可管理；启用的规则追加到 writer/critic/polisher 提示词并用于本地检测。
export const antiAiRules = sqliteTable('anti_ai_rules', {
  id: text('id').primaryKey(),
  workId: text('work_id').notNull(),
  name: text('name').notNull(),
  avoid: text('avoid').notNull(),
  fixHint: text('fix_hint').notNull().default(''),
  kind: text('kind').notNull().default('word'),
  enabled: integer('enabled').notNull().default(1),
  createdAt: integer('created_at').notNull(),
});

export const workflowInstances = sqliteTable('workflow_instances', {
  id: text('id').primaryKey(),
  workId: text('work_id')
    .notNull()
    .references(() => works.id, { onDelete: 'cascade' }),
  stage: text('stage').notNull(),
  status: text('status').notNull(),
  blockersJson: text('blockers_json'),
  nextAction: text('next_action'),
  updatedAt: integer('updated_at').notNull(),
});

export const creationPlans = sqliteTable('creation_plans', {
  id: text('id').primaryKey(),
  workId: text('work_id')
    .notNull()
    .references(() => works.id, { onDelete: 'cascade' }),
  stage: text('stage').notNull(),
  version: integer('version').notNull(),
  status: text('status').notNull(),
  payloadJson: text('payload_json').notNull(),
  evidenceJson: text('evidence_json'),
  baseVersion: integer('base_version'),
  createdAt: integer('created_at').notNull(),
  adoptedAt: integer('adopted_at'),
});

export const storyPromises = sqliteTable('story_promises', {
  id: text('id').primaryKey(),
  workId: text('work_id')
    .notNull()
    .references(() => works.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  targetChapter: integer('target_chapter'),
  status: text('status').notNull().default('open'),
  evidenceJson: text('evidence_json'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const referenceSources = sqliteTable('reference_sources', {
  id: text('id').primaryKey(),
  workId: text('work_id')
    .notNull()
    .references(() => works.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  rights: text('rights').notNull(),
  format: text('format').notNull(),
  contentText: text('content_text'),
  chapterCount: integer('chapter_count').notNull().default(0),
  status: text('status').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const referenceInsights = sqliteTable('reference_insights', {
  id: text('id').primaryKey(),
  workId: text('work_id')
    .notNull()
    .references(() => works.id, { onDelete: 'cascade' }),
  sourceId: text('source_id')
    .notNull()
    .references(() => referenceSources.id, { onDelete: 'cascade' }),
  dimension: text('dimension').notNull(),
  rule: text('rule').notNull(),
  evidenceQuote: text('evidence_quote').notNull(),
  evidenceLocation: text('evidence_location'),
  weight: real('weight').notNull().default(1),
  enabled: integer('enabled').notNull().default(1),
  createdAt: integer('created_at').notNull(),
});

export const decisionPolicies = sqliteTable(
  'decision_policies',
  {
    workId: text('work_id')
      .notNull()
      .references(() => works.id, { onDelete: 'cascade' }),
    step: text('step').notNull(),
    mode: text('mode').notNull().default('auto'),
    timeoutMs: integer('timeout_ms').notNull().default(600000),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.workId, table.step] })]
);

export const changeProposals = sqliteTable('change_proposals', {
  id: text('id').primaryKey(),
  workId: text('work_id')
    .notNull()
    .references(() => works.id, { onDelete: 'cascade' }),
  step: text('step').notNull(),
  chapterId: text('chapter_id'),
  payloadJson: text('payload_json').notNull(),
  baseHash: text('base_hash'),
  status: text('status').notNull().default('pending'),
  deadlineAt: integer('deadline_at'),
  decisionSource: text('decision_source'),
  resultJson: text('result_json'),
  createdAt: integer('created_at').notNull(),
  decidedAt: integer('decided_at'),
});

export const semanticChunks = sqliteTable('semantic_chunks', {
  id: text('id').primaryKey(),
  workId: text('work_id')
    .notNull()
    .references(() => works.id, { onDelete: 'cascade' }),
  scope: text('scope').notNull(),
  sourceId: text('source_id').notNull(),
  sourceKind: text('source_kind').notNull(),
  chapterIdx: integer('chapter_idx'),
  text: text('text').notNull(),
  evidenceJson: text('evidence_json'),
  contentHash: text('content_hash').notNull(),
  embeddingJson: text('embedding_json'),
  embeddingModel: text('embedding_model'),
  version: integer('version').notNull().default(1),
  updatedAt: integer('updated_at').notNull(),
});

export const schema = {
  works,
  volumes,
  chapters,
  chapterBlueprints,
  chapterRevisions,
  entities,
  entityStates,
  factSnapshots,
  changeSets,
  foreshadows,
  gateReports,
  qaJobs,
  checkpoints,
  toolPolicies,
  toolCalls,
  pipelineRuns,
  exemptions,
  sessions,
  messages,
  notes,
  promptFiles,
  workStates,
  workSkills,
  antiAiRules,
  providers,
  chapterCosts,
  workflowInstances,
  creationPlans,
  storyPromises,
  referenceSources,
  referenceInsights,
  decisionPolicies,
  changeProposals,
  semanticChunks,
};
