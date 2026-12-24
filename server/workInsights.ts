// 作品只读洞察：参考资料、审稿意见、上下文来源、影响分析、交稿检查、导出。
import { analyzeImpact, describeImpact } from '@/domain/services/impact';
import type { PipelineDb } from './db';
import { NotFound } from './errors';

function chapterExists(db: PipelineDb, workId: string, chapterId: string): boolean {
  return Boolean(db.sqlite.prepare('SELECT id FROM chapters WHERE id = ? AND work_id = ?;').get(chapterId, workId));
}

export function listReferenceFn(db: PipelineDb, _workId: string): { id: string; title: string; chapterIdx: number; content: string }[] {
  const rows = db.sqlite
    .prepare("SELECT id, ref_id, chapter_idx, content FROM notes WHERE scope = 'reference' ORDER BY chapter_idx;")
    .all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    title: String(r.ref_id ?? ''),
    chapterIdx: Number(r.chapter_idx ?? 0),
    content: String(r.content),
  }));
}

export function listGateReportsFn(
  db: PipelineDb,
  workId: string,
  chapterId: string
): { currentRevisionId: string | null; reports: { id: string; phase: string; passed: boolean; revisionId: string; findings: unknown[]; createdAt: number }[] } {
  if (!chapterExists(db, workId, chapterId)) throw new NotFound('章节不存在');
  const ch = db.sqlite.prepare('SELECT current_revision_id AS c FROM chapters WHERE id = ?;').get(chapterId) as { c?: string } | undefined;
  const rows = db.sqlite
    .prepare('SELECT id, phase, passed, revision_id, failures_json, created_at FROM gate_reports WHERE chapter_id = ? ORDER BY created_at DESC LIMIT 20;')
    .all(chapterId) as Record<string, unknown>[];
  const reports = rows.map((r) => {
    let findings: unknown[] = [];
    try {
      findings = JSON.parse(String(r.failures_json ?? '[]'));
    } catch {
      findings = [];
    }
    return {
      id: String(r.id),
      phase: String(r.phase ?? ''),
      passed: Number(r.passed) === 1,
      revisionId: String(r.revision_id ?? ''),
      findings,
      createdAt: Number(r.created_at ?? 0),
    };
  });
  return { currentRevisionId: ch?.c ? String(ch.c) : null, reports };
}

export function getChapterContextSourcesFn(db: PipelineDb, workId: string, chapterId: string): {
  startedAt: number;
  contextTokens: number | null;
  overBudget: boolean;
  dropped: string[];
  snapshotTrimmed: boolean;
  sections: { key: string; tokens: number; included: boolean; truncated: boolean }[];
} | null {
  if (!chapterExists(db, workId, chapterId)) throw new NotFound('章节不存在');
  const row = db.sqlite
    .prepare("SELECT input_manifest_json, started_at FROM pipeline_runs WHERE chapter_id = ? AND stage = 'draft' ORDER BY started_at DESC LIMIT 1;")
    .get(chapterId) as { input_manifest_json?: string; started_at?: number } | undefined;
  if (!row?.input_manifest_json) return null;
  let m: Record<string, unknown> = {};
  try { m = JSON.parse(row.input_manifest_json) as Record<string, unknown>; } catch { m = {}; }
  return {
    startedAt: Number(row.started_at ?? 0),
    contextTokens: m.contextTokens === undefined ? null : Number(m.contextTokens),
    overBudget: Boolean(m.contextOverBudget),
    dropped: Array.isArray(m.contextDropped) ? (m.contextDropped as string[]) : [],
    snapshotTrimmed: Boolean(m.snapshotTrimmed),
    sections: Array.isArray(m.contextSections)
      ? (m.contextSections as { key: string; tokens: number; included: boolean; truncated: boolean }[])
      : [],
  };
}

export async function analyzeChapterImpactFn(db: PipelineDb, workId: string, chapterId: string): Promise<{
  chapterIdx: number;
  findings: string[];
  count: number;
}> {
  if (!chapterExists(db, workId, chapterId)) throw new NotFound('章节不存在');
  const ch = db.sqlite.prepare('SELECT idx FROM chapters WHERE id = ?;').get(chapterId) as { idx?: number } | undefined;
  const rev = db.sqlite
    .prepare('SELECT changes_json FROM chapter_revisions WHERE chapter_id = ? ORDER BY version DESC LIMIT 1;')
    .get(chapterId) as { changes_json?: string } | undefined;
  let changes: Record<string, unknown> = {};
  try { changes = JSON.parse(rev?.changes_json ?? '{}') as Record<string, unknown>; } catch { changes = {}; }
  const entityIds = new Set<string>();
  const entityNames = new Set<string>();
  const foreshadowCodes = new Set<string>();
  for (const fu of (changes.fact_updates as { entity_id?: string }[] | undefined) ?? []) {
    if (fu?.entity_id) entityIds.add(String(fu.entity_id));
  }
  for (const ne of (changes.new_entities as { temp_id?: string; name?: string }[] | undefined) ?? []) {
    if (ne?.temp_id) entityIds.add(String(ne.temp_id));
    if (ne?.name) entityNames.add(String(ne.name));
  }
  for (const fa of (changes.foreshadow_actions as { code?: string }[] | undefined) ?? []) {
    if (fa?.code) foreshadowCodes.add(String(fa.code));
  }
  const findings = await analyzeImpact(db.db, workId, {
    entityIds: [...entityIds],
    entityNames: [...entityNames],
    foreshadowCodes: [...foreshadowCodes],
    stateChangedAtChapterIdx: ch?.idx,
  });
  return { chapterIdx: Number(ch?.idx ?? 0), findings: findings.map((f) => describeImpact(f)), count: findings.length };
}

