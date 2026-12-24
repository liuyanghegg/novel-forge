import { createProviderSession } from '@/agent/runtime/session';
import type { Provider, ProviderConfig } from '@/agent/providers/types';
import type { AppDb } from '@/db/client';
import { generateOutlineWithSession, type Outline } from './outlineCore';

export * from './outlineCore';

/** App 入口：未注入 provider 时用当前激活供应商。 */
export async function generateOutline(
  db: AppDb,
  workId: string,
  options: {
    count?: number;
    provider?: Provider;
    providerConfig?: ProviderConfig;
    model?: string;
  } = {}
): Promise<{ volumeId: string; outline: Outline; created: number; skipped: number }> {
  const session =
    options.provider && options.providerConfig && options.model
      ? { provider: options.provider, config: options.providerConfig, model: options.model }
      : await createProviderSession(db);
  return generateOutlineWithSession(db, workId, { count: options.count, session });
}