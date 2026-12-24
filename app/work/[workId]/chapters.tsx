import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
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
import { createProviderSession } from '@/agent/runtime/session';
import { listChapters, createNextChapter, updateChapterTitle } from '@/db/repos/works';
import { autoWriteChapters } from '@/domain/services/autoWrite';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { listChapterBlueprints, type ChapterBlueprintRow } from '@/db/repos/blueprints';
import {
  startRewrite,
  stopRewrite,
  subscribeRewrite,
  type RewriteJob,
} from '@/domain/tasks/rewriteTask';

type ChapterRow = {
  id: string;
  idx: number;
  title: string | null;
  status: string;
  wordCount: number | null;
};

const STATUS_LABEL: Record<string, string> = {
  planned: '待规划',
  blueprint_ready: '待写',
  draft_ready: '草稿',
  rejected: '已打回',
  pending_qa: '待校验',
  pending_qa_blocked: '待修复',
  canonical: '已落地',
};

const ENTITY_LABEL: Record<string, string> = {
  character: '人物',
  location: '地点',
  faction: '组织',
  item: '物品',
  secret: '秘密',
  conflict: '冲突',
  event: '剧情节点',
  oath: '誓约',
};
export default function ChaptersScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ workId: string }>();
  const workId = String(params.workId ?? '');
  const [rows, setRows] = useState<ChapterRow[]>([]);
  const [blueprints, setBlueprints] = useState<Record<string, ChapterBlueprintRow>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [fromIdx, setFromIdx] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [editingChapter, setEditingChapter] = useState<{ id: string } | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [job, setJob] = useState<RewriteJob | null>(null);
  const stopRequestedRef = useRef(false);
  const [batchVisible, setBatchVisible] = useState(false);
  const [batchCount, setBatchCount] = useState('3');
  const [batchScope, setBatchScope] = useState<'outline' | 'blueprint' | 'full'>('blueprint');
  const [stepMode, setStepMode] = useState(false);

  const load = useCallback(async () => {
    await ensureDb();
    const db = getDb();
    setRows(await listChapters(db, workId));
    const list = await listChapterBlueprints(db, workId);
    setBlueprints(Object.fromEntries(list.map((item) => [item.chapterId, item])));
    setLoading(false);
  }, [workId]);

  useFocusEffect(
    useCallback(() => {
      void load();
      return subscribeRewrite((next) => {
        setJob(next);
        if (next && !next.running) void load();
      });
    }, [load])
  );

  const runRewrite = async (item: ChapterRow): Promise<void> => {
    const db = getDb();
    const session = await createProviderSession(db);
    await startRewrite({
      db,
      workId,
      chapter: { id: item.id, idx: item.idx },
      provider: session.provider,
      providerConfig: session.config,
      model: session.model,
      roleModels: session.roleModels,
      contextWindow: session.contextWindow,
      maxOutputTokens: session.maxOutputTokens,
    });
  };

  const handleBatch = async () => {
    if (busy) return;
    setBatchVisible(false);
    setBusy('batch');
    setMessage('批量写作中…');
    try {
      const db = getDb();
      const session = await createProviderSession(db);
      const result = await autoWriteChapters({
        db,
        workId,
        count: Math.max(1, Math.min(20, Number(batchCount) || 3)),
        scope: batchScope,
        provider: session.provider,
        providerConfig: session.config,
        model: session.model,
        roleModels: session.roleModels,
        contextWindow: session.contextWindow,
        maxOutputTokens: session.maxOutputTokens,
        ask: async () => true,
        rulebook: RULEBOOK,
        planFirst: true,
        mode: stepMode ? 'step' : 'auto',
        confirmStep: stepMode
          ? (entry) =>
              new Promise<boolean>((resolve) => {
                Alert.alert(
                  `第 ${entry.idx} 章完成`,
                  `当前状态 ${entry.status}${entry.words ? ` · ${entry.words} 字` : ''}，继续下一章？`,
                  [
                    { text: '停止', style: 'cancel', onPress: () => resolve(false) },
                    { text: '继续', onPress: () => resolve(true) },
                  ]
                );
              })
          : undefined,
        maxOutputTokensTotal: 20_000,
        maxDurationMs: 20 * 60 * 1000,
        onProgress: (line) => setMessage(line),
      });
      if (result.outline) {
        setMessage(`章纲完成：新建 ${result.outline.created} 章，跳过 ${result.outline.skipped} 章。`);
      } else if (result.planned !== undefined) {
        setMessage(`蓝图完成：${result.planned} 章已生成蓝图。`);
      } else {
        setMessage(`写作完成：${result.chapters.length} 章，输出 ${result.outputTokens} tokens。`);
      }
      await load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleAddChapter = async () => {
    const db = getDb();
    const created = await createNextChapter(db, workId);
    await load();
    router.push(`/work/${workId}/write?chapterId=${created.chapterId}`);
  };

  const saveChapterTitle = async () => {
    if (!editingChapter) return;
    await updateChapterTitle(getDb(), editingChapter.id, draftTitle);
    setEditingChapter(null);
    await load();
    setMessage('章节标题已更新');
  };

  const handleRewrite = (item: ChapterRow) => {
    if (busy) return;
    Alert.alert('重写本章', `将重新生成第${item.idx}章并重建快照，原内容会被覆盖。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '重写',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setBusy(item.id);
            setMessage(`正在重写第${item.idx}章…`);
            try {
              const outcome = await runRewrite(item);
              void outcome;
              setMessage(`第${item.idx}章已完成（详见上方进度卡）`);
              await load();
            } catch (err) {
              setMessage(err instanceof Error ? err.message : String(err));
            } finally {
              setBusy(null);
            }
          })();
        },
      },
    ]);
  };

  const handleBatchRewrite = () => {
    const from = Number(fromIdx.trim());
    if (!Number.isFinite(from) || from < 1) {
      Alert.alert('填章号', '输入一个正整数章号。');
      return;
    }
    const targets = rows.filter((row) => row.idx >= from);
    if (targets.length === 0) {
      Alert.alert('没有可重写的章节', `第 ${from} 章之后还没有章节。`);
      return;
    }
    Alert.alert(
      '从本章起重写',
      `将从第 ${from} 章起依次重写 ${targets.length} 章，每章重新过门禁，失败会停下。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '开始',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setBusy('batch');
              let done = 0;
              for (const target of targets) {
                setMessage(`正在重写第${target.idx}章（${done + 1}/${targets.length}）…`);
                try {
                  await runRewrite(target);
                  if (stopRequestedRef.current) break;
                  done += 1;
                } catch (err) {
                  setMessage(
                    `停在第${target.idx}章：${err instanceof Error ? err.message : String(err)}`
                  );
                  break;
                }
              }
              if (done === targets.length) setMessage(`已完成 ${done} 章重写。`);
              await load();
              setBusy(null);
            })();
          },
        },
      ]
    );
  };

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator />
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: '全部章节' }} />
      <FlatList
        data={rows}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <>
            <Text style={styles.hint}>共 {rows.length} 章。点章节进写作台，点「重写」重新生成。</Text>
            <View style={styles.topActions}>
              <Pressable
                style={styles.batchButton}
                onPress={() => setBatchVisible(true)}
                disabled={busy !== null}
              >
                <Text style={styles.batchButtonText}>
                  {busy === 'batch' ? '执行中…' : '批量写作'}
                </Text>
              </Pressable>
              <Pressable
                style={styles.ghostButton}
                onPress={() => void handleAddChapter()}
                disabled={busy !== null}
              >
                <Text style={styles.ghostButtonText}>新增一章</Text>
              </Pressable>
            </View>
            <View style={styles.batchRow}>
              <TextInput
                style={styles.batchInput}
                value={fromIdx}
                onChangeText={setFromIdx}
                keyboardType="number-pad"
                placeholder="从第几章开始"
              />
              <Pressable style={styles.batchButton} onPress={handleBatchRewrite} disabled={busy !== null}>
                <Text style={styles.batchButtonText}>
                  {busy === 'batch' ? '重写中…' : '批量重写'}
                </Text>
              </Pressable>
            </View>
            {job ? (
              <View style={styles.jobCard}>
                <Text style={styles.jobTitle}>
                  第{job.idx}章 ·
                  {job.running ? ' 重写中' : job.phase === 'done' ? ' 已完成' : ' 已结束'}
                </Text>
                <Text style={styles.jobText}>{job.message}</Text>
                {job.running ? (
                  <Pressable
                    onPress={() => {
                      stopRequestedRef.current = true;
                      stopRewrite();
                    }}
                  >
                    <Text style={styles.jobStop}>停止</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            {message ? <Text style={styles.message}>{message}</Text> : null}
          </>
        }
        ListEmptyComponent={<Text style={styles.empty}>还没有章节，回详情页生成章纲或新增一章。</Text>}
        renderItem={({ item }) => {
          const plan = blueprints[item.id];
          return (
            <View style={styles.card}>
              <View style={styles.cardHead}>
                <Pressable
                  onPress={() => {
                    setEditingChapter({ id: item.id });
                    setDraftTitle(item.title ?? '');
                  }}
                >
                  <Text style={styles.rowTitle}>{item.title ?? `第${item.idx}章`}</Text>
                </Pressable>
                <Text style={styles.rowMeta}>
                  {STATUS_LABEL[item.status] ?? item.status}
                  {item.wordCount ? ` · ${item.wordCount} 字` : ''}
                </Text>
              </View>
              {plan?.goal ? (
                <Text style={styles.planGoal}>{plan.goal}</Text>
              ) : (
                <Text style={styles.planEmpty}>还没有蓝图，先批量写蓝图再确认正文。</Text>
              )}
              {plan && plan.entities.length > 0 ? (
                <View style={styles.entityRow}>
                  {plan.entities.slice(0, 6).map((entity, index) => (
                    <Text key={index} style={styles.entityChip}>
                      {ENTITY_LABEL[entity.kind] ?? entity.kind}·{entity.name}
                      {entity.change ? `：${entity.change}` : ''}
                    </Text>
                  ))}
                </View>
              ) : null}
              {plan && plan.beats.length > 0 ? (
                <Text style={styles.beatText}>场景节拍 {plan.beats.length} 个</Text>
              ) : null}
              <View style={styles.actions}>
                <Pressable
                  style={styles.actionButton}
                  onPress={() => router.push(`/work/${workId}/write?chapterId=${item.id}`)}
                >
                  <Text style={styles.actionText}>{plan ? '确认并写正文' : '生成正文'}</Text>
                </Pressable>
                <Pressable onPress={() => handleRewrite(item)} disabled={busy !== null} hitSlop={8}>
                  <Text style={styles.rowAction}>{busy === item.id ? '重写中' : '重写'}</Text>
                </Pressable>
              </View>
            </View>
          );
        }}
      />

      <Modal visible={editingChapter !== null} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>章节标题</Text>
            <Text style={styles.modalHint}>改完点保存，导出与章节列表会同步。</Text>
            <TextInput
              style={styles.input}
              value={draftTitle}
              onChangeText={setDraftTitle}
              placeholder="第N章 标题"
            />
            <View style={styles.modalActions}>
              <Pressable style={styles.ghostButton} onPress={() => setEditingChapter(null)}>
                <Text style={styles.ghostButtonText}>取消</Text>
              </Pressable>
              <Pressable style={styles.actionButton} onPress={() => void saveChapterTitle()}>
                <Text style={styles.actionText}>保存</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={batchVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>批量写作</Text>
            <Text style={styles.modalHint}>章数</Text>
            <TextInput
              style={styles.input}
              value={batchCount}
              onChangeText={setBatchCount}
              keyboardType="number-pad"
              placeholder="3"
            />
            <Text style={styles.modalHint}>范围</Text>
            <View style={styles.scopeRow}>
              {([
                { value: 'outline', label: '只写章纲' },
                { value: 'blueprint', label: '只写蓝图' },
                { value: 'full', label: '蓝图+正文' },
              ] as const).map((item) => (
                <Pressable
                  key={item.value}
                  style={[styles.scopeChip, batchScope === item.value && styles.scopeChipActive]}
                  onPress={() => setBatchScope(item.value)}
                >
                  <Text
                    style={[styles.scopeText, batchScope === item.value && styles.scopeTextActive]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.modalHint}>节奏</Text>
            <View style={styles.scopeRow}>
              <Pressable
                style={[styles.scopeChip, !stepMode && styles.scopeChipActive]}
                onPress={() => setStepMode(false)}
              >
                <Text style={[styles.scopeText, !stepMode && styles.scopeTextActive]}>一口气写完</Text>
              </Pressable>
              <Pressable
                style={[styles.scopeChip, stepMode && styles.scopeChipActive]}
                onPress={() => setStepMode(true)}
              >
                <Text style={[styles.scopeText, stepMode && styles.scopeTextActive]}>逐章确认</Text>
              </Pressable>
            </View>
            <View style={styles.modalActions}>
              <Pressable style={styles.ghostButton} onPress={() => setBatchVisible(false)}>
                <Text style={styles.ghostButtonText}>取消</Text>
              </Pressable>
              <Pressable style={styles.actionButton} onPress={() => void handleBatch()}>
                <Text style={styles.actionText}>开始</Text>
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
  list: { padding: 16, paddingBottom: 40 },
  hint: { fontSize: 12, color: '#8a8378', marginBottom: 12 },
  topActions: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  ghostButton: {
    borderWidth: 1,
    borderColor: '#c9bfa9',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
    alignItems: 'center',
  },
  ghostButtonText: { fontSize: 13, color: '#3d3a35' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(47,43,38,0.4)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: { backgroundColor: '#ffffff', borderRadius: 16, padding: 18 },
  modalTitle: { fontSize: 16, color: '#2f2b26', marginBottom: 8 },
  modalHint: { fontSize: 12, color: '#6b6257', marginTop: 10, marginBottom: 6 },
  input: {
    backgroundColor: '#faf8f5',
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    color: '#2f2b26',
  },
  scopeRow: { flexDirection: 'row', gap: 8 },
  scopeChip: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
  },
  scopeChipActive: { backgroundColor: '#3d3a35', borderColor: '#3d3a35' },
  scopeText: { fontSize: 12, color: '#6b6257' },
  scopeTextActive: { color: '#faf8f5' },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 14 },
  batchRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  batchInput: {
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
  batchButton: {
    backgroundColor: '#3d3a35',
    borderRadius: 10,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  batchButtonText: { color: '#faf8f5', fontSize: 13 },
  message: { fontSize: 12, color: '#6b6257', marginBottom: 10 },
  jobCard: {
    backgroundColor: '#fff6e8',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 10,
    gap: 6,
  },
  jobTitle: { fontSize: 13, color: '#7a5c33' },
  jobText: { fontSize: 12, color: '#8a7a5f' },
  jobStop: { fontSize: 12, color: '#a04a4a' },
  empty: { fontSize: 13, color: '#a49b8d', textAlign: 'center', marginTop: 40 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginBottom: 10,
    gap: 12,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginBottom: 10,
    gap: 6,
  },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  planGoal: { fontSize: 12, color: '#4a453d', lineHeight: 18 },
  planEmpty: { fontSize: 12, color: '#a49b8d' },
  entityRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  entityChip: {
    fontSize: 11,
    color: '#7a5c33',
    backgroundColor: '#fff6e8',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  beatText: { fontSize: 11, color: '#8a8378' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 4 },
  actionButton: {
    backgroundColor: '#3d3a35',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  actionText: { fontSize: 12, color: '#faf8f5' },
  rowMain: { flex: 1 },
  rowTitle: { fontSize: 15, color: '#2f2b26' },
  rowMeta: { fontSize: 12, color: '#8a8378', marginTop: 4 },
  rowAction: { fontSize: 13, color: '#8a7a5f' },
});