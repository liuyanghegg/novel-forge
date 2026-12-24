import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import { entities, works } from '@/db/schema';
import { autoWriteChapters } from '@/domain/services/autoWrite';
import { registerCoreTools } from '@/agent/tools/defs';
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

/** 一章登记 7 个新实体：会超过重量门禁 H002 的上限（5）。 */
function overloadedProvider(): Provider {
  const names = ['甲', '乙', '丙', '丁', '戊', '己', '庚'];
  const changes = {
    chapter_id: 'ignored',
    fact_updates: [],
    foreshadow_actions: [],
    new_entities: names.map((name, index) => ({
      temp_id: `tmp_${index}`,
      kind: 'character',
      name,
    })),
    conflict_updates: [],
    time_advance: { day: 1 },
  };
  return {
    kind: 'compatible',
    async *stream(request) {
      // chapter_id 必须与当前章一致，从 system 上下文里取。
      const matched = /chapter_id:\s*(\S+)/.exec(request.system ?? '');
      const chapterId = matched?.[1] ?? 'ignored';
      const payload = { ...changes, chapter_id: chapterId };
      yield { type: 'text' as const, delta: `${BODY}\n---CHANGES---\n${JSON.stringify(payload)}` };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  };
}

describe('autoWrite 生成契约连续失败', () => {
  it('同一章自动收紧并重排，耗尽轮次后才停下，坏稿不落地', async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_blk',
      title: '门禁',
      hardRulesJson: '[]',
      targetWordsPerChapter: 300,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(entities).values({
      id: 'ent_lead',
      workId: 'w_blk',
      kind: 'character',
      name: '沈舟',
      isCanonical: 1,
    });

    const progress: string[] = [];
    const result = await autoWriteChapters({
      db,
      workId: 'w_blk',
      count: 2,
      provider: overloadedProvider(),
      providerConfig: { apiKey: 'test' },
      model: 'test-model',
      ask: async () => true,
      rulebook: RULEBOOK,
      planFirst: false,
      autoRepairRounds: 2,
      onProgress: (message) => progress.push(message),
    });

    expect(result.stoppedReason).toBe('rejected');
    expect(result.chapters).toHaveLength(1);
    expect(result.chapters[0].status).toBe('rejected');
    expect(result.chapters[0].failure ?? '').toMatch(/H002/);
    expect(progress.some((line) => line.includes('自动收敛'))).toBe(true);
  });
});
