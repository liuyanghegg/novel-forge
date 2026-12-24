import { Stack } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { RoleName } from '@/agent/roles/roleToolsets';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import {
  loadPrompt,
  resetPrompt,
  savePrompt,
} from '@/domain/prompts/loader';
import { AIGC_TEMPLATES, type AigcTemplate } from '@/domain/prompts/aigcTemplates';

const ROLES: { role: RoleName; label: string; hint: string }[] = [
  { role: 'planner', label: '规划者', hint: '写蓝图与章纲' },
  { role: 'writer', label: '写手', hint: '产出正文与变更' },
  { role: 'critic', label: '校验者', hint: '门禁判定' },
  { role: 'polisher', label: '润色者', hint: '去 AI 味' },
  { role: 'statekeeper', label: '状态回写', hint: '事实与伏笔' },
  { role: 'assistant', label: '对话助手', hint: '改设定、查数据' },
];

type Row = { role: RoleName; label: string; hint: string; source: string; version: number };

export default function PromptsScreen() {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Row | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [preview, setPreview] = useState<AigcTemplate | null>(null);

  const load = useCallback(async () => {
    await ensureDb();
    const db = getDb();
    const next: Row[] = [];
    for (const item of ROLES) {
      const prompt = await loadPrompt(db, item.role);
      next.push({
        role: item.role,
        label: item.label,
        hint: item.hint,
        source: prompt.source === 'db' ? '自定义' : '内置',
        version: prompt.version,
      });
    }
    setRows(next);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openEditor = async (row: Row) => {
    await ensureDb();
    const prompt = await loadPrompt(getDb(), row.role);
    setEditing(row);
    setDraft(prompt.content);
    setMessage(null);
  };

  const handleSave = async () => {
    if (!editing || busy) return;
    if (draft.trim().length < 20) {
      setMessage('提示词太短，至少 20 个字符');
      return;
    }
    setBusy(true);
    try {
      const version = await savePrompt(getDb(), editing.role, draft);
      setMessage(`已保存为 v${version}，下一轮生成生效`);
      setEditing(null);
      await load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReset = (row: Row) => {
    Alert.alert('恢复内置', `确定把「${row.label}」的提示词恢复为内置版本？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '恢复',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            await resetPrompt(getDb(), row.role);
            setEditing(null);
            setMessage('已恢复内置版本');
            await load();
          })();
        },
      },
    ]);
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
      <Stack.Screen options={{ title: '提示词' }} />
      <Text style={styles.hint}>
        每个角色一套提示词，改完保存后下一轮生成生效。版本号高于内置版，升级不会被覆盖。
      </Text>

      {rows.map((row) => (
        <Pressable key={row.role} style={styles.card} onPress={() => void openEditor(row)}>
          <View style={styles.cardMain}>
            <Text style={styles.cardTitle}>{row.label}</Text>
            <Text style={styles.cardMeta}>
              {row.hint} · {row.source}
              {row.version > 0 ? ` v${row.version}` : ''}
            </Text>
          </View>
          <Text style={styles.edit}>编辑</Text>
        </Pressable>
      ))}

      {message ? <Text style={styles.message}>{message}</Text> : null}

      <Text style={styles.sectionTitle}>润色模板（天命）</Text>
      <Text style={styles.hint}>六个模板直搬天命内置文案，供「选中段落 → 套模板」使用。</Text>
      {AIGC_TEMPLATES.map((template) => (
        <Pressable
          key={template.id}
          style={styles.card}
          onPress={() => setPreview(template)}
        >
          <View style={styles.cardMain}>
            <Text style={styles.cardTitle}>{template.name}</Text>
            <Text style={styles.cardMeta}>{template.prompt.slice(0, 36)}…</Text>
          </View>
          <Text style={styles.edit}>查看</Text>
        </Pressable>
      ))}

      <Modal visible={preview !== null} transparent animationType="slide">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{preview?.name}</Text>
            <ScrollView style={styles.editor}>
              <Text style={styles.previewText}>{preview?.prompt}</Text>
            </ScrollView>
            <View style={styles.modalActions}>
              <Pressable style={styles.primary} onPress={() => setPreview(null)}>
                <Text style={styles.primaryText}>关闭</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={editing !== null} transparent animationType="slide">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{editing?.label} 提示词</Text>
            <TextInput
              style={styles.editor}
              value={draft}
              onChangeText={setDraft}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
            />
            <View style={styles.modalActions}>
              <Pressable style={styles.ghost} onPress={() => setEditing(null)}>
                <Text style={styles.ghostText}>取消</Text>
              </Pressable>
              <Pressable style={styles.ghost} onPress={() => editing && handleReset(editing)}>
                <Text style={styles.ghostText}>恢复内置</Text>
              </Pressable>
              <Pressable style={styles.primary} onPress={() => void handleSave()} disabled={busy}>
                <Text style={styles.primaryText}>{busy ? '保存中…' : '保存'}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#faf8f5' },
  content: { padding: 16, paddingBottom: 40 },
  hint: { fontSize: 12, color: '#8a8378', lineHeight: 18, marginBottom: 14 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 14,
    marginBottom: 10,
  },
  cardMain: { flex: 1 },
  cardTitle: { fontSize: 15, color: '#2f2b26' },
  cardMeta: { fontSize: 11, color: '#8a8378', marginTop: 4 },
  edit: { fontSize: 13, color: '#8a7a5f' },
  message: { fontSize: 12, color: '#4a6b4a', marginTop: 8 },
  sectionTitle: { fontSize: 14, color: '#2f2b26', marginTop: 18, marginBottom: 6 },
  previewText: { fontSize: 12, color: '#2f2b26', lineHeight: 20 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(47,43,38,0.4)',
    justifyContent: 'center',
    padding: 16,
  },
  modalCard: { backgroundColor: '#ffffff', borderRadius: 16, padding: 16, maxHeight: '86%' },
  modalTitle: { fontSize: 16, color: '#2f2b26', marginBottom: 10 },
  editor: {
    backgroundColor: '#faf8f5',
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 10,
    padding: 12,
    minHeight: 320,
    fontSize: 12,
    color: '#2f2b26',
    textAlignVertical: 'top',
  },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 12 },
  ghost: { paddingHorizontal: 12, paddingVertical: 10 },
  ghostText: { fontSize: 13, color: '#8a8378' },
  primary: {
    backgroundColor: '#3d3a35',
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  primaryText: { fontSize: 13, color: '#faf8f5' },
});