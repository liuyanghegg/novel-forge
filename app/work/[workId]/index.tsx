import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import { getWork, listChapters } from '@/db/repos/works';
import { listChapterBlueprints, type ChapterBlueprintRow } from '@/db/repos/blueprints';
import { loadDimensions, type Dimension } from '@/db/repos/dimensions';
import { authorStyles as styles, WORKSPACE_TABS, type WorkspaceTab } from '@/ui/authorStyles';
import WorkAgentScreen from '@/ui/legacy/WorkAgentScreen';
import { LibraryWorkspace } from '@/ui/workspaces/LibraryWorkspace';
import { TasksWorkspace } from '@/ui/workspaces/TasksWorkspace';

type Work = { title: string; genre: string | null; premise: string | null };
type Chapter = { id: string; idx: number; title: string | null; status: string; wordCount: number | null };

const STATUS: Record<string, string> = {
  planned: '待规划', blueprint_ready: '待写', draft_ready: '草稿', pending_qa: '校验中',
  pending_qa_blocked: '待修复', rejected: '被打回', canonical: '已落地',
};

export default function WorkWorkspaceScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ workId: string; tab?: string }>();
  const workId = String(params.workId ?? '');
  const initialTab = WORKSPACE_TABS.some((tab) => tab.key === params.tab) ? params.tab as WorkspaceTab : 'writing';
  const [tab, setTab] = useState<WorkspaceTab>(initialTab);
  const [work, setWork] = useState<Work | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [blueprints, setBlueprints] = useState<ChapterBlueprintRow[]>([]);
  const [dimensions, setDimensions] = useState<Dimension[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    await ensureDb();
    const db = getDb();
    setWork(await getWork(db, workId));
    setChapters(await listChapters(db, workId));
    setBlueprints(await listChapterBlueprints(db, workId));
    setDimensions(await loadDimensions(db, workId));
    setLoading(false);
  }, [workId]);

  useEffect(() => { void load(); }, [load]);
  const chooseTab = (next: WorkspaceTab) => {
    setTab(next);
    router.setParams({ tab: next });
  };
  const firstChapter = chapters[0];

  if (tab === 'assistant') return <WorkAgentScreen />;
  if (loading) return <View style={styles.center}><ActivityIndicator /></View>;

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: work?.title ?? '作品', headerRight: () => (
        <Pressable onPress={() => router.push(`/work/${workId}/setup`)} hitSlop={8}>
          <Text style={styles.link}>作品设定</Text>
        </Pressable>
      ) }} />
      <View style={{ flex: 1 }}>
        {tab === 'writing' && (
          <ScrollView contentContainerStyle={styles.content}>
            <Text style={styles.title}>{work?.title}</Text>
            <Text style={styles.subtitle}>{work?.genre || '未设题材'} · {chapters.length} 章 · 你的故事，你来决定</Text>
            {work?.premise ? <View style={[styles.card, { marginTop: 18 }]}><Text style={styles.body}>{work.premise}</Text></View> : null}
            <View style={[styles.card, { marginTop: 16 }]}>
              <Text style={styles.sectionTitle}>{firstChapter ? '继续你的故事' : '开始第一章'}</Text>
              <Text style={styles.muted}>{firstChapter ? `第 ${firstChapter.idx} 章 · ${STATUS[firstChapter.status] ?? firstChapter.status}` : '先确认本章蓝图，再开始写正文。'}</Text>
              {firstChapter ? (
                <Pressable style={[styles.primary, { marginTop: 16 }]} onPress={() => router.push(`/work/${workId}/write?chapterId=${firstChapter.id}`)}>
                  <Text style={styles.primaryText}>{firstChapter.wordCount ? '继续写作' : '写第一章'}</Text>
                </Pressable>
              ) : null}
              <Pressable style={[styles.secondary, { marginTop: 10 }]} onPress={() => chooseTab('outline')}>
                <Text style={styles.secondaryText}>先看大纲与蓝图</Text>
              </Pressable>
            </View>
            <Text style={[styles.sectionTitle, { marginTop: 12 }]}>全部章节</Text>
            {chapters.map((chapter) => {
              const plan = blueprints.find((item) => item.chapterId === chapter.id);
              return (
                <Pressable key={chapter.id} style={styles.card} onPress={() => router.push(`/work/${workId}/write?chapterId=${chapter.id}`)}>
                  <View style={[styles.row, { justifyContent: 'space-between' }]}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.cardTitle}>{chapter.title || `第${chapter.idx}章`}</Text>
                      <Text style={styles.muted}>{STATUS[chapter.status] ?? chapter.status}{chapter.wordCount ? ` · ${chapter.wordCount} 字` : ''}</Text>
                    </View>
                    <Text style={styles.link}>打开</Text>
                  </View>
                  {plan?.goal ? <Text style={[styles.muted, { marginTop: 8 }]} numberOfLines={2}>{plan.goal}</Text> : null}
                </Pressable>
              );
            })}
          </ScrollView>
        )}
        {tab === 'outline' && (
          <ScrollView contentContainerStyle={styles.content}>
            <Text style={styles.title}>大纲与蓝图</Text>
            <Text style={styles.subtitle}>先看清楚这一章要写什么，再决定是否生成。</Text>
            <Pressable style={[styles.secondary, { marginTop: 16, marginBottom: 16 }]} onPress={() => router.push(`/work/${workId}/chapters`)}>
              <Text style={styles.secondaryText}>批量生成章纲 / 蓝图</Text>
            </Pressable>
            {chapters.map((chapter) => {
              const plan = blueprints.find((item) => item.chapterId === chapter.id);
              return (
                <View key={chapter.id} style={styles.card}>
                  <Text style={styles.cardTitle}>{chapter.title || `第${chapter.idx}章`}</Text>
                  <Text style={[styles.body, { marginTop: 10 }]}>{plan?.goal || '还没有蓝图，先规划本章。'}</Text>
                  {plan?.entities.length ? <Text style={[styles.muted, { marginTop: 8 }]}>出场：{plan.entities.map((entity) => entity.name).join('、')}</Text> : null}
                  {plan?.beats.length ? <Text style={[styles.muted, { marginTop: 6 }]}>{plan.beats.length} 个场景节拍</Text> : null}
                  <Pressable onPress={() => router.push(`/work/${workId}/write?chapterId=${chapter.id}`)}>
                    <Text style={styles.link}>{plan ? '确认蓝图并写正文' : '去规划本章'} →</Text>
                  </Pressable>
                </View>
              );
            })}
          </ScrollView>
        )}
        {tab === 'library' && <LibraryWorkspace workId={workId} dimensions={dimensions} />}
        {tab === 'tasks' && <TasksWorkspace workId={workId} />}
      </View>
      <View style={styles.tabBar}>
        {WORKSPACE_TABS.map((item) => (
          <Pressable key={item.key} style={[styles.tab, tab === item.key && styles.tabActive]} onPress={() => chooseTab(item.key)}>
            <Text style={[styles.tabText, tab === item.key && styles.tabTextActive]}>{item.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
