// 作品导入：拆书参考 / 原稿续写（写入作品库）。
import { saveChapterEdit } from '@/domain/services/authorEditor';
import type { PipelineDb } from './db';
import { BadRequest } from './errors';
import { newServerId } from './ids';
import { splitImportedChapters } from './jobsHelpers';

export async function importChaptersFn(
  db: PipelineDb,
  workId: string,
  input: { mode: 'reference' | 'manuscript'; content: string }
): Promise<{ imported: number; mode: string }> {
  const content = String(input.content ?? '').replace(/\r\n/g, '\n').trim();
  if (!content) throw new BadRequest('导入内容为空');
  const parts = splitImportedChapters(content);
  if (!parts.length) throw new BadRequest('没有解析到章节内容');
  const mode = input.mode === 'reference' ? 'reference' : 'manuscript';
  const now = Date.now();
  if (mode === 'reference') {
    const row = db.sqlite
      .prepare("SELECT COALESCE(MAX(chapter_idx), 0) AS m FROM notes WHERE scope = 'reference';")
      .get() as { m?: number } | undefined;
    let base = Number(row?.m ?? 0);
    for (const p of parts) {
      base += 1;
      const nid = newServerId('note');
      db.sqlite
        .prepare('INSERT INTO notes (id, work_id, scope, ref_id, level, content, tags_json, chapter_idx, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);')
        .run(nid, workId, 'reference', p.title, 'chapter', p.body, JSON.stringify({ imported: true }), base, now);
    }
    return { imported: parts.length, mode };
  }
  const vol = db.sqlite.prepare('SELECT id FROM volumes ORDER BY idx LIMIT 1;').get() as { id?: string } | undefined;
  const volumeId = vol?.id ?? null;
  const row = db.sqlite.prepare('SELECT COALESCE(MAX(idx), 0) AS m FROM chapters;').get() as { m?: number } | undefined;
  let idx = Number(row?.m ?? 0);
  let imported = 0;
  for (const p of parts) {
    idx += 1;
    const chId = newServerId('ch');
    db.sqlite
      .prepare('INSERT INTO chapters (id, work_id, volume_id, idx, title, status, word_count, landed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?);')
      .run(chId, workId, volumeId, idx, p.title, 'planned', 0, now);
    await saveChapterEdit(db.db, { chapterId: chId, content: p.body, source: 'manual-edit' });
    db.sqlite
      .prepare("UPDATE chapters SET status = 'canonical', canonical_revision_id = current_revision_id, qa_passed_at = ? WHERE id = ?;")
      .run(now, chId);
    imported += 1;
  }
  db.sqlite.prepare('UPDATE works SET updated_at = ? WHERE id = ?;').run(now, workId);
  return { imported, mode };
}
