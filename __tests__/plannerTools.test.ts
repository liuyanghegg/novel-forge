import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { listForeshadowsTool } from '@/agent/tools/defs/listForeshadows';
import { readEntityTool } from '@/agent/tools/defs/readEntity';
import { writeBlueprintTool } from '@/agent/tools/defs/writeBlueprint';
import { listToolSpecsForRole } from '@/agent/tools/registry';
import { registerCoreTools } from '@/agent/tools/defs';
import { chapterBlueprints, chapters, entities, entityStates, foreshadows, works } from '@/db/schema';
import type { AppDb } from '@/db/client';
import { createTestDb } from './helpers/testDb';

async function setup(): Promise<AppDb> {
  registerCoreTools();
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_1',
    title: '测试书',
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(chapters).values([
    { id: 'ch_1', workId: 'w_1', idx: 1, title: '第1章' },
    { id: 'ch_3', workId: 'w_1', idx: 3, title: '第3章' },
  ]);
  await db.insert(entities).values([
    {
      id: 'ent_zhang',
      workId: 'w_1',
      kind: 'character',
      name: '张三',
      aliasesJson: '["三哥"]',
      profileJson: '{"desire":"赎回家宅","fear":"再被赶上船"}',
      isCanonical: 1,
    },
    { id: 'ent_li', workId: 'w_1', kind: 'character', name: '李四', isCanonical: 1 },
  ]);
  await db.insert(entityStates).values([
    {
      id: 's_1',
      entityId: 'ent_zhang',
      dim: 'state',
      field: 'location',
      valueJson: '"码头"',
      chapterIdx: 1,
      updatedAt: 1,
    },
    {
      id: 's_2',
      entityId: 'ent_zhang',
      dim: 'state',
      field: 'location',
      valueJson: '"渡口茶棚"',
      chapterIdx: 3,
      updatedAt: 3,
    },
    {
      id: 's_3',
      entityId: 'ent_zhang',
      dim: 'relation',
      field: 'ent_li',
      valueJson: '"互相试探"',
      chapterIdx: 2,
      updatedAt: 2,
    },
  ]);
  await db.insert(foreshadows).values([
    { id: 'fs_1', workId: 'w_1', code: 'FS-001', tier: 1, status: 'open', setupChapterIdx: 1 },
    { id: 'fs_2', workId: 'w_1', code: 'FS-002', tier: 2, status: 'paid', setupChapterIdx: 1, payoffChapterIdx: 3 },
    { id: 'fs_3', workId: 'w_1', code: 'FS-003', tier: 3, status: 'dropped' },
  ]);
  return db;
}

const ctx = (db: AppDb) => ({ db, workId: 'w_1', chapterId: 'ch_3', role: 'planner' as const, now: () => 9_999 });

describe('read_entity', () => {
  it('按 id 读取档案与最新状态，历史按章倒序', async () => {
    const db = await setup();
    const result = (await readEntityTool.execute({ entity_id: 'ent_zhang' }, ctx(db))) as {
      name: string;
      profile: Record<string, unknown>;
      states: { dim: string; field: string; value: unknown; chapter_idx: number }[];
      history: unknown[];
    };

    expect(result.name).toBe('张三');
    expect(result.profile).toMatchObject({ desire: '赎回家宅' });
    const location = result.states.find((state) => state.field === 'location');
    expect(location?.value).toBe('渡口茶棚');
    expect(location?.chapter_idx).toBe(3);
    expect(result.history).toHaveLength(3);
  });

  it('按名称读取', async () => {
    const db = await setup();
    const result = (await readEntityTool.execute({ name: '李四' }, ctx(db))) as { id: string };
    expect(result.id).toBe('ent_li');
  });

  it('不存在的实体直接报错', async () => {
    const db = await setup();
    await expect(readEntityTool.execute({ entity_id: 'ent_missing' }, ctx(db))).rejects.toThrow();
  });
});

describe('list_foreshadows', () => {
  it('默认只给未回收', async () => {
    const db = await setup();
    const result = (await listForeshadowsTool.execute({}, ctx(db))) as {
      total: number;
      foreshadows: { code: string }[];
    };
    expect(result.total).toBe(1);
    expect(result.foreshadows[0].code).toBe('FS-001');
  });

  it('status=all 返回全部', async () => {
    const db = await setup();
    const result = (await listForeshadowsTool.execute({ status: 'all' }, ctx(db))) as { total: number };
    expect(result.total).toBe(3);
  });
});

