import type { Provider } from '@/agent/providers/types';

/**
 * 服务端测试用假 provider：不联网，按章节返回可过门禁的正文与 CHANGES。
 * 章节号从 system 里的 `chapter_id:` 与 user 消息里的目标字数推断，
 * 用于 L2/L4 集成测试（建库 → 建作业 → 跑一章 → 重启后数据仍在）。
 */

export type FakeOptions = {
  /** 每章正文基础句，默认 60 字；按 targetWords 重复到区间内。 */
  sentence?: string;
  /** 目标字数兜底（prompt 里解析不到时用）。 */
  defaultWords?: number;
  /** 注入失败：第 N 章（1 起）抛错。 */
  failAt?: number;
  /** 注入空正文（G008）。 */
  emptyAt?: number;
  /** 每 yield 一次时的回调（测试断言流式与取消）。 */
  onChunk?: () => void;
};

const DEFAULT_SENTENCE = '张三踏进渡口，雨还没停。他摸了摸袖中的玉佩，裂纹比昨日更长。';

export function createFakeProvider(options: FakeOptions = {}): Provider {
  return {
    kind: 'compatible',
    async *stream(request) {
      const system = request.system ?? '';
      const hasCriticTool = (request.tools ?? []).some((tool) => tool.name === 'submit_gate_opinion');
      if (hasCriticTool) {
        const revisionId = /revision_id:\s*(\S+)/.exec(system)?.[1] ?? 'rev_test';
        const alreadySubmitted = request.messages.some((message) => message.role === 'tool');
        if (!alreadySubmitted) {
          yield {
            type: 'tool_call' as const,
            id: 'call_critic_pass',
            name: 'submit_gate_opinion',
            argsRaw: JSON.stringify({ revision_id: revisionId, verdict: 'pass', findings: [] }),
          };
          yield { type: 'done' as const, finishReason: 'tool_calls' as const };
          return;
        }
        yield { type: 'text' as const, delta: '校验通过。' };
        yield { type: 'done' as const, finishReason: 'stop' as const };
        return;
      }
      const planningStage = /当前在做([a-z_]+)阶段/.exec(system)?.[1];
      if (planningStage) {
        const payloads: Record<string, Record<string, unknown>> = {
          story_design: {
            protagonist: {
              name: '沈舟',
              desire: '找回父亲失踪的旧船',
              flaw: '遇事先替别人做决定',
              ability: { rule: '能从物件读到残留情绪', cost: '每次都会失去一小段自己的记忆', ceiling: '最多追溯七天' },
            },
            antagonist: '控制渡口的周家',
            startingSituation: '沈舟回到雨夜中的旧渡口',
            worldBoundary: '没有超自然复活，所有线索都能在现实物件中找到',
            centralQuestion: '父亲那晚究竟把船开去了哪里',
            endingPromise: {
              answer: '父亲主动沉船救人，却被人篡改了记录',
              protagonistChoice: '沈舟公开真相并承担失去记忆的代价',
              requiredSetup: ['旧船票', '七年前的雨夜记录', '父亲留下的钥匙'],
            },
            promises: [
              { kind: 'mainline', title: '查明旧船失踪', description: '沈舟查清父亲和旧船失踪的真相', targetChapter: 80 },
              { kind: 'ending', title: '公开被篡改的记录', description: '结局让沈舟在保住记忆和公开真相之间做出选择', targetChapter: 100 },
              { kind: 'character_arc', title: '停止替别人决定', description: '沈舟学会先询问当事人的选择', targetChapter: 90 },
            ],
          },
          book_route: {
            throughline: '沈舟追查旧船并逐渐发现父亲主动承担了失踪的责任',
            arcs: [{ title: '沈舟的信任弧线', goal: '从独自承担到学会与人合作', fromChapter: 1, toChapter: 100, turns: ['拒绝帮助', '被迫合作', '主动托付'] }],
            volumes: [
              { idx: 1, title: '雨渡', goal: '找到第一条物证', fromChapter: 1, toChapter: 25, conflict: '周家阻止调查', result: '拿到旧船票', hook: '票根上的日期与父亲失踪日相反', foreshadowDuties: ['埋设钥匙与船票'] },
              { idx: 2, title: '旧账', goal: '追查航运记录', fromChapter: 26, toChapter: 50, conflict: '证人失踪', result: '确认记录被改', hook: '篡改者留下熟悉笔迹', foreshadowDuties: ['兑现录音线索'] },
              { idx: 3, title: '沉船', goal: '找到沉船位置', fromChapter: 51, toChapter: 75, conflict: '沈舟记忆持续丢失', result: '找到船体', hook: '舱门从里面锁着', foreshadowDuties: ['回收钥匙'] },
              { idx: 4, title: '回声', goal: '公开真相并选择代价', fromChapter: 76, toChapter: 100, conflict: '周家拿证据威胁', result: '沈舟公开记录', hook: '无', foreshadowDuties: ['兑现录音与公开记录'] },
            ],
            turningPoints: ['确认父亲主动沉船', '发现周家篡改记录', '沈舟选择公开真相'],
          },
          opening_prep: {
            volume: { idx: 1, title: '雨渡', goal: '找到旧船票', conflict: '周家阻止调查', cast: ['沈舟', '周岚'], props: ['钥匙', '旧船票'] },
            chapters: Array.from({ length: 5 }, (_, index) => ({
              idx: index + 1,
              title: `雨渡${index + 1}`,
              goal: `沈舟追查第${index + 1}条线索并付出代价`,
              beats: ['试图进入渡口', '遭周岚阻拦', '用线索换来通行', '发现新的矛盾'],
              pov: '沈舟',
              mustAppear: ['沈舟', '周岚'],
            })),
            openingPromise: '旧船票会指向父亲失踪的反方向',
            firstChapterBlueprint: { goal: '沈舟在雨夜渡口发现钥匙', beats: ['雨中回渡口', '发现门锁被换', '用钥匙打开旧仓库'], entities: [], mustAppear: [], forbidden: [], targetWords: 3000 },
          },
          serialization: {
            volume: { idx: 1, title: '雨渡', goal: '寻找旧船票', conflict: '周家阻止调查', cast: ['沈舟', '周岚'], props: ['钥匙'] },
            chapters: Array.from({ length: 5 }, (_, index) => ({
              idx: index + 1,
              title: `追查${index + 1}`,
              goal: `追查第${index + 1}条线索`,
              beats: ['确认目标', '遭遇阻碍', '做出选择', '得到后果'],
              pov: '沈舟',
              mustAppear: ['沈舟'],
            })),
          },
          volume_review: {
            volume: { idx: 2, title: '旧账', goal: '追查记录', conflict: '证人失踪', cast: ['沈舟'], props: ['录音'] },
            chapters: Array.from({ length: 5 }, (_, index) => ({
              idx: 26 + index,
              title: `旧账${index + 1}`,
              goal: `推进第${index + 1}条证据`,
              beats: ['找到证人', '证人改口', '沈舟选择冒险'],
              pov: '沈舟',
              mustAppear: ['沈舟'],
            })),
          },
          finale: {
            finalChain: [{ idx: 98, title: '沉船', goal: '找到舱内记录', beats: ['潜水', '找到记录', '周家赶来'] }],
            climax: { choice: '沈舟公开记录', cost: '失去父亲最后一段记忆', payoff: '旧船真相被公布' },
            closure: [
              { promiseTitle: '查明旧船失踪', treatment: 'fulfilled', evidencePlan: '第98章公开舱内记录' },
              { promiseTitle: '公开被篡改的记录', treatment: 'fulfilled', evidencePlan: '终章公开记录' },
            ],
            endingSummary: '沈舟公开真相并接受失去记忆的代价',
            risks: [],
          },
        };
        const text = JSON.stringify(payloads[planningStage] ?? { summary: '测试计划' });
        yield { type: 'text' as const, delta: text };
        yield { type: 'done' as const, finishReason: 'stop' as const };
        return;
      }
      const chapterId = /chapter_id: (\S+)/.exec(system)?.[1] ?? 'ch_unknown';
      const userText = request.messages
        .filter((message) => message.role === 'user')
        .map((message) => (message.role === 'user' ? message.content : ''))
        .join('\n');
      const targetWords =
        Number(/目标字数[:：]\s*(\d+)/.exec(userText)?.[1]) || options.defaultWords || 800;
      const idx = Number(/第\s*(\d+)\s*章/.exec(userText)?.[1] ?? 1);

      if (options.failAt === idx) {
        throw new Error(`注入失败：第 ${idx} 章`);
      }

      const sentence = options.sentence ?? DEFAULT_SENTENCE;
      const per = countCjk(sentence);
      const times = Math.max(1, Math.round((targetWords * 0.98) / per));
      const body = options.emptyAt === idx ? '' : sentence.repeat(times);

      // 空集最稳：不引用任何已有实体（服务端作业不预置实体，避免 G005）。
      const changes = {
        chapter_id: chapterId,
        fact_updates: [],
        foreshadow_actions: [],
        new_entities: [],
        conflict_updates: [],
        time_advance: { day: 1 },
      };
      const text = `${body}\n---CHANGES---\n${JSON.stringify(changes)}`;
      options.onChunk?.();
      yield { type: 'text' as const, delta: text };
      yield { type: 'usage' as const, inputTokens: Math.round(targetWords * 2), outputTokens: Math.round(body.length * 0.9) };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  };
}

/** 与 src/lib/text.countWords 同口径：CJK 字 + 拉丁词。 */
function countCjk(text: string): number {
  const cjk = text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  const latin = text.match(/[A-Za-z0-9]+/g)?.length ?? 0;
  return Math.max(1, cjk + latin);
}
