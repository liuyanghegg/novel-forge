const KIND_LABEL: Record<string, string> = {
  character: '人物',
  location: '地点',
  faction: '组织',
  item: '物品',
  secret: '秘密',
  conflict: '冲突',
  event: '剧情节点',
  oath: '誓约',
};

function parseArgs(raw: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function short(value: unknown, max = 18): string {
  if (typeof value !== 'string') return '';
  const text = value.trim().replace(/\s+/g, ' ');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 把工具名 + 参数翻译成用户能看懂的动作，用于对话与写作台的运行日志。 */
export function describeToolActivity(name: string, argsRaw: string): string {
  const args = parseArgs(argsRaw);
  switch (name) {
    case 'upsert_entity': {
      const kind = KIND_LABEL[String(args.kind ?? '')] ?? '实体';
      const entityName = short(args.name);
      return entityName ? `创建/更新${kind}「${entityName}」` : `创建/更新${kind}`;
    }
    case 'update_fact': {
      const entity = short(args.entity_id);
      const field = short(args.field, 12);
      return `修改${entity ? `「${entity}」` : '实体'}的${field || '状态'}`;
    }
    case 'update_entity_profile':
      return '修改人物档案';
    case 'write_blueprint': {
      const goal = short(args.goal, 20);
      return goal ? `生成蓝图：${goal}` : '生成章节蓝图';
    }
    case 'submit_chapter_output': {
      const content = typeof args.content === 'string' ? args.content : '';
      return content ? `提交正文（${content.length} 字）` : '提交正文';
    }
    case 'read_entity':
      return `查看${short(args.name) ? `「${short(args.name)}」` : '人物档案'}`;
    case 'read_work_brief':
      return '读取作品设定';
    case 'read_blueprint':
      return '读取章节蓝图';
    case 'read_fact_snapshot':
      return '读取事实快照';
    case 'read_prev_chapter_tail':
      return '读取上一章结尾';
    case 'read_digest_chain':
      return '读取前情摘要';
    case 'read_chapter_revision':
      return '读取章节版本';
    case 'list_foreshadows':
      return '查看伏笔清单';
    case 'set_foreshadow': {
      const code = short(args.code);
      return code ? `设置伏笔 ${code}` : '设置伏笔';
    }
    case 'save_note':
      return '保存本章摘要';
    case 'search_notes':
      return '搜索历史笔记';
    case 'update_work_setting':
      return '修改作品设定';
    case 'submit_gate_opinion':
      return '提交校验结论';
    case 'delegate_subagent':
      return '委派子任务';
    case 'write_chapter_draft':
      return '写入章节草稿';
    default:
      return name;
  }
}