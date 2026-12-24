import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import { shareExport } from '@/domain/export/share';
import { shareBackup } from '@/domain/export/backupFile';
import { authorStyles as styles } from '@/ui/authorStyles';

export function TasksWorkspace({ workId }: { workId: string }) {
  const router = useRouter();
  const exportWork = async () => {
    try {
      await ensureDb();
      const result = await shareExport(getDb(), workId, 'md');
      Alert.alert('导出完成', result.shared ? '分享面板已打开' : `文件已保存：${result.path}`);
    } catch (error) {
      Alert.alert('导出失败', error instanceof Error ? error.message : String(error));
    }
  };
  const backup = async () => {
    try {
      await ensureDb();
      const result = await shareBackup(getDb(), workId, '作品');
      Alert.alert('备份完成', result.shared ? '分享面板已打开' : `文件已保存：${result.path}`);
    } catch (error) {
      Alert.alert('备份失败', error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.title}>任务与作品管理</Text>
      <Text style={styles.subtitle}>生成、历史版本和备份都在这里，不打扰正文写作。</Text>
      <View style={[styles.card, { marginTop: 18 }]}>
        <Text style={styles.cardTitle}>创作任务</Text>
        <Text style={[styles.muted, { marginTop: 8 }]}>批量生成章纲、蓝图或正文；可随时停止。</Text>
        <Pressable onPress={() => router.push(`/work/${workId}/chapters`)}>
          <Text style={styles.link}>批量写作与章节管理 →</Text>
        </Pressable>
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>历史与恢复</Text>
        <Text style={[styles.muted, { marginTop: 8 }]}>检查点保留作品状态，写坏可以回滚。</Text>
        <Pressable onPress={() => router.push(`/work/${workId}/checkpoints`)}>
          <Text style={styles.link}>查看检查点 →</Text>
        </Pressable>
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>导出与备份</Text>
        <Text style={[styles.muted, { marginTop: 8 }]}>把作品带走，或者保存一份可恢复的备份。</Text>
        <Pressable style={[styles.secondary, { marginTop: 14 }]} onPress={() => void exportWork()}>
          <Text style={styles.secondaryText}>导出 Markdown</Text>
        </Pressable>
        <Pressable style={[styles.secondary, { marginTop: 10 }]} onPress={() => void backup()}>
          <Text style={styles.secondaryText}>备份本书</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}
