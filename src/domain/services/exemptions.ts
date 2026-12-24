import { and, eq, isNull } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { exemptions } from '@/db/schema';
import { newId } from '@/db/ids';
import type { GateFailure } from '@/domain/gates/light';
import { hashText } from '@/lib/hash';

/**
 * 只允许作者对自己刻意为之的业务规则放行。
 * 协议合法性（G001-G005、G008）一旦可豁免，等于关掉门禁。
 */
const EXEMPTABLE = new Set(['H001', 'H003', 'H004', 'H005', 'H006', 'G006']);

export function isExemptable(code: string): boolean {
  return EXEMPTABLE.has(code);
}

/**
 * 签名只用 code + field，不掺 message：
 * message 里带实体名和数字，跨章会变，掺进去豁免就永远命中不了。
 */
export function findingSignature(failure: Pick<GateFailure, 'code' | 'field'>): string {
  return hashText(`${failure.code}|${failure.field ?? ''}`);
}

export type ExemptionResult = {
  failures: GateFailure[];
  exempted: { signature: string; code: string; reason: string }[];
};

export async function filterExempted(
  db: AppDb,
  params: { workId: string; chapterIdx: number; failures: GateFailure[] }
): Promise<ExemptionResult> {
  if (params.failures.length === 0) return { failures: [], exempted: [] };

  const rows = await db
    .select()
    .from(exemptions)
    .where(and(eq(exemptions.workId, params.workId), isNull(exemptions.revokedAt)));

  const active = rows.filter((row) => {
    if (!isExemptable(row.code)) return false;
    const from = row.chapterFrom ?? Number.NEGATIVE_INFINITY;
    const to = row.chapterTo ?? Number.POSITIVE_INFINITY;
    return params.chapterIdx >= from && params.chapterIdx <= to;
  });

  const map = new Map(active.map((row) => [row.signature, row]));
  const failures: GateFailure[] = [];
  const exempted: ExemptionResult['exempted'] = [];

  for (const failure of params.failures) {
    const hit = map.get(findingSignature(failure));
    if (hit) {
      exempted.push({ signature: hit.signature, code: hit.code, reason: hit.reason });
    } else {
      failures.push(failure);
    }
  }

  return { failures, exempted };
}

export async function createExemption(
  db: AppDb,
  params: {
    workId: string;
    failure: Pick<GateFailure, 'code' | 'field'>;
    reason: string;
    chapterFrom?: number | null;
    chapterTo?: number | null;
    now?: number;
  }
): Promise<string> {
  if (!isExemptable(params.failure.code)) {
    throw new Error(`该错误不可豁免: ${params.failure.code}`);
  }
  const signature = findingSignature(params.failure);
  const now = params.now ?? Date.now();
  await db
    .insert(exemptions)
    .values({
      id: newId('exm'),
      workId: params.workId,
      signature,
      code: params.failure.code,
      field: params.failure.field ?? null,
      reason: params.reason,
      chapterFrom: params.chapterFrom ?? null,
      chapterTo: params.chapterTo ?? null,
      createdAt: now,
      revokedAt: null,
    })
    .onConflictDoUpdate({
      target: [exemptions.workId, exemptions.signature],
      set: {
        reason: params.reason,
        chapterFrom: params.chapterFrom ?? null,
        chapterTo: params.chapterTo ?? null,
        revokedAt: null,
      },
    });
  return signature;
}