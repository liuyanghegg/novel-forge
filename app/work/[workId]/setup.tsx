import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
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
import { getWork, updateWorkSettings } from '@/db/repos/works';
import { GENRE_PACKS } from '@/domain/prompts/genrePacks';
import { extractWorkStyle, parseWorkStyle, type WorkStyle } from '@/domain/workDraft';
import type { NarrativePerson, NarrativeVoice } from '@/domain/workDraftSchema';

function parseRules(raw: string | null): string[] {
  try {
    const value = JSON.parse(raw ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export default function WorkSetupScreen() {
  const params = useLocalSearchParams<{ workId: string }>();
  const workId = String(params.workId ?? '');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [genre, setGenre] = useState('');
  const [premise, setPremise] = useState('');
  const [protagonist, setProtagonist] = useState('');
  const [inspiration, setInspiration] = useState('');
  const [person, setPerson] = useState<NarrativePerson>('third');
  const [voice, setVoice] = useState<NarrativeVoice>('limited');
  const [planChapters, setPlanChapters] = useState('');
  const [styleSample, setStyleSample] = useState('');
  const [style, setStyle] = useState<WorkStyle | null>(null);
  const [styleBusy, setStyleBusy] = useState(false);
  const [hardRules, setHardRules] = useState('');
  const [genrePackId, setGenrePackId] = useState('');
  const [targetWords, setTargetWords] = useState('');

  const load = useCallback(async () => {
    await ensureDb();
    const work = await getWork(getDb(), workId);
    if (work) {
      setTitle(work.title);
      setGenre(work.genre ?? '');
      setPremise(work.premise ?? '');
      setProtagonist(work.protagonist ?? '');
      setInspiration(work.inspiration ?? '');
      setPerson(work.narrativePerson === 'first' ? 'first' : 'third');
      setVoice(work.narrativeVoice === 'omniscient' ? 'omniscient' : 'limited');
      setPlanChapters(work.planChapters ? String(work.planChapters) : '');
      setStyleSample(work.styleSample ?? '');
      const parsed = parseWorkStyle(work.styleJson ?? '');
      setStyle(parsed.tone || parsed.summary ? parsed : null);
      setHardRules(parseRules(work.hardRulesJson).join('\n'));
      setGenrePackId(work.genrePackId ?? '');
      setTargetWords(work.targetWordsPerChapter ? String(work.targetWordsPerChapter) : '');
    }
    setLoading(false);
  }, [workId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleExtractStyle = async () => {
    if (styleBusy) return;
    if (styleSample.trim().length < 60) {
      setError('参考文章太短，至少给 60 字');
      return;
    }
    setStyleBusy(true);
    setError(null);
    setMessage(null);
    try {
      await ensureDb();
      const result = await extractWorkStyle(getDb(), styleSample);
      setStyle(result);
      setMessage('文风已提取，点保存后从下一章生效。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStyleBusy(false);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    const words = Number(targetWords.trim());
    if (targetWords.trim() && (!Number.isFinite(words) || words < 100)) {
      setError('每章目标字数要填不小于 100 的数字');
      return;
    }
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await updateWorkSettings(getDb(), workId, {
        title: title.trim() || '未命名作品',
        genre: genre.trim(),
        premise: premise.trim(),
        protagonist: protagonist.trim(),
        inspiration: inspiration.trim(),
        narrativePerson: person,
        narrativeVoice: voice,
        planChapters: planChapters.trim() ? Math.floor(Number(planChapters)) : undefined,
        styleJson: style ? JSON.stringify(style) : undefined,
        styleSample: styleSample.trim(),
        hardRules: hardRules
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
        genrePackId,
        targetWords: targetWords.trim() ? Math.floor(words) : undefined,
      });
      setMessage('已保存，下一次生成会按新设定组装上下文');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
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
      <Stack.Screen options={{ title: '作品设定' }} />

      <Text style={styles.label}>书名</Text>
      <TextInput style={styles.input} value={title} onChangeText={setTitle} placeholder="未命名作品" />

      <Text style={styles.label}>题材</Text>
      <TextInput
        style={styles.input}
        value={genre}
        onChangeText={setGenre}
        placeholder="例如 古风 / 都市 / 悬疑"
        autoCapitalize="none"
      />

      <Text style={styles.label}>主角</Text>
      <TextInput
        style={styles.input}
        value={protagonist}
        onChangeText={setProtagonist}
        placeholder="姓名与身份"
      />

      <Text style={styles.label}>一句话灵感</Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={inspiration}
        onChangeText={setInspiration}
        placeholder="这本书最初的一个念头"
        multiline
      />

      <Text style={styles.label}>人称</Text>
      <View style={styles.chips}>
        {([
          { value: 'third', label: '第三人称' },
          { value: 'first', label: '第一人称' },
        ] as const).map((item) => (
          <Pressable
            key={item.value}
            style={[styles.chip, person === item.value && styles.chipActive]}
            onPress={() => setPerson(item.value)}
          >
            <Text style={[styles.chipText, person === item.value && styles.chipTextActive]}>
              {item.label}
            </Text>
          </Pressable>
        ))}
      </View>

      <Text style={styles.label}>视角</Text>
      <View style={styles.chips}>
        {([
          { value: 'limited', label: '限制视角' },
          { value: 'omniscient', label: '全知视角' },
        ] as const).map((item) => (
          <Pressable
            key={item.value}
            style={[styles.chip, voice === item.value && styles.chipActive]}
            onPress={() => setVoice(item.value)}
          >
            <Text style={[styles.chipText, voice === item.value && styles.chipTextActive]}>
              {item.label}
            </Text>
          </Pressable>
        ))}
      </View>

      <Text style={styles.label}>计划章节数</Text>
      <TextInput
        style={styles.input}
        value={planChapters}
        onChangeText={setPlanChapters}
        placeholder="60"
        keyboardType="number-pad"
      />

      <Text style={styles.label}>前提与核心冲突</Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={premise}
        onChangeText={setPremise}
        placeholder="一句话说清主角处境、想要什么、被什么拦住"
        multiline
      />

      <Text style={styles.label}>题材规范（可选）</Text>
      <View style={styles.chipRow}>
        {GENRE_PACKS.map((pack) => (
          <Pressable
            key={pack.id}
            style={[styles.chip, genrePackId === pack.id && styles.chipActive]}
            onPress={() => setGenrePackId(genrePackId === pack.id ? '' : pack.id)}
          >
            <Text style={[styles.chipText, genrePackId === pack.id && styles.chipTextActive]}>
              {pack.label}
            </Text>
          </Pressable>
        ))}
      </View>
      <Text style={styles.hint}>选中后，该题材的写作规范会注入每章上下文。</Text>

      <Text style={styles.label}>世界硬规则（每行一条）</Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={hardRules}
        onChangeText={setHardRules}
        placeholder={'没有修真元素\n不出现现代器物'}
        multiline
      />
      <Text style={styles.hint}>这些规则会作为受保护段落进入每章上下文，模型不可违反。</Text>

      <Text style={styles.label}>参考文风（粘贴一段文章）</Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={styleSample}
        onChangeText={setStyleSample}
        placeholder="粘贴 60 字以上，点下面按钮提取"
        multiline
      />
      <Pressable style={styles.extractButton} onPress={handleExtractStyle} disabled={styleBusy}>
        <Text style={styles.extractButtonText}>{styleBusy ? '提取中…' : '提取文风'}</Text>
      </Pressable>
      {style ? (
        <Text style={styles.hint}>
          基调：{style.tone || '—'}；句式：{style.sentence || '—'}；总结：{style.summary || '—'}
        </Text>
      ) : null}

      <Text style={styles.label}>每章目标字数</Text>
      <TextInput
        style={styles.input}
        value={targetWords}
        onChangeText={setTargetWords}
        placeholder="3000"
        keyboardType="number-pad"
      />

      <Pressable style={styles.primaryButton} onPress={handleSave} disabled={saving}>
        <Text style={styles.primaryButtonText}>{saving ? '保存中…' : '保存设定'}</Text>
      </Pressable>

      {message ? <Text style={styles.success}>{message}</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  extractButton: {
    marginTop: 8,
    borderWidth: 1,
    borderColor: '#c9bfa9',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
    backgroundColor: '#ffffff',
  },
  extractButtonText: { color: '#3d3a35', fontSize: 13 },
  chips: { flexDirection: 'row', gap: 8 },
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
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  content: { padding: 20, paddingBottom: 48 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#faf8f5' },
  label: { fontSize: 13, color: '#8a8378', marginTop: 18, marginBottom: 8 },
  input: {
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: '#2f2b26',
    backgroundColor: '#ffffff',
  },
  multiline: { minHeight: 96, textAlignVertical: 'top' },
  hint: { fontSize: 12, color: '#a49b8d', marginTop: 8, lineHeight: 18 },
  primaryButton: {
    backgroundColor: '#3d3a35',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 28,
  },
  primaryButtonText: { color: '#faf8f5', fontSize: 15 },
  success: { fontSize: 13, color: '#4a6b45', marginTop: 14 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 6 },
  error: { fontSize: 13, color: '#a2453a', marginTop: 14 },
});