describe('write_blueprint', () => {
  it('版本递增，旧版本置为 inactive', async () => {
    const db = await setup();
    const first = (await writeBlueprintTool.execute(
      {
        goal: '张三在渡口落脚',
        scene_beats: [{ beat: '雨中到渡口' }, { beat: '接下摆渡活' }, { beat: '夜里听见旧案传闻' }],
        must_appear: ['ent_zhang'],
        pov_entity_id: 'ent_zhang',
        target_words: 1200,
      },
      ctx(db)
    )) as { version: number; blueprint_id: string };

    const second = (await writeBlueprintTool.execute(
      {
        goal: '张三追查旧案',
        scene_beats: [{ beat: '找老船工问话' }],
        target_words: 1500,
      },
      ctx(db)
    )) as { version: number };

    expect(first.version).toBe(1);
    expect(second.version).toBe(2);

    const rows = await db
      .select()
      .from(chapterBlueprints)
      .where(and(eq(chapterBlueprints.chapterId, 'ch_3'), eq(chapterBlueprints.isActive, 1)));
    expect(rows).toHaveLength(1);
    expect(rows[0].version).toBe(2);
    expect(rows[0].goal).toBe('张三追查旧案');
  });

  it('无法解析的必须出场名称降级为 dropped，不阻断蓝图', async () => {
    const db = await setup();
    const result = (await writeBlueprintTool.execute(
      {
        goal: '带未登记名称的蓝图',
        scene_beats: [{ beat: '空' }],
        must_appear: ['ent_missing'],
      },
      ctx(db)
    )) as { dropped_must_appear: string[] };
    expect(result.dropped_must_appear).toContain('ent_missing');
    const rows = await db
      .select()
      .from(chapterBlueprints)
      .where(and(eq(chapterBlueprints.chapterId, 'ch_3'), eq(chapterBlueprints.isActive, 1)));
    expect(rows[0]?.mustAppearJson).toBe('[]');
  });

  it('entity_plan 的专业档案会写入实体，并只补已有档案缺失的字段', async () => {
    const db = await setup();
    await writeBlueprintTool.execute(
      {
        goal: '给人物补专业档案',
        scene_beats: [{ beat: '沈舟第一次出场' }, { beat: '旁人看见他的手' }, { beat: '留下外貌线索' }],
        entity_plan: [
          {
            name: 'ent_zhang',
            kind: 'character',
            role: '摆渡人',
            change: '接下一趟夜渡',
            profile: {
              identity: '被覆盖的新身份',
              appearance: '右手虎口有旧疤',
              personality: '嘴硬心软',
              desire: '找回父亲',
              voice: '短句，少解释',
            },
          },
          {
            name: '新船工',
            kind: 'character',
            role: '知情配角',
            change: '说出旧船编号',
            profile: {
              appearance: '黑瘦，左眉有断口',
              personality: '谨慎怕事',
              voice: '说话总先压低声音',
            },
          },
        ],
      },
      ctx(db)
    );
    const existing = await db.select().from(entities).where(eq(entities.name, '张三'));
    const profile = JSON.parse(existing[0].profileJson ?? '{}') as Record<string, unknown>;
    expect(profile.identity).toBe('被覆盖的新身份');
    expect(profile.desire).toBe('赎回家宅');
    expect(profile.appearance).toBe('右手虎口有旧疤');
    expect(profile.personality).toBe('嘴硬心软');
    expect(profile.voice).toBe('短句，少解释');

    const created = await db.select().from(entities).where(eq(entities.name, '新船工'));
    const newProfile = JSON.parse(created[0].profileJson ?? '{}') as Record<string, unknown>;
    expect(newProfile.appearance).toBe('黑瘦，左眉有断口');
    expect(newProfile.personality).toBe('谨慎怕事');
    expect(newProfile.voice).toBe('说话总先压低声音');
  });

  it('entity_plan 使用既有别名时归并到原实体，不另建重复档案', async () => {
    const db = await setup();
    const before = await db.select().from(entities).where(eq(entities.workId, 'w_1'));
    await writeBlueprintTool.execute(
      {
        goal: '别名归并',
        scene_beats: [{ beat: '三哥到渡口' }, { beat: '三哥接活' }, { beat: '三哥离开' }],
        entity_plan: [{ name: '三哥', kind: 'character', role: '摆渡人', change: '接活' }],
        must_appear: ['三哥'],
      },
      ctx(db)
    );
    const after = await db.select().from(entities).where(eq(entities.workId, 'w_1'));
    expect(after.length).toBe(before.length);
    const rows = await db
      .select()
      .from(chapterBlueprints)
      .where(and(eq(chapterBlueprints.chapterId, 'ch_3'), eq(chapterBlueprints.isActive, 1)));
    expect(rows[0]?.mustAppearJson).toContain('ent_zhang');
  });
});

describe('角色可见工具', () => {
  it('规划者能看到三个新工具', () => {
    registerCoreTools();
    const names = listToolSpecsForRole('planner').map((spec) => spec.name);
    expect(names).toContain('read_entity');
    expect(names).toContain('list_foreshadows');
    expect(names).toContain('write_blueprint');
  });

  it('写手能看到 read_entity，但看不到 write_blueprint', () => {
    registerCoreTools();
    const names = listToolSpecsForRole('writer').map((spec) => spec.name);
    expect(names).toContain('read_entity');
    expect(names).not.toContain('write_blueprint');
  });
});
