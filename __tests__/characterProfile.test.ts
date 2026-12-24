import { describe, expect, it } from 'vitest';
import { createCharacter, listCharacters, updateEntityProfile } from '@/db/repos/entities';
import { materializeSnapshot } from '@/domain/services/snapshotWriter';
import { chapters, entityStates, works } from '@/db/schema';
import type { AppDb } from '@/db/client';
import { createTestDb } from './helpers/testDb';

async function setup(): Promise<{ db: AppDb; id: string }> {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_1', title: '测试书', createdAt: 1, updatedAt: 1 });
  await db.insert(chapters).values({
    id: 'ch_1',
    workId: 'w_1',
    idx: 1,
    title: '第1章',
    status: 'canonical',
  });
  const id = await createCharacter(db, 'w_1', '张三');
  return { db, id };
}

describe('角色档案', () => {
  it('档案作为快照默认值进入角色事实', async () => {
    const { db, id } = await setup();
    await updateEntityProfile(db, 'w_1', id, {
      desire: '赎回家宅',
      fear: '再被赶上船',
      voice: '短句，少用成语',
      appearance: '右手虎口有旧疤',
    });

    const { payload } = await materializeSnapshot(db, 'w_1', 1);
    const zhang = payload.characters.find((item) => item.id === id);
    expect(zhang).toMatchObject({
      name: '张三',
      desire: '赎回家宅',
      fear: '再被赶上船',
      voice: '短句，少用成语',
      appearance: '右手虎口有旧疤',
    });
  });

  it('章节写出的状态覆盖档案', async () => {
    const { db, id } = await setup();
    await updateEntityProfile(db, 'w_1', id, { desire: '赎回家宅' });
    await db.insert(entityStates).values({
      id: 's_1',
      entityId: id,
      dim: 'character',
      field: 'desire',
      valueJson: JSON.stringify('想先离开渡口'),
      chapterIdx: 1,
      updatedAt: 2,
    });

    const { payload } = await materializeSnapshot(db, 'w_1', 1);
    expect(payload.characters.find((item) => item.id === id)?.desire).toBe('想先离开渡口');
  });

  it('清空字段会从档案删除', async () => {
    const { db, id } = await setup();
    await updateEntityProfile(db, 'w_1', id, { desire: '赎回家宅', fear: '再被赶上船' });
    await updateEntityProfile(db, 'w_1', id, { desire: '' });

    const rows = await listCharacters(db, 'w_1');
    const profile = JSON.parse(rows[0].profileJson ?? '{}');
    expect(profile.desire).toBeUndefined();
    expect(profile.fear).toBe('再被赶上船');
  });

  it('不能给别的作品的角色写档案', async () => {
    const { db, id } = await setup();
    await expect(updateEntityProfile(db, 'w_other', id, { desire: 'x' })).rejects.toThrow();
  });
});