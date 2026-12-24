import { eq } from 'drizzle-orm';
import type { Provider, ProviderConfig } from '@/agent/providers/types';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import { chapterBlueprints, chapters, volumes, works } from '@/db/schema';
import {
  buildOutlinePrompt,
  OUTLINE_SYSTEM,
  parseOutline,
  SHORT_STORY_SYSTEM,
  type Outline,
} from './outlineSchema';

export * from './outlineSchema';

export type OutlineSession = { provider: Provider; config: ProviderConfig; model: string };

async function collectText(
  session: OutlineSession,
  system: string,
  user: string,
  maxTokens: number
): Promise<string> {
  let text = '';
  for await (const event of session.provider.stream(
    {
      model: session.model,
      system,
      messages: [{ role: 'user', content: user }],
      temperature: 0.7,
      maxTokens,
      timeoutMs: 180000,
    },
    session.config
  )) {
    if (event.type === 'text') text += event.delta;
    if (event.type === 'error') throw new Error(event.message);
  }
  return text;
}

/** 生成一段章纲（默认 12 章），只写入还没有正文的章节，不覆盖已落地内容。 */
export async function generateOutlineWithSession(
  db: AppDb,
  workId: string,
  options: { count?: number; session: OutlineSession }
): Promise<{ volumeId: string; outline: Outline; created: number; skipped: number }> {
  const count = Math.min(20, Math.max(1, Math.floor(options.count ?? 12)));
  const workRows = await db.select().from(works).where(eq(works.id, workId)).limit(1);
  const work = workRows[0];
  if (!work) throw new Error('作品不存在');
  const short = Boolean(work.isShort);
  const plannedCount = short ? Math.min(count, 3) : count;

  const existingRows = await db
    .select({ idx: chapters.idx, title: chapters.title, status: chapters.status })
    .from(chapters)
    .where(eq(chapters.workId, workId))
    .orderBy(chapters.idx);
  const startIdx = existingRows.length > 0 ? existingRows[existingRows.length - 1].idx + 1 : 1;

  const prompt = buildOutlinePrompt({
    title: work.title,
    genre: work.genre,
    premise: work.premise,
    protagonist: work.protagonist,
    person: work.narrativePerson,
    voice: work.narrativeVoice,
    styleJson: work.styleJson,
    startIdx,
    count: plannedCount,
    existing: existingRows.map((row) => ({ idx: row.idx, title: row.title })),
    short,
  });
  const raw = await collectText(
    options.session,
    short ? SHORT_STORY_SYSTEM : OUTLINE_SYSTEM,
    prompt,
    4096
  );
  const outline = parseOutline(raw, startIdx, plannedCount);

  const volumeId = await ensureVolume(db, workId, outline.volumeTitle, outline.arcGoal);

  let created = 0;
  let skipped = 0;
  const targetWords = work.targetWordsPerChapter ?? 3000;
  for (const item of outline.chapters) {
    const existed = existingRows.find((row) => row.idx === item.idx);
    if (existed) {
      skipped += 1;
      continue;
    }
    const chapterId = newId('ch');
    const blueprintId = newId('bp');
    await db.insert(chapters).values({
      id: chapterId,
      workId,
      volumeId,
      idx: item.idx,
      title: item.title,
      status: 'blueprint_ready',
    });
    await db.insert(chapterBlueprints).values({
      id: blueprintId,
      chapterId,
      version: 1,
      goal: item.goal,
      sceneBeatsJson: JSON.stringify(item.beats.map((beat, index) => ({ idx: index + 1, beat }))),
      mustAppearJson: '[]',
      targetWords,
      createdAt: Date.now(),
      isActive: 1,
    });
    created += 1;
  }

  return { volumeId, outline, created, skipped };
}

async function ensureVolume(
  db: AppDb,
  workId: string,
  title: string,
  arcGoal: string
): Promise<string> {
  const rows = await db
    .select({ id: volumes.id })
    .from(volumes)
    .where(eq(volumes.workId, workId))
    .limit(1);
  if (rows[0]) {
    await db.update(volumes).set({ arcGoal }).where(eq(volumes.id, rows[0].id));
    return rows[0].id;
  }
  const volumeId = newId('vol');
  await db.insert(volumes).values({
    id: volumeId,
    workId,
    idx: 1,
    title,
    arcGoal,
    state: 'active',
  });
  return volumeId;
}

