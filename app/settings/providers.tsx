import { Stack, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { getApiKey, maskApiKey, saveApiKey } from '@/agent/providers/keyStore';
import { testModel } from '@/domain/services/modelTest';
import { providerForKind } from '@/agent/runtime/session';
import type { ProviderKind } from '@/agent/providers/types';
import { CONTEXT_GUIDE } from '@/config/builtinProvider';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import { getActiveProvider, saveActiveProvider } from '@/db/repos/providers';

const KINDS: { value: ProviderKind; label: string; enabled: boolean }[] = [
  { value: 'compatible', label: 'OpenAI 兼容', enabled: true },
  { value: 'openai', label: 'OpenAI', enabled: true },
  { value: 'anthropic', label: 'Anthropic', enabled: true },
  { value: 'gemini', label: 'Gemini', enabled: false },
];

function parseRoleModels(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const result: Record<string, string> = {};
    for (const [role, model] of Object.entries(value)) {
      if (typeof model === 'string' && model.trim()) result[role] = model.trim();
    }
    return result;
  } catch {
    return {};
  }
}

export default function ProviderSettingsScreen() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState<ProviderKind>('compatible');
  const [name, setName] = useState('自定义');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [writingModel, setWritingModel] = useState('');
  const [contextWindow, setContextWindow] = useState('');
  const [maxOutputTokens, setMaxOutputTokens] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [existingId, setExistingId] = useState<string | null>(null);
  const [maskedKey, setMaskedKey] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    await ensureDb();
    const db = getDb();
    const active = await getActiveProvider(db);
    if (active) {
      setExistingId(active.id);
      setKind(active.kind as ProviderKind);
      setName(active.name);
      setBaseUrl(active.baseUrl ?? '');
      setModel(active.model);
      setWritingModel(parseRoleModels(active.roleModelsJson).writer ?? '');
      setContextWindow(active.contextWindow ? String(active.contextWindow) : '');
      setMaxOutputTokens(active.maxOutputTokens ? String(active.maxOutputTokens) : '');
      const key = await getApiKey(active.id);
      setMaskedKey(key ? maskApiKey(key) : null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const parseTokens = (raw: string): number | null => {
    const value = Number(raw.trim());
    if (!raw.trim() || !Number.isFinite(value) || value <= 0) return null;
    return Math.floor(value);
  };

  const handleTest = async () => {
    setTestResult('测试中…');
    try {
      await ensureDb();
      const db = getDb();
      let key = apiKey.trim();
      if (!key) {
        const active = await getActiveProvider(db);
        if (active) key = (await getApiKey(active.id)) ?? '';
      }
      if (!key) {
        setTestResult('✕ 先填 API Key 或先保存一个供应商');
        return;
      }
      const provider = providerForKind(kind);
      const result = await testModel(
        provider,
        { apiKey: key, baseUrl: baseUrl.trim() || undefined },
        model.trim()
      );
      setTestResult(
        result.ok
          ? `✓ ${(result.latencyMs / 1000).toFixed(1)}s 连通`
          : `✕ ${result.message.slice(0, 50)}`
      );
    } catch (err) {
      setTestResult(`✕ ${(err instanceof Error ? err.message : String(err)).slice(0, 50)}`);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    const trimmedModel = model.trim();
    const trimmedKey = apiKey.trim();
    if (!trimmedModel) {
      setMessage('先填模型名');
      return;
    }
    if (contextWindow.trim() && parseTokens(contextWindow) === null) {
      setMessage('上下文窗口要填正整数（tokens），不确定就留空');
      return;
    }
    if (maxOutputTokens.trim() && parseTokens(maxOutputTokens) === null) {
      setMessage('输出上限要填正整数（tokens），不确定就留空');
      return;
    }
    if (!trimmedKey && !maskedKey) {
      setMessage('先填 API Key');
      return;
    }

    setSaving(true);
    setMessage(null);
    try {
      const id = await saveActiveProvider(getDb(), {
        id: existingId ?? undefined,
        name: name.trim() || '自定义',
        kind,
        baseUrl: baseUrl.trim() || undefined,
        model: trimmedModel,
        roleModels: writingModel.trim() ? { writer: writingModel.trim() } : undefined,
        contextWindow: parseTokens(contextWindow) ?? undefined,
        maxOutputTokens: parseTokens(maxOutputTokens) ?? undefined,
      });
      if (trimmedKey) {
        await saveApiKey(id, trimmedKey);
        setMaskedKey(maskApiKey(trimmedKey));
        setApiKey('');
      }
      setExistingId(id);
      setMessage('已保存，Key 只存在系统安全存储里');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator />
      </View>
    );
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Stack.Screen options={{ title: '模型供应商' }} />

      {!existingId ? (
        <View style={styles.guideCard}>
          <Text style={styles.guideTitle}>先让你的 AI 能写起来</Text>
          <Text style={styles.guideText}>填接口地址、模型名和 Key，点「测试连通性」，通过后保存即可。其余高级配置以后都可以再改。</Text>
        </View>
      ) : null}

      <Text style={styles.label}>协议</Text>
      <View style={styles.chips}>
        {KINDS.map((item) => {
          const active = kind === item.value;
          return (
            <Pressable
              key={item.value}
              disabled={!item.enabled}
              onPress={() => setKind(item.value)}
              style={[
                styles.chip,
                active && styles.chipActive,
                !item.enabled && styles.chipDisabled,
              ]}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>
                {item.enabled ? item.label : `${item.label} · 阶段 4`}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <Text style={styles.label}>显示名称</Text>
      <TextInput style={styles.input} value={name} onChangeText={setName} placeholder="自定义" />

      <Text style={styles.label}>接口地址</Text>
      <TextInput
        style={styles.input}
        value={baseUrl}
        onChangeText={setBaseUrl}
        placeholder="留空使用官方地址"
        autoCapitalize="none"
        autoCorrect={false}
      />

      <Text style={styles.label}>模型名</Text>
      <TextInput
        style={styles.input}
        value={model}
        onChangeText={setModel}
        placeholder="填写端点 /v1/models 返回的模型 ID"
        autoCapitalize="none"
        autoCorrect={false}
      />

      <Text style={styles.label}>写作模型（可选）</Text>
      <TextInput
        style={styles.input}
        value={writingModel}
        onChangeText={setWritingModel}
        placeholder="留空与主模型相同"
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Text style={styles.hint}>只影响写手；校验与润色仍用主模型。</Text>

      <Text style={styles.label}>上下文窗口（tokens）</Text>
      <TextInput
        style={styles.input}
        value={contextWindow}
        onChangeText={setContextWindow}
        placeholder="留空按 32K 预算"
        keyboardType="number-pad"
      />

      <Text style={styles.label}>输出上限（tokens）</Text>
      <TextInput
        style={styles.input}
        value={maxOutputTokens}
        onChangeText={setMaxOutputTokens}
        placeholder="留空按角色默认 2048 / 4096"
        keyboardType="number-pad"
      />
      <Text style={styles.hint}>{CONTEXT_GUIDE.note}</Text>

      <Text style={styles.label}>API Key</Text>
      <TextInput
        style={styles.input}
        value={apiKey}
        onChangeText={setApiKey}
        placeholder={maskedKey ? `已保存 ${maskedKey}，留空不修改` : '只写入系统安全存储'}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
      />

      <View style={styles.testRow}>
        <Pressable style={styles.testButton} onPress={() => void handleTest()}>
          <Text style={styles.testButtonText}>测试连通性</Text>
        </Pressable>
        {testResult ? <Text style={styles.testResult}>{testResult}</Text> : null}
      </View>

      <Pressable style={styles.primaryButton} onPress={handleSave} disabled={saving}>
        <Text style={styles.primaryButtonText}>{saving ? '保存中…' : '保存'}</Text>
      </Pressable>

      {message ? <Text style={styles.message}>{message}</Text> : null}

      <Text style={[styles.label, { marginTop: 24 }]}>高级设置</Text>
      <Text style={styles.hint}>不需要改也能写作。下面的选项给想精细控制模型与 Agent 的用户。</Text>
      <Pressable onPress={() => router.push('/settings/tools')} style={styles.linkRow}>
        <Text style={styles.linkText}>Agent 权限</Text>
        <Text style={styles.linkHint}>读写授权、只读规划与自动执行</Text>
      </Pressable>

      <View style={styles.linkGroup}>
        <Pressable onPress={() => router.push('/settings/logs')} style={styles.linkRow}>
          <Text style={styles.linkText}>运行日志</Text>
          <Text style={styles.linkHint}>错误、工具拒绝与流水线节点，可导出</Text>
        </Pressable>
        <Pressable onPress={() => router.push('/settings/data')} style={styles.linkRow}>
          <Text style={styles.linkText}>数据导出</Text>
          <Text style={styles.linkHint}>审计记录，不含正文与 Key</Text>
        </Pressable>
        <Pressable onPress={() => router.push('/settings/prompts')} style={styles.linkRow}>
          <Text style={styles.linkText}>提示词</Text>
          <Text style={styles.linkHint}>六个角色的提示词编辑与恢复</Text>
        </Pressable>
        <Pressable onPress={() => router.push('/about')} style={styles.linkRow}>
          <Text style={styles.linkText}>关于与隐私</Text>
          <Text style={styles.linkHint}>版本、隐私政策、许可</Text>
        </Pressable>
      </View>

      <Text style={styles.hint}>
        Key 走 expo-secure-store，不写进 SQLite。导出的数据包里不会包含 Key。
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  guideCard: { backgroundColor: '#f1ece3', borderRadius: 12, padding: 16 },
  guideTitle: { fontSize: 16, fontWeight: '600', color: '#2f2b26', marginBottom: 6 },
  guideText: { fontSize: 13, color: '#6b6257', lineHeight: 20 },
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  content: { padding: 20, paddingBottom: 48 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#faf8f5' },
  label: { fontSize: 13, color: '#8a8378', marginTop: 18, marginBottom: 8 },
  input: {
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: '#2f2b26',
    backgroundColor: '#ffffff',
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  presetList: { gap: 8 },
  presetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: '#ffffff',
  },
  presetRowActive: { borderColor: '#3d3a35', backgroundColor: '#f2efe9' },
  presetText: { flex: 1 },
  presetName: { fontSize: 14, color: '#2f2b26' },
  presetNote: { fontSize: 12, color: '#8a8378', marginTop: 3 },
  presetMeta: { fontSize: 11, lineHeight: 16, color: '#a49b8d', textAlign: 'right' },
  presetMetaActive: { color: '#6b6257' },
  chip: {
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: '#ffffff',
  },
  chipActive: { backgroundColor: '#3d3a35', borderColor: '#3d3a35' },
  chipDisabled: { opacity: 0.45 },
  chipText: { fontSize: 13, color: '#5c564d' },
  chipTextActive: { color: '#faf8f5' },
  testRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 20,
  },
  testButton: {
    borderWidth: 1,
    borderColor: '#c9bfa9',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  testButtonText: { fontSize: 13, color: '#3d3a35' },
  testResult: { fontSize: 12, color: '#6b6257', flex: 1 },
  primaryButton: {
    backgroundColor: '#3d3a35',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 28,
  },
  primaryButtonText: { color: '#faf8f5', fontSize: 15 },
  message: { fontSize: 13, color: '#6b6257', marginTop: 14 },
  hint: { fontSize: 12, color: '#a49b8d', marginTop: 24, lineHeight: 18 },
  linkRow: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 14,
  },
  linkGroup: { marginTop: 20, gap: 8 },
  linkText: { fontSize: 14, color: '#2f2b26' },
  linkHint: { fontSize: 12, color: '#8a8378', marginTop: 4 },
});
