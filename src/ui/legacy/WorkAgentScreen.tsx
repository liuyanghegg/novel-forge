import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { Feather } from '@expo/vector-icons';
import Svg, { Circle } from 'react-native-svg';
import { createProviderSession , providerForKind } from '@/agent/runtime/session';
import { listProviders } from '@/db/repos/providers';
import { getApiKey } from '@/agent/providers/keyStore';
import { testModel } from '@/domain/services/modelTest';
import { shareExport, type ShareResult } from '@/domain/export/share';
import { pickAndImportBackup, shareBackup } from '@/domain/export/backupFile';
import { matchSlashCommands } from '@/domain/chat/slashCommands';
import {
  applyMention,
  extractMentions,
  matchMentions,
  mentionQuery,
  type MentionCandidate,
} from '@/domain/chat/mentions';
import { resolveMentions } from '@/domain/services/resolveMentions';
import { runTurn } from '@/agent/runtime/turnLoop';
import { listVisibleToolSpecs } from '@/agent/tools/permissionGateway';
import { loadPrompt } from '@/domain/prompts/loader';
import type { ChatMessage } from '@/agent/providers/types';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import { getWork, listChapters, updateWorkSettings } from '@/db/repos/works';
import { countQueuedJobs, processQueue } from '@/domain/gates/qaQueue';
import { autoWriteChapters } from '@/domain/services/autoWrite';
import { generateOutline } from '@/domain/pipeline/outline';
import { dimensionToFactsKind, loadDimensions, type Dimension } from '@/db/repos/dimensions';
import { appendHistory, getOrCreateSession, listHistory } from '@/db/repos/chatHistory';
import { describeToolActivity } from '@/agent/tools/activity';
import { and, eq } from 'drizzle-orm';
import { chapters, entities } from '@/db/schema';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import { runPlanner } from '@/domain/pipeline/planner';
import { rebuildSnapshots } from '@/domain/services/rebuild';
import { subscribeRewrite, stopRewrite, type RewriteJob } from '@/domain/tasks/rewriteTask';
import { createFileCheckpointStore } from '@/domain/services/checkpointStore';
import { RULEBOOK } from '@/domain/rules/rulebook';

type ChapterRow = {
  id: string;
  idx: number;
  title: string | null;
  status: string;
  wordCount: number | null;
};

type ChatBubble = {
  role: 'user' | 'assistant';
  content: string;
  tools?: { name: string; ok: boolean }[];
};

type ThinkingLevel = 'fast' | 'standard' | 'deep';

const THINKING: Record<ThinkingLevel, { label: string; temperature: number; maxTokens: number }> = {
  fast: { label: '快', temperature: 0.7, maxTokens: 700 },
  standard: { label: '标准', temperature: 0.5, maxTokens: 1024 },
  deep: { label: '深', temperature: 0.3, maxTokens: 1800 },
};
const MODE_COLOR: Record<string, string> = {
  AUTO: '#e5484d',
  BUILD: '#30a46c',
  PLAN: '#3d6ee0',
};
const MODE_RULE: Record<string, string> = {
  AUTO: '当前为自动模式：可以直接连续执行写作、重写与蓝图修改，不必逐步征求确认。',
  BUILD: '当前为构建模式：正常执行读写，写入类操作按工具权限校验。',
  PLAN: '当前为规划模式：只读数据、给出方案与蓝图建议，不要调用任何写入工具。',
};

const STATUS_LABEL: Record<string, string> = {
  planned: '待规划',
  blueprint_ready: '待写',
  draft_ready: '草稿',
  rejected: '已打回',
  pending_qa: '待校验',
  canonical: '已落地',
};

function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}

