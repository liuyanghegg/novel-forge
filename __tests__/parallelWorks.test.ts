import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { chapters, entities, works } from '@/db/schema';
import { autoWriteChapters } from '@/domain/services/autoWrite';
import { loadLatestSnapshot } from '@/domain/services/snapshot';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { createTestDb } from './helpers/testDb';

const BODY = [
  '沈舟踏进渡口时，雨正下得急。',
  '他把船绳在桩上绕了三圈，指节发白。',
  '江面浮着碎灯，像谁打翻了一盏旧事。',
  '父亲留下的桨靠在墙角，木纹里嵌着黑泥。',
  '岸上茶棚还亮着灯，老板探出头来招呼。',
  '沈舟摇摇头，把斗笠压低。',
  '他知道今夜不该有客。',
  '可船头还是响起了一声轻叩。',
  '他握紧了桨，喉咙发紧。',
  '来人的影子落在水里，没有倒影。',
  '风从江心吹回来，带着腥味。',
  '沈舟想起父亲临终那句话：别问名字。',
  '他把船撑离岸，桨声一下一下。',
  '雾合上来，把渡口盖住了。',
  '他把桨插进水里，船身一沉。',
  '来人裹着湿透的旧袍，脸藏在阴影里。',
  '沈舟没有回头，只问了一句：去哪儿。',
  '对方不答，只把一枚铜钱放在船板上。',
  '铜钱上的字被磨平了，边缘缺了一角。',
  '桨声停了，四下里只剩雨。',
].join('');

function provider(): Provider {
  return {
    kind: 'compatible',
    async *stream(request) {
      const matched = /chapter_id:\s*(\S+)/.exec(request.system ?? '');
      const chapterId = matched?.[1] ?? 'unknown';
      const changes = {
        chapter_id: chapterId,
        fact_updates: [],
        foreshadow_actions: [],
        new_entities: [],
        conflict_updates: [],
        time_advance: {},
      };
      yield { type: 'text' as const, delta: `${BODY}\n---CHANGES---\n${JSON.stringify(changes)}` };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  };
}

describe('多作品并行', () => {
  it('三本书同时连写：章节与快照互不污染', async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    const ids = ['w_p1', 'w_p2', 'w_p3'];
    for (const id of ids) {
      await db.insert(works).values({
        id,
        title: `并行-${id}`,
        hardRulesJson: '[]',
        targetWordsPerChapter: 300,
        createdAt: 1,
        updatedAt: 1,
      });
      await db.insert(entities).values({
        id: `ent_${id}`,
        workId: id,
        kind: 'character',
        name: '沈舟',
        isCanonical: 1,
      });
    }

    const runs = ids.map((workId) =>
      autoWriteChapters({
        db,
        workId,
        count: 2,
        provider: provider(),
        providerConfig: { apiKey: 'test' },
        model: 'scripted',
        ask: async () => true,
        rulebook: RULEBOOK,
        planFirst: false,
      })
    );
    const results = await Promise.all(runs);

    for (const [index, result] of results.entries()) {
      expect(result.stoppedReason).toBe('done');
      expect(result.chapters).toHaveLength(2);
      const workId = ids[index];
      const rows = await db.select().from(chapters).where(eq(chapters.workId, workId));
      expect(rows.map((row) => row.idx).sort()).toEqual([1, 2]);
      const snapshot = await loadLatestSnapshot(db, workId);
      expect(snapshot.asOf).toBe(2);
    }
  });
});