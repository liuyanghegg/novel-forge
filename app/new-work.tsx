import { Stack, useRouter } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import { createWork } from '@/db/repos/works';
import {
  chatWorkDraft,
  completeWorkDraft,
  extractWorkStyle,
  type DraftChatMessage,
  type NarrativePerson,
  type NarrativeVoice,
  type WorkStyle,
} from '@/domain/workDraft';

type Busy = null | 'draft' | 'style' | 'create';

const PERSONS: { value: NarrativePerson; label: string }[] = [
  { value: 'third', label: '第三人称' },
  { value: 'first', label: '第一人称' },
];

const VOICES: { value: NarrativeVoice; label: string }[] = [
  { value: 'limited', label: '限制视角' },
  { value: 'omniscient', label: '全知视角' },
];

export default function NewWorkScreen() {
  const router = useRouter();
  const [title, setTitle] = useState('');
  const [genre, setGenre] = useState('');
  const [inspiration, setInspiration] = useState('');
  const [protagonist, setProtagonist] = useState('');
  const [premise, setPremise] = useState('');
  const [planChapters, setPlanChapters] = useState('60');
  const [isShort, setIsShort] = useState(false);
  const [targetWords, setTargetWords] = useState('3000');
  const [person, setPerson] = useState<NarrativePerson>('third');
  const [voice, setVoice] = useState<NarrativeVoice>('limited');
  const [hardRules, setHardRules] = useState('');
  const [styleSample, setStyleSample] = useState('');
  const [style, setStyle] = useState<WorkStyle | null>(null);
  const [chatMessages, setChatMessages] = useState<DraftChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runDraft = async () => {
    if (busy) return;
    if (!inspiration.trim() && !title.trim() && !protagonist.trim() && !premise.trim()) {
      setError('先写一句灵感，或者至少给个书名/主角，AI 才有东西可补');
      return;
    }
    setBusy('draft');
    setError(null);
    setMessage(null);
    try {
      await ensureDb();
      const draft = await completeWorkDraft(getDb(), {
        title,
        genre,
        inspiration,
        protagonist,
        premise,
        planChapters: Number(planChapters) || undefined,
        targetWords: Number(targetWords) || undefined,
        narrativePerson: person,
        narrativeVoice: voice,
      });
      if (!title.trim()) setTitle(draft.title);
      if (!genre.trim()) setGenre(draft.genre);
      if (!inspiration.trim()) setInspiration(draft.inspiration);
      if (!protagonist.trim()) setProtagonist(draft.protagonist);
      if (!premise.trim()) setPremise(draft.premise);
      if (!planChapters.trim()) setPlanChapters(String(draft.planChapters));
      if (!targetWords.trim()) setTargetWords(String(draft.targetWords));
      if (!hardRules.trim() && draft.hardRules.length > 0) setHardRules(draft.hardRules.join('\n'));
      setMessage('已补全，检查一遍再改。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleChatSend = async () => {
    const text = chatInput.trim();
    if (!text || chatBusy) return;
    setChatBusy(true);
    setError(null);
    const nextHistory: DraftChatMessage[] = [...chatMessages, { role: 'user', content: text }];
    setChatMessages(nextHistory);
    setChatInput('');
    try {
      await ensureDb();
      const result = await chatWorkDraft(getDb(), nextHistory, {
        title,
        genre,
        inspiration,
        protagonist,
        premise,
        planChapters: Number(planChapters) || undefined,
        targetWords: Number(targetWords) || undefined,
        narrativePerson: person,
        narrativeVoice: voice,
      });
      setChatMessages([...nextHistory, { role: 'assistant', content: result.reply }]);
      const draft = result.draft;
      setTitle(draft.title);
      setGenre(draft.genre);
      setInspiration(draft.inspiration);
      setProtagonist(draft.protagonist);
      setPremise(draft.premise);
      setPlanChapters(String(draft.planChapters));
      setTargetWords(String(draft.targetWords));
      if (draft.hardRules.length > 0) setHardRules(draft.hardRules.join('\n'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setChatBusy(false);
    }
  };

  const runStyle = async () => {
    if (busy) return;
    setBusy('style');
    setError(null);
    setMessage(null);
    try {
      await ensureDb();
      const result = await extractWorkStyle(getDb(), styleSample);
      setStyle(result);
      setMessage('文风已提取，会写进作品设定。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleCreate = async () => {
    if (busy) return;
    if (!title.trim()) {
      setError('先填书名，或者点「AI 帮我补全」生成一个');
      return;
    }
    const words = Number(targetWords.trim());
    const chapters = Number(planChapters.trim());
    if (targetWords.trim() && (!Number.isFinite(words) || words < 200)) {
      setError('每章字数至少 200');
      return;
    }
    setBusy('create');
    setError(null);
    setMessage(null);
    try {
      await ensureDb();
      const created = await createWork(getDb(), {
        title: title.trim(),
        genre: genre.trim() || undefined,
        premise: premise.trim() || undefined,
        protagonist: protagonist.trim() || undefined,
        inspiration: inspiration.trim() || undefined,
        planChapters: Number.isFinite(chapters) && chapters > 0 ? Math.floor(chapters) : undefined,
        narrativePerson: person,
        narrativeVoice: voice,
        targetWords: Number.isFinite(words) && words >= 200 ? Math.floor(words) : undefined,
        hardRules: hardRules
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
        styleJson: style ? JSON.stringify(style) : undefined,
        styleSample: styleSample.trim() || undefined,
        isShort: isShort ? 1 : 0,
      });
      router.replace(`/work/${created.workId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Stack.Screen options={{ title: '新建小说' }} />

      <Text style={styles.intro}>
        先写一句灵感，点「AI 帮我补全」把剩下的填好；也可以全部手填。
      </Text>

      <Text style={styles.label}>一句话灵感</Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={inspiration}
        onChangeText={setInspiration}
        placeholder="例如：渡口少年替亡父摆渡，某夜船上多了一个不该存在的乘客"
        multiline
      />
      <Pressable style={[styles.secondary, busy === 'draft' && styles.disabled]} onPress={() => void runDraft()} disabled={busy !== null}>
        {busy === 'draft' ? <ActivityIndicator color="#3d3a35" /> : <Text style={styles.secondaryText}>AI 帮我补全</Text>}
      </Pressable>

      <Text style={styles.label}>或者和 AI 聊聊</Text>
      {chatMessages.length > 0 ? (
        <View style={styles.chatBox}>
          {chatMessages.map((msg, idx) => (
            <Text key={idx} style={msg.role === 'user' ? styles.chatUser : styles.chatAi}>
              {msg.role === 'user' ? '你：' : 'AI：'}
              {msg.content}
            </Text>
          ))}
        </View>
      ) : null}
      <View style={styles.chatRow}>
        <TextInput
          style={[styles.input, styles.chatInput]}
          value={chatInput}
          onChangeText={setChatInput}
          placeholder="说说你的想法，AI 会追问并帮你填好上面的字段"
          multiline
        />
        <Pressable style={styles.chatSend} onPress={() => void handleChatSend()} disabled={chatBusy}>
          {chatBusy ? <ActivityIndicator color="#faf8f5" /> : <Text style={styles.chatSendText}>发送</Text>}
        </Pressable>
      </View>

      <Text style={styles.label}>书名</Text>
      <TextInput style={styles.input} value={title} onChangeText={setTitle} placeholder="可留空，让 AI 起一个" />

      <Text style={styles.label}>类型</Text>
      <TextInput style={styles.input} value={genre} onChangeText={setGenre} placeholder="古风 / 都市 / 悬疑 / 玄幻" />

      <Text style={styles.label}>主角</Text>
      <TextInput style={styles.input} value={protagonist} onChangeText={setProtagonist} placeholder="姓名与身份" />

      <Text style={styles.label}>核心冲突</Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={premise}
        onChangeText={setPremise}
        placeholder="想要什么、被什么拦住"
        multiline
      />

      <View style={styles.row}>
        <View style={styles.half}>
          <Text style={styles.label}>计划章节数</Text>
          <TextInput
            style={styles.input}
            value={planChapters}
            onChangeText={setPlanChapters}
            keyboardType="number-pad"
            placeholder="60"
          />
        </View>
        <View style={styles.half}>
          <Text style={styles.label}>每章字数</Text>
          <TextInput
            style={styles.input}
            value={targetWords}
            onChangeText={setTargetWords}
            keyboardType="number-pad"
            placeholder="3000"
          />
        </View>
      </View>

      <Text style={styles.label}>篇幅</Text>
      <View style={styles.chips}>
        <Pressable
          style={[styles.chip, !isShort && styles.chipActive]}
          onPress={() => setIsShort(false)}
        >
          <Text style={[styles.chipText, !isShort && styles.chipTextActive]}>长篇</Text>
        </Pressable>
        <Pressable
          style={[styles.chip, isShort && styles.chipActive]}
          onPress={() => {
            setIsShort(true);
            setPlanChapters('3');
          }}
        >
          <Text style={[styles.chipText, isShort && styles.chipTextActive]}>短篇（3 章弧线）</Text>
        </Pressable>
      </View>
      <Text style={styles.hint}>短篇固定三章：起、承、合，章纲按闭弧生成。</Text>

      <Text style={styles.label}>人称</Text>
      <View style={styles.chips}>
        {PERSONS.map((item) => (
          <Pressable
            key={item.value}
            style={[styles.chip, person === item.value && styles.chipActive]}
            onPress={() => setPerson(item.value)}
          >
            <Text style={[styles.chipText, person === item.value && styles.chipTextActive]}>{item.label}</Text>
          </Pressable>
        ))}
      </View>

      <Text style={styles.label}>视角</Text>
      <View style={styles.chips}>
        {VOICES.map((item) => (
          <Pressable
            key={item.value}
            style={[styles.chip, voice === item.value && styles.chipActive]}
            onPress={() => setVoice(item.value)}
          >
            <Text style={[styles.chipText, voice === item.value && styles.chipTextActive]}>{item.label}</Text>
          </Pressable>
        ))}
      </View>

      <Text style={styles.label}>世界硬规则（每行一条，可留空）</Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={hardRules}
        onChangeText={setHardRules}
        placeholder="例如：凡人不能飞行&#10;灵力耗尽会昏迷三天"
        multiline
      />

      <Text style={styles.label}>参考文风（粘贴一段喜欢的文章）</Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={styleSample}
        onChangeText={setStyleSample}
        placeholder="粘贴 60 字以上，点下面按钮提取文风"
        multiline
      />
      <Pressable style={[styles.secondary, busy === 'style' && styles.disabled]} onPress={() => void runStyle()} disabled={busy !== null}>
        {busy === 'style' ? <ActivityIndicator color="#3d3a35" /> : <Text style={styles.secondaryText}>提取文风</Text>}
      </Pressable>

      {style ? (
        <View style={styles.styleCard}>
          <Text style={styles.styleTitle}>提取结果</Text>
          <Text style={styles.styleLine}>基调：{style.tone || '—'}</Text>
          <Text style={styles.styleLine}>句式：{style.sentence || '—'}</Text>
          <Text style={styles.styleLine}>对话：{style.dialogue || '—'}</Text>
          <Text style={styles.styleLine}>意象：{style.imagery || '—'}</Text>
          <Text style={styles.styleLine}>避免：{style.taboos.length > 0 ? style.taboos.join('；') : '—'}</Text>
          <Text style={styles.styleLine}>总结：{style.summary || '—'}</Text>
        </View>
      ) : null}

      {message ? <Text style={styles.message}>{message}</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}

      <Pressable style={[styles.primary, busy === 'create' && styles.disabled]} onPress={() => void handleCreate()} disabled={busy !== null}>
        {busy === 'create' ? <ActivityIndicator color="#faf8f5" /> : <Text style={styles.primaryText}>创建并开始写</Text>}
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  chatBox: { marginTop: 10, gap: 6 },
  chatUser: { fontSize: 13, color: '#2f2b26', lineHeight: 20 },
  chatAi: { fontSize: 13, color: '#6b6257', lineHeight: 20 },
  chatRow: { flexDirection: 'row', gap: 8, marginTop: 8, alignItems: 'flex-end' },
  chatInput: { flex: 1, minHeight: 48, maxHeight: 120 },
  chatSend: {
    backgroundColor: '#3d3a35',
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    justifyContent: 'center',
  },
  chatSendText: { color: '#faf8f5', fontSize: 13 },
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  content: { padding: 16, paddingBottom: 56 },
  intro: { fontSize: 13, color: '#6b6257', lineHeight: 20, marginBottom: 14 },
  label: { fontSize: 13, color: '#6b6257', marginTop: 14, marginBottom: 6 },
  input: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#2f2b26',
  },
  multiline: { minHeight: 76, textAlignVertical: 'top' },
  row: { flexDirection: 'row', gap: 12 },
  half: { flex: 1 },
  chips: { flexDirection: 'row', gap: 8 },
  hint: { fontSize: 11, color: '#a49b8d', marginTop: 6, lineHeight: 16 },
  chip: {
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: '#ffffff',
  },
  chipActive: { backgroundColor: '#3d3a35', borderColor: '#3d3a35' },
  chipText: { fontSize: 13, color: '#6b6257' },
  chipTextActive: { color: '#faf8f5' },
  primary: {
    marginTop: 24,
    backgroundColor: '#3d3a35',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryText: { color: '#faf8f5', fontSize: 15, fontWeight: '600' },
  secondary: {
    marginTop: 10,
    borderWidth: 1,
    borderColor: '#c9bfa9',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
    backgroundColor: '#ffffff',
  },
  secondaryText: { color: '#3d3a35', fontSize: 14 },
  disabled: { opacity: 0.6 },
  message: { marginTop: 12, fontSize: 12, color: '#4a6b4a' },
  error: { marginTop: 12, fontSize: 12, color: '#a04a4a', lineHeight: 18 },
  styleCard: {
    marginTop: 12,
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e6e0d6',
  },
  styleTitle: { fontSize: 13, color: '#2f2b26', fontWeight: '600', marginBottom: 8 },
  styleLine: { fontSize: 12, color: '#6b6257', lineHeight: 20 },
});