export default function WorkScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ workId: string }>();
  const workId = String(params.workId ?? '');
  const [title, setTitle] = useState('');
  const [rows, setRows] = useState<ChapterRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(0);
  const [qaMessage, setQaMessage] = useState<string | null>(null);
  const [autoVisible, setAutoVisible] = useState(false);
  const [autoRunning, setAutoRunning] = useState(false);
  const [autoMessage, setAutoMessage] = useState<string | null>(null);
  const [autoCount, setAutoCount] = useState('3');
  const [autoScope, setAutoScope] = useState<'outline' | 'blueprint' | 'full'>('full');
  const [stepMode, setStepMode] = useState(false);
  const [outlineVisible, setOutlineVisible] = useState(false);
  const [outlineCount, setOutlineCount] = useState('12');
  const [outlineBusy, setOutlineBusy] = useState(false);
  const [outlineMessage, setOutlineMessage] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<Dimension[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [messages, setMessages] = useState<ChatBubble[]>([]);
  const [chatBusy, setChatBusy] = useState(false);
  const [sessionId, setSessionId] = useState('');
  const [streaming, setStreaming] = useState('');
  const [toolLog, setToolLog] = useState<string[]>([]);
  const [job, setJob] = useState<RewriteJob | null>(null);
  const [providerOptions, setProviderOptions] = useState<
    { id: string; name: string; model: string; kind: string; baseUrl: string | null }[]
  >([]);
  const [testing, setTesting] = useState<Record<string, string>>({});
  const [modelOverride, setModelOverride] = useState('');
  const [thinking, setThinking] = useState<ThinkingLevel>('standard');
  const [agentMode, setAgentMode] = useState<'AUTO' | 'BUILD' | 'PLAN'>('BUILD');
  const [scrolling, setScrolling] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [contextUsage, setContextUsage] = useState(0);
  const [queued, setQueued] = useState<string[]>([]);
  const queuedRef = useRef<string[]>([]);
  const cycleMode = () =>
    setAgentMode((mode) => (mode === 'BUILD' ? 'PLAN' : mode === 'PLAN' ? 'AUTO' : 'BUILD'));
  const cycleThinking = () =>
    setThinking((level) =>
      level === 'fast' ? 'standard' : level === 'standard' ? 'deep' : 'fast'
    );
  const saveGoal = async (next: string, paused: number) => {
    await ensureDb();
    await updateWorkSettings(getDb(), workId, { goal: next, goalPaused: paused });
    setGoal(next);
    setGoalPaused(Boolean(paused));
  };
  const runExport = async (format: 'txt' | 'md' | 'epub') => {
    try {
      await ensureDb();
      const result: ShareResult = await shareExport(getDb(), workId, format);
      Alert.alert(
        '已导出',
        result.shared ? '文件已生成，分享面板已打开' : `文件已保存：${result.path}`
      );
    } catch (err) {
      Alert.alert('导出失败', err instanceof Error ? err.message : String(err));
    }
  };
  const handleExport = () => {
    Alert.alert('导出整本', '选择格式', [
      { text: 'txt', onPress: () => void runExport('txt') },
      { text: 'Markdown', onPress: () => void runExport('md') },
      { text: 'EPUB', onPress: () => void runExport('epub') },
      { text: '取消', style: 'cancel' },
    ]);
  };
  const handleBackup = () => {
    Alert.alert('备份与恢复', '选一个操作', [
      {
        text: '备份本书',
        onPress: () =>
          void (async () => {
            try {
              await ensureDb();
              const result = await shareBackup(getDb(), workId, title);
              Alert.alert(
                '已备份',
                result.shared ? '分享面板已打开' : `文件已保存：${result.path}`
              );
            } catch (err) {
              Alert.alert('备份失败', err instanceof Error ? err.message : String(err));
            }
          })(),
      },
      {
        text: '从备份恢复',
        onPress: () =>
          void (async () => {
            try {
              await ensureDb();
              const result = await pickAndImportBackup(getDb());
              if (result) {
                Alert.alert('已恢复', `《${title}》已恢复（${result.restored.chapters ?? 0} 章）`);
                await load();
              }
            } catch (err) {
              Alert.alert('恢复失败', err instanceof Error ? err.message : String(err));
            }
          })(),
      },
      { text: '取消', style: 'cancel' },
    ]);
  };
  const [goal, setGoal] = useState('');
  const [goalPaused, setGoalPaused] = useState(false);
  const [goalEditing, setGoalEditing] = useState(false);
  const [goalDraft, setGoalDraft] = useState('');
  const [mentionCandidates, setMentionCandidates] = useState<MentionCandidate[]>([]);
  const [modelPicker, setModelPicker] = useState(false);
  const [attachment, setAttachment] = useState<{ name: string; uri: string; kind: 'image' | 'file' } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    await ensureDb();
    const db = getDb();
    const work = await getWork(db, workId);
    setTitle(work?.title ?? '');
    setGoal(work?.goal ?? '');
    setGoalPaused(Boolean(work?.goalPaused));
    setRows(await listChapters(db, workId));
    setPending(await countQueuedJobs(db, workId));
    setDimensions(await loadDimensions(db, workId));
    const entityRows = await db
      .select({ id: entities.id, name: entities.name })
      .from(entities)
      .where(eq(entities.workId, workId));
    const allChapters = await listChapters(db, workId);
    setMentionCandidates([
      ...entityRows.map((row) => ({ kind: 'entity' as const, id: row.id, label: row.name })),
      ...allChapters
        .filter((row) => row.title)
        .map((row) => ({ kind: 'chapter' as const, id: row.id, label: row.title as string })),
    ]);
    const sid = await getOrCreateSession(db, workId, 'assistant');
    setSessionId(sid);
    setMessages(await listHistory(db, sid, 40));
    const providerRows = await listProviders(db);
    setProviderOptions(
      providerRows.map((row) => ({
        id: row.id,
        name: row.name,
        model: row.model,
        kind: row.kind,
        baseUrl: row.baseUrl ?? null,
      }))
    );
    setModelOverride((previous) => previous || (providerRows[0]?.model ?? ''));
    setLoading(false);
  }, [workId]);

  /** 重启或切回作品页时补跑积压的待审阅章节，避免 pending_qa 长期挂着。 */
  const drainQueue = useCallback(async () => {
    const db = getDb();
    const result = await processQueue(db, { workId, rulebook: RULEBOOK, limit: 3 });
    if (result.processed > 0) {
      setQaMessage(`处理了 ${result.processed} 章：通过 ${result.passed}，未通过 ${result.failed}`);
      setRows(await listChapters(db, workId));
      setPending(await countQueuedJobs(db, workId));
    }
    return result;
  }, [workId]);

  useFocusEffect(
    useCallback(() => {
      void (async () => {
        await load();
        await drainQueue();
      })();
    }, [load, drainQueue])
  );

  const handleAutoWrite = async () => {
    if (autoRunning) return;
    setAutoVisible(false);
    setAutoRunning(true);
    setAutoMessage('准备中…');
    const lines: string[] = [];
    try {
      await ensureDb();
      const db = getDb();
      const session = await createProviderSession(db);
      const result = await autoWriteChapters({
        db,
        workId,
        count: Math.max(1, Math.min(20, Number(autoCount) || 3)),
        scope: autoScope,
        provider: session.provider,
        providerConfig: session.config,
        model: session.model,
        roleModels: session.roleModels,
        contextWindow: session.contextWindow,
        maxOutputTokens: session.maxOutputTokens,
        // 已在确认弹窗里获得本次授权，连写期间写工具放行。
        ask: async () => true,
        rulebook: RULEBOOK,
        planFirst: true,
        // 手机端默认给连写加上限，避免一按就跑飞。
        maxOutputTokensTotal: 20_000,
        maxDurationMs: 20 * 60 * 1000,
        mode: stepMode ? 'step' : 'auto',
        confirmStep: async ({ idx, status, words }) =>
          new Promise<boolean>((resolve) => {
            Alert.alert(
              `第 ${idx} 章：${status}`,
              words ? `${words} 字。继续写下一章？` : '继续写下一章？',
              [
                { text: '停下', style: 'cancel', onPress: () => resolve(false) },
                { text: '继续', onPress: () => resolve(true) },
              ],
              { cancelable: false }
            );
          }),
        checkpointStore: createFileCheckpointStore(),
        onProgress: (message) => {
          lines.push(message);
          setAutoMessage(lines.slice(-4).join('\n'));
        },
      });
      const last = result.chapters[result.chapters.length - 1];
      const summary = result.chapters
        .map((chapter) => `第${chapter.idx}章 ${chapter.status}${chapter.words ? ` ${chapter.words}字` : ''}`)
        .join('；');
      if (result.outline) {
        setAutoMessage(
          `章纲完成：新建 ${result.outline.created} 章，跳过已有 ${result.outline.skipped} 章。`
        );
      } else if (result.planned !== undefined) {
        setAutoMessage(`蓝图完成：${result.planned} 章已生成蓝图。`);
      } else {
        setAutoMessage(
          result.stoppedReason === 'done'
            ? `写作完成：${summary}（输出 ${result.outputTokens} tokens）`
            : `停在第 ${last?.idx ?? '?'} 章（${result.stoppedReason}）：${summary}${last?.failure ? `；${last.failure}` : ''}`
        );
      }
      await load();
    } catch (err) {
      setAutoMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setAutoRunning(false);
    }
  };

  const handleOutline = async () => {
    if (outlineBusy) return;
    setOutlineBusy(true);
    setOutlineMessage(null);
    try {
      const result = await generateOutline(getDb(), workId, {
        count: Number(outlineCount) || 12,
      });
      setOutlineMessage(
        `已生成 ${result.created} 章章纲${result.skipped > 0 ? `，跳过已有 ${result.skipped} 章` : ''}。`
      );
      await load();
    } catch (err) {
      setOutlineMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setOutlineBusy(false);
    }
  };

  useEffect(() => subscribeRewrite(setJob), []);

  const visibleRows = rows.slice(-3);

  const pickImage = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.6 });
    if (!result.canceled && result.assets[0]) {
      setAttachment({ name: result.assets[0].fileName ?? '图片', uri: result.assets[0].uri, kind: 'image' });
    }
  };

  const pickFile = async () => {
    const result = await DocumentPicker.getDocumentAsync({});
    if (!result.canceled && result.assets[0]) {
      setAttachment({ name: result.assets[0].name, uri: result.assets[0].uri, kind: 'file' });
    }
  };

  const handlePlus = () => {
    Alert.alert('添加附件', '选择类型', [
      { text: '图片', onPress: () => void pickImage() },
      { text: '文件', onPress: () => void pickFile() },
      { text: '取消', style: 'cancel' },
    ]);
  };

  const runAiRewrite = async (input: {
    chapterIdx?: number;
    chapterId?: string;
    replanBlueprint?: boolean;
  }): Promise<{ chapterId: string; idx: number; status: string; words?: number }> => {
    const db = getDb();
    const rows = await db
      .select({ id: chapters.id, idx: chapters.idx })
      .from(chapters)
      .where(
        and(
          eq(chapters.workId, workId),
          input.chapterId ? eq(chapters.id, input.chapterId) : eq(chapters.idx, input.chapterIdx ?? 1)
        )
      )
      .limit(1);
    const target = rows[0];
    if (!target) throw new Error('章节不存在');
    const session = await createProviderSession(db);
    if (input.replanBlueprint) {
      await runPlanner({
        db,
        workId,
        chapterId: target.id,
        provider: session.provider,
        providerConfig: session.config,
        model: session.model,
        contextWindow: session.contextWindow,
        maxOutputTokens: session.maxOutputTokens,
        ask: async () => true,
      });
    }
    const outcome = await runChapterPipeline({
      db,
      workId,
      chapterId: target.id,
      provider: session.provider,
      providerConfig: session.config,
      model: session.model,
      roleModels: session.roleModels,
      contextWindow: session.contextWindow,
      maxOutputTokens: session.maxOutputTokens,
      ask: async () => true,
      maxAttempts: 2,
      checkpointStore: createFileCheckpointStore(),
      bannedWords: [...RULEBOOK.banned_words],
      deferHeavy: true,
    });
    if (outcome.status === 'pending_qa') {
      await processQueue(db, { workId, rulebook: RULEBOOK, limit: 1 });
    }
    await rebuildSnapshots(db, workId);
    return {
      chapterId: target.id,
      idx: target.idx,
      status: outcome.status,
      words: 'words' in outcome ? outcome.words : undefined,
    };
  };

  const hasContent = chatInput.trim().length > 0;
  const showStop = chatBusy && !hasContent;
  const sendBg = showStop ? '#e5484d' : chatBusy && hasContent ? '#f5820b' : hasContent ? '#30a46c' : '#d8d0c2';
  const runModelTest = async (item: { id: string; kind: string; baseUrl: string | null; model: string }) => {
    setTesting((previous) => ({ ...previous, [item.id]: '测试中…' }));
    try {
      const apiKey = (await getApiKey(item.id)) ?? '';
      const provider = providerForKind(item.kind as never);
      const result = await testModel(provider, { apiKey, baseUrl: item.baseUrl ?? undefined }, item.model);
      setTesting((previous) => ({
        ...previous,
        [item.id]: result.ok
          ? `✓ ${(result.latencyMs / 1000).toFixed(1)}s`
          : `✕ ${result.message.slice(0, 24)}`,
      }));
    } catch (err) {
      setTesting((previous) => ({
        ...previous,
        [item.id]: `✕ ${(err instanceof Error ? err.message : String(err)).slice(0, 24)}`,
      }));
    }
  };

  const runSlash = (name: string) => {
    if (name === '/plan') setAgentMode('PLAN');
    if (name === '/build') setAgentMode('BUILD');
    if (name === '/auto') setAgentMode('AUTO');
    if (name === '/clear') {
      setMessages([]);
      setToolLog([]);
    }
    setChatInput('');
  };
  const slashItems = matchSlashCommands(chatInput);
  const mention = mentionQuery(chatInput);
  const mentionItems = mention ? matchMentions(mention.query, mentionCandidates) : [];

  const handleSendPress = () => {
    if (showStop) {
      abortRef.current?.abort();
      return;
    }
    if (chatBusy && hasContent) {
      queuedRef.current = [...queuedRef.current, chatInput.trim()];
      setQueued(queuedRef.current);
      setChatInput('');
      return;
    }
    void sendChat();
  };

  const sendChat = async (override?: string) => {
    const text = (override ?? chatInput).trim();
    if (!text) return;
    if (chatBusy) abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const fullText = attachment
      ? `${text}\n（用户上传了${attachment.kind === 'image' ? '图片' : '文件'}：${attachment.name}）`
      : text;
    if (!override) setChatInput('');
    setChatBusy(true);
    setStreaming('');
    setToolLog([]);
    try {
      await ensureDb();
      const db = getDb();
      const sid = sessionId || (await getOrCreateSession(db, workId, 'assistant'));
      setSessionId(sid);
      await appendHistory(db, sid, 'user', fullText);
      const nextBubbles: ChatBubble[] = [...messages, { role: 'user', content: fullText }];
      const history: ChatMessage[] = nextBubbles.map((item) => ({
        role: item.role,
        content: item.content,
      }));
      setMessages(nextBubbles);

      const session = await createProviderSession(db);
      const prompt = await loadPrompt(db, 'assistant');
      const mentions = extractMentions(fullText);
      const mentionBlock = mentions.length > 0 ? await resolveMentions(db, workId, mentions) : '';
      const tools = await listVisibleToolSpecs(db, 'assistant');
      const chapterId = rows[rows.length - 1]?.id ?? '';
      const turn = await runTurn({
        provider: session.provider,
        config: session.config,
        request: {
          model: modelOverride || session.model,
          system: [
            prompt.content,
            '',
            '# CONTEXT',
            `work_id: ${workId}`,
            `chapter_id: ${chapterId}`,
            `书名: ${title}`,
            goal.trim() && !goalPaused ? `本书目标：${goal.trim()}` : '',
            mentionBlock,
            MODE_RULE[agentMode],
          ]
            .filter(Boolean)
            .join('\n'),
          messages: history,
          tools,
          temperature: THINKING[thinking].temperature,
          maxTokens: THINKING[thinking].maxTokens,
        },
        ctx: { db, workId, chapterId, role: 'assistant', now: Date.now, rewriteChapter: runAiRewrite },
        ask: async () => true,
        maxRounds: 5,
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === 'text') setStreaming((previous) => previous + event.delta);
          if (event.type === 'tool_call') {
            setToolLog((previous) => [
              ...previous,
              describeToolActivity(event.name, event.argsRaw),
            ]);
          }
        },
      });
      const reply = turn.text.trim();
      if (turn.usage && session.contextWindow) {
        const used = turn.usage.inputTokens + turn.usage.outputTokens;
        setContextUsage(Math.min(1, used / session.contextWindow));
      }
      const toolSummary = turn.toolTrace.map((call) => ({
        name: describeToolActivity(call.name, ''),
        ok: call.ok,
      }));
      const assistantText = reply || `（工具调用 ${turn.toolTrace.length} 次，没有文字回复）`;
      await appendHistory(db, sid, 'assistant', assistantText, toolSummary);
      setMessages([
        ...nextBubbles,
        {
          role: 'assistant',
          content: assistantText,
          tools: toolSummary,
        },
      ]);
      setStreaming('');
      await load();
    } catch (err) {
      setMessages([
        ...messages,
        { role: 'assistant', content: `出错了：${err instanceof Error ? err.message : String(err)}` },
      ]);
      setStreaming('');
    } finally {
      abortRef.current = null;
      setChatBusy(false);
      setAttachment(null);
      const next = queuedRef.current.shift();
      if (next) {
        setQueued([...queuedRef.current]);
        setTimeout(() => void sendChat(next), 0);
      }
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
      <Stack.Screen
        options={{
          title,
          headerRight: () => (
            <View style={styles.headerActions}>
              <Pressable onPress={() => router.push('/settings/prompts')} hitSlop={8}>
                <Text style={styles.headerAction}>提示词</Text>
              </Pressable>
              <Pressable onPress={() => router.push(`/work/${workId}/setup`)} hitSlop={8}>
                <Text style={styles.headerAction}>设定</Text>
              </Pressable>
            </View>
          ),
        }}
      />
      <FlatList
        data={visibleRows}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        onScrollBeginDrag={() => setScrolling(true)}
        onScrollEndDrag={() => setScrolling(false)}
        onMomentumScrollEnd={() => setScrolling(false)}
        ListFooterComponent={
          <View style={styles.chatBox}>
          <View style={styles.goalBanner}>
            <Feather name="target" size={14} color="#8a7a5f" />
            <Text style={styles.goalText} numberOfLines={2}>
              {goal ? `${goalPaused ? '（已暂停）' : ''}${goal}` : '还没设置本书目标'}
            </Text>
            {goal ? (
              <>
                <Pressable
                  onPress={() =>
                    void saveGoal(goal, goalPaused ? 0 : 1)
                  }
                  hitSlop={6}
                >
                  <Text style={styles.goalAction}>{goalPaused ? '恢复' : '暂停'}</Text>
                </Pressable>
                <Pressable onPress={() => void saveGoal('', 0)} hitSlop={6}>
                  <Text style={styles.goalAction}>清除</Text>
                </Pressable>
              </>
            ) : null}
            <Pressable
              onPress={() => {
                setGoalDraft(goal);
                setGoalEditing(true);
              }}
              hitSlop={6}
            >
              <Text style={styles.goalAction}>{goal ? '编辑' : '设置'}</Text>
            </Pressable>
          </View>
          {messages.length > 0 ? (
              <View style={styles.chatMessages}>
                {messages.map((msg, index) => (
                  <View key={index}>
                    <Text style={msg.role === 'user' ? styles.chatUser : styles.chatAi}>
                      {msg.role === 'user' ? '你：' : 'AI：'}
                      {msg.content}
                    </Text>
                    {msg.tools?.map((tool, toolIndex) => (
                      <Text key={toolIndex} style={styles.toolLogText}>
                        · {tool.ok ? '✓' : '✕'} {tool.name}
                      </Text>
                    ))}
                  </View>
                ))}
              </View>
            ) : (
              <Text style={styles.chatHint}>
                直接说想改什么，或问这本书的任何设定；也可以让它写下一章。
              </Text>
            )}
            {toolLog.length > 0 ? (
              <View style={styles.toolLog}>
                {toolLog.map((line, index) => (
                  <Text key={index} style={styles.toolLogText}>
                    · {line}
                  </Text>
                ))}
              </View>
            ) : null}
            {chatBusy && streaming ? (
              <Text style={styles.chatAi}>AI：{streaming}</Text>
            ) : null}
            {chatBusy && !streaming ? (
              <Text style={styles.chatHint}>AI 正在思考…</Text>
            ) : null}
          </View>
        }
        ListHeaderComponent={
          <>
            <View style={styles.quickRow}>
              <Pressable
                style={styles.quickButtonSmall}
                onPress={() => router.push(`/work/${workId}/checkpoints`)}
              >
                <Text style={styles.quickText}>检查点</Text>
              </Pressable>
              <Pressable style={styles.quickButtonSmall} onPress={handleExport}>
                <Text style={styles.quickText}>导出</Text>
              </Pressable>
              <Pressable style={styles.quickButtonSmall} onPress={handleBackup}>
                <Text style={styles.quickText}>备份</Text>
              </Pressable>
            </View>
            <View style={styles.dimGrid}>
              <Pressable
                style={styles.dimCard}
                onPress={() => router.push(`/work/${workId}/chapters`)}
              >
                <Text style={styles.dimLabel}>章节</Text>
                <Text style={styles.dimSummary}>{rows.length} 章</Text>
              </Pressable>
              {dimensions.map((item) => (
                <Pressable
                  key={item.key}
                  style={styles.dimCard}
                  onPress={() => {
                    if (item.key === 'character') {
                      router.push(`/work/${workId}/characters`);
                      return;
                    }
                    const kind = dimensionToFactsKind(item.key);
                    router.push(`/work/${workId}/facts?kind=${kind ?? item.key}`);
                  }}
                >
                  <Text style={styles.dimLabel}>{item.label}</Text>
                  <Text style={styles.dimSummary}>{item.summary}</Text>
                </Pressable>
              ))}
            </View>
            {job ? (
              <View style={styles.jobCard}>
                <Text style={styles.jobTitle}>
                  第{job.idx}章 ·
                  {job.running ? ' 重写中' : job.phase === 'done' ? ' 已完成' : ' 已结束'}
                </Text>
                <Text style={styles.jobText}>{job.message}</Text>
                {job.running ? (
                  <Pressable onPress={() => stopRewrite()}>
                    <Text style={styles.jobStop}>停止</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            {autoMessage || autoRunning ? (
              <View style={styles.autoCard}>
                <Text style={styles.autoText}>{autoRunning ? '自动连写中…' : autoMessage}</Text>
                {autoRunning ? <ActivityIndicator size="small" /> : null}
              </View>
            ) : null}
            {pending > 0 || qaMessage ? (
              <View style={styles.qaCard}>
                <Text style={styles.qaText}>
                  {pending > 0
                    ? `有 ${pending} 章在等重量门禁，未通过前不会进入下一章上下文。`
                    : (qaMessage ?? '')}
                </Text>
                {pending > 0 ? (
                  <Pressable onPress={() => void drainQueue()}>
                    <Text style={styles.qaAction}>立即处理</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </>
        }
        renderItem={({ item }) => {
          const landed = item.status === 'canonical';
          return (
            <Pressable
              style={styles.row}
              onPress={() => router.push(`/work/${workId}/write?chapterId=${item.id}`)}
            >
              <View style={styles.rowMain}>
                <Text style={styles.rowTitle}>{item.title ?? `第${item.idx}章`}</Text>
                <Text style={styles.rowMeta}>
                  {statusLabel(item.status)}
                  {item.wordCount ? ` · ${item.wordCount} 字` : ''}
                </Text>
              </View>
              <Text style={[styles.badge, landed ? styles.badgeDone : styles.badgePending]}>
                {landed ? '已落地' : '起草'}
              </Text>
            </Pressable>
          );
        }}
      />
      <View style={[styles.composer, scrolling && styles.composerDim]}>
        <View style={styles.composerCard}>
          {slashItems.length > 0 ? (
            <View style={styles.slashMenu}>
              {slashItems.map((item) => (
                <Pressable
                  key={item.name}
                  style={styles.slashItem}
                  onPress={() => runSlash(item.name)}
                >
                  <Text style={styles.slashName}>{item.name}</Text>
                  <Text style={styles.slashDesc}>{item.desc}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          {mentionItems.length > 0 ? (
            <View style={styles.slashMenu}>
              {mentionItems.map((item) => (
                <Pressable
                  key={item.id}
                  style={styles.slashItem}
                  onPress={() => mention && setChatInput(applyMention(chatInput, mention, item.label))}
                >
                  <Text style={styles.slashName}>{item.label}</Text>
                  <Text style={styles.slashDesc}>{item.kind === 'entity' ? '实体' : '章节'}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <View style={styles.inputRow}>
            <TextInput
              style={styles.chatInput}
              value={chatInput}
              onChangeText={setChatInput}
              placeholder="说点什么：改设定、重写某章、问剧情…"
              multiline
            />
            <Pressable style={styles.expandBtn} onPress={() => setFullScreen(true)}>
              <Feather name="maximize-2" size={16} color="#a49b8d" />
            </Pressable>
          </View>
          {queued.length > 0 ? (
            <View style={styles.queueRow}>
              <Text style={styles.queueText}>排队 {queued.length} 条</Text>
              <Pressable
                onPress={() => {
                  queuedRef.current = [];
                  setQueued([]);
                }}
              >
                <Text style={styles.queueClear}>清空</Text>
              </Pressable>
            </View>
          ) : null}
          {attachment ? (
            <View style={styles.attachmentRow}>
              <Text style={styles.attachmentText}>附件：{attachment.name}</Text>
              <Pressable onPress={() => setAttachment(null)}>
                <Text style={styles.attachmentRemove}>移除</Text>
              </Pressable>
            </View>
          ) : null}
          <View style={styles.composerToolbar}>
            <View style={styles.toolbarLeft}>
              <Pressable
                style={[styles.modeChip, { backgroundColor: MODE_COLOR[agentMode] }]}
                onPress={cycleMode}
              >
                <Text style={styles.modeChipText}>{agentMode}</Text>
              </Pressable>
              <Pressable style={styles.iconBtn} onPress={() => setModelPicker(true)}>
                <Feather name="cpu" size={20} color="#6b6257" />
              </Pressable>
              <Pressable style={styles.iconBtn} onPress={handlePlus}>
                <Feather name="plus" size={20} color="#6b6257" />
              </Pressable>
              <Pressable style={styles.reasonBtn} onPress={cycleThinking}>
                <Feather name="zap" size={20} color="#6b6257" />
                <Text style={styles.reasonText}>{THINKING[thinking].label}</Text>
              </Pressable>
            </View>
            <View style={styles.sendWrap}>
              {contextUsage > 0 ? (
                <Svg width={44} height={44} style={styles.sendArc}>
                  <Circle cx={22} cy={22} r={20} stroke="#e6e0d6" strokeWidth={3} fill="none" />
                  <Circle
                    cx={22}
                    cy={22}
                    r={20}
                    stroke={sendBg}
                    strokeWidth={3}
                    fill="none"
                    strokeLinecap="round"
                    strokeDasharray={`${2 * Math.PI * 20}`}
                    strokeDashoffset={`${2 * Math.PI * 20 * (1 - contextUsage)}`}
                    rotation={-90}
                    origin="22, 22"
                  />
                </Svg>
              ) : null}
              <Pressable
                style={[styles.sendCircle, { backgroundColor: sendBg }]}
                onPress={handleSendPress}
                disabled={!showStop && !hasContent}
              >
                {showStop ? (
                  <Feather name="square" size={16} color="#ffffff" />
                ) : (
                  <Feather name="arrow-up" size={18} color="#ffffff" />
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </View>

      <Modal visible={fullScreen} animationType="slide">
        <View style={styles.fullScreen}>
          <View style={styles.fullScreenBar}>
            <Text style={styles.fullScreenTitle}>编辑</Text>
            <Pressable onPress={() => setFullScreen(false)} hitSlop={10}>
              <Text style={styles.fullScreenDone}>完成</Text>
            </Pressable>
          </View>
          <TextInput
            style={styles.fullScreenInput}
            value={chatInput}
            onChangeText={setChatInput}
            multiline
            autoFocus
            placeholder="说点什么：改设定、重写某章、问剧情…"
          />
        </View>
      </Modal>

      <Modal visible={modelPicker} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>选择模型</Text>
            {providerOptions.map((item) => (
              <View key={item.id} style={styles.modelRow}>
                <Pressable
                  style={styles.modelMain}
                  onPress={() => {
                    setModelOverride(item.model);
                    setModelPicker(false);
                  }}
                >
                  <Text style={styles.modelName}>{item.name}</Text>
                  <Text style={styles.modelId}>{item.model}</Text>
                </Pressable>
                <Pressable onPress={() => void runModelTest(item)} hitSlop={8}>
                  <Text style={styles.modelTest}>{testing[item.id] ?? '测试'}</Text>
                </Pressable>
              </View>
            ))}
            {providerOptions.length === 0 ? (
              <Text style={styles.modalBody}>还没有供应商，先去设置里添加。</Text>
            ) : null}
            <View style={styles.modalActions}>
              <Pressable style={styles.ghostButton} onPress={() => setModelPicker(false)}>
                <Text style={styles.ghostButtonText}>关闭</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={goalEditing} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>本书目标</Text>
            <Text style={styles.modalBody}>
              写清这本书要完成什么，会注入 AI 上下文；暂停时不计入。
            </Text>
            <TextInput
              style={styles.goalEditInput}
              value={goalDraft}
              onChangeText={setGoalDraft}
              multiline
              placeholder="例如：写完三卷，每卷一个大事件"
            />
            <View style={styles.modalActions}>
              <Pressable style={styles.ghostButton} onPress={() => setGoalEditing(false)}>
                <Text style={styles.ghostButtonText}>取消</Text>
              </Pressable>
              <Pressable
                style={styles.primarySmall}
                onPress={() => {
                  setGoalEditing(false);
                  void saveGoal(goalDraft.trim(), 0);
                }}
              >
                <Text style={styles.primarySmallText}>保存</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={autoVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>批量写作</Text>
            <Text style={styles.modalBody}>
              先选做什么：只出章纲、只补蓝图，或蓝图和正文一起。正文阶段任一章没过门禁会立即停下。
            </Text>

            <Text style={styles.outlineLabel}>章数</Text>
            <TextInput
              style={styles.outlineInput}
              value={autoCount}
              onChangeText={setAutoCount}
              keyboardType="number-pad"
              placeholder="3"
            />

            <Text style={styles.outlineLabel}>范围</Text>
            <View style={styles.scopeRow}>
              {([
                { value: 'outline', label: '只写章纲' },
                { value: 'blueprint', label: '只写蓝图' },
                { value: 'full', label: '蓝图+正文' },
              ] as const).map((item) => (
                <Pressable
                  key={item.value}
                  style={[styles.scopeChip, autoScope === item.value && styles.scopeChipActive]}
                  onPress={() => setAutoScope(item.value)}
                >
                  <Text
                    style={[styles.scopeText, autoScope === item.value && styles.scopeTextActive]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              ))}
            </View>

            {autoScope === 'full' ? (
              <Pressable style={styles.switchRow} onPress={() => setStepMode((value) => !value)}>
                <Text style={styles.switchLabel}>每章完成后暂停确认</Text>
                <Text style={styles.switchValue}>{stepMode ? '开' : '关'}</Text>
              </Pressable>
            ) : null}

            <View style={styles.modalActions}>
              <Pressable style={styles.ghostButton} onPress={() => setAutoVisible(false)}>
                <Text style={styles.ghostButtonText}>取消</Text>
              </Pressable>
              <Pressable style={styles.primarySmall} onPress={() => void handleAutoWrite()}>
                <Text style={styles.primarySmallText}>开始</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={outlineVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>生成章纲</Text>
            <Text style={styles.modalBody}>
              一次生成多章的目标与场景节拍，落成待写章节。已有正文的章节会跳过，不会被覆盖。
            </Text>
            <Text style={styles.outlineLabel}>本次生成章数</Text>
            <TextInput
              style={styles.outlineInput}
              value={outlineCount}
              onChangeText={setOutlineCount}
              keyboardType="number-pad"
              placeholder="12"
            />
            {outlineMessage ? <Text style={styles.modalBody}>{outlineMessage}</Text> : null}
            <View style={styles.modalActions}>
              <Pressable style={styles.ghostButton} onPress={() => setOutlineVisible(false)}>
                <Text style={styles.ghostButtonText}>关闭</Text>
              </Pressable>
              <Pressable style={styles.primarySmall} onPress={() => void handleOutline()} disabled={outlineBusy}>
                <Text style={styles.primarySmallText}>{outlineBusy ? '生成中…' : '生成'}</Text>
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
  list: { padding: 16, paddingBottom: 150 },
  headerAction: { fontSize: 14, color: '#3d3a35' },
  headerActions: { flexDirection: 'row', gap: 14 },
  outlineLabel: { fontSize: 12, color: '#6b6257', marginTop: 10, marginBottom: 6 },
  scopeRow: { flexDirection: 'row', gap: 8 },
  scopeChip: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
  },
  scopeChipActive: { borderColor: '#3d3a35', backgroundColor: '#3d3a35' },
  scopeText: { fontSize: 12, color: '#6b6257' },
  scopeTextActive: { color: '#faf8f5' },
  outlineInput: {
    backgroundColor: '#faf8f5',
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    color: '#2f2b26',
  },
  quickRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  quickButtonSmall: {
    backgroundColor: '#ffffff',
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  quickButton: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  quickText: { fontSize: 13, color: '#3d3a35' },
  jobCard: {
    backgroundColor: '#fff6e8',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 12,
    gap: 6,
  },
  jobTitle: { fontSize: 13, color: '#7a5c33' },
  jobText: { fontSize: 12, color: '#8a7a5f' },
  jobStop: { fontSize: 12, color: '#a04a4a' },
  tabRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  tab: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  tabActive: { backgroundColor: '#3d3a35' },
  tabText: { fontSize: 14, color: '#6b6257' },
  tabTextActive: { color: '#faf8f5' },
  chatMessages: { gap: 10, marginBottom: 10, minHeight: 120 },
  toolLog: { marginBottom: 8 },
  toolLogText: { fontSize: 11, color: '#a08a63', lineHeight: 16 },
  chatUser: { fontSize: 13, color: '#2f2b26', lineHeight: 20 },
  chatAi: { fontSize: 13, color: '#6b6257', lineHeight: 20 },
  chatBox: { backgroundColor: '#ffffff', borderRadius: 12, padding: 12, marginBottom: 12 },
  goalBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 4,
    paddingBottom: 8,
  },
  goalText: { flex: 1, fontSize: 12, color: '#6b6257', lineHeight: 17 },
  goalAction: { fontSize: 12, color: '#8a7a5f' },
  goalEditInput: {
    backgroundColor: '#faf8f5',
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 80,
    fontSize: 13,
    color: '#2f2b26',
    textAlignVertical: 'top',
  },
  chatHint: { fontSize: 12, color: '#8a8378', lineHeight: 18, marginBottom: 8 },
  chatRow: { flexDirection: 'row', gap: 8, alignItems: 'flex-end' },
  chatInput: {
    flex: 1,
    minHeight: 44,
    maxHeight: 110,
    paddingHorizontal: 10,
    paddingVertical: 10,
    fontSize: 15,
    color: '#2f2b26',
  },
  inputRow: { flexDirection: 'row', alignItems: 'flex-start' },
  slashMenu: { borderBottomWidth: 1, borderBottomColor: '#f3eee6', paddingVertical: 4 },
  slashItem: { paddingHorizontal: 8, paddingVertical: 6 },
  slashName: { fontSize: 13, color: '#2f2b26' },
  slashDesc: { fontSize: 11, color: '#8a8378', marginTop: 2 },
  queueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingBottom: 4,
  },
  queueText: { fontSize: 11, color: '#f5820b' },
  queueClear: { fontSize: 11, color: '#8a8378' },
  expandBtn: { width: 32, height: 36, alignItems: 'center', justifyContent: 'center' },
  fullScreen: { flex: 1, backgroundColor: '#faf8f5' },
  fullScreenBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 52,
    paddingBottom: 12,
  },
  fullScreenTitle: { fontSize: 16, fontWeight: '600', color: '#2f2b26' },
  fullScreenDone: { fontSize: 15, color: '#30a46c' },
  fullScreenInput: { flex: 1, paddingHorizontal: 16, paddingTop: 8, fontSize: 16, color: '#2f2b26' },
  chatSend: {
    backgroundColor: '#3d3a35',
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  chatSendText: { color: '#faf8f5', fontSize: 13 },
  dimGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  dimCard: {
    flexBasis: '22%',
    flexGrow: 1,
    backgroundColor: '#ffffff',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  dimLabel: { fontSize: 13, color: '#2f2b26' },
  dimSummary: { fontSize: 10, color: '#8a8378', marginTop: 3 },
  qaCard: {
    backgroundColor: '#fff6e8',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  qaText: { flex: 1, fontSize: 12, color: '#7a5c33', lineHeight: 18 },
  qaAction: { fontSize: 13, color: '#3d3a35' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginBottom: 10,
  },
  rowMain: { flex: 1 },
  rowTitle: { fontSize: 15, color: '#2f2b26' },
  rowMeta: { fontSize: 12, color: '#8a8378', marginTop: 4 },
  badge: { fontSize: 12, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  badgeDone: { backgroundColor: '#e8f0e6', color: '#4a6b45' },
  badgePending: { backgroundColor: '#f1ece3', color: '#8a7a5f' },
  composer: {
    backgroundColor: '#faf8f5',
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 12,
  },
  composerDim: { opacity: 0.4 },
  composerCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#e6e0d6',
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  composerToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    paddingBottom: 2,
  },
  toolbarLeft: { flexDirection: 'row', alignItems: 'center', flex: 1 },
  modeChip: {
    width: 46,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeChipText: { fontSize: 10, fontWeight: '700', color: '#ffffff' },
  iconBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  iconText: { fontSize: 18, color: '#6b6257' },
  reasonBtn: { height: 36, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 },
  reasonText: { fontSize: 12, color: '#6b6257' },
  sendCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#30a46c',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendWrap: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  sendArc: { position: 'absolute' },
  sendCircleIdle: { backgroundColor: '#d8d0c2' },
  sendCircleText: { color: '#ffffff', fontSize: 16, lineHeight: 18 },
  toolbarSpacer: { flex: 1 },
  roundGhost: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: '#d8d0c2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  roundGhostText: { fontSize: 18, color: '#6b6257', lineHeight: 20 },
  roundSend: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#3d3a35',
    alignItems: 'center',
    justifyContent: 'center',
  },
  roundSendText: { color: '#faf8f5', fontSize: 16, lineHeight: 18 },
  toolbarItem: { fontSize: 12, color: '#8a7a5f' },
  thinkRow: { flexDirection: 'row', gap: 4 },
  thinkChip: {
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  thinkChipActive: { backgroundColor: '#3d3a35', borderColor: '#3d3a35' },
  thinkText: { fontSize: 11, color: '#6b6257' },
  thinkTextActive: { color: '#faf8f5' },
  attachmentRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  attachmentText: { fontSize: 12, color: '#6b6257' },
  attachmentRemove: { fontSize: 12, color: '#a04a4a' },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#f3eee6',
  },
  modelMain: { flex: 1 },
  modelTest: { fontSize: 12, color: '#8a7a5f' },
  modelName: { fontSize: 14, color: '#2f2b26' },
  modelId: { fontSize: 11, color: '#8a8378', marginTop: 2 },
  secondaryButton: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  secondaryButtonText: { color: '#3d3a35', fontSize: 14 },
  disabled: { opacity: 0.55 },
  autoCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    backgroundColor: '#eef2ea',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 10,
  },
  autoText: { flex: 1, fontSize: 12, color: '#4a6b45', lineHeight: 18 },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#f5f1ea',
  },
  switchLabel: { fontSize: 13, color: '#2f2b26' },
  switchValue: { fontSize: 13, color: '#6b6257' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(47,43,38,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: { width: '100%', backgroundColor: '#fffdf9', borderRadius: 16, padding: 20 },
  modalTitle: { fontSize: 16, color: '#2f2b26', marginBottom: 10 },
  modalBody: { fontSize: 13, color: '#6b6257', lineHeight: 20 },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 18 },
  ghostButton: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 },
  ghostButtonText: { fontSize: 14, color: '#8a8378' },
  primarySmall: { backgroundColor: '#3d3a35', paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10 },
  primarySmallText: { fontSize: 14, color: '#faf8f5' },
  primaryButton: {
    backgroundColor: '#3d3a35',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryButtonText: { color: '#faf8f5', fontSize: 15 },
});