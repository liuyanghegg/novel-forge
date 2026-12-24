import { Stack } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { PolicyMode } from '@/agent/tools/registry';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import { toolPolicies } from '@/db/schema';
import { savePolicy } from '@/agent/tools/permissionGateway';
import { listRegisteredTools } from '@/agent/tools/registry';
import { DEFAULT_TOOL_POLICIES } from '@/db/migrations';

const MODES: { value: PolicyMode; label: string }[] = [
  { value: 'allow', label: '允许' },
  { value: 'ask', label: '询问' },
  { value: 'deny', label: '禁止' },
];

const TOOL_LABELS: Record<string, string> = {
  read_work_brief: '读取作品设定',
  read_blueprint: '读取本章蓝图',
  read_fact_snapshot: '读取事实快照',
  read_prev_chapter_tail: '读取上一章结尾',
  read_digest_chain: '读取前情摘要',
  read_entity: '读取人物档案',
  list_foreshadows: '查看伏笔清单',
  search_notes: '搜索历史笔记',
  read_chapter_revision: '读取章节版本',
  save_note: '写章节摘要',
  submit_gate_opinion: '提交校验结论',
  write_blueprint: '写章节蓝图',
  write_chapter_draft: '写正文草稿',
  submit_chapter_output: '提交正文与变更',
  update_fact: '改人物状态',
  upsert_entity: '新建/更新人物',
  set_foreshadow: '设置伏笔',
  delegate_subagent: '委派子任务',
  commit_chapter: '直接提交章节',
  create_checkpoint: '创建检查点',
  restore_checkpoint: '回滚检查点',
  rebuild_snapshot: '重建快照',
};

type Row = { toolName: string; mode: string };

const PRESETS: { key: string; label: string; hint: string; modeFor: (row: Row) => PolicyMode }[] = [
  {
    key: 'recommended',
    label: '推荐',
    hint: '读取直接放行，改写前问你',
    modeFor: (row) => {
      const hit = DEFAULT_TOOL_POLICIES.find((item) => item.toolName === row.toolName);
      return (hit?.mode as PolicyMode) ?? 'ask';
    },
  },
  {
    key: 'allow',
    label: '全部允许',
    hint: '不再弹窗，最省事',
    modeFor: () => 'allow',
  },
  {
    key: 'ask',
    label: '全部询问',
    hint: '每次调用都确认，最稳',
    modeFor: () => 'ask',
  },
];

export default function ToolPolicyScreen() {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  const load = useCallback(async () => {
    await ensureDb();
    const data = await getDb()
      .select({ toolName: toolPolicies.toolName, mode: toolPolicies.mode })
      .from(toolPolicies)
      .orderBy(toolPolicies.toolName);
    const byName = new Map(data.map((row) => [row.toolName, row.mode]));
    const registered = listRegisteredTools();
    const registeredSet = new Set(registered);
    const merged: Row[] = [
      ...registered.map((name) => ({
        toolName: name,
        mode:
          byName.get(name) ??
          DEFAULT_TOOL_POLICIES.find((item) => item.toolName === name)?.mode ??
          'ask',
      })),
      ...data.filter((row) => !registeredSet.has(row.toolName)),
    ].sort((a, b) => a.toolName.localeCompare(b.toolName));
    setRows(merged);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const applyPreset = async (name: string) => {
    const preset = PRESETS.find((item) => item.key === name);
    if (!preset) return;
    const next = rows.map((row) => ({ toolName: row.toolName, mode: preset.modeFor(row) }));
    for (const item of next) {
      await savePolicy(getDb(), item.toolName, item.mode);
    }
    setRows(next);
    setActivePreset(name);
  };

  const update = async (toolName: string, mode: PolicyMode) => {
    await savePolicy(getDb(), toolName, mode);
    setRows((previous) =>
      previous.map((row) => (row.toolName === toolName ? { ...row, mode } : row))
    );
    setActivePreset(null);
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
      <Stack.Screen options={{ title: '工具权限' }} />
      <Text style={styles.hint}>
        默认已经按「推荐」配置好，不用动。允许＝模型直接用；询问＝每次弹窗确认；禁止＝模型看不到这个工具。
      </Text>

      <Text style={styles.section}>一键预设</Text>
      <View style={styles.presets}>
        {PRESETS.map((preset) => (
          <Pressable
            key={preset.key}
            style={[styles.preset, activePreset === preset.key && styles.presetActive]}
            onPress={() => void applyPreset(preset.key)}
          >
            <Text style={[styles.presetLabel, activePreset === preset.key && styles.presetLabelActive]}>
              {preset.label}
            </Text>
            <Text style={[styles.presetHint, activePreset === preset.key && styles.presetHintActive]}>
              {preset.hint}
            </Text>
          </Pressable>
        ))}
      </View>

      <Text style={styles.section}>单独调整</Text>
      <Pressable style={styles.toggle} onPress={() => setExpanded((previous) => !previous)}>
        <Text style={styles.toggleText}>{expanded ? '收起逐项设置' : '展开逐项设置（可选）'}</Text>
      </Pressable>
      {expanded
        ? rows.map((row) => (
            <View key={row.toolName} style={styles.row}>
              <View style={styles.rowHead}>
                <Text style={styles.toolName}>{TOOL_LABELS[row.toolName] ?? row.toolName}</Text>
                <Text style={styles.toolKey}>{row.toolName}</Text>
              </View>
              <View style={styles.modes}>
                {MODES.map((mode) => {
                  const active = row.mode === mode.value;
                  return (
                    <Pressable
                      key={mode.value}
                      onPress={() => void update(row.toolName, mode.value)}
                      style={[styles.mode, active && styles.modeActive]}
                    >
                      <Text style={[styles.modeText, active && styles.modeTextActive]}>{mode.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ))
        : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  toggle: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e6e0d6',
    backgroundColor: '#ffffff',
    marginBottom: 10,
  },
  toggleText: { fontSize: 12, color: '#6b6257' },
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  content: { padding: 16, paddingBottom: 40 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#faf8f5' },
  hint: { fontSize: 12, color: '#8a8378', lineHeight: 18, marginBottom: 8 },
  section: { fontSize: 13, color: '#6b6257', marginTop: 18, marginBottom: 8 },
  presets: { flexDirection: 'row', gap: 8 },
  preset: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 12,
    padding: 10,
    backgroundColor: '#ffffff',
  },
  presetActive: { borderColor: '#3d3a35', backgroundColor: '#3d3a35' },
  presetLabel: { fontSize: 13, color: '#2f2b26', fontWeight: '600' },
  presetLabelActive: { color: '#faf8f5' },
  presetHint: { fontSize: 10, color: '#8a8378', marginTop: 4, lineHeight: 14 },
  presetHintActive: { color: '#d9d3c7' },
  row: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 8,
  },
  rowHead: { marginBottom: 10 },
  toolName: { fontSize: 14, color: '#2f2b26' },
  toolKey: { fontSize: 10, color: '#b3aa9c', marginTop: 2 },
  modes: { flexDirection: 'row', gap: 6 },
  mode: {
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  modeActive: { backgroundColor: '#3d3a35', borderColor: '#3d3a35' },
  modeText: { fontSize: 12, color: '#6b6257' },
  modeTextActive: { color: '#faf8f5' },
});