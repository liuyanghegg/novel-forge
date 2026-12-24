// 全局内存状态（模块间共享同一对象）。刷新即重新拉数据。
export const state = {
  user: null,
  works: [],
  jobs: [],
  work: null,
  chapters: [],
  job: null,
  jobChapters: [],
  view: 'works',
  csrf: '',
  eventSource: null,
  models: [],
  openTabs: [],
  activeChapterId: null,
};
