import { describe, expect, it } from 'vitest';
import { fingerprintOf, FeedbackStore, FeedbackError } from '../server/feedback';
import { DataStore } from '../server/store';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'fb-test-'));
  const store = new DataStore(dir);
  const user = store.createUser({ username: 'alice', password: 'alice-password-1' });
  const admin = store.createUser({ username: 'root', password: 'root-password-1', role: 'admin' });
  const feedback = new FeedbackStore(store);
  return {
    store, user, admin, feedback,
    cleanup: () => { store.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

describe('反馈存储', () => {
  it('提交成功进入 open', () => {
    const { feedback, user, cleanup } = setup();
    try {
      const { record } = feedback.submit({
        userId: user.id, username: user.username, category: 'bug',
        title: '阅读弹窗超出屏幕', body: '手机上点阅读第3章，底部按钮点不到。',
      });
      expect(record.status).toBe('open');
      expect(record.category).toBe('bug');
      expect(record.severity).toBeNull();
    } finally { cleanup(); }
  });

  it('标题过短被拒', () => {
    const { feedback, user, cleanup } = setup();
    try {
      expect(() => feedback.submit({
        userId: user.id, username: user.username, category: 'bug', title: '短', body: '内容内容内容',
      })).toThrow(FeedbackError);
    } finally { cleanup(); }
  });

  it('同用户同标题重复 → 记为 duplicate 并指向原条目', () => {
    const { feedback, user, cleanup } = setup();
    try {
      const first = feedback.submit({
        userId: user.id, username: user.username, category: 'bug',
        title: '阅读弹窗超出屏幕', body: '第一次描述足够长。',
      });
      const second = feedback.submit({
        userId: user.id, username: user.username, category: 'bug',
        title: '阅读弹窗超出屏幕!!', body: '第二次描述也足够长。',
      });
      expect(second.duplicateOf).toBe(first.record.id);
      expect(second.record.status).toBe('duplicate');
    } finally { cleanup(); }
  });

  it('不同用户同标题不算重复', () => {
    const { feedback, user, admin, cleanup } = setup();
    try {
      feedback.submit({ userId: user.id, username: user.username, category: 'bug', title: '同样的标题', body: '描述足够长内容。' });
      const other = feedback.submit({ userId: admin.id, username: admin.username, category: 'bug', title: '同样的标题', body: '另一个人也这么说。' });
      expect(other.duplicateOf).toBeNull();
      expect(other.record.status).toBe('open');
    } finally { cleanup(); }
  });

  it('普通用户只看自己的，管理员看全部', () => {
    const { feedback, user, admin, cleanup } = setup();
    try {
      feedback.submit({ userId: user.id, username: user.username, category: 'bug', title: '用户A的反馈', body: '描述足够长度的内容。' });
      feedback.submit({ userId: admin.id, username: admin.username, category: 'ux', title: '管理员的反馈', body: '描述足够长度的内容。' });
      expect(feedback.list({ userId: user.id }).length).toBe(1);
      expect(feedback.list({ admin: true }).length).toBe(2);
    } finally { cleanup(); }
  });
});

describe('反馈状态机', () => {
  it('triaged 接受 → accepted，记录判定与回复', () => {
    const { feedback, user, cleanup } = setup();
    try {
      const { record } = feedback.submit({ userId: user.id, username: user.username, category: 'bug', title: '状态机测试', body: '描述足够长度的内容。' });
      const updated = feedback.triage(record.id, {
        verdict: { actionable: true, severity: 'high', reason: '可复现', evidence: ['步骤清晰'] },
        status: 'accepted', reply: '已采纳',
      });
      expect(updated.status).toBe('accepted');
      expect(updated.severity).toBe('high');
      expect(updated.verdict?.actionable).toBe(true);
      expect(updated.reply).toBe('已采纳');
      expect(updated.resolvedAt).toBeNull();
    } finally { cleanup(); }
  });

  it('驳回时写 resolvedAt', () => {
    const { feedback, user, cleanup } = setup();
    try {
      const { record } = feedback.submit({ userId: user.id, username: user.username, category: 'other', title: '驳回测试', body: '描述足够长度的内容。' });
      const updated = feedback.triage(record.id, {
        verdict: { actionable: false, severity: 'low', reason: '无法定位', evidence: ['无现象'], needMoreInfo: true },
        status: 'rejected', reply: '请补充信息',
      });
      expect(updated.status).toBe('rejected');
      expect(updated.resolvedAt).toBeGreaterThan(0);
    } finally { cleanup(); }
  });

  it('accepted → fixed 合法；未接受不能直接 fixed', () => {
    const { feedback, user, cleanup } = setup();
    try {
      const { record } = feedback.submit({ userId: user.id, username: user.username, category: 'bug', title: '修复流转', body: '描述足够长度的内容。' });
      expect(() => feedback.markFixed(record.id, { reply: '修好了' })).toThrow(FeedbackError);
      feedback.triage(record.id, {
        verdict: { actionable: true, severity: 'medium', reason: 'ok', evidence: ['e'] },
        status: 'accepted', reply: '已采纳',
      });
      const fixed = feedback.markFixed(record.id, { reply: '已修复，请在最新版本重试' });
      expect(fixed.status).toBe('fixed');
    } finally { cleanup(); }
  });

  it('事件轨迹完整：created → accepted → fixed', () => {
    const { feedback, user, cleanup } = setup();
    try {
      const { record } = feedback.submit({ userId: user.id, username: user.username, category: 'bug', title: '轨迹测试', body: '描述足够长度的内容。' });
      feedback.triage(record.id, { verdict: { actionable: true, severity: 'low', reason: 'ok', evidence: ['e'] }, status: 'accepted', reply: 'ok' });
      feedback.markFixed(record.id, { reply: 'done' });
      const events = feedback.events(record.id);
      expect(events.map((e) => e.action)).toEqual(['created', 'accepted', 'fixed']);
    } finally { cleanup(); }
  });
});

describe('统计与指纹', () => {
  it('指纹忽略空格与标点', () => {
    const a = fingerprintOf({ userId: 'u1', category: 'bug', title: '阅读 弹窗，超出屏幕' });
    const b = fingerprintOf({ userId: 'u1', category: 'bug', title: '阅读弹窗超出屏幕' });
    expect(a).toBe(b);
  });

  it('统计按状态与分类汇总', () => {
    const { feedback, user, cleanup } = setup();
    try {
      const a = feedback.submit({ userId: user.id, username: user.username, category: 'bug', title: '统计测试一', body: '描述足够长度的内容。' });
      feedback.submit({ userId: user.id, username: user.username, category: 'ux', title: '统计测试二', body: '描述足够长度的内容。' });
      feedback.triage(a.record.id, { verdict: { actionable: true, severity: 'low', reason: 'r', evidence: ['e'] }, status: 'accepted', reply: 'ok' });
      const stats = feedback.stats();
      expect(stats.total).toBe(2);
      expect(stats.accepted).toBe(1);
      expect(stats.open).toBe(1);
      expect(stats.byCategory.bug).toBe(1);
      expect(stats.byCategory.ux).toBe(1);
    } finally { cleanup(); }
  });
});
