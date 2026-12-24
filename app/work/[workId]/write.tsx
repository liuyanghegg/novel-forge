import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { and, eq } from 'drizzle-orm';
import { chapterBlueprints } from '@/db/schema';
import { createProviderSession } from '@/agent/runtime/session';
import { ensureDb } from '@/db/bootstrap';
import { getDb, type AppDb } from '@/db/client';
import { createNextChapter, getChapter, getRevisionContent } from '@/db/repos/works';
import { dismissInterruptedRuns, findInterruptedRuns } from '@/domain/services/recovery';
import { runChapterPipeline, type PipelineOutcome } from '@/domain/pipeline/chapterPipeline';
import { runPlanner } from '@/domain/pipeline/planner';
import { describeToolActivity } from '@/agent/tools/activity';
import { generateOutline } from '@/domain/pipeline/outline';
import { processQueue } from '@/domain/gates/qaQueue';
import { createFileCheckpointStore } from '@/domain/services/checkpointStore';
import { AIGC_TEMPLATES, type AigcTemplate } from '@/domain/prompts/aigcTemplates';
import { applyAigcTemplate } from '@/domain/services/aigcApply';
import { shareChapterExport } from '@/domain/export/share';
import { preflightCheck, type PreflightWarning } from '@/domain/services/preflight';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { getEditorBlueprint, saveChapterEdit, type EditorBlueprint } from '@/domain/services/authorEditor';
import { LocalEditModal, CandidateCompareModal, type LocalCandidate } from '@/ui/editor/LocalEditModal';
import { BlueprintEditModal } from '@/ui/editor/BlueprintEditModal';

async function hasActiveBlueprint(db: AppDb, chapterId: string): Promise<boolean> {
  const rows = await db
    .select({ id: chapterBlueprints.id })
    .from(chapterBlueprints)
    .where(and(eq(chapterBlueprints.chapterId, chapterId), eq(chapterBlueprints.isActive, 1)))
    .limit(1);
  return Boolean(rows[0]);
}

const DELIMITER = '---CHANGES---';

function splitBody(text: string): string {
  const index = text.lastIndexOf(DELIMITER);
  return index === -1 ? text : text.slice(0, index);
}

