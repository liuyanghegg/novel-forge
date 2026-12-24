import type { GateFailure } from '@/domain/gates/light';

const STRATEGY: Record<string, string> = {
  G001: '必须调用 submit_chapter_output 提交，不要输出文本或 ---CHANGES---；如果走了文本回退，请重新用工具提交',
  G002: 'changes 不是合法 JSON：传对象而不是字符串，检查引号、逗号与括号，不要写字面量注释',
  G003: 'changes 结构不合法：六个顶层 key 必须齐全（空也要写空数组），字段名逐字一致、temp_id 不得重复',
  G004: 'changes 含未知字段，只允许 chapter_id / fact_updates / foreshadow_actions / new_entities / conflict_updates / time_advance',
  G005: '引用了不存在的实体或伏笔：先 read_entity / list_foreshadows 确认 ID 与 code，再重新提交',
  G006: '字数不在目标区间：先算差额，按每拍字数预算删减或补充，必须落在区间内再交',
  G008: '没有提交正文：必须调用 submit_chapter_output，把完整正文与 changes 作为参数传入，不要交占位符',
  G009: '同一章对同一字段只能写一次，把多次变化合并成最终值',
  H001: '已死亡角色出场需明确写成回忆、转述或幻觉，否则换人承担该动作',
  H002: '新增实体过多，删掉没有剧情作用的龙套，复用已有实体',
  H003: '蓝图要求出场的角色或势力没有出现，补一场戏让他们实际登场',
  H004: '命中 AI 味句式，替换为具体动作与感官细节，不要用抽象情绪词',
  H005: '时间线倒退，补充推进说明或调整 day',
  H006: '外貌描写与人物档案冲突，按档案改',
};

/** 同一 code 的多条失败合并成一条，避免反馈里刷屏。 */
export function groupFailures(failures: GateFailure[]): GateFailure[] {
  const buckets = new Map<string, GateFailure & { count: number }>();
  for (const failure of failures) {
    const key = `${failure.code}|${failure.field ?? ''}`;
    const existed = buckets.get(key);
    if (!existed) {
      buckets.set(key, { ...failure, count: 1 });
      continue;
    }
    existed.count += 1;
    if (!existed.message.includes(failure.message)) {
      existed.message = `${existed.message}; ${failure.message}`;
    }
  }
  return [...buckets.values()].map(({ count, ...rest }) =>
    count > 1 ? { ...rest, message: `${rest.message}（共 ${count} 处）` } : rest
  );
}

/** 把门禁失败翻译成可执行的修复动作，而不是把原始报错原样丢回给模型。 */
export function buildRepairHints(failures: GateFailure[]): string[] {
  return groupFailures(failures).map((failure) => {
    const strategy = STRATEGY[failure.code] ?? '按校验提示修正后重新输出';
    return `- ${failure.code}：${failure.message} → ${strategy}`;
  });
}