export function analyzeSubmissionFn(db: PipelineDb, workId: string): {
  ready: boolean;
  issues: { level: 'error' | 'warn' | 'info'; message: string }[];
  reader: {
    chapters: number;
    canonical: number;
    weakEndings: number[];
    delight: { count: number; samples: string[] };
    poison: { count: number; samples: string[] };
    sensitive: { count: number; samples: string[] };
  };
} {
  const work = db.sqlite.prepare('SELECT target_words_per_chapter AS target_words FROM works WHERE id = ?;').get(workId) as { target_words?: number } | undefined;
  const target = Number(work?.target_words ?? 1000);
  const rows = db.sqlite
    .prepare('SELECT id, idx, title, status, word_count FROM chapters ORDER BY idx;')
    .all() as Record<string, unknown>[];
  const issues: { level: 'error' | 'warn' | 'info'; message: string }[] = [];
  const weakEndings: number[] = [];
  const DELIGHT = ['打脸', '反转', '碾压', '震惊', '哗然', '逆袭', '暴富', '突破', '秒杀', '翻身', '跪地', '求饶', '一巴掌', '惊呼', '亮瞎'];
  const POISON = ['降智', '强行', '圣母', '尴尬', '水字数', '凑字', '俗套', '无脑'];
  const SENSITIVE = ['色情', '血腥', '自杀', '赌博', '毒品', '暴力'];
  const SUSPENSE = ['？', '?', '忽然', '突然', '竟', '却', '没想到', '就在这时', '然而', '原来'];
  const delightSamples: string[] = [];
  const poisonSamples: string[] = [];
  const sensitiveSamples: string[] = [];
  let delight = 0;
  let poison = 0;
  let sensitive = 0;
  let canonical = 0;
  const countHit = (text: string, key: string) => (key ? text.split(key).length - 1 : 0);
  for (const ch of rows) {
    const idx = Number(ch.idx ?? 0);
    const status = String(ch.status ?? '');
    const words = Number(ch.word_count ?? 0);
    const rev = db.sqlite
      .prepare('SELECT content FROM chapter_revisions WHERE chapter_id = ? ORDER BY version DESC LIMIT 1;')
      .get(String(ch.id)) as { content?: string } | undefined;
    const content = rev?.content ?? '';
    if (status === 'canonical') {
      canonical += 1;
      if (words < target * 0.6) issues.push({ level: 'warn', message: `第${idx}章字数偏少（${words}/${target}）` });
      const tail = content.trim().slice(-60);
      if (!SUSPENSE.some((k) => tail.includes(k))) weakEndings.push(idx);
      for (const k of DELIGHT) {
        const n = countHit(content, k);
        if (n) { delight += n; if (delightSamples.length < 5) delightSamples.push(`第${idx}章「${k}」`); }
      }
      for (const k of POISON) {
        const n = countHit(content, k);
        if (n) { poison += n; if (poisonSamples.length < 5) poisonSamples.push(`第${idx}章「${k}」`); }
      }
      for (const k of SENSITIVE) {
        const n = countHit(content, k);
        if (n) { sensitive += n; if (sensitiveSamples.length < 5) sensitiveSamples.push(`第${idx}章「${k}」`); }
      }
    } else if (!content) {
      issues.push({ level: 'error', message: `第${idx}章缺少正文（${status || '空'}）` });
    } else {
      issues.push({ level: 'warn', message: `第${idx}章未定稿（${status}）` });
    }
  }
  const fs = db.sqlite
    .prepare("SELECT COUNT(*) AS c FROM foreshadows WHERE status NOT IN ('paid', 'dropped');")
    .get() as { c?: number } | undefined;
  const openFs = Number(fs?.c ?? 0);
  if (openFs > 0) issues.push({ level: 'info', message: `还有 ${openFs} 条伏笔未回收/未放弃` });
  const ready = issues.every((item) => item.level !== 'error');
  return {
    ready,
    issues,
    reader: {
      chapters: rows.length,
      canonical,
      weakEndings,
      delight: { count: delight, samples: delightSamples },
      poison: { count: poison, samples: poisonSamples },
      sensitive: { count: sensitive, samples: sensitiveSamples },
    },
  };
}

