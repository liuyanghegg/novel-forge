import * as SecureStore from 'expo-secure-store';

const KEY_PREFIX = 'novelforge.provider.key.';

/**
 * API Key 只进 SecureStore，绝不写入 SQLite。
 * SecureStore 单值有大小限制，这里只存 Key 本身，供应商配置另存。
 */
export async function saveApiKey(providerId: string, apiKey: string): Promise<void> {
  await SecureStore.setItemAsync(KEY_PREFIX + providerId, apiKey, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

export async function getApiKey(providerId: string): Promise<string | null> {
  return SecureStore.getItemAsync(KEY_PREFIX + providerId);
}

export function maskApiKey(apiKey: string): string {
  if (apiKey.length <= 8) return '****';
  return `${apiKey.slice(0, 3)}…${apiKey.slice(-4)}`;
}