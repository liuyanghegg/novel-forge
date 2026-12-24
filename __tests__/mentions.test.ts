import { describe, expect, it } from 'vitest';
import { chapters, entities, works } from '@/db/schema';
import { applyMention, extractMentions, matchMentions, mentionQuery } from '@/domain/chat/mentions';
import { resolveMentions } from '@/domain/services/resolveMentions';
import { createTestDb } from './helpers/testDb';

describe('@ 引用', () => {
  it('只识别末尾的 @ 查询词', () => {
    expect(mentionQuery('看看 @沈')).toEqual({ query: '沈', start: 3 });
    expect(mentionQuery('看看@沈舟')).toEqual({ query: '沈舟', start: 2 });
    expect(mentionQuery('邮箱 a@b.com 之后的话')).toBe(null);
    expect(mentionQuery('没有引用')).toBe(null);
  });

  it('按包含匹配并截断到 8 条', () => {
    const candidates = [
      { kind: 'entity' as const, id: '1', label: '沈舟' },
      { kind: 'entity' as const, id: '2', label: '老船工' },
      { kind: 'chapter' as const, id: '3', label: '夜船初渡' },
    ];
    expect(matchMentions('舟', candidates).map((item) => item.label)).toEqual(['沈舟']);
    expect(matchMentions('', candidates)).toHaveLength(3);
  });

  it('替换后保留前面的文字', () => {
    const query = mentionQuery('重写 @夜船');
    expect(query).not.toBe(null);
    if (query) expect(applyMention('重写 @夜船', query, '夜船初渡')).toBe('重写 @夜船初渡 ');
  });

  it('提取所有引用标签', () => {
    expect(extractMentions('@沈舟 和 @老船工 在第 3 章')).toEqual(['沈舟', '老船工']);
    expect(extractMentions('没有引用')).toEqual([]);
  });

  it('空标签列表返回空串', async () => {
    const { db } = await createTestDb();
    expect(await resolveMentions(db, 'w_none', [])).toBe('');
  });

  it('解析实体与章节，缺失项明确标注', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_mt', title: '渡口纪事', createdAt: 1, updatedAt: 1 });
    await db.insert(entities).values({
      id: 'ent_mt',
      workId: 'w_mt',
      kind: 'character',
      name: '沈舟',
      profileJson: JSON.stringify({ 身份: '摆渡人' }),
    });
    await db.insert(chapters).values({
      id: 'c_mt',
      workId: 'w_mt',
      idx: 1,
      title: '夜船初渡',
      status: 'canonical',
    });

    const text = await resolveMentions(db, 'w_mt', ['沈舟', '夜船初渡', '不存在']);
    expect(text).toContain('实体「沈舟」（character）');
    expect(text).toContain('身份：摆渡人');
    expect(text).toContain('章节「夜船初渡」第1章');
    expect(text).toContain('「不存在」：库里没有同名实体或章节');
  });
});