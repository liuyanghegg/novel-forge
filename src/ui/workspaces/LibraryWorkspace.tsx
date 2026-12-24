import { Pressable, ScrollView, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { authorStyles as styles } from '@/ui/authorStyles';
import type { Dimension } from '@/db/repos/dimensions';

export function LibraryWorkspace({ workId, dimensions }: { workId: string; dimensions: Dimension[] }) {
  const router = useRouter();
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.title}>故事资料库</Text>
      <Text style={styles.subtitle}>人物、世界与伏笔都归在这里。改设定时，能看到会影响哪些章节。</Text>
      <Pressable style={[styles.primary, { marginTop: 18 }]} onPress={() => router.push(`/work/${workId}/library`)}>
        <Text style={styles.primaryText}>搜索全部故事资料</Text>
      </Pressable>
      <Pressable style={[styles.secondary, { marginTop: 10 }]} onPress={() => router.push(`/work/${workId}/characters`)}>
        <Text style={styles.secondaryText}>人物档案</Text>
      </Pressable>
      <Pressable style={[styles.secondary, { marginTop: 10, marginBottom: 16 }]} onPress={() => router.push(`/work/${workId}/facts`)}>
        <Text style={styles.secondaryText}>全部事实与历史变化</Text>
      </Pressable>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {dimensions.map((item) => (
          <Pressable key={item.key} style={[styles.card, { width: '47%', marginBottom: 0 }]} onPress={() => router.push(`/work/${workId}/facts?kind=${item.key}`)}>
            <Text style={styles.cardTitle}>{item.label}</Text>
            <Text style={[styles.muted, { marginTop: 6 }]}>{item.summary}</Text>
          </Pressable>
        ))}
      </View>
      <View style={[styles.card, { marginTop: 18 }]}>
        <Text style={styles.cardTitle}>想改故事？</Text>
        <Text style={[styles.muted, { marginTop: 8 }]}>可以直接对助手说“把张三的欲望改成……”，也可以逐条编辑资料。</Text>
        <Pressable onPress={() => router.push(`/work/${workId}/chat`)}>
          <Text style={styles.link}>打开对话改稿 →</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}
