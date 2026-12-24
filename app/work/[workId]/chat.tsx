import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { ChatMessage } from '@/agent/providers/types';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { listProviders } from '@/db/repos/providers';
import { Feather } from '@expo/vector-icons';
import { matchSlashCommands } from '@/domain/chat/slashCommands';
import {
  applyMention,
  extractMentions,
  matchMentions,
  mentionQuery,
  type MentionCandidate,
} from '@/domain/chat/mentions';
import { resolveMentions } from '@/domain/services/resolveMentions';
import Svg, { Circle } from 'react-native-svg';
import { and, eq } from 'drizzle-orm';
import { chapters, entities } from '@/db/schema';
import { runPlanner } from '@/domain/pipeline/planner';
import { createProviderSession } from '@/agent/runtime/session';
import { describeToolActivity } from '@/agent/tools/activity';
import { appendHistory, getOrCreateSession, listHistory } from '@/db/repos/chatHistory';
import { runTurn } from '@/agent/runtime/turnLoop';
import { listVisibleToolSpecs } from '@/agent/tools/permissionGateway';
import { ensureDb } from '@/db/bootstrap';
import { getDb } from '@/db/client';
import { getLatestChapter, getWork, listChapters, updateWorkSettings } from '@/db/repos/works';
import { processQueue } from '@/domain/gates/qaQueue';
import { analyzeImpact, describeImpact, type ImpactFinding } from '@/domain/services/impact';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import { createFileCheckpointStore } from '@/domain/services/checkpointStore';
import { rebuildSnapshots } from '@/domain/services/rebuild';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { loadPrompt } from '@/domain/prompts/loader';

type ToolNote = { name: string; ok: boolean; error?: string; args?: string };

type Bubble = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tools?: ToolNote[];
};

function collectChanges(
  toolTrace: { name: string; ok: boolean; args: unknown }[],
  chapter: { id: string; idx: number } | null
) {
  const entityIds: string[] = [];
  const entityNames: string[] = [];
  const foreshadowCodes: string[] = [];
  let blueprintChapterId: string | undefined;
  let stateChangedAtChapterIdx: number | undefined;

  for (const call of toolTrace) {
    if (!call.ok) continue;
    const args = (call.args ?? {}) as Record<string, unknown>;
    if (call.name === 'update_fact' && typeof args.entity_id === 'string') {
      entityIds.push(args.entity_id);
      if (chapter) stateChangedAtChapterIdx = chapter.idx;
    }
    if (call.name === 'upsert_entity' && typeof args.name === 'string') entityNames.push(args.name);
    // 改人物档案同样改变后续章节人设，需参与影响分析
    if (call.name === 'update_entity_profile' && typeof args.entity_id === 'string') {
      entityIds.push(args.entity_id);
      if (chapter) stateChangedAtChapterIdx = chapter.idx;
    }
    if (call.name === 'set_foreshadow' && typeof args.code === 'string') foreshadowCodes.push(args.code);
    if (call.name === 'write_blueprint' && chapter) blueprintChapterId = chapter.id;
  }

  return { entityIds, entityNames, foreshadowCodes, blueprintChapterId, stateChangedAtChapterIdx };
}

const THINKING: Record<string, { label: string; temperature: number; maxTokens: number }> = {
  fast: { label: '快', temperature: 0.7, maxTokens: 700 },
  standard: { label: '标准', temperature: 0.5, maxTokens: 1024 },
  deep: { label: '深', temperature: 0.3, maxTokens: 1800 },
};
const MODE_COLOR: Record<string, string> = {
  AUTO: '#e5484d',
  BUILD: '#30a46c',
  PLAN: '#3d6ee0',
};

