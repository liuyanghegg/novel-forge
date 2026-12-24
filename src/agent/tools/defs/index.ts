import { registerTools, type AnyToolDefinition } from '../registry';
import { withLock } from '../serialize';
import { delegateSubagentTool } from './delegateSubagent';
import { listForeshadowsTool } from './listForeshadows';
import { readBlueprintTool } from './readBlueprint';
import { readChapterRevisionTool } from './readChapterRevision';
import { readDigestChainTool } from './readDigestChain';
import { readEntityTool } from './readEntity';
import { readFactSnapshotTool } from './readFactSnapshot';
import { readPrevChapterTailTool } from './readPrevChapterTail';
import { readWorkBriefTool } from './readWorkBrief';
import { readStoryPromisesTool } from './readStoryPromises';
import { readReferenceRulesTool } from './readReferenceRules';
import { searchSemanticContextTool } from './searchSemanticContext';
import { saveNoteTool } from './saveNote';
import { searchNotesTool } from './searchNotes';
import { setForeshadowTool } from './setForeshadow';
import { submitChapterOutputTool } from './submitChapterOutput';
import { submitGateOpinionTool } from './submitGateOpinion';
import { updateFactTool } from './updateFact';
import { updateEntityProfileTool } from './updateEntityProfile';
import { updateWorkSettingTool } from './updateWorkSetting';
import { upsertEntityTool } from './upsertEntity';
import { writeBlueprintTool } from './writeBlueprint';
import { writeChapterDraftTool } from './writeChapterDraft';

export const CORE_TOOLS: AnyToolDefinition[] = [
  readFactSnapshotTool,
  readBlueprintTool,
  readPrevChapterTailTool,
  readDigestChainTool,
  writeChapterDraftTool,
  submitChapterOutputTool,
  readChapterRevisionTool,
  readWorkBriefTool,
  readEntityTool,
  listForeshadowsTool,
  writeBlueprintTool,
  delegateSubagentTool,
  submitGateOpinionTool,
  updateFactTool,
  updateEntityProfileTool,
  updateWorkSettingTool,
  upsertEntityTool,
  setForeshadowTool,
  saveNoteTool,
  searchNotesTool,
  readStoryPromisesTool,
  readReferenceRulesTool,
  searchSemanticContextTool,
];

let registered = false;

/**
 * 写类工具按「同章/同作品」串行：
 * 并发的两次写正文会算到同一个版本号，重复写蓝图会留下两个 active。
 */
function serializeWrites(tool: AnyToolDefinition): AnyToolDefinition {
  if (!tool.isWrite) return tool;
  return {
    ...tool,
    execute: (input, ctx) => {
      const key = ctx.chapterId ? `chapter:${ctx.chapterId}` : `work:${ctx.workId}`;
      return withLock(key, () => tool.execute(input, ctx));
    },
  };
}

export function registerCoreTools(): void {
  if (registered) return;
  registerTools(CORE_TOOLS.map(serializeWrites));
  registered = true;
}
