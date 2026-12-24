// 作品内容查找 / 跨作品检索 / 全书替换。
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { openWorkDb } from './db';
import { saveChapterEdit } from '@/domain/services/authorEditor';
import type { DataStore } from './store';

export type SearchMatch = {
  workId: string;
  workTitle: string;
  chapterId: string;
  idx: number;
  title: string;
  count: number;
  excerpt: string;
};

function workIds(store: DataStore, userId: string): string[] {
  const dir = join(store.userRoot(userId), 'works');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
}

export function searchWorks(store: DataStore, userId: string, q: string, opts: { workId?: string } = {}): SearchMatch[] {
  const query = String(q || '').trim();
  if (!query) return [];
  const ids = opts.workId ? [opts.workId] : workIds(store, userId);
  const out: SearchMatch[] = [];
  for (const wid of ids) {
    const path = join(store.userRoot(userId), 'works', wid, 'novel.db');
    if (!existsSync(path)) continue;
    let db;
    try { db = openWorkDb({ path }); } catch { continue; }
    try {
      const w = db.sqlite.prepare('SELECT title FROM works WHERE id = ?;').get(wid) as { title?: string } | undefined;
      const workTitle = String(w?.title ?? wid);
      const chapters = db.sqlite.prepare('SELECT id, idx, title FROM chapters ORDER BY idx;').all() as Record<string, unknown>[];
      for (const ch of chapters) {
        const rev = db.sqlite.prepare('SELECT content FROM chapter_revisions WHERE chapter_id = ? ORDER BY version DESC LIMIT 1;').get(String(ch.id)) as { content?: string } | undefined;
        const content = rev?.content ?? '';
        const count = query ? content.split(query).length - 1 : 0;
        if (count > 0) {
          const i = content.indexOf(query);
          const excerpt = content.slice(Math.max(0, i - 20), i + query.length + 20).replace(/\n/g, ' ');
          out.push({ workId: wid, workTitle, chapterId: String(ch.id), idx: Number(ch.idx), title: String(ch.title ?? ''), count, excerpt });
        }
      }
    } finally {
      db.close();
    }
  }
  return out;
}

export async function replaceInWork(store: DataStore, userId: string, workId: string, find: string, replacement: string): Promise<{ chapters: number; occurrences: number }> {
  const query = String(find ?? '');
  if (!query) throw new Error('查找内容不能为空');
  const path = join(store.userRoot(userId), 'works', workId, 'novel.db');
  if (!existsSync(path)) throw new Error('作品不存在');
  const db = openWorkDb({ path });
  let chapters = 0;
  let occurrences = 0;
  try {
    const chs = db.sqlite.prepare('SELECT id FROM chapters ORDER BY idx;').all() as { id: string }[];
    for (const ch of chs) {
      const rev = db.sqlite.prepare('SELECT content FROM chapter_revisions WHERE chapter_id = ? ORDER BY version DESC LIMIT 1;').get(ch.id) as { content?: string } | undefined;
      const content = rev?.content ?? '';
      const n = content.split(query).length - 1;
      if (n > 0) {
        const next = content.split(query).join(String(replacement ?? ''));
        if (!next.trim()) continue;
        await saveChapterEdit(db.db, { chapterId: ch.id, content: next, source: 'manual-edit' });
        chapters += 1;
        occurrences += n;
      }
    }
  } finally {
    db.close();
  }
  return { chapters, occurrences };
}
