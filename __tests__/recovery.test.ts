import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../src/lib/redact';
import { createTestDb } from './helpers/testDb';
import { dismissInterruptedRuns, findInterruptedRuns, markStaleRunsInterrupted } from '../src/domain/services/recovery';
import { pipelineRuns } from '../src/db/schema';

describe('redactSecrets', () => {
  it('抹掉 OpenAI 风格 Key', () => {
    expect(redactSecrets('key=sk-abcdefgh12345678&x=1')).toBe('key=[redacted]&x=1');
  });

  it('抹掉 Bearer 头', () => {
    expect(redactSecrets('Authorization: Bearer abcdefgh123456')).toBe('Authorization: [redacted]');
  });

  it('抹掉 x-api-key 的值但保留字段名', () => {
    const result = redactSecrets('"x-api-key": "abcdef123456"');
    expect(result).toContain('x-api-key');
    expect(result).not.toContain('abcdef123456');
  });

  it('普通正文不受影响', () => {
    expect(redactSecrets('张三踏进渡口，雨还没停。')).toBe('张三踏进渡口，雨还没停。');
  });
});

describe('断点识别', () => {
  it('running 记录转为 interrupted，可查询也可忽略', async () => {
    const { db } = await createTestDb();
    await db.insert(pipelineRuns).values({
      id: 'run_1',
      chapterId: 'ch_1',
      stage: 'draft',
      attempt: 1,
      status: 'running',
      startedAt: 100,
    });

    const marked = await markStaleRunsInterrupted(db, 'ch_1');
    expect(marked).toBe(1);

    const found = await findInterruptedRuns(db, 'ch_1');
    expect(found).toHaveLength(1);
    expect(found[0].id).toBe('run_1');

    await dismissInterruptedRuns(db, 'ch_1');
    expect(await findInterruptedRuns(db, 'ch_1')).toHaveLength(0);
  });

  it('已完成的 run 不会被改写', async () => {
    const { db } = await createTestDb();
    await db.insert(pipelineRuns).values({
      id: 'run_2',
      chapterId: 'ch_2',
      stage: 'draft',
      status: 'done',
      startedAt: 100,
      finishedAt: 200,
    });

    expect(await markStaleRunsInterrupted(db, 'ch_2')).toBe(0);
    expect(await findInterruptedRuns(db, 'ch_2')).toHaveLength(0);
  });
});