export default function ChatScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ workId: string }>();
  const workId = String(params.workId ?? '');

  const [loading, setLoading] = useState(true);
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [streaming, setStreaming] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [permission, setPermission] = useState<{ toolName: string; summary: string } | null>(null);
  const [impact, setImpact] = useState<ImpactFinding[]>([]);
  const [toolsOpen, setToolsOpen] = useState<Set<string>>(new Set());
  const [modelOverride, setModelOverride] = useState('');
  const [thinking, setThinking] = useState<'fast' | 'standard' | 'deep'>('standard');
  const [agentMode, setAgentMode] = useState<'AUTO' | 'BUILD' | 'PLAN'>('BUILD');
  const cycleMode = () =>
    setAgentMode((mode) => (mode === 'BUILD' ? 'PLAN' : mode === 'PLAN' ? 'AUTO' : 'BUILD'));
  const cycleThinking = () =>
    setThinking((level) =>
      level === 'fast' ? 'standard' : level === 'standard' ? 'deep' : 'fast'
    );
  const [providerOptions, setProviderOptions] = useState<{ id: string; name: string; model: string }[]>([]);
  const [attachment, setAttachment] = useState<{ name: string; uri: string; kind: 'image' | 'file' } | null>(null);
  const [modelPicker, setModelPicker] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [scrolling, setScrolling] = useState(false);
  const [contextUsage, setContextUsage] = useState(0);
  const [goal, setGoal] = useState('');
  const [goalPaused, setGoalPaused] = useState(false);
  const [goalEditing, setGoalEditing] = useState(false);
  const [goalDraft, setGoalDraft] = useState('');
  const [mentionCandidates, setMentionCandidates] = useState<MentionCandidate[]>([]);
  const [queued, setQueued] = useState<string[]>([]);
  const queuedRef = useRef<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  const permissionResolver = useRef<((allowed: boolean) => void) | null>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  const askPermission = useCallback(
    (request: { toolName: string; args: unknown; isWrite: boolean }) =>
      new Promise<boolean>((resolve) => {
        permissionResolver.current = resolve;
        setPermission({ toolName: request.toolName, summary: JSON.stringify(request.args).slice(0, 240) });
      }),
    []
  );

  const answerPermission = useCallback((allowed: boolean) => {
    permissionResolver.current?.(allowed);
    permissionResolver.current = null;
    setPermission(null);
  }, []);

  useEffect(() => {
    void (async () => {
      await ensureDb();
      const db = getDb();
      const sid = await getOrCreateSession(db, workId, 'assistant');
      const history = await listHistory(db, sid, 60);
      setBubbles(
        history.map((item, index) => ({
          id: `h_${index}`,
          role: item.role,
          text: item.content,
        }))
      );
      const providerRows = await listProviders(db);
      setProviderOptions(
        providerRows.map((row) => ({ id: row.id, name: row.name, model: row.model }))
      );
      setModelOverride((previous) => previous || (providerRows[0]?.model ?? ''));
      const work = await getWork(db, workId);
      setGoal(work?.goal ?? '');
      setGoalPaused(Boolean(work?.goalPaused));
      const entityRows = await db
        .select({ id: entities.id, name: entities.name })
        .from(entities)
        .where(eq(entities.workId, workId));
      const chapterRows = await listChapters(db, workId);
      setMentionCandidates([
        ...entityRows.map((row) => ({ kind: 'entity' as const, id: row.id, label: row.name })),
        ...chapterRows
          .filter((row) => row.title)
          .map((row) => ({ kind: 'chapter' as const, id: row.id, label: row.title as string })),
      ]);
      setLoading(false);
    })();
  }, [workId]);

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
        ask: askPermission,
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
      ask: askPermission,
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

  const toggleTools = (id: string) => {
    setToolsOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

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

  const runSlash = (name: string) => {
    if (name === '/plan') setAgentMode('PLAN');
    if (name === '/build') setAgentMode('BUILD');
    if (name === '/auto') setAgentMode('AUTO');
    if (name === '/clear') {
      setBubbles([]);
      setImpact([]);
    }
    setDraft('');
  };
  const slashItems = matchSlashCommands(draft);
  const mention = mentionQuery(draft);
  const mentionItems = mention ? matchMentions(mention.query, mentionCandidates) : [];

  const handleSend = async (override?: string) => {
    const raw = (override ?? draft).trim();
    if (sending && !raw) {
      abortRef.current?.abort();
      return;
    }
    if (!raw) return;
    if (sending) {
      queuedRef.current = [...queuedRef.current, raw];
      setQueued(queuedRef.current);
      setDraft('');
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const text = attachment
      ? `${raw}\n（用户上传了${attachment.kind === 'image' ? '图片' : '文件'}：${attachment.name}）`
      : raw;
    if (!text) return;

    setSending(true);
    setError(null);
    setDraft('');
    setStreaming('');

    const userBubble: Bubble = { id: `u_${Date.now()}`, role: 'user', text };
    setBubbles((current) => [...current, userBubble]);

    try {
      const db = getDb();
      const work = await getWork(db, workId);
      if (!work) throw new Error('作品不存在');
      const sid = await getOrCreateSession(db, workId, 'assistant');
      await appendHistory(db, sid, 'user', text);

      const chapter = await getLatestChapter(db, workId);
      const chapters = await listChapters(db, workId);
      const recentChapters = chapters.slice(-5);
      const prompt = await loadPrompt(db, 'assistant');
      const session = await createProviderSession(db);
      const tools = await listVisibleToolSpecs(db, 'assistant');

      const history: ChatMessage[] = [];
      for (const bubble of bubbles) {
        if (bubble.role === 'user') history.push({ role: 'user', content: bubble.text });
        else if (bubble.text) history.push({ role: 'assistant', content: bubble.text });
      }

      const mentions = extractMentions(text);
      const mentionBlock = mentions.length > 0 ? await resolveMentions(db, workId, mentions) : '';
      const system = [
        prompt.content,
        '',
        '# CONTEXT',
        `work_id: ${workId}`,
        `书名: ${work.title}`,
        `章节: ${chapter ? `第${chapter.idx}章 ${chapter.title ?? ''}（${chapter.status}）` : '（还没有章节）'}`,
        chapter ? `chapter_id: ${chapter.id}` : 'chapter_id: （无，写状态类工具会失败）',
        work.goal && !work.goalPaused ? `本书目标：${work.goal}` : '',
        mentionBlock,
        '',
        '# 最近章节',
        ...recentChapters.map(
          (row) => `- 第${row.idx}章 ${row.title ?? ''} · ${row.status} · id=${row.id}`
        ),
        '（用户说“第 N 章”时按这里的序号定位；需要改某章蓝图用它后面的 id）',
        '用户会用自然语言让你查看或修改作品数据，请先读后写。',
      ].join('\n');

      const turn = await runTurn({
        provider: session.provider,
        config: session.config,
        request: {
          model: modelOverride || session.model,
          system,
          messages: [...history, { role: 'user', content: text }],
          tools,
          temperature: THINKING[thinking].temperature,
          maxTokens: THINKING[thinking].maxTokens,
        },
        ctx: {
          db,
          workId,
          chapterId: chapter?.id,
          role: 'assistant',
          now: Date.now,
          rewriteChapter: runAiRewrite,
        },
        ask: askPermission,
        maxRounds: 6,
        signal: controller.signal,
        contextWindow: session.contextWindow,
        reservedForOutput: 2048,
        onEvent: (event) => {
          if (event.type === 'text') setStreaming((current) => current + event.delta);
        },
      });

      const reply = turn.text.trim() || `（已调用 ${turn.toolTrace.length} 个工具）`;
      if (turn.usage && session.contextWindow) {
        const used = turn.usage.inputTokens + turn.usage.outputTokens;
        setContextUsage(Math.min(1, used / session.contextWindow));
      }
      const toolSummary = turn.toolTrace.map((call) => ({
        name: describeToolActivity(call.name, ''),
        ok: call.ok,
        args: JSON.stringify(call.args ?? {}).slice(0, 200),
      }));
      await appendHistory(db, sid, 'assistant', reply, toolSummary);
      setBubbles((current) => [
        ...current,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: reply,
          tools: toolSummary,
        },
      ]);
      setStreaming('');

      const findings = await analyzeImpact(
        db,
        workId,
        collectChanges(turn.toolTrace, chapter ? { id: chapter.id, idx: chapter.idx } : null)
      );
      setImpact(findings);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStreaming('');
    } finally {
      setSending(false);
      const next = queuedRef.current.shift();
      if (next) {
        setQueued([...queuedRef.current]);
        setTimeout(() => void handleSend(next), 0);
      }
    }
  };

  const handleRewrite = (finding: ImpactFinding) => {
    Alert.alert('让 AI 重写', `将重新生成第${finding.idx}章并重建快照，继续？`, [
      { text: '取消', style: 'cancel' },
      { text: '开始', onPress: () => void rewriteChapter(finding) },
    ]);
  };

  const rewriteChapter = async (finding: ImpactFinding) => {
    setSending(true);
    setError(null);
    try {
      const db = getDb();
      const session = await createProviderSession(db);
      const outcome = await runChapterPipeline({
        db,
        workId,
        chapterId: finding.chapterId,
        provider: session.provider,
        providerConfig: session.config,
        model: session.model,
        roleModels: session.roleModels,
        contextWindow: session.contextWindow,
        maxOutputTokens: session.maxOutputTokens,
        ask: askPermission,
        maxAttempts: 2,
        checkpointStore: createFileCheckpointStore(),
        bannedWords: [...RULEBOOK.banned_words],
        deferHeavy: true,
      });
      if (outcome.status === 'pending_qa') {
        await processQueue(db, { workId, rulebook: RULEBOOK, limit: 1 });
      }
      await rebuildSnapshots(db, workId);
      setBubbles((current) => [
        ...current,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: `第${finding.idx}章已重写：${outcome.status}${
            'words' in outcome ? `，${outcome.words} 字` : ''
          }；快照已重建。`,
        },
      ]);
      setImpact([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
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
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: '对话改稿' }} />

      {goal ? (
        <View style={styles.goalBanner}>
          <Feather name="target" size={14} color="#8a7a5f" />
          <Text style={styles.goalText} numberOfLines={2}>
            {goalPaused ? '（已暂停）' : ''}
            {goal}
          </Text>
          <Pressable onPress={() => setGoalEditing(true)} hitSlop={6}>
            <Text style={styles.goalAction}>编辑</Text>
          </Pressable>
        </View>
      ) : null}

      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={styles.content}
        onScrollBeginDrag={() => setScrolling(true)}
        onScrollEndDrag={() => setScrolling(false)}
        onMomentumScrollEnd={() => setScrolling(false)}
        onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })}
      >
        {bubbles.length === 0 ? (
          <View style={styles.hintCard}>
            <Text style={styles.hintTitle}>可以直接说</Text>
            <Text style={styles.hintText}>“把张三的欲望改成赎回家宅”</Text>
            <Text style={styles.hintText}>“给第 2 章埋一条关于船底藏物的伏笔”</Text>
            <Text style={styles.hintText}>“把第 1 章蓝图的目标改成追查旧案”</Text>
            <Text style={styles.hintFootnote}>写入类工具会弹窗确认，确认后才会落库。</Text>
          </View>
        ) : null}

        {bubbles.map((bubble) => (
          <View
            key={bubble.id}
            style={[styles.bubble, bubble.role === 'user' ? styles.userBubble : styles.assistantBubble]}
          >
            <Text style={bubble.role === 'user' ? styles.userText : styles.assistantText}>
              {bubble.text}
            </Text>
            {bubble.tools && bubble.tools.length > 0 ? (
              <Pressable style={styles.toolToggle} onPress={() => toggleTools(bubble.id)}>
                <Text style={styles.toolToggleText}>
                  工具调用 {bubble.tools.length} 次 {toolsOpen.has(bubble.id) ? '▾' : '▸'}
                </Text>
              </Pressable>
            ) : null}
            {bubble.tools && bubble.tools.length > 0 && toolsOpen.has(bubble.id) ? (
              <View style={styles.toolList}>
                {bubble.tools.map((tool, index) => (
                  <Text
                    key={`${tool.name}-${index}`}
                    style={[styles.toolItem, tool.ok ? styles.toolOk : styles.toolFail]}
                  >
                    {tool.ok ? '✓' : '✕'} {tool.name}
                    {tool.ok ? '' : ` · ${tool.error ?? '失败'}`}
                    {tool.args ? `\n  ${tool.args}` : ''}
                  </Text>
                ))}
              </View>
            ) : null}
          </View>
        ))}

        {sending ? (
          <View style={[styles.bubble, styles.assistantBubble]}>
            {streaming ? (
              <Text style={styles.assistantText}>{streaming}</Text>
            ) : (
              <View style={styles.thinkingRow}>
                <ActivityIndicator size="small" color="#8a7a5f" />
                <Text style={styles.thinkingText}>思考中…</Text>
              </View>
            )}
          </View>
        ) : null}

        {error ? <Text style={styles.error}>{error}</Text> : null}

        {impact.length > 0 ? (
          <View style={styles.impactCard}>
            <Text style={styles.impactTitle}>以下章节可能需要联动修改</Text>
            {impact.map((finding) => (
              <View key={finding.chapterId} style={styles.impactRow}>
                <Text style={styles.impactText}>{describeImpact(finding)}</Text>
                <View style={styles.impactActions}>
                  <Pressable
                    onPress={() =>
                      router.push(`/work/${workId}/write?chapterId=${finding.chapterId}`)
                    }
                  >
                    <Text style={styles.impactAction}>手动改</Text>
                  </Pressable>
                  <Pressable onPress={() => handleRewrite(finding)}>
                    <Text style={styles.impactAction}>让 AI 改</Text>
                  </Pressable>
                </View>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>

      {permission ? (
        <View style={styles.permissionPanel}>
          <Text style={styles.permissionTitle}>工具请求</Text>
          <Text style={styles.permissionTool}>{permission.toolName}</Text>
          <Text style={styles.permissionArgs}>{permission.summary}</Text>
          <View style={styles.permissionActions}>
            <Pressable style={styles.ghostButton} onPress={() => answerPermission(false)}>
              <Text style={styles.ghostButtonText}>拒绝</Text>
            </Pressable>
            <Pressable style={styles.allowButton} onPress={() => answerPermission(true)}>
              <Text style={styles.allowButtonText}>允许这次</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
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
                  onPress={() => mention && setDraft(applyMention(draft, mention, item.label))}
                >
                  <Text style={styles.slashName}>{item.label}</Text>
                  <Text style={styles.slashDesc}>{item.kind === 'entity' ? '实体' : '章节'}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <View style={styles.inputRow}>
            <TextInput
              style={styles.input}
              value={draft}
              onChangeText={setDraft}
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
          <View style={styles.toolbar}>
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
                    stroke="#30a46c"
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
                style={[
                  styles.sendCircle,
                  { backgroundColor: sending ? '#e5484d' : draft.trim() ? '#30a46c' : '#d8d0c2' },
                ]}
                onPress={() => void handleSend()}
                disabled={!sending && !draft.trim()}
              >
                {sending ? (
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
            value={draft}
            onChangeText={setDraft}
            multiline
            autoFocus
            placeholder="说点什么：改设定、重写某章、问剧情…"
          />
        </View>
      </Modal>

      <Modal visible={goalEditing} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>本书目标</Text>
            <Text style={styles.modalBody}>写清这本书要完成什么，会注入 AI 上下文。</Text>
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
                style={styles.allowButton}
                onPress={() => {
                  setGoalEditing(false);
                  setGoal(goalDraft.trim());
                  void (async () => {
                    await ensureDb();
                    await updateWorkSettings(getDb(), workId, { goal: goalDraft.trim(), goalPaused: 0 });
                    setGoalPaused(false);
                  })();
                }}
              >
                <Text style={styles.allowButtonText}>保存</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={modelPicker} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>选择模型</Text>
            {providerOptions.map((item) => (
              <Pressable
                key={item.id}
                style={styles.modelRow}
                onPress={() => {
                  setModelOverride(item.model);
                  setModelPicker(false);
                }}
              >
                <Text style={styles.modelName}>{item.name}</Text>
                <Text style={styles.modelId}>{item.model}</Text>
              </Pressable>
            ))}
            {providerOptions.length === 0 ? (
              <Text style={styles.modalArgs}>还没有供应商，先去设置里添加。</Text>
            ) : null}
            <View style={styles.modalActions}>
              <Pressable style={styles.ghostButton} onPress={() => setModelPicker(false)}>
                <Text style={styles.ghostButtonText}>关闭</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#faf8f5' },
  scroll: { flex: 1 },
  content: { padding: 16, paddingBottom: 24, gap: 10 },
  hintCard: { backgroundColor: '#ffffff', borderRadius: 14, padding: 16, gap: 6 },
  hintTitle: { fontSize: 14, color: '#2f2b26', marginBottom: 4 },
  hintText: { fontSize: 13, color: '#5c564d', lineHeight: 20 },
  hintFootnote: { fontSize: 12, color: '#a49b8d', marginTop: 8 },
  bubble: { borderRadius: 14, paddingHorizontal: 14, paddingVertical: 11 },
  userBubble: { backgroundColor: '#3d3a35', alignSelf: 'flex-end', maxWidth: '86%' },
  assistantBubble: { backgroundColor: '#ffffff', alignSelf: 'flex-start', maxWidth: '92%' },
  userText: { color: '#faf8f5', fontSize: 14, lineHeight: 21 },
  assistantText: { color: '#2f2b26', fontSize: 14, lineHeight: 22 },
  toolList: { marginTop: 8, gap: 3 },
  toolToggle: { marginTop: 8 },
  toolToggleText: { fontSize: 11, color: '#8a7a5f' },
  thinkingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  thinkingText: { fontSize: 13, color: '#8a7a5f' },
  toolbar: {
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
  composerCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#e6e0d6',
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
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
  roundSendDisabled: { opacity: 0.4 },
  roundSendText: { color: '#faf8f5', fontSize: 16, lineHeight: 18 },
  toolItem: { fontSize: 12, color: '#8a7a5f' },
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
  attachmentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 6,
  },
  attachmentText: { fontSize: 12, color: '#6b6257' },
  attachmentRemove: { fontSize: 12, color: '#a04a4a' },
  modelRow: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#f3eee6' },
  modelName: { fontSize: 14, color: '#2f2b26' },
  modelId: { fontSize: 11, color: '#8a8378', marginTop: 2 },
  toolOk: { color: '#4a6b45' },
  toolFail: { color: '#a2453a' },
  error: { fontSize: 12, color: '#a2453a' },
  impactCard: {
    backgroundColor: '#fff6e8',
    borderRadius: 12,
    padding: 14,
    gap: 10,
    marginTop: 6,
  },
  impactTitle: { fontSize: 13, color: '#7a5c33' },
  impactRow: { gap: 6, borderTopWidth: 1, borderTopColor: '#f0e3cf', paddingTop: 8 },
  impactText: { fontSize: 12, color: '#5c4a2e', lineHeight: 18 },
  impactActions: { flexDirection: 'row', gap: 16 },
  impactAction: { fontSize: 12, color: '#3d3a35' },
  composer: {
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: '#ece6dc',
    backgroundColor: '#faf8f5',
  },
  composerDim: { opacity: 0.4 },
  permissionPanel: {
    marginHorizontal: 12,
    marginBottom: 8,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e6e0d6',
    backgroundColor: '#fffdf8',
  },
  permissionTitle: { fontSize: 13, fontWeight: '600', color: '#2f2b26' },
  permissionTool: { fontSize: 12, color: '#6b6257', marginTop: 4 },
  permissionArgs: { fontSize: 12, color: '#8a8378', marginTop: 2, lineHeight: 18 },
  permissionActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 10 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-start' },
  slashMenu: { borderBottomWidth: 1, borderBottomColor: '#f3eee6', paddingVertical: 4 },
  slashItem: { paddingHorizontal: 8, paddingVertical: 6 },
  slashName: { fontSize: 13, color: '#2f2b26' },
  slashDesc: { fontSize: 11, color: '#8a8378', marginTop: 2 },
  goalBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 6,
  },
  goalText: { flex: 1, fontSize: 12, color: '#6b6257', lineHeight: 17 },
  goalAction: { fontSize: 12, color: '#8a7a5f' },
  modalBody: { fontSize: 12, color: '#8a8378', lineHeight: 18, marginBottom: 10 },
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
  queueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingBottom: 4,
  },
  queueText: { fontSize: 11, color: '#f5820b' },
  queueClear: { fontSize: 11, color: '#8a8378' },
  input: {
    flex: 1,
    maxHeight: 120,
    paddingHorizontal: 10,
    paddingVertical: 10,
    fontSize: 15,
    color: '#2f2b26',
  },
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
  sendButton: {
    backgroundColor: '#3d3a35',
    borderRadius: 12,
    paddingHorizontal: 18,
    paddingVertical: 11,
  },
  sendDisabled: { opacity: 0.45 },
  sendText: { color: '#faf8f5', fontSize: 14 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(47,43,38,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: { width: '100%', backgroundColor: '#fffdf9', borderRadius: 16, padding: 20 },
  modalTitle: { fontSize: 16, color: '#2f2b26', marginBottom: 10 },
  modalTool: { fontSize: 14, color: '#2f2b26' },
  modalArgs: { fontSize: 12, color: '#8a8378', marginTop: 8, lineHeight: 18 },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 18 },
  ghostButton: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 },
  ghostButtonText: { fontSize: 14, color: '#8a8378' },
  allowButton: { backgroundColor: '#3d3a35', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 },
  allowButtonText: { fontSize: 14, color: '#fffdf9' },
});