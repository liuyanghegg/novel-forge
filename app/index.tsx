import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, Text, View } from 'react-native';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import { deleteWork, listWorks } from '@/db/repos/works';
import { authorStyles as styles } from '@/ui/authorStyles';

type WorkRow = { id: string; title: string; genre: string | null };
const COVER_COLORS = ['#8fa88b', '#a8907d', '#7d8ea8', '#a87d92', '#8b8fa8', '#a8a07d'];
function coverColor(title: string): string {
  let hash = 0;
  for (let i = 0; i < title.length; i += 1) hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  return COVER_COLORS[hash % COVER_COLORS.length];
}

export default function BookshelfScreen() {
  const router = useRouter();
  const [rows, setRows] = useState<WorkRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      await ensureDb();
      setRows(await listWorks(getDb()));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setLoading(false); }
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const confirmDelete = (item: WorkRow) => {
    Alert.alert('删除作品', `确定删除《${item.title}》？章节、人物、伏笔会一起删除，无法恢复。`, [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: () => {
        void (async () => {
          try { await deleteWork(getDb(), item.id); await load(); }
          catch (err) { setError(err instanceof Error ? err.message : String(err)); }
        })();
      } },
    ]);
  };

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ headerRight: () => (
        <Pressable onPress={() => router.push('/settings/providers')} hitSlop={8}>
          <Text style={styles.link}>设置</Text>
        </Pressable>
      ) }} />
      {loading ? <View style={styles.center}><ActivityIndicator /></View> : error ? (
        <View style={styles.center}>
          <Text style={styles.sectionTitle}>暂时无法打开书架</Text>
          <Text style={styles.muted}>{error}</Text>
        </View>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[styles.content, { paddingBottom: 110 }]}
          ListHeaderComponent={rows.length > 0 ? (
            <View style={{ marginBottom: 22 }}>
              <Text style={styles.title}>继续你的故事</Text>
              <Text style={styles.subtitle}>从上次停下的地方接着写。</Text>
            </View>
          ) : undefined}
          ListEmptyComponent={
            <View style={{ paddingTop: 100, alignItems: 'center', paddingHorizontal: 28 }}>
              <Text style={styles.title}>从一个念头开始</Text>
              <Text style={[styles.subtitle, { textAlign: 'center', marginTop: 12 }]}>
                一句话灵感就够了。AI 帮你补全世界与大纲，正文始终由你决定。
              </Text>
            </View>
          }
          renderItem={({ item, index }) => (
            <Pressable style={[styles.card, { flexDirection: 'row', alignItems: 'center', gap: 14 }]} onPress={() => router.push(`/work/${item.id}`)} onLongPress={() => confirmDelete(item)} delayLongPress={500}>
              <View style={{ width: 52, height: 72, borderRadius: 8, backgroundColor: coverColor(item.title), alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ fontSize: 24, color: '#fff' }}>{item.title.slice(0, 1)}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>{item.title}</Text>
                <Text style={[styles.muted, { marginTop: 5 }]}>{item.genre ?? '未设题材'}</Text>
                <Text style={[styles.link, { marginTop: 8 }]}>{index === 0 ? '继续写作 →' : '打开作品 →'}</Text>
              </View>
            </Pressable>
          )}
        />
      )}
      <View style={{ position: 'absolute', left: 16, right: 16, bottom: 24 }}>
        <Pressable style={styles.primary} onPress={() => router.push('/new-work')}>
          <Text style={styles.primaryText}>新建作品</Text>
        </Pressable>
      </View>
    </View>
  );
}
