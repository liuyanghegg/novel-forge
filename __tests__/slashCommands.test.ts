import { describe, expect, it } from 'vitest';
import { matchSlashCommands, SLASH_COMMANDS } from '@/domain/chat/slashCommands';

describe('斜杠命令匹配', () => {
  it('普通输入不弹菜单', () => {
    expect(matchSlashCommands('把张三改成李四')).toEqual([]);
    expect(matchSlashCommands('hello')).toEqual([]);
    expect(matchSlashCommands('')).toEqual([]);
  });

  it('/ 开头按前缀过滤', () => {
    expect(matchSlashCommands('/')).toHaveLength(SLASH_COMMANDS.length);
    expect(matchSlashCommands('/p').map((item) => item.name)).toEqual(['/plan']);
    expect(matchSlashCommands('/c').map((item) => item.name)).toEqual(['/clear']);
    expect(matchSlashCommands('/zz')).toEqual([]);
  });

  it('带换行的多行输入不当作命令', () => {
    expect(matchSlashCommands('/plan\n继续说')).toEqual([]);
  });
});