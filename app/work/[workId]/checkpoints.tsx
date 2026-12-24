import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import {
  createCheckpoint,
  listCheckpoints,
  restoreCheckpoint,
} from '@/domain/services/checkpoint';
import { createFileCheckpointStore } from '@/domain/services/checkpointStore';

type CheckpointRow = {
  id: string;
  chapterIdx: number | null;
  kind: string;
  label: string | null;
  sizeBytes: number | null;
  createdAt: number;
};

const KIND_LABEL: Record<string, string> = {
  pre_generate: '生成前',
  post_land: '落地后',
  manual: '手动',
  volume_milestone: '卷里程碑',
};

function kindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? kind;
}

function formatTime(value: number): string {
  const date = new Date(value);
  const pad = (input: number) => String(input).padStart(2, '0');
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatSize(bytes: number | null): string {
  if (!bytes) return '';
  return bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;
}

export default function CheckpointsScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ workId: string }>();
  const workId = String(params.workId ?? '');

  const [rows, setRows] = useState<CheckpointRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<CheckpointRow | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    await ensureDb();
    const rows = await listCheckpoints(getDb(), workId);
    setRows(
      [...rows]
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((row) => ({
          id: row.id,
          chapterIdx: row.chapterIdx,
          kind: row.kind,
          label: row.label,
          sizeBytes: row.sizeBytes,
          createdAt: row.createdAt,
        }))
    );
    setLoading(false);
  }, [workId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRestore = async () => {
    if (!target || busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const db = getDb();
      const store = createFileCheckpointStore();
      // 回滚本身也会覆盖当前状态，先给当前状态留一个反悔点。
      await createCheckpoint(db, store, {
        workId,
        kind: 'manual',
        label: `回滚到 ${kindLabel(target.kind)} #${target.id.slice(-6)} 之前`,
      });
      await restoreCheckpoint(db, store, target.id);
      setMessage(`已回滚到 ${kindLabel(target.kind)} · ${formatTime(target.createdAt)}，回滚前的状态已另存为检查点`);
      setTarget(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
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
    <View style={styles.screen}>
      <Stack.Screen options={{ title: '检查点' }} />

      <FlatList
        data={rows}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <View style={styles.head}>
            <Text style={styles.hint}>
              每次生成前会自动打点，保留最近 20 个，卷里程碑永久保留。回滚会覆盖当前章节、状态与快照。
            </Text>
            {message ? <Text style={styles.success}>{message}</Text> : null}
            {error ? <Text style={styles.error}>{error}</Text> : null}
          </View>
        }
        ListEmptyComponent={<Text style={styles.empty}>还没有检查点。生成一章后会自动创建。</Text>}
        renderItem={({ item }) => (
          <View style={styles.row}>
            <View style={styles.rowMain}>
              <Text style={styles.rowTitle}>
                {kindLabel(item.kind)}
                {item.chapterIdx ? ` · 第${item.chapterIdx}章` : ''}
              </Text>
              <Text style={styles.rowMeta}>
                {formatTime(item.createdAt)}
                {item.sizeBytes ? ` · ${formatSize(item.sizeBytes)}` : ''}
                {item.label ? ` · ${item.label}` : ''}
              </Text>
            </View>
            <Pressable style={styles.restoreButton} onPress={() => setTarget(item)}>
              <Text style={styles.restoreText}>回滚</Text>
            </Pressable>
          </View>
        )}
      />

      <View style={styles.footer}>
        <Pressable style={styles.secondaryButton} onPress={() => router.back()}>
          <Text style={styles.secondaryButtonText}>返回作品</Text>
        </Pressable>
      </View>

      <Modal visible={target !== null} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>回滚确认</Text>
            <Text style={styles.modalBody}>
              将把作品的章节、实体状态、伏笔与事实快照恢复到{' '}
              {target ? `${kindLabel(target.kind)} · ${formatTime(target.createdAt)}` : ''}。
              当前状态会先自动存为一个新的检查点，可以再次回滚回来。
            </Text>
            <View style={styles.modalActions}>
              <Pressable
                style={styles.ghostButton}
                onPress={() => setTarget(null)}
                disabled={busy}
              >
                <Text style={styles.ghostButtonText}>取消</Text>
              </Pressable>
              <Pressable
                style={[styles.dangerButton, busy && styles.disabled]}
                onPress={() => void handleRestore()}
                disabled={busy}
              >
                <Text style={styles.dangerButtonText}>{busy ? '回滚中…' : '确认回滚'}</Text>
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
  list: { padding: 16, paddingBottom: 96 },
  head: { marginBottom: 12, gap: 8 },
  hint: { fontSize: 12, color: '#8a8378', lineHeight: 18 },
  success: { fontSize: 12, color: '#4a6b45', lineHeight: 18 },
  error: { fontSize: 12, color: '#a2453a', lineHeight: 18 },
  empty: { fontSize: 13, color: '#a49b8d', textAlign: 'center', marginTop: 40 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 8,
    gap: 12,
  },
  rowMain: { flex: 1 },
  rowTitle: { fontSize: 14, color: '#2f2b26' },
  rowMeta: { fontSize: 11, color: '#8a8378', marginTop: 4, lineHeight: 16 },
  restoreButton: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: '#f1ece3' },
  restoreText: { fontSize: 12, color: '#7a5c33' },
  footer: { position: 'absolute', left: 16, right: 16, bottom: 24 },
  secondaryButton: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  secondaryButtonText: { color: '#3d3a35', fontSize: 14 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(47,43,38,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: { width: '100%', backgroundColor: '#fffdf9', borderRadius: 16, padding: 20 },
  modalTitle: { fontSize: 16, color: '#2f2b26', marginBottom: 10 },
  modalBody: { fontSize: 13, color: '#6b6257', lineHeight: 20 },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 18 },
  ghostButton: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 },
  ghostButtonText: { fontSize: 14, color: '#8a8378' },
  dangerButton: { backgroundColor: '#a2453a', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 },
  dangerButtonText: { fontSize: 14, color: '#fffdf9' },
  disabled: { opacity: 0.6 },
});