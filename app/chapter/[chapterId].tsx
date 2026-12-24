import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ensureDb } from '@/db/bootstrap';
import { reviveRevision } from '@/domain/services/revive';
import { describeDiff, diffSummary } from '@/domain/services/diff';
import { getDb } from '@/db/client';
import { getChapter, listChapterRevisions } from '@/db/repos/works';

type ChapterRow = {
  id: string;
  workId: string;
  idx: number;
  title: string | null;
  status: string;
  canonicalRevisionId: string | null;
  currentRevisionId: string | null;
  wordCount: number | null;
};

type RevisionRow = {
  id: string;
  version: number;
  source: string;
  aiFlavorHits: number | null;
  content: string;
  createdAt: number;
};

const STATUS_LABEL: Record<string, string> = {
  planned: '待规划',
  blueprint_ready: '待写',
  draft_ready: '草稿',
  rejected: '已打回',
  pending_qa: '待校验',
  pending_qa_blocked: '校验未过',
  canonical: '已落地',
};

const SOURCE_LABEL: Record<string, string> = {
  writer: '初稿',
  polisher: '润色稿',
  manual: '手改',
};

export default function ChapterDetailScreen() {
  const params = useLocalSearchParams<{ chapterId: string }>();
  const chapterId = String(params.chapterId ?? '');

  const [chapter, setChapter] = useState<ChapterRow | null>(null);
  const [revisions, setRevisions] = useState<RevisionRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    await ensureDb();
    const db = getDb();
    const row = (await getChapter(db, chapterId)) as ChapterRow | null;
    setChapter(row);
    const list = await listChapterRevisions(db, chapterId);
    setRevisions(list);
    setSelectedId(row?.canonicalRevisionId ?? list[0]?.id ?? null);
    setLoading(false);
  }, [chapterId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator />
      </View>
    );
  }

  const selected = revisions.find((item) => item.id === selectedId) ?? revisions[0] ?? null;
  const current = revisions.find((item) => item.id === chapter?.currentRevisionId) ?? null;
  const compare =
    selected && current && selected.id !== current.id
      ? describeDiff(diffSummary(current.content, selected.content))
      : null;

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: chapter?.title ?? '章节详情' }} />

      <ScrollView contentContainerStyle={styles.content}>
        {chapter ? (
          <Text style={styles.meta}>
            第 {chapter.idx} 章 · {STATUS_LABEL[chapter.status] ?? chapter.status}
            {chapter.wordCount ? ` · ${chapter.wordCount} 字` : ''} · {revisions.length} 个版本
          </Text>
        ) : null}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.versionBar}>
          <View style={styles.versionRow}>
            {revisions.map((item) => {
              const active = item.id === selected?.id;
              return (
                <Pressable
                  key={item.id}
                  onPress={() => setSelectedId(item.id)}
                  style={[styles.versionChip, active && styles.versionChipActive]}
                >
                  <Text style={[styles.versionText, active && styles.versionTextActive]}>
                    v{item.version} · {SOURCE_LABEL[item.source] ?? item.source}
                    {item.aiFlavorHits !== null ? ` · AI 味 ${item.aiFlavorHits}` : ''}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>

        <View style={styles.card}>
          {compare ? <Text style={styles.diffLine}>{compare}</Text> : null}
          {selected ? (
            <Text style={styles.body}>{selected.content}</Text>
          ) : (
            <Text style={styles.placeholder}>这一章还没有任何版本。</Text>
          )}
        </View>

        {selected && selected.id !== chapter?.currentRevisionId ? (
          <Pressable
            style={styles.reviveButton}
            onPress={() =>
              void (async () => {
                try {
                  await reviveRevision(getDb(), chapterId, selected.id);
                  Alert.alert('已发起重检', `v${selected.version} 已复制成新修订并排队校验，通过后成为当前版本`);
                  await load();
                } catch (err) {
                  Alert.alert('重检失败', err instanceof Error ? err.message : String(err));
                }
              })()
            }
          >
            <Text style={styles.reviveText}>以 v{selected.version} 重新过门禁</Text>
          </Pressable>
        ) : null}

        <Text style={styles.hint}>
          回滚不直接改当前版本：旧版本会复制成一条新修订并重新走门禁，通过后才成为下一章的事实来源。
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#faf8f5' },
  content: { padding: 16, paddingBottom: 48 },
  meta: { fontSize: 12, color: '#8a8378', marginBottom: 12 },
  versionBar: { marginBottom: 12 },
  versionRow: { flexDirection: 'row', gap: 8 },
  versionChip: {
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: '#ffffff',
  },
  versionChipActive: { backgroundColor: '#3d3a35', borderColor: '#3d3a35' },
  versionText: { fontSize: 12, color: '#6b6257' },
  versionTextActive: { color: '#faf8f5' },
  card: { backgroundColor: '#ffffff', borderRadius: 14, padding: 18 },
  body: { fontSize: 16, color: '#2f2b26', lineHeight: 28 },
  placeholder: { fontSize: 13, color: '#a49b8d' },
  hint: { fontSize: 12, color: '#a49b8d', lineHeight: 18, marginTop: 16 },
  diffLine: { fontSize: 12, color: '#8a7a5f', marginBottom: 10 },
  reviveButton: {
    marginTop: 14,
    borderWidth: 1,
    borderColor: '#c9bfa9',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  reviveText: { fontSize: 13, color: '#3d3a35' },
});