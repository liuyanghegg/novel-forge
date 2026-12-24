import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { getDb } from '@/db/client';
import { saveEditorBlueprint, type EditorBlueprint } from '@/domain/services/authorEditor';
import type { BlueprintEntity } from '@/db/repos/blueprints';
import { authorStyles as styles } from '@/ui/authorStyles';

export function BlueprintEditModal(props: {
  visible: boolean;
  blueprint: EditorBlueprint | null;
  onClose: () => void;
  onSaved: (version: number) => void;
}) {
  const { visible, blueprint, onClose, onSaved } = props;
  const [goal, setGoal] = useState('');
  const [beats, setBeats] = useState<string[]>([]);
  const [entities, setEntities] = useState<BlueprintEntity[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (blueprint) {
      setGoal(blueprint.goal);
      setBeats(blueprint.beats);
      setEntities(blueprint.entities);
    }
  }, [blueprint]);

  const save = async () => {
    if (saving || !blueprint) return;
    if (!goal.trim()) { setError('先写清本章目标'); return; }
    if (beats.every((beat) => !beat.trim())) { setError('至少保留一个场景节拍'); return; }
    setSaving(true);
    setError('');
    try {
      const version = await saveEditorBlueprint(getDb(), { chapterId: blueprint.chapterId, goal, beats: beats.filter((beat) => beat.trim()), entities });
      onSaved(version);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setSaving(false); }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.screen}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={styles.title}>编辑本章蓝图</Text>
          <Text style={styles.subtitle}>保存为蓝图 v{(blueprint?.version ?? 0) + 1}，旧版本会保留。</Text>
          <Text style={[styles.sectionTitle, { marginTop: 20 }]}>本章目标</Text>
          <TextInput style={[styles.input, styles.multiline]} value={goal} onChangeText={setGoal} placeholder="这一章要发生什么、改变什么" multiline />
          <View style={[styles.row, { justifyContent: 'space-between', marginTop: 18 }]}>
            <Text style={styles.sectionTitle}>场景节拍</Text>
            <Pressable onPress={() => setBeats([...beats, ''])}><Text style={styles.link}>+ 添加</Text></Pressable>
          </View>
          {beats.map((beat, index) => (
            <View key={index} style={[styles.row, { marginBottom: 10 }]}>
              <TextInput style={[styles.input, { flex: 1 }]} value={beat} onChangeText={(value) => setBeats(beats.map((item, i) => i === index ? value : item))} placeholder={`节拍 ${index + 1}`} />
              <Pressable onPress={() => setBeats(beats.filter((_, i) => i !== index))}><Text style={styles.link}>删除</Text></Pressable>
            </View>
          ))}
          <View style={[styles.row, { justifyContent: 'space-between', marginTop: 18 }]}>
            <Text style={styles.sectionTitle}>出场与变化</Text>
            <Pressable onPress={() => setEntities([...entities, { name: '', kind: 'character', role: '', change: '' }])}><Text style={styles.link}>+ 添加</Text></Pressable>
          </View>
          {entities.map((entity, index) => (
            <View key={index} style={styles.card}>
              <TextInput style={styles.input} value={entity.name} onChangeText={(value) => setEntities(entities.map((item, i) => i === index ? { ...item, name: value } : item))} placeholder="人物 / 地点 / 物品名称" />
              <TextInput style={[styles.input, { marginTop: 8 }]} value={entity.change} onChangeText={(value) => setEntities(entities.map((item, i) => i === index ? { ...item, change: value } : item))} placeholder="本章发生什么变化" />
              <Pressable onPress={() => setEntities(entities.filter((_, i) => i !== index))}><Text style={styles.link}>移除</Text></Pressable>
            </View>
          ))}
          {error ? <Text style={{ color: '#a4462f', marginBottom: 12 }}>{error}</Text> : null}
          <Pressable style={styles.primary} onPress={() => void save()} disabled={saving}>
            {saving ? <ActivityIndicator color="#faf8f5" /> : <Text style={styles.primaryText}>保存新蓝图</Text>}
          </Pressable>
          <Pressable onPress={onClose} disabled={saving}><Text style={[styles.link, { textAlign: 'center' }]}>取消</Text></Pressable>
        </ScrollView>
      </View>
    </Modal>
  );
}
