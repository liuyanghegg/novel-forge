import { StyleSheet } from 'react-native';

/** 作者端统一的纸色、留白与操作层级。 */
export const authorStyles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  content: { padding: 16, paddingBottom: 32 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  title: { fontSize: 24, fontWeight: '600', color: '#2f2b26' },
  subtitle: { fontSize: 13, color: '#8a8378', lineHeight: 20, marginTop: 4 },
  sectionTitle: { fontSize: 16, fontWeight: '600', color: '#2f2b26', marginBottom: 10 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 16,
    marginBottom: 12,
  },
  cardTitle: { fontSize: 15, fontWeight: '600', color: '#2f2b26' },
  body: { fontSize: 14, color: '#3d3a35', lineHeight: 23 },
  muted: { fontSize: 12, color: '#8a8378', lineHeight: 18 },
  primary: {
    backgroundColor: '#3d3a35',
    borderRadius: 11,
    paddingVertical: 13,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: { color: '#faf8f5', fontSize: 14, fontWeight: '500' },
  secondary: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 11,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: { color: '#3d3a35', fontSize: 14 },
  link: { color: '#756348', fontSize: 13, paddingVertical: 8 },
  input: {
    backgroundColor: '#faf8f5',
    borderWidth: 1,
    borderColor: '#e6e0d6',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#2f2b26',
  },
  multiline: { minHeight: 90, textAlignVertical: 'top', lineHeight: 22 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  tag: {
    alignSelf: 'flex-start',
    backgroundColor: '#f1ece3',
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  tagText: { fontSize: 11, color: '#756348' },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderTopColor: '#eee8de',
    paddingHorizontal: 4,
    paddingVertical: 7,
  },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: 9 },
  tabActive: { backgroundColor: '#f1ece3' },
  tabText: { fontSize: 12, color: '#8a8378' },
  tabTextActive: { color: '#3d3a35', fontWeight: '600' },
});

export const WORKSPACE_TABS = [
  { key: 'writing', label: '写作' },
  { key: 'outline', label: '大纲' },
  { key: 'library', label: '资料' },
  { key: 'assistant', label: '助手' },
  { key: 'tasks', label: '任务' },
] as const;

export type WorkspaceTab = (typeof WORKSPACE_TABS)[number]['key'];
