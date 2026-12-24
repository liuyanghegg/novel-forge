export type SlashCommand = { name: string; desc: string };

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: '/plan', desc: '切到 PLAN 模式（只读规划）' },
  { name: '/build', desc: '切到 BUILD 模式（正常读写）' },
  { name: '/auto', desc: '切到 AUTO 模式（连续执行）' },
  { name: '/clear', desc: '清空当前会话显示' },
];

/** 只有「以 / 开头且没有换行」才弹菜单，普通输入一律返回空。 */
export function matchSlashCommands(input: string): SlashCommand[] {
  if (!input.startsWith('/') || input.includes('\n')) return [];
  return SLASH_COMMANDS.filter((item) => item.name.startsWith(input.trim()));
}