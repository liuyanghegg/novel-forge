import { describe, expect, it } from 'vitest';
import {
  buildChatPrompt,
  buildDraftPrompt,
  parseChatReply,
  parseWorkDraft,
  parseWorkStyle,
} from '@/domain/workDraftSchema';
import { createWork, getWork } from '@/db/repos/works';
import { createTestDb } from './helpers/testDb';

describe('buildDraftPrompt', () => {
  it('保留已填字段，只提示补空', () => {
    const prompt = buildDraftPrompt({
      title: '渡口',
      inspiration: '少年替亡父摆渡',
      planChapters: 40,
      narrativePerson: 'first',
      narrativeVoice: 'omniscient',
    });
    expect(prompt).toContain('书名：渡口');
    expect(prompt).toContain('灵感：少年替亡父摆渡');
    expect(prompt).toContain('计划章节数：40');
    expect(prompt).toContain('第一人称');
    expect(prompt).toContain('全知');
    expect(prompt).toContain('输出 JSON');
  });

  it('没给任何信息时也要能生成请求', () => {
    const prompt = buildDraftPrompt({});
    expect(prompt).toContain('已给信息');
    expect(prompt).toContain('输出 JSON');
  });
});

describe('parseWorkDraft', () => {
  it('解析完整 JSON', () => {
    const draft = parseWorkDraft(
      JSON.stringify({
        title: '渡口夜航',
        genre: '悬疑',
        inspiration: '替亡父摆渡的少年遇见不该存在的乘客',
        protagonist: '阿渡，十九岁船工',
        premise: '想查清父亲死因，被摆渡规矩拦住',
        planChapters: 48,
        targetWords: 2600,
        narrativePerson: 'first',
        narrativeVoice: 'limited',
        hardRules: ['夜里不摆渡无名客', '船不靠无灯岸'],
      })
    );
    expect(draft.title).toBe('渡口夜航');
    expect(draft.planChapters).toBe(48);
    expect(draft.targetWords).toBe(2600);
    expect(draft.narrativePerson).toBe('first');
    expect(draft.hardRules).toHaveLength(2);
  });

  it('缺字段时用 fallback 与默认值', () => {
    const draft = parseWorkDraft('{}', { title: '已有书名', genre: '古风' });
    expect(draft.title).toBe('已有书名');
    expect(draft.genre).toBe('古风');
    expect(draft.planChapters).toBe(60);
    expect(draft.targetWords).toBe(3000);
    expect(draft.narrativePerson).toBe('third');
  });

  it('非法输出不抛错，回退 fallback', () => {
    const draft = parseWorkDraft('模型胡言乱语', { inspiration: '一点灵感' });
    expect(draft.inspiration).toBe('一点灵感');
    expect(draft.title).toBe('未命名作品');
  });

  it('代码块包裹也能提取', () => {
    const draft = parseWorkDraft('```json\n{"title":"雨中渡","planChapters":"30"}\n```');
    expect(draft.title).toBe('雨中渡');
    expect(draft.planChapters).toBe(30);
  });
});

describe('parseWorkStyle', () => {
  it('解析风格字段并过滤空 taboos', () => {
    const style = parseWorkStyle(
      JSON.stringify({
        tone: '冷峻克制',
        sentence: '短句为主，少用形容词',
        dialogue: '对话不带说明，靠动作承接',
        imagery: '雨、石阶、旧木',
        taboos: ['', '不要排比', 3],
        summary: '冷静的白描',
      })
    );
    expect(style.tone).toBe('冷峻克制');
    expect(style.taboos).toEqual(['不要排比']);
    expect(style.summary).toBe('冷静的白描');
  });

  it('非法输出返回空风格而不是抛错', () => {
    const style = parseWorkStyle('没法解析');
    expect(style.tone).toBe('');
    expect(style.taboos).toEqual([]);
  });
});

describe('对话式建档', () => {
  it('提示词包含对话历史与当前设定', () => {
    const prompt = buildChatPrompt(
      [{ role: 'user', content: '我想写一个渡口的故事' }],
      { title: '夜渡' }
    );
    expect(prompt).toContain('我想写一个渡口的故事');
    expect(prompt).toContain('书名：夜渡');
    expect(prompt).toContain('reply');
  });

  it('解析 reply 与嵌套 draft', () => {
    const result = parseChatReply(
      JSON.stringify({
        reply: '主角叫什么名字？',
        draft: { title: '夜渡', protagonist: '沈舟', planChapters: 40 },
      })
    );
    expect(result.reply).toBe('主角叫什么名字？');
    expect(result.draft.protagonist).toBe('沈舟');
    expect(result.draft.planChapters).toBe(40);
  });

  it('非法输出回退到通用回复与当前设定', () => {
    const result = parseChatReply('胡说八道', { protagonist: '已有主角' });
    expect(result.reply.length).toBeGreaterThan(0);
    expect(result.draft.protagonist).toBe('已有主角');
  });
});

describe('createWork 写入新建字段', () => {
  it('保存主角、人称、视角、章节数与文风', async () => {
    const { db } = await createTestDb();
    const created = await createWork(db, {
      title: '渡口夜航',
      genre: '悬疑',
      premise: '想查清父亲死因',
      protagonist: '阿渡',
      inspiration: '替亡父摆渡的少年',
      planChapters: 48,
      narrativePerson: 'first',
      narrativeVoice: 'omniscient',
      targetWords: 2600,
      hardRules: ['夜里不摆渡无名客'],
      styleJson: JSON.stringify({ tone: '冷峻' }),
    });
    const work = await getWork(db, created.workId);
    expect(work?.protagonist).toBe('阿渡');
    expect(work?.planChapters).toBe(48);
    expect(work?.narrativePerson).toBe('first');
    expect(work?.narrativeVoice).toBe('omniscient');
    expect(work?.targetWordsPerChapter).toBe(2600);
    expect(work?.hardRulesJson).toContain('夜里不摆渡无名客');
    expect(work?.styleJson).toContain('冷峻');
  });
});
describe('JSON 截断容错（maxTokens 打满时）', () => {
  it('输出被截断仍能救出已产出的字段', () => {
    // 模拟 maxTokens 打满：entities 数组写到一半就断了
    const truncated = `{
  "title": "重临矿难前",
  "genre": "现实悬疑",
  "protagonist": "陈砚",
  "planChapters": 60,
  "hardRules": ["重生只此一次", "记忆随时间衰减"],
  "entities": [
    {"name": "陈砚", "kind": "character", "role": "矿区技术员"},
    {"name": "林秀兰", "kind": "character", "role": "矿医"},
    {"name": "赵德`;
    const draft = parseWorkDraft(truncated, {});
    expect(draft.title).toBe('重临矿难前');
    expect(draft.protagonist).toBe('陈砚');
    expect(draft.planChapters).toBe(60);
    expect(draft.hardRules.length).toBeGreaterThanOrEqual(2);
    // 至少救回完整的实体条目
    expect(draft.entities.length).toBeGreaterThanOrEqual(1);
    expect(draft.entities[0].name).toBe('陈砚');
  });

  it('完全无法解析时回退到 fallback 而不是抛错', () => {
    const draft = parseWorkDraft('模型返回了一段完全不是 JSON 的话', { title: '兜底书名', planChapters: 80 });
    expect(draft.title).toBe('兜底书名');
    expect(draft.planChapters).toBe(80);
    expect(Array.isArray(draft.entities)).toBe(true);
  });
});
