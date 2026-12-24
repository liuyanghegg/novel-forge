import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import { formatFactValue, loadWorkFacts, type WorkFactGroup } from '@/db/repos/facts';
import {
  listForeshadowRows,
  loadHardRules,
  loadTimeline,
  type ForeshadowRow,
} from '@/db/repos/dimensions';
import {
  saveEntityState,
  saveForeshadowStatus,
  saveHardRules,
  saveTimeline,
} from '@/db/repos/dimensionEdit';
import { listChapters } from '@/db/repos/works';
import { analyzeImpact, describeImpact } from '@/domain/services/impact';

const KIND_LABEL: Record<string, string> = {
  character: '角色',
  faction: '组织',
  item: '道具',
  location: '地点',
  conflict: '冲突',
  secret: '秘密',
  event: '剧情节点',
  oath: '誓约',
};

const DIMENSION_TITLE: Record<string, string> = {
  foreshadow: '伏笔',
  timeline: '时间线',
  rule: '规则',
};

const FORESHADOW_STATUS = ['open', 'paid', 'dropped'];

export default function FactsScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ workId: string; kind?: string }>();
  const workId = String(params.workId ?? '');
  const kind = params.kind ? String(params.kind) : '';

  const [groups, setGroups] = useState<WorkFactGroup[]>([]);
  const [foreshadows, setForeshadows] = useState<ForeshadowRow[]>([]);
  const [timeline, setTimeline] = useState<{ day: number; slot?: string; elapsed?: string } | null>(
    null
  );
  const [rules, setRules] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const [editing, setEditing] = useState<WorkFactGroup | null>(null);
  const [editField, setEditField] = useState('state');
  const [editValue, setEditValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [newRule, setNewRule] = useState('');
  const [timelineDay, setTimelineDay] = useState('');
  const [timelineSlot, setTimelineSlot] = useState('');

  const load = useCallback(async () => {
    await ensureDb();
    const db = getDb();
    if (kind === 'foreshadow') {
      setForeshadows(await listForeshadowRows(db, workId));
    } else if (kind === 'timeline') {
      setTimeline(await loadTimeline(db, workId));
    } else if (kind === 'rule') {
      setRules(await loadHardRules(db, workId));
    } else {
      const all = await loadWorkFacts(db, workId);
      setGroups(kind ? all.filter((group) => group.kind === kind) : all);
    }
    setLoading(false);
  }, [kind, workId]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = (entityId: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(entityId)) next.delete(entityId);
      else next.add(entityId);
      return next;
    });
  };

  const reportImpact = async (entityId: string, name: string) => {
    const db = getDb();
    const chapterRows = await listChapters(db, workId);
    const latestIdx = chapterRows.length > 0 ? chapterRows[chapterRows.length - 1].idx : 1;
    const findings = await analyzeImpact(db, workId, {
      entityIds: [entityId],
      entityNames: [name],
      stateChangedAtChapterIdx: latestIdx,
    });
    if (findings.length === 0) return;
    const lines = findings.slice(0, 4).map((finding) => describeImpact(finding));
    Alert.alert(
      `有 ${findings.length} 处下游受影响`,
      `${lines.join('\n')}\n\n改设定后需要重写这些章节，才能保持一致。`,
      [
        { text: '稍后', style: 'cancel' },
        {
          text: '让 AI 重写',
          onPress: () =>
            router.push(
              `/work/${workId}/chat?q=${encodeURIComponent(
                `「${name}」的设定刚改过，请重写受影响章节，保持前后一致。`
              )}`
            ),
        },
      ]
    );
  };

  const openEditor = (group: WorkFactGroup) => {
    setEditing(group);
    setEditField(group.latest[0]?.field ?? 'state');
    setEditValue('');
  };

  const handleSaveState = async () => {
    if (!editing || saving) return;
    const field = editField.trim();
    const value = editValue.trim();
    if (!field || !value) {
      Alert.alert('填完整', '字段名和值都要填。');
      return;
    }
    setSaving(true);
    try {
      const db = getDb();
      const chapterRows = await listChapters(db, workId);
      const chapterIdx = chapterRows.length > 0 ? chapterRows[chapterRows.length - 1].idx : 1;
      await saveEntityState(db, {
        workId,
        entityId: editing.entityId,
        dim: 'state',
        field,
        value,
        chapterIdx,
        reason: '用户在事实面板手动修改',
      });
      setEditing(null);
      await load();
      await reportImpact(editing.entityId, editing.name);
    } catch (err) {
      Alert.alert('保存失败', err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleAddRule = async () => {
    const text = newRule.trim();
    if (!text) return;
    const next = [...rules, text];
    await saveHardRules(getDb(), workId, next);
    setNewRule('');
    setRules(next);
  };

  const handleRemoveRule = (index: number) => {
    Alert.alert('删除规则', '确定删除这条硬规则？', [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            const next = rules.filter((_, index2) => index2 !== index);
            await saveHardRules(getDb(), workId, next);
            setRules(next);
          })();
        },
      },
    ]);
  };

  const handleSaveTimeline = async () => {
    const day = Number(timelineDay.trim());
    if (!Number.isFinite(day) || day <= 0) {
      Alert.alert('填完整', '第几天要填正整数。');
      return;
    }
    const db = getDb();
    const chapterRows = await listChapters(db, workId);
    const chapterIdx = chapterRows.length > 0 ? chapterRows[chapterRows.length - 1].idx : 1;
    await saveTimeline(db, {
      workId,
      day,
      slot: timelineSlot.trim() || undefined,
      chapterIdx,
    });
    setTimelineDay('');
    setTimelineSlot('');
    await load();
  };

  const handleToggleForeshadow = (item: ForeshadowRow) => {
    const nextStatus =
      FORESHADOW_STATUS[(FORESHADOW_STATUS.indexOf(item.status) + 1) % FORESHADOW_STATUS.length];
    Alert.alert('修改伏笔状态', `${item.code}：${item.status} → ${nextStatus}`, [
      { text: '取消', style: 'cancel' },
      {
        text: '确定',
        onPress: () => {
          void (async () => {
            await saveForeshadowStatus(getDb(), workId, item.code, nextStatus);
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

  const title = DIMENSION_TITLE[kind] ?? (kind ? (KIND_LABEL[kind] ?? '事实面板') : '事实面板');

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title }} />

      {kind === 'foreshadow' ? (
        <FlatList
          data={foreshadows}
          keyExtractor={(item) => item.code}
          contentContainerStyle={styles.list}
          ListHeaderComponent={
            <Text style={styles.hint}>点任意伏笔切换状态（未回收 → 已回收 → 已放弃）。</Text>
          }
          ListEmptyComponent={<Text style={styles.empty}>还没有伏笔。</Text>}
          renderItem={({ item }) => (
            <Pressable style={styles.card} onPress={() => handleToggleForeshadow(item)}>
              <Text style={styles.cardTitle}>{item.code}</Text>
              <Text style={styles.cardMeta}>
                层级 T{item.tier} · {item.status}（点按切换）
              </Text>
              {item.note ? <Text style={styles.note}>{item.note}</Text> : null}
            </Pressable>
          )}
        />
      ) : kind === 'timeline' ? (
        <View style={styles.list}>
          <View style={styles.card}>
            <Text style={styles.cardTitle}>当前时间</Text>
            <Text style={styles.cardMeta}>
              {timeline
                ? `第 ${timeline.day} 天${timeline.slot ? ` · ${timeline.slot}` : ''}`
                : '还没有时间推进记录'}
            </Text>
            {timeline?.elapsed ? <Text style={styles.note}>{timeline.elapsed}</Text> : null}
          </View>
          <View style={styles.card}>
            <Text style={styles.cardTitle}>推进时间</Text>
            <Text style={styles.cardMeta}>写给下一章读到的时间点，按章节追加。</Text>
            <View style={styles.addRow}>
              <TextInput
                style={styles.addInput}
                value={timelineDay}
                onChangeText={setTimelineDay}
                keyboardType="number-pad"
                placeholder="第几天"
              />
              <TextInput
                style={styles.addInput}
                value={timelineSlot}
                onChangeText={setTimelineSlot}
                placeholder="时段，如 夜"
              />
              <Pressable style={styles.addButton} onPress={() => void handleSaveTimeline()}>
                <Text style={styles.addButtonText}>保存</Text>
              </Pressable>
            </View>
          </View>
        </View>
      ) : kind === 'rule' ? (
        <FlatList
          data={rules}
          keyExtractor={(item, index) => `${index}-${item}`}
          contentContainerStyle={styles.list}
          ListHeaderComponent={
            <>
              <Text style={styles.hint}>作品级硬规则，每章作为受保护段落进入上下文。</Text>
              <View style={styles.addRow}>
                <TextInput
                  style={styles.addInput}
                  value={newRule}
                  onChangeText={setNewRule}
                  placeholder="新增一条规则"
                />
                <Pressable style={styles.addButton} onPress={() => void handleAddRule()}>
                  <Text style={styles.addButtonText}>添加</Text>
                </Pressable>
              </View>
            </>
          }
          ListEmptyComponent={<Text style={styles.empty}>还没有设置硬规则。</Text>}
          renderItem={({ item, index }) => (
            <View style={styles.card}>
              <View style={styles.ruleRow}>
                <Text style={styles.ruleText}>{item}</Text>
                <Pressable onPress={() => handleRemoveRule(index)} hitSlop={8}>
                  <Text style={styles.remove}>删除</Text>
                </Pressable>
              </View>
            </View>
          )}
        />
      ) : (
        <FlatList
          data={groups}
          keyExtractor={(item) => item.entityId}
          contentContainerStyle={styles.list}
          ListHeaderComponent={
            <Text style={styles.hint}>
              {kind
                ? `${KIND_LABEL[kind] ?? kind}维度的状态。点「改」追加一条新状态，改完会提示受影响的章节。`
                : '这里显示每个实体在落地章节里的状态变化。点「改」可手动追加状态。'}
            </Text>
          }
          ListEmptyComponent={<Text style={styles.empty}>这一维度还没有记录。</Text>}
          renderItem={({ item }) => {
            const open = expanded.has(item.entityId);
            return (
              <View style={styles.card}>
                <Pressable style={styles.cardHead} onPress={() => toggle(item.entityId)}>
                  <View style={styles.cardTitleBox}>
                    <Text style={styles.cardTitle}>{item.name}</Text>
                    <Text style={styles.cardMeta}>
                      {KIND_LABEL[item.kind] ?? item.kind} · {item.history.length} 条状态
                    </Text>
                  </View>
                  <Pressable onPress={() => openEditor(item)} hitSlop={8}>
                    <Text style={styles.edit}>改</Text>
                  </Pressable>
                </Pressable>

                {item.latest.length === 0 ? (
                  <Text style={styles.emptyLine}>暂无状态记录</Text>
                ) : open ? (
                  item.history.map((row, index) => (
                    <View
                      key={`${row.dim}-${row.field}-${row.chapterIdx}-${index}`}
                      style={styles.historyRow}
                    >
                      <Text style={styles.historyChapter}>第{row.chapterIdx}章</Text>
                      <Text style={styles.historyField}>
                        {row.dim}·{row.field}
                      </Text>
                      <Text style={styles.historyValue}>{formatFactValue(row.value)}</Text>
                    </View>
                  ))
                ) : (
                  item.latest.map((row) => (
                    <View key={`${row.dim}-${row.field}`} style={styles.latestRow}>
                      <Text style={styles.latestField}>
                        {row.dim}·{row.field}
                      </Text>
                      <Text style={styles.latestValue} numberOfLines={1}>
                        {formatFactValue(row.value)}
                      </Text>
                    </View>
                  ))
                )}
              </View>
            );
          }}
        />
      )}

      <Modal visible={editing !== null} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>改「{editing?.name}」的状态</Text>
            <Text style={styles.modalHint}>追加一条新状态，下一章读到的是这条。</Text>
            <Text style={styles.inputLabel}>字段</Text>
            <TextInput
              style={styles.input}
              value={editField}
              onChangeText={setEditField}
              placeholder="state / location / desire / holder"
            />
            <Text style={styles.inputLabel}>值</Text>
            <TextInput
              style={styles.input}
              value={editValue}
              onChangeText={setEditValue}
              placeholder="例如：在渡口摆渡为生"
            />
            <View style={styles.modalActions}>
              <Pressable style={styles.ghost} onPress={() => setEditing(null)}>
                <Text style={styles.ghostText}>取消</Text>
              </Pressable>
              <Pressable style={styles.primary} onPress={() => void handleSaveState()} disabled={saving}>
                <Text style={styles.primaryText}>{saving ? '保存中…' : '保存'}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#faf8f5' },
  list: { padding: 16, paddingBottom: 48 },
  hint: { fontSize: 12, color: '#8a8378', lineHeight: 18, marginBottom: 12 },
  empty: { fontSize: 13, color: '#a49b8d', textAlign: 'center', marginTop: 40 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 10,
  },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  cardTitleBox: { flex: 1 },
  cardTitle: { fontSize: 15, color: '#2f2b26' },
  cardMeta: { fontSize: 11, color: '#8a8378', marginTop: 4 },
  edit: { fontSize: 13, color: '#8a7a5f' },
  note: { fontSize: 12, color: '#6b6257', marginTop: 8, lineHeight: 18 },
  ruleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  ruleText: { flex: 1, fontSize: 13, color: '#2f2b26', lineHeight: 20 },
  remove: { fontSize: 12, color: '#a04a4a' },
  addRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  addInput: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    color: '#2f2b26',
  },
  addButton: {
    backgroundColor: '#3d3a35',
    borderRadius: 10,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  addButtonText: { color: '#faf8f5', fontSize: 13 },
  emptyLine: { fontSize: 12, color: '#a49b8d', marginTop: 10 },
  latestRow: {
    flexDirection: 'row',
    marginTop: 8,
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: '#f3eee6',
    paddingTop: 8,
  },
  latestField: { fontSize: 12, color: '#8a8378', width: 110 },
  latestValue: { flex: 1, fontSize: 12, color: '#2f2b26' },
  historyRow: { flexDirection: 'row', gap: 10, marginTop: 8 },
  historyChapter: { fontSize: 11, color: '#8a7a5f', width: 56 },
  historyField: { fontSize: 11, color: '#8a8378', width: 100 },
  historyValue: { flex: 1, fontSize: 11, color: '#2f2b26' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(47,43,38,0.4)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: { backgroundColor: '#ffffff', borderRadius: 16, padding: 18 },
  modalTitle: { fontSize: 16, color: '#2f2b26', marginBottom: 6 },
  modalHint: { fontSize: 12, color: '#8a8378', marginBottom: 12 },
  inputLabel: { fontSize: 12, color: '#6b6257', marginTop: 10, marginBottom: 6 },
  input: {
    backgroundColor: '#faf8f5',
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    color: '#2f2b26',
  },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 14 },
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