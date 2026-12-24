import { eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import { entities, works } from '@/db/schema';
import type { ProviderSession } from '@/agent/runtime/session';
import {
  buildGenerateEntitiesPrompt,
  GENERATE_ENTITIES_SYSTEM,
  parseGeneratedEntities,
  type EntityKind,
  type GeneratedEntity,
} from './generateSchema';

async function collectText(
  session: ProviderSession,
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
      temperature: 0.8,
      maxTokens,
      timeoutMs: 120_000,
    },
    session.config
  )) {
    if (event.type === 'text') text += event.delta;
    if (event.type === 'error') throw new Error(event.message);
  }
  return text;
}

/**
 * 设定批量生成（对应天命「素材多选批量，最多 5 个」）：
 * 正文保持逐章生成，设定类（人物/地点/势力/规则等）允许一次多条。
 */
export async function generateEntities(params: {
  db: AppDb;
  workId: string;
  kind: EntityKind;
  count: number;
  hint?: string;
  session: ProviderSession;
}): Promise<GeneratedEntity[]> {
  const count = Math.max(1, Math.min(5, Math.floor(params.count)));
  const workRows = await params.db.select().from(works).where(eq(works.id, params.workId)).limit(1);
  const work = workRows[0];
  if (!work) throw new Error('作品不存在');

  const existingRows = await params.db
    .select({ name: entities.name })
    .from(entities)
    .where(eq(entities.workId, params.workId));
  const existingNames = existingRows.map((row) => row.name);

  let hardRules: string[] = [];
  try {
    const parsed = JSON.parse(work.hardRulesJson ?? '[]');
    if (Array.isArray(parsed)) hardRules = parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    hardRules = [];
  }

  const prompt = buildGenerateEntitiesPrompt({
    kind: params.kind,
    count,
    title: work.title,
    genre: work.genre,
    premise: work.premise,
    protagonist: work.protagonist,
    hardRules,
    existingNames,
    hint: params.hint,
  });

  const raw = await collectText(params.session, GENERATE_ENTITIES_SYSTEM, prompt, 1_500);
  const parsed = parseGeneratedEntities(raw, params.kind, count);
  if (parsed.length === 0) throw new Error('模型没有返回可用条目');

  const existingSet = new Set(existingNames);
  for (const item of parsed) {
    if (existingSet.has(item.name)) continue;
    await params.db.insert(entities).values({
      id: newId('ent'),
      workId: params.workId,
      kind: item.kind,
      name: item.name,
      aliasesJson: '[]',
      profileJson: JSON.stringify(item.profile),
      status: 'active',
      isCanonical: 1,
    });
    existingSet.add(item.name);
  }

  return parsed;
}