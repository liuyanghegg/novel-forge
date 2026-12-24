import { asc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapterRevisions, chapters } from '@/db/schema';
import type { ProviderSession } from '@/agent/runtime/session';
import { savePlanCandidate } from './lifecycle';
import { createProposal } from './proposals';

export type ReaderFinding = {
  dimension: 'hook' | 'agency' | 'conflict' | 'payoff' | 'voice' | 'pacing';
  severity: 'info' | 'warning' | 'blocker';
  quote: string;
  issue: string;
  fix: string;
  chapterIdx: number;
};

function parseJsonObject(raw: string): Record<string, unknown> {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('模型没有返回读者体验 JSON');
  const value = JSON.parse(raw.slice(start, end + 1)) as unknown;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('读者体验结果必须是对象');
  }
  return value as Record<string, unknown>;
}

function quoteExists(text: string, quote: string): boolean {
  const q = quote.replace(/\s+/g, '');
  return q.length >= 4 && text.replace(/\s+/g, '').includes(q);
}

function deterministicReview(
  chapterRows: { idx: number; title: string | null; content: string }[]
): { summary: string; findings: ReaderFinding[]; metrics: Record<string, unknown> } {
  const findings: ReaderFinding[] = [];
  const first = chapterRows[0];
  if (first) {
    const opening = first.content.slice(0, 500);
    const dialogue = (opening.match(/[「“"].{2,80}?[」”"]/g) ?? []).length;
    if (opening.length > 120 && dialogue === 0 && !/[踢推抓跑冲进撞摔打喊叫拿夺追开门]/.test(opening)) {
      findings.push({
        dimension: 'hook',
        severity: 'warning',
        quote: opening.slice(0, 80),
        issue: '开篇前几百字以说明或静态环境为主，缺少人物正在行动的抓手。',
        fix: '从一次具体动作、冲突或反常发现切入，把设定放进事件里。',
        chapterIdx: first.idx,
      });
    }
  }
  const totalChars = chapterRows.reduce((sum, row) => sum + row.content.length, 0);
  const dialogueChars = chapterRows.reduce(
    (sum, row) =>
      sum +
      [...row.content.matchAll(/[「“"]([^」”"]{2,120})[」”"]/g)].reduce(
        (inner, match) => inner + (match[1]?.length ?? 0),
        0
      ),
    0
  );
  const dialogueRatio = totalChars > 0 ? dialogueChars / totalChars : 0;
  for (const row of chapterRows) {
    const tail = row.content.slice(-180).trim();
    if (tail && !/[。！？!?…”」]$/.test(tail)) {
      findings.push({
        dimension: 'pacing',
        severity: 'info',
        quote: tail.slice(-80),
        issue: '章节结尾停在未收束的句子上，可能是生成截断。',
        fix: '补全结尾动作或结果后再提交。',
        chapterIdx: row.idx,
      });
    }
  }
  return {
    summary:
      `审阅 ${chapterRows.length} 章；对白占比约 ${Math.round(dialogueRatio * 100)}%。` +
      '结构指标只作提示，必须结合正文抽读判断。',
    findings,
    metrics: {
      chapters: chapterRows.length,
      chars: totalChars,
      dialogueRatio,
      firstChapterChars: first?.content.length ?? 0,
    },
  };
}

export async function generateReaderReview(input: {
  db: AppDb;
  workId: string;
  session: Pick<ProviderSession, 'provider' | 'config' | 'model'>;
  fromIdx?: number;
  toIdx?: number;
  authorFocus?: string;
}): Promise<{
  planId: string;
  version: number;
  proposalId: string;
  proposalStatus: string;
  deadlineAt: number | null;
  review: unknown;
}> {
  const all = await input.db
    .select({
      idx: chapters.idx,
      title: chapters.title,
      content: chapterRevisions.content,
    })
    .from(chapters)
    .innerJoin(chapterRevisions, eq(chapters.canonicalRevisionId, chapterRevisions.id))
    .where(eq(chapters.workId, input.workId))
    .orderBy(asc(chapters.idx));
  const fromIdx = input.fromIdx ?? (all.length <= 5 ? (all[0]?.idx ?? 1) : Math.max(1, (all.at(-1)?.idx ?? 1) - 4));
  const toIdx = input.toIdx ?? (all.at(-1)?.idx ?? fromIdx);
  const selected = all.filter((row) => row.idx >= fromIdx && row.idx <= toIdx).slice(-8);
  if (selected.length === 0) throw new Error('所选范围没有正式正文可审阅');
  const corpus = selected
    .map((row) => `第${row.idx}章 ${row.title ?? ''}\n${row.content}`)
    .join('\n\n');
  let review: { summary: string; findings: ReaderFinding[]; metrics?: Record<string, unknown> } | null = null;
  try {
    const system = `你是资深番茄小说连载编辑。只根据给定正文评价读者体验，不按设定术语打分。
检查：开篇是否有行动抓手；主角是否主动选择；冲突是否升级；阶段期待是否兑现；对白是否承担人物与冲突功能；章节收束是否让读者愿意继续。
只输出 JSON：{"summary":"120字内","findings":[{"dimension":"hook|agency|conflict|payoff|voice|pacing","severity":"info|warning|blocker","quote":"正文逐字短句","issue":"具体问题","fix":"具体改法","chapterIdx":1}],"metrics":{"..."}}。
每条 quote 必须逐字出现在正文；没有问题可以返回空 findings。不要编造原文。`;
    const user = [
      `范围：第 ${fromIdx}-${toIdx} 章`,
      `作者关注：${input.authorFocus?.trim() || '整体读者体验'}`,
      corpus.slice(0, 45_000),
    ].join('\n\n');
    let raw = '';
    for await (const event of input.session.provider.stream(
      {
        model: input.session.model,
        system,
        messages: [{ role: 'user', content: user }],
        temperature: 0.25,
        maxTokens: 4096,
        timeoutMs: 240_000,
      },
      input.session.config
    )) {
      if (event.type === 'text') raw += event.delta;
      if (event.type === 'error') throw new Error(event.message);
    }
    const parsed = parseJsonObject(raw);
    const findings = Array.isArray(parsed.findings)
      ? parsed.findings
          .map((item) => item as Record<string, unknown>)
          .filter((item) => {
            const quote = String(item.quote ?? '');
            return (
              quoteExists(corpus, quote) &&
              ['hook', 'agency', 'conflict', 'payoff', 'voice', 'pacing'].includes(
                String(item.dimension)
              )
            );
          })
          .map((item) => ({
            dimension: String(item.dimension) as ReaderFinding['dimension'],
            severity: (['info', 'warning', 'blocker'].includes(String(item.severity))
              ? String(item.severity)
              : 'info') as ReaderFinding['severity'],
            quote: String(item.quote).slice(0, 160),
            issue: String(item.issue ?? '').slice(0, 300),
            fix: String(item.fix ?? '').slice(0, 300),
            chapterIdx: Number(item.chapterIdx) || fromIdx,
          }))
      : [];
    review = {
      summary: String(parsed.summary ?? '').slice(0, 500) || '模型未给出总结',
      findings,
      metrics: parsed.metrics && typeof parsed.metrics === 'object'
        ? (parsed.metrics as Record<string, unknown>)
        : undefined,
    };
  } catch {
    review = null;
  }
  if (!review) review = deterministicReview(selected);
  const candidate = await savePlanCandidate(input.db, {
    workId: input.workId,
    stage: 'opening_trial',
    payload: {
      review: {
        ...review,
        range: { fromIdx, toIdx },
        chapters: selected.map((row) => ({ idx: row.idx, title: row.title })),
        authorFocus: input.authorFocus ?? null,
      },
    },
    evidence: review.findings.map((item) => ({
      chapterIdx: item.chapterIdx,
      quote: item.quote,
    })),
  });
  const proposal = await createProposal(input.db, {
    workId: input.workId,
    step: 'chapter_final',
    effect: { kind: 'creation_plan', planId: candidate.id },
  });
  return {
    planId: candidate.id,
    version: candidate.version,
    proposalId: proposal.id,
    proposalStatus: proposal.status,
    deadlineAt: proposal.deadlineAt,
    review: { ...review, range: { fromIdx, toIdx } },
  };
}
