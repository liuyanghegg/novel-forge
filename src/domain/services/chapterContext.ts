import { and, asc, desc, eq, gt, inArray, lt } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import {
  chapterBlueprints,
  chapterRevisions,
  chapters,
  entities,
  entityStates,
  volumes,
  workStates,
  works,
} from '@/db/schema';
import { assembleContext, estimateTokens, type ContextBudgetResult } from '@/agent/runtime/contextBudget';
import { extractPersonName, tailByChars } from '@/lib/text';
import { loadDigestChain } from '@/domain/services/digest';
import { loadLatestSnapshot, emptySnapshot, type SnapshotPayload } from '@/domain/services/snapshot';
import { parseWorkStyle } from '@/domain/workDraftSchema';
import { GENRE_PACKS } from '@/domain/prompts/genrePacks';
import { searchSemanticChunks } from '@/domain/retrieval/semanticIndex';
import { loadReferenceRules } from '@/domain/references/analysis';
import { formatGenerationContract, loadGenerationContract } from '@/domain/pipeline/generationContract';

export type ChapterContextParams = {
  db: AppDb;
  workId: string;
  chapterId: string;
  chapterIdx: number;
  targetWords: number;
  contextWindow?: number;
};

export type ChapterContextResult = ContextBudgetResult & {
  snapshotAsOf: number;
  blueprintId: string | null;
  snapshotTrimmed: boolean;
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function formatBeats(raw: string | null | undefined): string {
  const beats = parseJson<{ idx?: number; beat?: string }[]>(raw, []);
  if (beats.length === 0) return '（未指定）';
  return beats
    .map((beat, index) => `${beat.idx ?? index + 1}. ${beat.beat ?? ''}`)
    .join('\n');
}

/**
 * 只把本章真正要用的事实交给模型：
 * 蓝图指定出场、视角角色、最近五章有状态变化的实体，其余留在库里按需查。
 */
export function selectSnapshotForChapter(
  payload: SnapshotPayload,
  focus: { mustAppear: string[]; povEntityId?: string | null; recentEntityIds: string[] }
): SnapshotPayload {
  const focused = new Set([
    ...focus.mustAppear,
    ...(focus.povEntityId ? [focus.povEntityId] : []),
    ...focus.recentEntityIds,
  ]);

  const characters = payload.characters.filter((item) => focused.has(item.id));
  const factions = payload.factions.filter((item) => focused.has(item.id));
  const items = payload.items.filter(
    (item) => focused.has(item.id) || (item.holder ? focused.has(item.holder) : false)
  );

  return {
    ...payload,
    // 第一章没有近期变化时，至少给几个主要角色，避免模型在真空里写。
    characters: characters.length > 0 ? characters : payload.characters.slice(0, 8),
    factions: factions.length > 0 ? factions : payload.factions.slice(0, 6),
    items,
    registry: payload.registry.filter((item) => focused.has(item.id)),
  };
}

/**
 * 快照按预算降级：先删冲突与前瞻，再删注册表、道具、势力，最后删角色，
 * 但至少保留一个角色，避免模型完全失去事实锚点。
 */
export function trimSnapshotToBudget(
  payload: SnapshotPayload,
  budget: number
): { payload: SnapshotPayload; trimmed: boolean } {
  const text = (value: SnapshotPayload) => JSON.stringify(value, null, 2);
  if (estimateTokens(text(payload)) <= budget) return { payload, trimmed: false };

  const next: SnapshotPayload = {
    ...payload,
    characters: [...payload.characters],
    factions: [...payload.factions],
    items: [...payload.items],
    registry: [...payload.registry],
    foreshadows: [...payload.foreshadows],
    conflicts: [...payload.conflicts],
  };

  const dropOne = (): boolean => {
    if (next.conflicts.length > 0) return next.conflicts.pop() !== undefined;
    if (next.foreshadows.length > 0) return next.foreshadows.pop() !== undefined;
    if (next.registry.length > 1) return next.registry.pop() !== undefined;
    if (next.items.length > 0) return next.items.pop() !== undefined;
    if (next.factions.length > 0) return next.factions.pop() !== undefined;
    if (next.characters.length > 1) return next.characters.pop() !== undefined;
    return false;
  };

  while (estimateTokens(text(next)) > budget && dropOne()) {
    // 逐条降级直至落入快照预算
  }

  return { payload: next, trimmed: true };
}

/** 第一章还没有快照时，用实体表拼一份基线，避免模型在真空里写。 */
async function loadEntityBaseline(db: AppDb, workId: string): Promise<SnapshotPayload> {
  const rows = await db
    .select({
      id: entities.id,
      kind: entities.kind,
      name: entities.name,
      aliasesJson: entities.aliasesJson,
      profileJson: entities.profileJson,
    })
    .from(entities)
    .where(and(eq(entities.workId, workId), eq(entities.isCanonical, 1)))
    .limit(12);

  const payload = emptySnapshot(0);
  for (const row of rows) {
    const aliases = parseJson<string[]>(row.aliasesJson, []);
    const parsed = parseJson<Record<string, unknown>>(row.profileJson, {});
    const details = Object.fromEntries(
      Object.entries(parsed).filter(([key]) => key !== 'summary' && key !== 'plannedChange')
    );
    payload.registry.push({ id: row.id, kind: row.kind, name: row.name, aliases });
    if (row.kind === 'character') {
      payload.characters.push({
        id: row.id,
        name: row.name,
        state: details,
        details,
        desire: typeof details.desire === 'string' ? details.desire : typeof details.欲望 === 'string' ? details.欲望 : undefined,
        fear: typeof details.fear === 'string' ? details.fear : typeof details.恐惧 === 'string' ? details.恐惧 : undefined,
        voice:
          typeof details.voice === 'string'
            ? details.voice
            : typeof details.speechStyle === 'string'
              ? details.speechStyle
              : typeof details.说话方式 === 'string'
                ? details.说话方式
                : undefined,
        appearance:
          typeof details.appearance === 'string'
            ? details.appearance
            : typeof details.外貌 === 'string'
              ? details.外貌
              : undefined,
      });
    } else if (row.kind === 'faction') {
      payload.factions.push({ id: row.id, name: row.name, details });
    } else if (row.kind === 'item') {
      payload.items.push({ id: row.id, name: row.name, details });
    } else if (row.kind === 'location') {
      payload.locations.push({ id: row.id, name: row.name, details });
    } else if (row.kind === 'secret') {
      payload.secrets.push({ id: row.id, name: row.name, details });
    } else if (row.kind === 'conflict') {
      payload.conflicts.push({ id: row.id, name: row.name, status: '进行中', details });
    } else if (row.kind === 'event') {
      payload.events.push({ id: row.id, name: row.name, details });
    } else if (row.kind === 'oath') {
      payload.oaths.push({ id: row.id, name: row.name, details });
    }
  }
  return payload;
}

export async function buildChapterContext(
  params: ChapterContextParams
): Promise<ChapterContextResult> {
  const { db, workId, chapterId, chapterIdx, targetWords } = params;
  const contextWindow = params.contextWindow ?? 32_000;

  const workRows = await db
    .select({
      title: works.title,
      hardRulesJson: works.hardRulesJson,
      genrePackId: works.genrePackId,
      protagonist: works.protagonist,
      narrativePerson: works.narrativePerson,
      narrativeVoice: works.narrativeVoice,
      styleJson: works.styleJson,
    })
    .from(works)
    .where(eq(works.id, workId))
    .limit(1);

  const blueprintRows = await db
    .select()
    .from(chapterBlueprints)
    .where(and(eq(chapterBlueprints.chapterId, chapterId), eq(chapterBlueprints.isActive, 1)))
    .orderBy(desc(chapterBlueprints.version))
    .limit(1);
  const blueprint = blueprintRows[0];

  // 当前卷：天命流程要求「写前读取当前卷」，本项目此前完全没读——
  // 100→101 跨卷时，模型不知道自己在开新卷，极易把上一卷的收束情绪带进来。
  const volumeRows = await db
    .select({
      idx: volumes.idx,
      title: volumes.title,
      arcGoal: volumes.arcGoal,
      summary: volumes.summary,
      targetChapters: volumes.targetChapters,
    })
    .from(chapters)
    .innerJoin(volumes, eq(chapters.volumeId, volumes.id))
    .where(and(eq(chapters.id, chapterId), eq(chapters.workId, workId)))
    .limit(1);
  const volume = volumeRows[0] ?? null;
  // 章在当前卷内的位置：卷的章区间来自卷内最小/最大章号
  let volumePosition: { ordinal: number; total: number } | null = null;
  if (volume) {
    const bounds = await db
      .select({ idx: chapters.idx })
      .from(chapters)
      .innerJoin(volumes, eq(chapters.volumeId, volumes.id))
      .where(and(eq(chapters.workId, workId), eq(volumes.idx, volume.idx)))
      .orderBy(asc(chapters.idx));
    const min = bounds[0]?.idx ?? chapterIdx;
    const max = bounds.at(-1)?.idx ?? chapterIdx;
    volumePosition = { ordinal: chapterIdx - min + 1, total: max - min + 1 };
  }

  const snapshot = await loadLatestSnapshot(db, workId);
  const basePayload = snapshot.found ? snapshot.payload : await loadEntityBaseline(db, workId);
  const digests = await loadDigestChain(db, workId, chapterIdx, 3);

  const prevRows = await db
    .select({ content: chapterRevisions.content })
    .from(chapters)
    .innerJoin(chapterRevisions, eq(chapters.canonicalRevisionId, chapterRevisions.id))
    .where(and(eq(chapters.workId, workId), eq(chapters.idx, chapterIdx - 1)))
    .limit(1);

  // 最近两章全文：用于抽取「每个角色已发生的事件」，防止续写改人设。
  const recentChapterRows = await db
    .select({ idx: chapters.idx, content: chapterRevisions.content })
    .from(chapters)
    .innerJoin(chapterRevisions, eq(chapters.canonicalRevisionId, chapterRevisions.id))
    .where(and(eq(chapters.workId, workId), inArray(chapters.idx, [chapterIdx - 1, chapterIdx - 2])))
    .orderBy(desc(chapters.idx));

  // 设定锁：作者明确要求「无论如何都不能变」的设定，优先注入硬规则段。
  const lockRows = await db
    .select({ valueJson: workStates.valueJson })
    .from(workStates)
    .where(and(eq(workStates.workId, workId), eq(workStates.key, 'locks')))
    .limit(1);
  const locks = (() => {
    try {
      const parsed = JSON.parse(lockRows[0]?.valueJson ?? '[]');
      return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
    } catch {
      return [];
    }
  })();

  const since = Math.max(0, chapterIdx - 5);
  const recentRows = await db
    .select({ entityId: entityStates.entityId })
    .from(entityStates)
    .innerJoin(entities, eq(entityStates.entityId, entities.id))
    .where(and(eq(entities.workId, workId), gt(entityStates.chapterIdx, since)));
  const recentEntityIds = [...new Set(recentRows.map((row) => row.entityId))];

  const mustAppear = parseJson<string[]>(blueprint?.mustAppearJson, []);
  const forbidden = parseJson<string[]>(blueprint?.forbiddenJson, []);
  const trimmed = selectSnapshotForChapter(basePayload, {
    mustAppear,
    povEntityId: blueprint?.povEntityId ?? null,
    recentEntityIds,
  });

  const hardRules = parseJson<string[]>(workRows[0]?.hardRulesJson, []);
  const entityPlan = parseJson<
    { name?: string; kind?: string; role?: string; change?: string }[]
  >(blueprint?.entitiesJson, []);
  const entityPlanText =
    entityPlan.length > 0
      ? entityPlan
          .map(
            (item) =>
              `- ${item.name ?? '?'}（${item.kind ?? '实体'}）${item.role ? `：${item.role}` : ''}${
                item.change ? ` → ${item.change}` : ''
              }`
          )
          .join('\n')
      : '（未指定）';
  const volumeHint = (() => {
    if (!volume) return '';
    const goal = volume.arcGoal ? `本卷目标：${volume.arcGoal}` : '';
    const pos = volumePosition;
    if (!pos) return goal;
    // 精确判断：卷首 = 本章是卷内第一章；卷尾 = 最后一章。
    // （用 <=2 / >=total-1 的模糊判断会在 2 章短卷里同时命中，导致卷尾拿不到收束提示）
    const isOpening = pos.ordinal === 1;
    const isEnding = pos.ordinal === pos.total;
    const note = isEnding
      ? '本卷收尾：要收束本卷主线并留出下一卷的钩子，不要草草结束。'
      : isOpening
        ? '本卷开篇：要立起新阶段的处境与目标，不要延续上一卷的收束情绪。'
        : '';
    return [goal, note].filter(Boolean).join('\n');
  })();

  const blueprintText = [
    ...(volumeHint ? [volumeHint] : []),
    `目标：${blueprint?.goal ?? '（未指定）'}`,
    `目标字数：${targetWords}`,
    `视角角色：${blueprint?.povEntityId ?? '（未指定）'}`,
    `必须出场：${mustAppear.length > 0 ? mustAppear.join('、') : '（未指定）'}`,
    `禁止：${forbidden.length > 0 ? forbidden.join('、') : '（无）'}`,
    '本章出场与变化：',
    entityPlanText,
    '场景节拍：',
    formatBeats(blueprint?.sceneBeatsJson),
  ].join('\n');

  const digestText =
    digests.length > 0
      ? digests.map((item) => `第${item.chapterIdx}章：${item.content}`).join('\n')
      : '（无前情摘要）';

  // 与 assembleContext 内部同口径：窗口 - 输出预留 - 固定开销，再从中划出快照预算。
  const reservedForOutput = Math.ceil(targetWords * 1.5);
  const inputBudget = Math.max(0, contextWindow - reservedForOutput - 400);
  const narrative = [
    `主角：${extractPersonName(workRows[0]?.protagonist) || '（未指定）'}`,
    `人称：${workRows[0]?.narrativePerson === 'first' ? '第一人称' : '第三人称'}`,
    `视角：${workRows[0]?.narrativeVoice === 'omniscient' ? '全知' : '限制'}`,
    volume
      ? `当前卷：第${volume.idx}卷《${volume.title}》${
          volumePosition ? `（卷内第 ${volumePosition.ordinal}/${volumePosition.total} 章）` : ''
        }`
      : '当前卷：（未分卷）',
    `故事时间：第 ${basePayload.timeline?.day ?? 0} 天${
      basePayload.timeline?.slot ? `·${basePayload.timeline.slot}` : ''
    }${basePayload.timeline?.elapsed ? `（${basePayload.timeline.elapsed}）` : ''}`,
  ].join('；');
  const style = parseWorkStyle(workRows[0]?.styleJson ?? '');
  const styleBits = [
    style.tone ? `基调：${style.tone}` : '',
    style.sentence ? `句式：${style.sentence}` : '',
    style.dialogue ? `对话：${style.dialogue}` : '',
    style.imagery ? `意象：${style.imagery}` : '',
    style.taboos.length > 0 ? `避免：${style.taboos.join('、')}` : '',
    style.vocabulary ? `词汇：${style.vocabulary}` : '',
    style.structure ? `句式结构：${style.structure}` : '',
    style.pov ? `叙事视角：${style.pov}` : '',
    style.dialogueRatio ? `对话比例：${style.dialogueRatio}` : '',
    style.density ? `描写密度：${style.density}` : '',
    style.pacing ? `节奏：${style.pacing}` : '',
    style.rhetoric ? `修辞：${style.rhetoric}` : '',
    style.guide ? `仿写指南：${style.guide}` : '',
  ].filter(Boolean);
  const genrePack = GENRE_PACKS.find((pack) => pack.id === workRows[0]?.genrePackId);
  const hardRulesText = [
    `- 叙事约定：${narrative}`,
    '- 叙事红线：正文禁止出现「第N章」「上一章」「本章」「前文」等章节索引与文本指涉，改用「先前／那日／早些时候」等自然时间词；严禁编造前文中没有发生过的事件与回忆；时间线必须紧接上一章，角色位置不得瞬移，同一角色不得同时出现在两处。',
    '- 文字红线：不用「此外／值得注意的是／毋庸置疑」等万能连接词，不连续排比，不强行升华，句长要有变化。',
    ...(locks.length > 0
      ? [`- 设定锁（无论如何都不能改变）：${locks.join('；')}`]
      : []),
    ...(styleBits.length > 0 ? [`- 文风：${styleBits.join('；')}`] : []),
    ...(genrePack ? [`- 题材规范（${genrePack.label}）：${genrePack.prompt}`] : []),
    ...(hardRules.length > 0 ? hardRules.map((rule) => `- ${rule}`) : ['（无其他硬规则）']),
  ].join('\n');
  const snapshotBudget = Math.max(800, inputBudget - 2000);
  const fitted = trimSnapshotToBudget(trimmed, snapshotBudget);
  const semanticQuery = [
    blueprint?.goal ?? '',
    formatBeats(blueprint?.sceneBeatsJson),
    volume?.arcGoal ?? '',
    digests.map((item) => item.content).join(' '),
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 1200);
  const [semanticRecall, referenceRules] = await Promise.all([
    semanticQuery
      ? searchSemanticChunks(db, {
          workId,
          query: semanticQuery,
          scope: 'story',
          maxChapterIdx: Math.max(0, chapterIdx - 1),
          limit: 5,
          minScore: 0.2,
          embedding: { timeoutMs: 700 },
        })
      : Promise.resolve({ hits: [], model: '', degraded: false }),
    loadReferenceRules(db, workId, ['narrative', 'dialogue', 'pacing', 'plot', 'character'], 8),
  ]);
  const semanticText =
    semanticRecall.hits.length === 0
      ? '（没有可用的历史语义线索）'
      : semanticRecall.hits
          .map(
            (hit, index) =>
              `${index + 1}. [${hit.sourceKind}${hit.chapterIdx ? `·第${hit.chapterIdx}章` : ''} ${hit.score.toFixed(2)}] ${hit.text.slice(0, 420)}\n` +
              '   → 只作为核对线索；事实必须回到快照与原文确认。'
          )
          .join('\n');
  const referenceText =
    referenceRules.length === 0
      ? '（没有启用的参考写作规则）'
      : referenceRules
          .map(
            (rule, index) =>
              `${index + 1}. [${rule.dimension}] ${rule.rule}\n   证据：${rule.evidenceQuote.slice(0, 100)}（${rule.sourceTitle}）`
          )
          .join('\n') +
        '\n只借鉴写法，不复制来源作品的人物、专名和具体情节。';

  // 待收伏笔单独成段：100 章实测教训——伏笔只躺在快照 JSON 里，模型不会主动收。
  // 这里把「最该收的几条」按章龄排出来，并明确要求本章至少处理一条（若剧情能衔接）。
  const dueList = fitted.payload.foreshadows
    .filter((item) => item.status !== 'paid' && item.status !== 'dropped')
    .sort((a, b) => (b.age ?? 0) - (a.age ?? 0))
    .slice(0, 6);
  const foreshadowText =
    dueList.length === 0
      ? '（当前没有待收线索）'
      : dueList
          .map(
            (item) =>
              `- ${item.code}｜已埋 ${item.age ?? 0} 章｜Tier ${item.tier}｜${item.note ?? '（无备注）'}`
          )
          .join('\n') +
        '\n本章要求：若剧情能自然衔接，**至少回收一条**（foreshadow_actions 里用 action=payoff，code 照抄上面）；' +
        '不能衔接就明确不写，不要为了收而收；同时新埋不超过 1 条。';
  const protectedTokens =
    estimateTokens(`## [1/8] 世界硬规则（不可违反）\n${hardRulesText}`) +
    estimateTokens(`## [3/8] 本章蓝图（按此执行）\n${blueprintText}`) +
    estimateTokens(`## [5/8] 待收伏笔（本章优先处理）\n${foreshadowText}`) +
    16;
  void protectedTokens;

  // 角色已发生事件：优先用结构化 changes（fact_updates），没有再用正文抽句兜底。
  const structuredEvents = await (async () => {
    const rows = await db
      .select({ idx: chapters.idx, changesJson: chapterRevisions.changesJson })
      .from(chapters)
      .innerJoin(chapterRevisions, eq(chapters.canonicalRevisionId, chapterRevisions.id))
      .where(and(eq(chapters.workId, workId), lt(chapters.idx, chapterIdx)))
      .orderBy(desc(chapters.idx))
      .limit(3);
    if (rows.length === 0) return null;
    const entityRows = await db
      .select({ id: entities.id, name: entities.name })
      .from(entities)
      .where(eq(entities.workId, workId));
    const names = new Map(entityRows.map((row) => [row.id, row.name]));
    const byName = new Map<string, string[]>();
    for (const row of rows) {
      let changes: { fact_updates?: { entity_id?: string; field?: string; value?: unknown }[] } = {};
      try { changes = JSON.parse(row.changesJson ?? '{}'); } catch { continue; }
      for (const update of changes.fact_updates ?? []) {
        const name = update.entity_id ? names.get(update.entity_id) : undefined;
        if (!name || !update.field) continue;
        const line = `${update.field}：${String(update.value ?? '').slice(0, 60)}`;
        const list = byName.get(name) ?? [];
        if (!list.includes(line)) list.push(line);
        byName.set(name, list);
      }
    }
    if (byName.size === 0) return null;
    return [...byName.entries()]
      .slice(0, 8)
      .map(([name, list]) => `${name}：${list.slice(-4).join('；')}`)
      .join('\n') + '\n以上是已经发生的事实，续写时不得改变。';
  })();

  const characterEventText = structuredEvents ?? (() => {
    if (recentChapterRows.length === 0) return '（无前文）';
    const focusOrder = [
      ...mustAppear,
      ...basePayload.characters.map((item) => item.id),
    ];
    const names: string[] = [];
    for (const id of focusOrder) {
      const character = basePayload.characters.find((item) => item.id === id);
      if (character?.name && !names.includes(character.name)) names.push(character.name);
      if (names.length >= 6) break;
    }
    const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const lines: string[] = [];
    for (const name of names) {
      const pattern = new RegExp(`[^。！？\\n]{0,20}${escapeRe(name)}[^。！？\\n]{0,80}`, 'g');
      const events: string[] = [];
      for (const row of recentChapterRows) {
        for (const match of (row.content ?? '').matchAll(pattern)) {
          const sentence = match[0].trim();
          if (sentence.length < 6) continue;
          if (events.some((item) => item.slice(0, 20) === sentence.slice(0, 20))) continue;
          events.push(sentence);
          if (events.length >= 3) break;
        }
        if (events.length >= 3) break;
      }
      if (events.length > 0) lines.push(`${name}：\n${events.map((item) => `  - ${item}`).join('\n')}`);
    }
    return lines.length > 0
      ? `${lines.join('\n')}\n以上是已经发生的事实，续写时不得改变。`
      : '（无）';
  })();

  const prevContent = prevRows[0]?.content ?? '';
  const dialogueQuotes = (() => {
    const matches = [
      ...(prevContent.match(/「[^」]{4,60}」/g) ?? []),
      ...(prevContent.match(/“[^”]{4,60}”/g) ?? []),
      ...(prevContent.match(/"[^"]{4,60}"/g) ?? []),
    ];
    const seen = new Set<string>();
    const picked: string[] = [];
    for (let i = matches.length - 1; i >= 0 && picked.length < 6; i -= 1) {
      const line = matches[i].trim();
      if (seen.has(line)) continue;
      seen.add(line);
      picked.push(line);
    }
    return picked.reverse();
  })();
  const prevTailText = prevRows[0]
    ? [
        tailByChars(prevContent, 800),
        dialogueQuotes.length > 0
          ? `\n\n上一章关键对话（说话人的立场、关系与去留状态不得凭空改变）：\n${dialogueQuotes
              .map((line) => `- ${line}`)
              .join('\n')}`
          : '',
      ].join('')
    : '（无上一章）';

  const generationContractText = await (async () => {
    try {
      return formatGenerationContract(await loadGenerationContract(db, workId, chapterId));
    } catch {
      return '（本章生成契约暂不可用；按硬规则与蓝图生成，提交工具会做最终验收）';
    }
  })();

  const result = assembleContext({
    contextWindow,
    // 输出预留按目标字数的 1.5 倍估算，中文正文 token 与字数接近。
    reservedForOutput,
    sections: [
      {
        key: 'hard_rules',
        title: '世界硬规则（不可违反）',
        content: hardRulesText,
        priority: 'protected',
      },
      {
        key: 'generation_contract',
        title: '本章生成契约（起草前先锁定）',
        content: generationContractText,
        priority: 'protected',
      },
      {
        key: 'blueprint',
        title: '本章蓝图（按此执行）',
        content: blueprintText,
        priority: 'protected',
      },
      {
        key: 'snapshot',
        title: '当前事实快照（事实以此为准）',
        content: JSON.stringify(fitted.payload, null, 2),
        priority: 'trim',
      },
      {
        key: 'foreshadows',
        title: '待收伏笔（本章优先处理）',
        content: foreshadowText,
        priority: 'protected',
      },
      {
        key: 'digests',
        title: '前情摘要（仅用于衔接，不是事实源）',
        content: digestText,
        priority: 'compressible',
      },
      {
        key: 'prev_tail',
        title: '上一章结尾（只用于语气衔接）',
        content: prevTailText,
        priority: 'compressible',
      },
      {
        key: 'character_events',
        title: '角色已发生事件（续写不得改变）',
        content: characterEventText,
        priority: 'compressible',
      },
      {
        key: 'semantic_recall',
        title: '历史语义线索（仅供核对，不是事实源）',
        content: semanticText,
        priority: 'compressible',
      },
      {
        key: 'reference_rules',
        title: '参考写作规则（只借鉴方法）',
        content: referenceText,
        priority: 'compressible',
      },
    ],
  });

  return {
    ...result,
    snapshotAsOf: snapshot.asOf,
    blueprintId: blueprint?.id ?? null,
    snapshotTrimmed: fitted.trimmed,
  };
}