export default function WriteScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ workId: string; chapterId: string }>();
  const workId = String(params.workId ?? '');
  const chapterId = String(params.chapterId ?? '');

  const [chapter, setChapter] = useState<{ title: string | null; idx: number; status: string } | null>(
    null
  );
  const [preview, setPreview] = useState('');
  const [runLog, setRunLog] = useState<string[]>([]);
  const [finalBody, setFinalBody] = useState('');
  const [running, setRunning] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [planMessage, setPlanMessage] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<PipelineOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [interrupted, setInterrupted] = useState(0);
  const [qaMessage, setQaMessage] = useState<string | null>(null);
  const [permission, setPermission] = useState<{ toolName: string; summary: string } | null>(null);
  const resolverRef = useRef<((allowed: boolean) => void) | null>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const [templateVisible, setTemplateVisible] = useState(false);
  const [applying, setApplying] = useState(false);
  const [templateMessage, setTemplateMessage] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<PreflightWarning[]>([]);
  const [warningsDismissed, setWarningsDismissed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [localEditVisible, setLocalEditVisible] = useState(false);
  const [candidate, setCandidate] = useState<LocalCandidate | null>(null);
  const [blueprint, setBlueprint] = useState<EditorBlueprint | null>(null);
  const [blueprintVisible, setBlueprintVisible] = useState(false);

  useEffect(() => {
    return () => {
      resolverRef.current?.(false);
      resolverRef.current = null;
    };
  }, []);

  const askPermission = useCallback(
    (request: { toolName: string; args: unknown; isWrite: boolean }) =>
      new Promise<boolean>((resolve) => {
        resolverRef.current = resolve;
        setPermission({
          toolName: request.toolName,
          summary: JSON.stringify(request.args).slice(0, 240),
        });
      }),
    []
  );

  const answerPermission = (allowed: boolean) => {
    resolverRef.current?.(allowed);
    resolverRef.current = null;
    setPermission(null);
  };

  const generatePrerequisites = useCallback(async () => {
    if (planning) return;
    setPlanning(true);
    setError(null);
    setPlanMessage('正在生成前置内容…');
    try {
      await ensureDb();
      const db = getDb();
      const session = await createProviderSession(db);
      const outline = await generateOutline(db, workId, { count: 5 });
      const plan = await runPlanner({
        db,
        workId,
        chapterId,
        provider: session.provider,
        providerConfig: session.config,
        model: session.model,
        contextWindow: session.contextWindow,
        maxOutputTokens: session.maxOutputTokens,
        ask: askPermission,
      });
      setPlanMessage(
        `已生成 ${outline.created} 章章纲；${
          plan.blueprintId ? `本章蓝图 v${plan.version} 已就绪，可以生成正文了` : '本章蓝图未生成，请重试或手动生成'
        }`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPlanning(false);
    }
  }, [chapterId, planning, workId, askPermission]);

  useEffect(() => {
    void (async () => {
      await ensureDb();
      const row = await getChapter(getDb(), chapterId);
      if (row) setChapter({ title: row.title, idx: row.idx, status: row.status });
      if (row?.canonicalRevisionId) {
        const content = await getRevisionContent(getDb(), row.canonicalRevisionId);
        if (content) setFinalBody(content);
      }
      setBlueprint(await getEditorBlueprint(getDb(), chapterId));
      const runs = await findInterruptedRuns(getDb(), chapterId);
      setInterrupted(runs.length);
      setWarnings(await preflightCheck(getDb(), workId, chapterId));
      if (!(await hasActiveBlueprint(getDb(), chapterId))) {
        Alert.alert(
          '还没有蓝图',
          '这一章还没有大纲蓝图。要不要先自动生成前置内容（后续章纲 + 本章蓝图）？',
          [
            { text: '先不生成', style: 'cancel' },
            { text: '自动生成', onPress: () => void generatePrerequisites() },
          ]
        );
      }
    })();
  }, [chapterId, generatePrerequisites, workId]);

  const handleGenerateConfirmed = useCallback(async () => {
    if (running) return;
    setRunning(true);
    setError(null);
    setOutcome(null);
    setPreview('');
    setRunLog([]);
    setFinalBody('');
    setQaMessage(null);

    try {
      await ensureDb();
      const db = getDb();
      if (!(await hasActiveBlueprint(db, chapterId))) {
        setError('这一章还没有蓝图，先点「生成蓝图」或让自动生成前置内容。');
        return;
      }
      const session = await createProviderSession(db);
      const result = await runChapterPipeline({
        db,
        workId,
        chapterId,
        provider: session.provider,
        providerConfig: session.config,
        model: session.model,
        roleModels: session.roleModels,
        contextWindow: session.contextWindow,
        maxOutputTokens: session.maxOutputTokens,
        ask: askPermission,
        checkpointStore: createFileCheckpointStore(),
        enableCritic: true,
        enablePolisher: true,
        deferHeavy: true,
        bannedWords: [...RULEBOOK.banned_words],
        onEvent: (event) => {
          if (event.type === 'text') {
            setPreview((previous) => previous + event.delta);
          }
          if (event.type === 'tool_call') {
            setRunLog((previous) => [
              ...previous,
              describeToolActivity(event.name, event.argsRaw),
            ]);
          }
          if (event.type === 'error') {
            setRunLog((previous) => [...previous, `错误：${event.message}`]);
          }
        },
      });

      setOutcome(result);
      setInterrupted(0);

      if (result.status === 'pending_qa') {
        const queue = await processQueue(db, { workId, rulebook: RULEBOOK });
        const row = await getChapter(db, chapterId);
        if (row) setChapter({ title: row.title, idx: row.idx, status: row.status });
        if (queue.passed > 0) {
          setOutcome({ ...result, status: 'canonical' });
        } else {
          setQaMessage('重量门禁未通过，本章已标记待修复，下一章不会读到它的状态。');
        }
      }

      if (result.status === 'canonical') {
        const content = await getRevisionContent(db, result.revisionId);
        if (content) setFinalBody(content);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }, [chapterId, running, workId, askPermission]);

  const handleGenerate = useCallback(async () => {
    if (running) return;
    if (finalBody.trim()) {
      Alert.alert('已有正文', '重新生成会新建一版正文，当前版本仍会保留。', [
        { text: '继续生成', onPress: () => void handleGenerateConfirmed() },
        { text: '先不生成', style: 'cancel' },
      ]);
      return;
    }
    await handleGenerateConfirmed();
  }, [running, finalBody, handleGenerateConfirmed]);

  const handlePlan = useCallback(async () => {
    if (running || planning) return;
    setPlanning(true);
    setError(null);
    setPlanMessage(null);
    try {
      await ensureDb();
      const db = getDb();
      const session = await createProviderSession(db);
      const result = await runPlanner({
        db,
        workId,
        chapterId,
        provider: session.provider,
        providerConfig: session.config,
        model: session.model,
        contextWindow: session.contextWindow,
        maxOutputTokens: session.maxOutputTokens,
        ask: askPermission,
      });
      setPlanMessage(
        result.blueprintId
          ? `蓝图 v${result.version} 已生成，可以生成正文了`
          : '模型没有调用 write_blueprint，蓝图未变'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPlanning(false);
    }
  }, [chapterId, planning, running, workId, askPermission]);

  const handleNext = useCallback(async () => {
    const created = await createNextChapter(getDb(), workId);
    router.replace(`/work/${workId}/write?chapterId=${created.chapterId}`);
  }, [router, workId]);

  const handleDismissInterrupted = useCallback(async () => {
    await dismissInterruptedRuns(getDb(), chapterId);
    setInterrupted(0);
  }, [chapterId]);

  const handleApplyTemplate = useCallback(
    async (template: AigcTemplate) => {
      if (applying) return;
      setTemplateVisible(false);
      setApplying(true);
      setTemplateMessage(null);
      try {
        const session = await createProviderSession(getDb());
        const result = await applyAigcTemplate({ db: getDb(), chapterId, template, session });
        setTemplateMessage(`已套用「${template.name}」：新修订 ${result.words} 字，已排队重量校验`);
        const row = await getChapter(getDb(), chapterId);
        if (row) setChapter({ title: row.title, idx: row.idx, status: row.status });
        const content = await getRevisionContent(getDb(), result.revisionId);
        if (content) setFinalBody(content);
      } catch (err) {
        setTemplateMessage(err instanceof Error ? err.message : String(err));
      } finally {
        setApplying(false);
      }
    },
    [applying, chapterId]
  );

  const body = finalBody || splitBody(preview);
  const openEditor = () => {
    setDraft(body);
    setEditing(true);
  };
  const saveManualEdit = async () => {
    try {
      const saved = await saveChapterEdit(getDb(), { chapterId, content: draft });
      setFinalBody(draft.trim());
      setEditing(false);
      Alert.alert('已保存', `已保存为第 ${saved.version} 个正文版本，旧版本仍可回退。`);
    } catch (err) {
      Alert.alert('保存失败', err instanceof Error ? err.message : String(err));
    }
  };
  const adoptCandidate = async () => {
    if (!candidate) return;
    try {
      const saved = await saveChapterEdit(getDb(), { chapterId, content: candidate.fullText, source: 'ai-candidate' });
      setFinalBody(candidate.fullText);
      setCandidate(null);
      Alert.alert('已采用', `已保存为第 ${saved.version} 个正文版本。`);
    } catch (err) {
      Alert.alert('采用失败', err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <View style={styles.screen}>
      <Stack.Screen
        options={{
          title: chapter?.title ?? '写作台',
          headerRight: () => (
            <Pressable onPress={() => router.push(`/chapter/${chapterId}`)} hitSlop={8}>
              <Text style={styles.headerAction}>版本</Text>
            </Pressable>
          ),
        }}
      />

      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={styles.content}
        onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })}
      >
        {chapter ? (
          <Text style={styles.meta}>
            第 {chapter.idx} 章 · 当前状态 {chapter.status}
          </Text>
        ) : null}

        {blueprint ? (
          <View style={styles.card}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={styles.meta}>本章蓝图 v{blueprint.version}</Text>
              <Pressable onPress={() => setBlueprintVisible(true)}><Text style={styles.headerAction}>编辑蓝图</Text></Pressable>
            </View>
            <Text style={[styles.body, { marginTop: 8 }]}>{blueprint.goal}</Text>
            {blueprint.entities.length > 0 ? <Text style={[styles.meta, { marginTop: 8 }]}>出场：{blueprint.entities.map((entity) => entity.name).join('、')}</Text> : null}
            {blueprint.beats.length > 0 ? <Text style={[styles.meta, { marginTop: 4 }]}>{blueprint.beats.length} 个场景节拍</Text> : null}
          </View>
        ) : null}

        {!warningsDismissed && warnings.length > 0 ? (
          <View style={styles.warnCard}>
            <View style={styles.warnHead}>
              <Text style={styles.warnTitle}>写前校验 {warnings.length} 条</Text>
              <Pressable onPress={() => setWarningsDismissed(true)} hitSlop={8}>
                <Text style={styles.warnDismiss}>忽略</Text>
              </Pressable>
            </View>
            {warnings.map((item) => (
              <Text key={item.code} style={styles.warnItem}>
                · {item.message}
              </Text>
            ))}
          </View>
        ) : null}

        <View style={styles.card}>
          {body.length === 0 ? (
            <Text style={styles.placeholder}>
              还没有正文。点下面的按钮，模型会按蓝图写这一章，写完自动过门禁。
            </Text>
          ) : editing ? (
            <>
              <TextInput style={[styles.body, { minHeight: 280, textAlignVertical: 'top' }]} value={draft} onChangeText={setDraft} multiline />
              <View style={{ flexDirection: 'row', gap: 12, marginTop: 14 }}>
                <Pressable style={styles.secondaryButton} onPress={() => setEditing(false)}><Text style={styles.secondaryButtonText}>取消</Text></Pressable>
                <Pressable style={styles.primaryButton} onPress={() => void saveManualEdit()}><Text style={styles.primaryButtonText}>保存新版本</Text></Pressable>
              </View>
            </>
          ) : (
            <Text style={styles.body} selectable>{body}</Text>
          )}
        </View>

        {body.length > 0 && !editing ? (
          <View style={{ flexDirection: 'row', gap: 10, marginBottom: 12 }}>
            <Pressable style={styles.secondaryButton} onPress={openEditor}><Text style={styles.secondaryButtonText}>编辑正文</Text></Pressable>
            <Pressable style={styles.secondaryButton} onPress={() => setLocalEditVisible(true)}><Text style={styles.secondaryButtonText}>局部 AI 改稿</Text></Pressable>
          </View>
        ) : null}

        {body.length > 0 ? (
          <>
            <Pressable
              style={styles.templateButton}
              onPress={() => setTemplateVisible(true)}
              disabled={applying}
            >
              <Text style={styles.templateButtonText}>
                {applying ? '润色中…' : '套模板润色整章'}
              </Text>
            </Pressable>
            <View style={styles.exportRow}>
              {(['txt', 'md', 'epub'] as const).map((format) => (
                <Pressable
                  key={format}
                  style={styles.exportChip}
                  onPress={() =>
                    void (async () => {
                      try {
                        const result = await shareChapterExport(getDb(), chapterId, format);
                        Alert.alert(
                          '已导出',
                          result.shared ? '分享面板已打开' : `已保存：${result.path}`
                        );
                      } catch (err) {
                        Alert.alert(
                          '导出失败',
                          err instanceof Error ? err.message : String(err)
                        );
                      }
                    })()
                  }
                >
                  <Text style={styles.exportChipText}>导出 {format}</Text>
                </Pressable>
              ))}
            </View>
          </>
        ) : null}
        {templateMessage ? <Text style={styles.meta}>{templateMessage}</Text> : null}

        {runLog.length > 0 ? (
          <View style={styles.card}>
            <Text style={styles.meta}>生成详情</Text>
            {runLog.slice(-6).map((line, index) => (
              <Text key={index} style={styles.runLogLine}>
                · {line}
              </Text>
            ))}
          </View>
        ) : null}

        {interrupted > 0 ? (
          <View style={styles.noticeCard}>
            <Text style={styles.noticeText}>上次生成中途中断了，重新生成会从本章开头重跑。</Text>
            <Pressable onPress={() => void handleDismissInterrupted()}>
              <Text style={styles.noticeAction}>忽略</Text>
            </Pressable>
          </View>
        ) : null}

        {running ? (
          <View style={styles.runningRow}>
            <ActivityIndicator size="small" />
            <Text style={styles.runningText}>正在生成…</Text>
          </View>
        ) : null}

        {error ? (
          <View style={styles.failCard}>
            <Text style={styles.failTitle}>生成失败</Text>
            <Text style={styles.failItem}>{error}</Text>
          </View>
        ) : null}

        {qaMessage ? (
          <View style={styles.failCard}>
            <Text style={styles.failTitle}>重量门禁未通过</Text>
            <Text style={styles.failItem}>{qaMessage}</Text>
          </View>
        ) : null}

        {planMessage ? (
          <View style={styles.noticeCard}>
            <Text style={styles.noticeText}>{planMessage}</Text>
          </View>
        ) : null}

        {outcome?.status === 'canonical' ? (
          <View style={styles.successCard}>
            <Text style={styles.successTitle}>已落地</Text>
            <Text style={styles.successBody}>
              {outcome.words} 字 · 第 {outcome.attempts} 次尝试通过 · 事实快照已更新
            </Text>
          </View>
        ) : null}

        {outcome?.status === 'rejected' ? (
          <View style={styles.failCard}>
            <Text style={styles.failTitle}>门禁未通过，正文未落地</Text>
            {outcome.failures.map((failure) => (
              <Text key={`${failure.code}-${failure.message}`} style={styles.failItem}>
                {failure.code} · {failure.message}
              </Text>
            ))}
          </View>
        ) : null}

        {outcome?.status === 'pending_qa' ? (
          <View style={styles.noticeCard}>
            <Text style={styles.noticeText}>已过轻门禁，等待重量校验。</Text>
          </View>
        ) : null}

        {outcome?.status === 'error' ? (
          <View style={styles.failCard}>
            <Text style={styles.failTitle}>流程中断</Text>
            <Text style={styles.failItem}>{outcome.message}</Text>
          </View>
        ) : null}
      </ScrollView>

      <Modal visible={permission !== null} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>工具请求</Text>
            <Text style={styles.modalTool}>{permission?.toolName}</Text>
            <Text style={styles.modalArgs}>{permission?.summary}</Text>
            <View style={styles.modalActions}>
              <Pressable style={styles.ghostButton} onPress={() => answerPermission(false)}>
                <Text style={styles.ghostButtonText}>拒绝</Text>
              </Pressable>
              <Pressable style={styles.allowButton} onPress={() => answerPermission(true)}>
                <Text style={styles.allowButtonText}>允许这次</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={templateVisible} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>套模板润色整章</Text>
            <Text style={styles.modalHint}>
              会基于当前正文重新生成一版，落成新修订并排队校验。
            </Text>
            {AIGC_TEMPLATES.map((template) => (
              <Pressable
                key={template.id}
                style={styles.templateRow}
                onPress={() => void handleApplyTemplate(template)}
              >
                <Text style={styles.templateName}>{template.name}</Text>
                <Text style={styles.templateDesc}>{template.prompt.slice(0, 30)}…</Text>
              </Pressable>
            ))}
            <View style={styles.modalActions}>
              <Pressable style={styles.ghostButton} onPress={() => setTemplateVisible(false)}>
                <Text style={styles.ghostButtonText}>取消</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <LocalEditModal visible={localEditVisible} original={body} onClose={() => setLocalEditVisible(false)} onCandidate={(next) => { setLocalEditVisible(false); setCandidate(next); }} />
      <CandidateCompareModal candidate={candidate} onDiscard={() => setCandidate(null)} onAdopt={() => void adoptCandidate()} />
      <BlueprintEditModal visible={blueprintVisible} blueprint={blueprint} onClose={() => setBlueprintVisible(false)} onSaved={(version) => { setBlueprintVisible(false); setBlueprint(blueprint ? { ...blueprint, version, goal: blueprint.goal } : null); void (async () => setBlueprint(await getEditorBlueprint(getDb(), chapterId)))(); }} />

      <View style={styles.footer}>
        {outcome?.status === 'canonical' ? (
          <Pressable style={styles.secondaryButton} onPress={handleNext}>
            <Text style={styles.secondaryButtonText}>写下一章</Text>
          </Pressable>
        ) : null}
        <Pressable
          style={[styles.secondaryButton, (running || planning) && styles.primaryButtonDisabled]}
          onPress={handlePlan}
          disabled={running || planning}
        >
          <Text style={styles.secondaryButtonText}>{planning ? '规划中…' : '生成蓝图'}</Text>
        </Pressable>
        <Pressable
          style={[styles.primaryButton, running && styles.primaryButtonDisabled]}
          onPress={handleGenerate}
          disabled={running}
        >
          <Text style={styles.primaryButtonText}>
            {running ? '写作中…' : body.length > 0 ? '重新生成' : '生成正文'}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  templateButton: {
    borderWidth: 1,
    borderColor: '#c9bfa9',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    marginBottom: 12,
  },
  warnCard: {
    backgroundColor: '#fff6e8',
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
  },
  warnHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  warnTitle: { fontSize: 13, color: '#7a5c33' },
  warnDismiss: { fontSize: 12, color: '#8a7a5f' },
  warnItem: { fontSize: 12, color: '#5c4a2e', lineHeight: 18 },
  templateButtonText: { fontSize: 13, color: '#3d3a35' },
  exportRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  exportChip: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: 'center',
    backgroundColor: '#ffffff',
  },
  exportChipText: { fontSize: 12, color: '#6b6257' },
  modalHint: { fontSize: 12, color: '#8a8378', lineHeight: 18, marginBottom: 8 },
  templateRow: {
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#f3eee6',
  },
  templateName: { fontSize: 14, color: '#2f2b26' },
  templateDesc: { fontSize: 11, color: '#8a8378', marginTop: 2 },
  scroll: { flex: 1 },
  content: { padding: 16, paddingBottom: 120 },
  meta: { fontSize: 12, color: '#8a8378', marginBottom: 10 },
  runLogLine: { fontSize: 11, color: '#8a7a5f', lineHeight: 16 },
  headerAction: { fontSize: 14, color: '#3d3a35' },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 18,
    minHeight: 160,
  },
  placeholder: { fontSize: 13, color: '#a49b8d', lineHeight: 22 },
  body: { fontSize: 16, color: '#2f2b26', lineHeight: 28 },
  runningRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14 },
  runningText: { fontSize: 12, color: '#8a8378' },
  successCard: {
    marginTop: 14,
    backgroundColor: '#eef3ea',
    borderRadius: 12,
    padding: 14,
  },
  successTitle: { fontSize: 14, color: '#4a6b45', marginBottom: 6 },
  successBody: { fontSize: 12, color: '#5c7059' },
  failCard: {
    marginTop: 14,
    backgroundColor: '#f8ece7',
    borderRadius: 12,
    padding: 14,
  },
  failTitle: { fontSize: 14, color: '#a4462f', marginBottom: 8 },
  failItem: { fontSize: 12, color: '#8a5a49', lineHeight: 20 },
  noticeCard: {
    marginTop: 14,
    backgroundColor: '#f1ece3',
    borderRadius: 12,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  noticeText: { flex: 1, fontSize: 12, color: '#6b6257', lineHeight: 18 },
  noticeAction: { fontSize: 13, color: '#7a6a55' },
  footer: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 24,
    gap: 10,
  },
  primaryButton: {
    backgroundColor: '#3d3a35',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryButtonDisabled: { opacity: 0.6 },
  primaryButtonText: { color: '#faf8f5', fontSize: 15 },
  secondaryButton: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  secondaryButtonText: { color: '#3d3a35', fontSize: 15 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(47,43,38,0.35)',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: { backgroundColor: '#ffffff', borderRadius: 16, padding: 20 },
  modalTitle: { fontSize: 15, color: '#2f2b26', marginBottom: 10 },
  modalTool: { fontSize: 14, color: '#5c564d', marginBottom: 8 },
  modalArgs: { fontSize: 12, color: '#8a8378', lineHeight: 18 },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 18 },
  ghostButton: { paddingVertical: 10, paddingHorizontal: 12 },
  ghostButtonText: { color: '#8a8378', fontSize: 14 },
  allowButton: {
    backgroundColor: '#3d3a35',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  allowButtonText: { color: '#faf8f5', fontSize: 14 },
});