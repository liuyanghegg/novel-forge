import { Stack } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import { listWorks } from '@/db/repos/works';
import { writeAuditExport } from '@/domain/services/export';

type WorkRow = { id: string; title: string };

export default function DataScreen() {
  const [works, setWorks] = useState<WorkRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      await ensureDb();
      setWorks(await listWorks(getDb()));
      setLoading(false);
    })();
  }, []);

  const handleExport = async (work: WorkRow) => {
    if (busy) return;
    setBusy(true);
    setResult(null);
    try {
      const { uri, bytes } = await writeAuditExport(getDb(), work.id);
      setResult(`${work.title} · ${(bytes / 1024).toFixed(1)} KB\n${uri}`);
    } catch (err) {
      setResult(err instanceof Error ? err.message : String(err));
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
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Stack.Screen options={{ title: '数据导出' }} />
      <Text style={styles.hint}>
        导出内容只包含章节状态、门禁报告、工具调用记录与检查点元数据，不含正文，也不含 API Key。
        文件写到应用私有目录下的 exports/。
      </Text>

      {works.map((work) => (
        <Pressable
          key={work.id}
          style={styles.row}
          onPress={() => void handleExport(work)}
          disabled={busy}
        >
          <Text style={styles.rowTitle}>{work.title}</Text>
          <Text style={styles.rowAction}>{busy ? '导出中…' : '导出'}</Text>
        </Pressable>
      ))}

      {result ? <Text style={styles.result}>{result}</Text> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  content: { padding: 16, paddingBottom: 40 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#faf8f5' },
  hint: { fontSize: 12, color: '#8a8378', lineHeight: 18, marginBottom: 16 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginBottom: 8,
  },
  rowTitle: { fontSize: 15, color: '#2f2b26' },
  rowAction: { fontSize: 13, color: '#7a6a55' },
  result: {
    fontSize: 12,
    color: '#5c564d',
    lineHeight: 18,
    marginTop: 16,
    backgroundColor: '#f1ece3',
    borderRadius: 10,
    padding: 12,
  },
});