export function exportWorkFn(
  db: PipelineDb,
  workId: string,
  opts: { format?: string; fromIdx?: number; toIdx?: number; onlyCanonical?: boolean; includeOutline?: boolean } = {}
): { content: string; filename: string; mime: string } {
  const format = opts.format === 'txt' ? 'txt' : 'md';
  const from = Number.isFinite(opts.fromIdx) ? Number(opts.fromIdx) : 0;
  const to = Number.isFinite(opts.toIdx) ? Number(opts.toIdx) : Number.POSITIVE_INFINITY;
  const work = db.sqlite.prepare('SELECT title FROM works WHERE id = ?;').get(workId) as { title?: string } | undefined;
  const title = String(work?.title ?? '作品');
  const rows = db.sqlite
    .prepare('SELECT id, idx, title, status FROM chapters ORDER BY idx;')
    .all() as Record<string, unknown>[];
  const parts: string[] = [];
  if (format === 'md') parts.push(`# ${title}`, '');
  for (const ch of rows) {
    const idx = Number(ch.idx ?? 0);
    if (idx < from || idx > to) continue;
    if (opts.onlyCanonical && String(ch.status) !== 'canonical') continue;
    const rev = db.sqlite
      .prepare('SELECT content FROM chapter_revisions WHERE chapter_id = ? ORDER BY version DESC LIMIT 1;')
      .get(String(ch.id)) as { content?: string } | undefined;
    if (!rev?.content) continue;
    const heading = `第${idx}章 ${String(ch.title ?? '')}`.trim();
    if (format === 'md') parts.push(`## ${heading}`, '', rev.content, '');
    else parts.push(heading, '', rev.content, '');
  }
  if (opts.includeOutline) {
    const bps = db.sqlite
      .prepare('SELECT goal FROM chapter_blueprints WHERE is_active = 1 ORDER BY chapter_id;')
      .all() as Record<string, unknown>[];
    if (bps.length) {
      parts.push(format === 'md' ? '# 附录 · 章节大纲' : '== 章节大纲 ==', '');
      for (const b of bps) parts.push(`- ${String(b.goal ?? '')}`);
      parts.push('');
    }
    const ents = db.sqlite.prepare('SELECT name, kind FROM entities ORDER BY kind, name;').all() as Record<string, unknown>[];
    if (ents.length) {
      parts.push(format === 'md' ? '## 附录 · 人物与实体' : '== 人物与实体 ==', '');
      for (const e of ents) parts.push(`- ${String(e.name ?? '')}（${String(e.kind ?? '')}）`);
      parts.push('');
    }
  }
  return {
    content: parts.join('\n'),
    filename: `${title}.${format}`,
    mime: format === 'txt' ? 'text/plain; charset=utf-8' : 'text/markdown; charset=utf-8',
  };
}

/** 设定图谱：关系、时间线、人物弧光（基于 entity_states / work_states）。 */
export function storyGraphFn(db: PipelineDb, workId: string): {
  relations: { source: string; field: string; target: string; chapterIdx: number }[];
  timeline: { chapterIdx: number; day: number | null; slot: string | null }[];
  arcs: { entity: string; kind: string; dim: string; field: string; value: string; chapterIdx: number }[];
} {
  const ents = db.sqlite.prepare('SELECT id, name, kind FROM entities WHERE work_id = ?;').all(workId) as { id: string; name: string; kind: string }[];
  const nameById = new Map(ents.map((e) => [e.id, e.name]));
  const kindById = new Map(ents.map((e) => [e.id, e.kind]));
  const states = db.sqlite
    .prepare('SELECT entity_id, dim, field, value_json, chapter_idx FROM entity_states ORDER BY chapter_idx;')
    .all() as { entity_id: string; dim: string; field: string; value_json: string; chapter_idx: number }[];
  const relations: { source: string; field: string; target: string; chapterIdx: number }[] = [];
  const arcs: { entity: string; kind: string; dim: string; field: string; value: string; chapterIdx: number }[] = [];
  for (const s of states) {
    let value: unknown = s.value_json;
    try { value = JSON.parse(s.value_json); } catch { value = s.value_json; }
    const name = nameById.get(s.entity_id) ?? s.entity_id;
    if (s.dim === 'relation') {
      relations.push({ source: name, field: s.field, target: String(value), chapterIdx: Number(s.chapter_idx) });
    }
    arcs.push({ entity: name, kind: kindById.get(s.entity_id) ?? '', dim: s.dim, field: s.field, value: String(value), chapterIdx: Number(s.chapter_idx) });
  }
  const tl = db.sqlite
    .prepare("SELECT chapter_idx, value_json FROM work_states WHERE work_id = ? AND key = 'timeline' ORDER BY chapter_idx;")
    .all(workId) as { chapter_idx: number; value_json: string }[];
  const timeline = tl.map((row) => {
    try {
      const v = JSON.parse(row.value_json) as { day?: number; slot?: string };
      return { chapterIdx: Number(row.chapter_idx), day: v.day ?? null, slot: v.slot ?? null };
    } catch {
      return { chapterIdx: Number(row.chapter_idx), day: null, slot: null };
    }
  });
  return { relations, timeline, arcs };
}
