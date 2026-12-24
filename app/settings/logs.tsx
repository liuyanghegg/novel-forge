import { Stack } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { clearLogs, getLogs, subscribeLogs, type LogEntry } from '@/lib/logger';
import { exportLogsToFile, readLogFile } from '@/lib/logPersist';

const FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'warn', label: '警告' },
  { value: 'error', label: '错误' },
] as const;

type Filter = (typeof FILTERS)[number]['value'];

function formatTime(ts: number): string {
  const date = new Date(ts);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(
    date.getSeconds()
  ).padStart(2, '0')}`;
}

export default function LogsScreen() {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => subscribeLogs(setEntries), []);

  const visible = useMemo(() => {
    if (filter === 'warn') return entries.filter((entry) => entry.level !== 'info' && entry.level !== 'debug');
    if (filter === 'error') return entries.filter((entry) => entry.level === 'error');
    return entries;
  }, [entries, filter]);

  const handleExport = async () => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const persisted = await readLogFile();
      const memory = getLogs()
        .map((entry) => JSON.stringify(entry))
        .join('\n');
      const merged = [
        `# 导出时间 ${new Date().toISOString()}`,
        '# 内存日志',
        memory,
        '',
        '# 落盘日志',
        persisted,
      ].join('\n');
      const result = await exportLogsToFile(merged);
      setMessage(
        result
          ? result.shared
            ? `已导出 ${(result.bytes / 1024).toFixed(1)} KB 到所选目录\n${result.uri}`
            : `已导出 ${(result.bytes / 1024).toFixed(1)} KB（未选目录，存于应用私有目录）\n${result.uri}`
          : '导出失败：文件系统不可用'
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: '运行日志' }} />

      <View style={styles.toolbar}>
        {FILTERS.map((item) => {
          const active = filter === item.value;
          return (
            <Pressable
              key={item.value}
              onPress={() => setFilter(item.value)}
              style={[styles.chip, active && styles.chipActive]}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>{item.label}</Text>
            </Pressable>
          );
        })}
        <View style={styles.spacer} />
        <Pressable onPress={() => void handleExport()} disabled={busy}>
          <Text style={styles.action}>{busy ? '导出中…' : '导出'}</Text>
        </Pressable>
        <Pressable
          onPress={() => {
            clearLogs();
            setMessage('已清空内存日志');
          }}
        >
          <Text style={styles.actionMuted}>清空</Text>
        </Pressable>
      </View>

      {message ? <Text style={styles.message}>{message}</Text> : null}

      <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
        {visible.length === 0 ? (
          <Text style={styles.empty}>还没有日志。生成一章后回来看看。</Text>
        ) : (
          visible.map((entry) => (
            <View key={entry.id} style={styles.row}>
              <Text style={styles.meta}>
                {formatTime(entry.ts)} · {entry.level} · {entry.scope}
              </Text>
              <Text style={[styles.msg, entry.level === 'error' && styles.msgError]}>
                {entry.message}
              </Text>
              {entry.data ? <Text style={styles.data}>{entry.data}</Text> : null}
            </View>
          ))
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  spacer: { flex: 1 },
  chip: {
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: '#ffffff',
  },
  chipActive: { backgroundColor: '#3d3a35', borderColor: '#3d3a35' },
  chipText: { fontSize: 12, color: '#5c564d' },
  chipTextActive: { color: '#faf8f5' },
  action: { fontSize: 13, color: '#7a6a55' },
  actionMuted: { fontSize: 13, color: '#a49b8d', marginLeft: 12 },
  message: { fontSize: 12, color: '#6b6257', paddingHorizontal: 16, paddingBottom: 8, lineHeight: 18 },
  list: { flex: 1 },
  listContent: { padding: 16, paddingTop: 4, paddingBottom: 40 },
  empty: { fontSize: 13, color: '#a49b8d', textAlign: 'center', marginTop: 60 },
  row: {
    backgroundColor: '#ffffff',
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
  },
  meta: { fontSize: 11, color: '#a49b8d', marginBottom: 4 },
  msg: { fontSize: 13, color: '#2f2b26', lineHeight: 19 },
  msgError: { color: '#a4462f' },
  data: { fontSize: 11, color: '#8a8378', marginTop: 6, lineHeight: 16 },
});