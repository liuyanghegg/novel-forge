export const ROLES = ['planner', 'writer', 'critic', 'polisher', 'statekeeper', 'assistant'] as const;

export type RoleName = (typeof ROLES)[number];

export const ROLE_TOOLSETS: Record<RoleName, readonly string[]> = {
  planner: [
    'read_work_brief',
    'read_digest_chain',
    'list_foreshadows',
    'read_story_promises',
    'read_reference_rules',
    'search_semantic_context',
    'read_entity',
    'search_notes',
    'upsert_entity',
    'write_blueprint',
    'save_note',
    'delegate_subagent',
  ],
  writer: [
    'read_blueprint',
    'read_fact_snapshot',
    'read_prev_chapter_tail',
    'read_digest_chain',
    'read_entity',
    'search_notes',
    'read_story_promises',
    'read_reference_rules',
    'search_semantic_context',
    'submit_chapter_output',
  ],
  critic: [
    'read_chapter_revision',
    'read_blueprint',
    'read_fact_snapshot',
    'read_entity',
    'search_notes',
    'read_story_promises',
    'read_reference_rules',
    'search_semantic_context',
    'submit_gate_opinion',
  ],
  polisher: ['read_chapter_revision', 'read_work_brief', 'search_notes', 'write_chapter_draft'],
  statekeeper: [
    'read_fact_snapshot',
    'read_chapter_revision',
    'search_notes',
    'update_fact',
    'upsert_entity',
    'set_foreshadow',
    'save_note',
  ],
  /**
   * 对话编辑：用户说“把张三的欲望改成…”“把这条伏笔推进一层”，
   * 由它读现状再调用写工具。不开放正文写入，正文仍走生成与门禁。
   */
  assistant: [
    'read_work_brief',
    'read_blueprint',
    'read_fact_snapshot',
    'read_prev_chapter_tail',
    'read_digest_chain',
    'read_entity',
    'list_foreshadows',
    'read_chapter_revision',
    'search_notes',
    'read_story_promises',
    'read_reference_rules',
    'search_semantic_context',
    'upsert_entity',
    'update_fact',
    'set_foreshadow',
    'save_note',
    'write_blueprint',
    'update_work_setting',
    'update_entity_profile',
    'rewrite_chapter',
  ],
};

export function isToolAllowedForRole(role: RoleName, toolName: string): boolean {
  return ROLE_TOOLSETS[role].includes(toolName);
}
