import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import { findChapterForLibraryEntry, LIBRARY_KIND_LABEL, listLibraryEntries, type LibraryEntry } from '@/domain/services/library';
import { authorStyles as styles } from '@/ui/authorStyles';

const FILTERS = ['all', 'character', 'location', 'faction', 'item', 'foreshadow'];

export default function StoryLibraryScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ workId: string }>();
  const workId = String(params.workId ?? '');
  const [entries, setEntries] = useState<LibraryEntry[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    await ensureDb();
    setEntries(await listLibraryEntries(getDb(), workId));
    setLoading(false);
  }, [workId]);
  useEffect(() => { void load(); }, [load]);

  const visible = useMemo(() => entries.filter((entry) => {
    if (filter !== 'all' && entry.kind !== filter) return false;
    const haystack = `${entry.name} ${entry.summary}`.toLowerCase();
    return haystack.includes(query.trim().toLowerCase());
  }), [entries, filter, query]);

  const openChapter = async (entry: LibraryEntry) => {
    const chapter = await findChapterForLibraryEntry(getDb(), workId, entry.firstChapterIdx);
    if (chapter) router.push(`/work/${workId}/write?chapterId=${chapter.id}`);
  };

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: '故事资料库' }} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>你的故事世界</Text>
        <Text style={styles.subtitle}>搜索人物、地点与伏笔，也能直接回到它们出现的章节。</Text>
        <TextInput style={[styles.input, { marginTop: 18 }]} value={query} onChangeText={setQuery} placeholder="搜索名字、欲望、线索……" />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginVertical: 14 }}>
          {FILTERS.map((key) => (
            <Pressable key={key} style={[styles.tag, filter === key && { backgroundColor: '#3d3a35' }]} onPress={() => setFilter(key)}>
              <Text style={[styles.tagText, filter === key && { color: '#faf8f5' }]}>{key === 'all' ? '全部' : LIBRARY_KIND_LABEL[key]}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <Pressable style={[styles.secondary, { marginBottom: 16 }]} onPress={() => router.push(`/work/${workId}/characters`)}>
          <Text style={styles.secondaryText}>新建人物 / 编辑人物档案</Text>
        </Pressable>
        {loading ? <ActivityIndicator /> : visible.length === 0 ? (
          <View style={styles.card}><Text style={styles.muted}>{query ? '没有找到匹配的资料。' : '写几章后，人物与伏笔会自动汇总到这里。'}</Text></View>
        ) : visible.map((entry) => (
          <View key={entry.id} style={styles.card}>
            <View style={[styles.row, { justifyContent: 'space-between' }]}>
              <Text style={styles.tagText}>{LIBRARY_KIND_LABEL[entry.kind] ?? entry.kind}</Text>
              {entry.status ? <Text style={styles.muted}>{entry.status}</Text> : null}
            </View>
            <Text style={[styles.cardTitle, { marginTop: 8 }]}>{entry.name}</Text>
            <Text style={[styles.muted, { marginTop: 7 }]}>{entry.summary}</Text>
            <View style={[styles.row, { marginTop: 10, flexWrap: 'wrap' }]}>
              {entry.firstChapterIdx ? (
                <Pressable onPress={() => void openChapter(entry)}>
                  <Text style={styles.link}>第 {entry.firstChapterIdx} 章出场 →</Text>
                </Pressable>
              ) : null}
              {entry.chapterIdx ? <Text style={styles.muted}>第 {entry.chapterIdx} 章回收</Text> : null}
              <Pressable onPress={() => router.push(`/work/${workId}/facts?kind=${entry.kind === 'foreshadow' ? 'foreshadow' : entry.kind}`)}>
                <Text style={styles.link}>查看与编辑 →</Text>
              </Pressable>
            </View>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}
