import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import {
  createCharacter,
  listCharacters,
  updateEntityProfile,
  type CharacterProfilePatch,
} from '@/db/repos/entities';

type CharacterRow = {
  id: string;
  name: string;
  profileJson: string | null;
};

type Draft = {
  name: string;
  desire: string;
  fear: string;
  voice: string;
  appearance: string;
};

const EMPTY_DRAFT: Draft = { name: '', desire: '', fear: '', voice: '', appearance: '' };

function parseProfile(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function textOf(profile: Record<string, unknown>, key: string): string {
  const value = profile[key];
  return typeof value === 'string' ? value : '';
}

export default function CharactersScreen() {
  const params = useLocalSearchParams<{ workId: string }>();
  const workId = String(params.workId ?? '');

  const [rows, setRows] = useState<CharacterRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    await ensureDb();
    const data = await listCharacters(getDb(), workId);
    setRows(data.map((row) => ({ id: row.id, name: row.name, profileJson: row.profileJson })));
    setLoading(false);
  }, [workId]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setError(null);
    setModalVisible(true);
  };

  const openEdit = (row: CharacterRow) => {
    const profile = parseProfile(row.profileJson);
    setEditingId(row.id);
    setDraft({
      name: row.name,
      desire: textOf(profile, 'desire'),
      fear: textOf(profile, 'fear'),
      voice: textOf(profile, 'voice'),
      appearance: textOf(profile, 'appearance'),
    });
    setError(null);
    setModalVisible(true);
  };

  const handleSave = async () => {
    if (saving) return;
    if (!draft.name.trim()) {
      setError('角色名不能为空');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const db = getDb();
      if (!editingId) {
        await createCharacter(db, workId, draft.name);
      } else {
        const patch: CharacterProfilePatch = {
          desire: draft.desire,
          fear: draft.fear,
          voice: draft.voice,
          appearance: draft.appearance,
        };
        await updateEntityProfile(db, workId, editingId, patch);
      }
      setModalVisible(false);
      setMessage('已保存。档案影响后续章节的上下文；已落地的历史快照如需同步可重建。');
      await load();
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
    <View style={styles.screen}>
      <Stack.Screen options={{ title: '角色档案' }} />

      <FlatList
        data={rows}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <View style={styles.head}>
            <Text style={styles.hint}>
              欲望与恐惧会作为默认值进入每章事实快照；章节里写出的状态变化会覆盖档案。
            </Text>
            {message ? <Text style={styles.success}>{message}</Text> : null}
          </View>
        }
        ListEmptyComponent={<Text style={styles.empty}>还没有角色。点下面的按钮新建一个。</Text>}
        renderItem={({ item }) => {
          const profile = parseProfile(item.profileJson);
          const desire = textOf(profile, 'desire');
          const fear = textOf(profile, 'fear');
          return (
            <Pressable style={styles.row} onPress={() => openEdit(item)}>
              <View style={styles.rowMain}>
                <Text style={styles.rowTitle}>{item.name}</Text>
                <Text style={styles.rowMeta} numberOfLines={2}>
                  {desire ? `欲望：${desire}` : '欲望未设'}
                  {'  '}
                  {fear ? `恐惧：${fear}` : '恐惧未设'}
                </Text>
              </View>
              <Text style={styles.editText}>编辑</Text>
            </Pressable>
          );
        }}
      />

      <View style={styles.footer}>
        <Pressable style={styles.primaryButton} onPress={openCreate}>
          <Text style={styles.primaryButtonText}>新建角色</Text>
        </Pressable>
      </View>

      <Modal visible={modalVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{editingId ? '编辑角色' : '新建角色'}</Text>
            <ScrollView style={styles.modalScroll} keyboardShouldPersistTaps="handled">
              <Text style={styles.label}>角色名</Text>
              <TextInput
                style={styles.input}
                value={draft.name}
                onChangeText={(value) => setDraft((current) => ({ ...current, name: value }))}
                placeholder="例如 张三"
                editable={!editingId}
              />

              <Text style={styles.label}>欲望</Text>
              <TextInput
                style={styles.input}
                value={draft.desire}
                onChangeText={(value) => setDraft((current) => ({ ...current, desire: value }))}
                placeholder="他想要什么"
              />

              <Text style={styles.label}>恐惧</Text>
              <TextInput
                style={styles.input}
                value={draft.fear}
                onChangeText={(value) => setDraft((current) => ({ ...current, fear: value }))}
                placeholder="他怕失去什么"
              />

              <Text style={styles.label}>口吻</Text>
              <TextInput
                style={styles.input}
                value={draft.voice}
                onChangeText={(value) => setDraft((current) => ({ ...current, voice: value }))}
                placeholder="说话方式，例如 短句、少用成语"
              />

              <Text style={styles.label}>外貌</Text>
              <TextInput
                style={styles.input}
                value={draft.appearance}
                onChangeText={(value) => setDraft((current) => ({ ...current, appearance: value }))}
                placeholder="稳定不随章节变化的外形特征"
              />
              {error ? <Text style={styles.error}>{error}</Text> : null}
            </ScrollView>

            <View style={styles.modalActions}>
              <Pressable style={styles.ghostButton} onPress={() => setModalVisible(false)}>
                <Text style={styles.ghostButtonText}>取消</Text>
              </Pressable>
              <Pressable style={styles.primarySmall} onPress={handleSave} disabled={saving}>
                <Text style={styles.primarySmallText}>{saving ? '保存中…' : '保存'}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#faf8f5' },
  list: { padding: 16, paddingBottom: 96 },
  head: { marginBottom: 12, gap: 8 },
  hint: { fontSize: 12, color: '#8a8378', lineHeight: 18 },
  success: { fontSize: 12, color: '#4a6b45', lineHeight: 18 },
  empty: { fontSize: 13, color: '#a49b8d', textAlign: 'center', marginTop: 40 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 8,
    gap: 12,
  },
  rowMain: { flex: 1 },
  rowTitle: { fontSize: 14, color: '#2f2b26' },
  rowMeta: { fontSize: 11, color: '#8a8378', marginTop: 4, lineHeight: 16 },
  editText: { fontSize: 12, color: '#8a7a5f' },
  footer: { position: 'absolute', left: 16, right: 16, bottom: 24 },
  primaryButton: {
    backgroundColor: '#3d3a35',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryButtonText: { color: '#faf8f5', fontSize: 15 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(47,43,38,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: { width: '100%', maxHeight: '82%', backgroundColor: '#fffdf9', borderRadius: 16, padding: 20 },
  modalScroll: { maxHeight: 420 },
  modalTitle: { fontSize: 16, color: '#2f2b26', marginBottom: 6 },
  label: { fontSize: 12, color: '#8a8378', marginTop: 12, marginBottom: 6 },
  input: {
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    color: '#2f2b26',
    backgroundColor: '#ffffff',
  },
  error: { fontSize: 12, color: '#a2453a', marginTop: 10 },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 16 },
  ghostButton: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 },
  ghostButtonText: { fontSize: 14, color: '#8a8378' },
  primarySmall: { backgroundColor: '#3d3a35', paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10 },
  primarySmallText: { fontSize: 14, color: '#faf8f5' },
});