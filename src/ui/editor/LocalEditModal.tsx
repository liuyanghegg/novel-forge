import { useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { createProviderSession } from '@/agent/runtime/session';
import { getDb } from '@/db/client';
import { buildCandidateDocument, generateLocalCandidate, type LocalEditAction } from '@/domain/services/localEdit';
import { authorStyles as styles } from '@/ui/authorStyles';

const ACTIONS: { key: LocalEditAction; label: string; hint: string }[] = [
  { key: 'rewrite', label: '改写', hint: '保留事实，换一种表达' },
  { key: 'expand', label: '扩写', hint: '补充有意义的细节' },
  { key: 'polish', label: '润色', hint: '更自然、更符合你的风格' },
  { key: 'continue', label: '续写', hint: '从选区结尾接着写' },
  { key: 'custom', label: '自定义', hint: '按你的具体要求处理' },
];

export type LocalCandidate = { fullText: string; replacement: string; action: LocalEditAction };

export function LocalEditModal(props: {
  visible: boolean;
  original: string;
  onClose: () => void;
  onCandidate: (candidate: LocalCandidate) => void;
}) {
  const { visible, original, onClose, onCandidate } = props;
  const [action, setAction] = useState<LocalEditAction>('rewrite');
  const [instruction, setInstruction] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const generate = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const from = Number(start);
      const to = Number(end);
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > original.length) {
        throw new Error(`请输入有效选区：0 到 ${original.length}，且结束大于开始`);
      }
      const session = await createProviderSession(getDb());
      const replacement = await generateLocalCandidate({ session, original, selectionStart: from, selectionEnd: to, action, instruction });
      const fullText = buildCandidateDocument({ original, start: from, end: to, action, candidate: replacement });
      onCandidate({ fullText, replacement, action });
      setBusy(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.screen}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={styles.title}>局部改稿</Text>
          <Text style={styles.subtitle}>AI 只提供候选，不会直接改掉你的正文。</Text>
          <View style={[styles.card, { marginTop: 18 }]}>
            <Text style={styles.cardTitle}>选择处理方式</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
              {ACTIONS.map((item) => (
                <Pressable key={item.key} onPress={() => setAction(item.key)} style={[styles.tag, action === item.key && { backgroundColor: '#3d3a35' }]}>
                  <Text style={[styles.tagText, action === item.key && { color: '#faf8f5' }]}>{item.label}</Text>
                </Pressable>
              ))}
            </View>
            <Text style={[styles.muted, { marginTop: 12 }]}>{ACTIONS.find((item) => item.key === action)?.hint}</Text>
          </View>
          {action === 'custom' ? (
            <TextInput style={[styles.input, styles.multiline]} value={instruction} onChangeText={setInstruction} placeholder="例如：保留对话，减少环境描写，让人物更克制" multiline />
          ) : null}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>选中范围</Text>
            <Text style={[styles.muted, { marginTop: 6 }]}>输入起止字符位置（从 0 开始）。原文共 {original.length} 字，可先点「定位」自动选择全文。</Text>
            <View style={[styles.row, { marginTop: 12 }]}>
              <TextInput style={[styles.input, { flex: 1 }]} value={start} onChangeText={setStart} keyboardType="number-pad" placeholder="开始，如 0" />
              <TextInput style={[styles.input, { flex: 1 }]} value={end} onChangeText={setEnd} keyboardType="number-pad" placeholder="结束，如 120" />
            </View>
            <Pressable onPress={() => { setStart('0'); setEnd(String(original.length)); }}>
              <Text style={styles.link}>定位全文</Text>
            </Pressable>
          </View>
          <View style={styles.card}>
            <Text style={styles.cardTitle}>原文对照</Text>
            <Text style={[styles.body, { marginTop: 10 }]} selectable>{original}</Text>
          </View>
          {error ? <Text style={{ color: '#a4462f', marginBottom: 12 }}>{error}</Text> : null}
          <Pressable style={styles.primary} onPress={() => void generate()} disabled={busy}>
            {busy ? <ActivityIndicator color="#faf8f5" /> : <Text style={styles.primaryText}>生成候选</Text>}
          </Pressable>
          <Pressable onPress={onClose} disabled={busy}><Text style={[styles.link, { textAlign: 'center' }]}>取消</Text></Pressable>
        </ScrollView>
      </View>
    </Modal>
  );
}

export function CandidateCompareModal(props: {
  candidate: LocalCandidate | null;
  onDiscard: () => void;
  onAdopt: () => void;
}) {
  const { candidate, onDiscard, onAdopt } = props;
  return (
    <Modal visible={candidate !== null} animationType="slide" onRequestClose={onDiscard}>
      <View style={styles.screen}>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.title}>这版要采用吗？</Text>
          <Text style={styles.subtitle}>原稿仍保留。采用后会形成一个新的正文版本，可随时回退。</Text>
          <View style={[styles.card, { marginTop: 18 }]}>
            <Text style={styles.cardTitle}>候选正文</Text>
            <Text style={[styles.body, { marginTop: 12 }]} selectable>{candidate?.fullText}</Text>
          </View>
          <Pressable style={styles.primary} onPress={onAdopt}>
            <Text style={styles.primaryText}>采用这版</Text>
          </Pressable>
          <Pressable style={[styles.secondary, { marginTop: 10 }]} onPress={onDiscard}>
            <Text style={styles.secondaryText}>不采用，返回原稿</Text>
          </Pressable>
        </ScrollView>
      </View>
    </Modal>
  );
}
