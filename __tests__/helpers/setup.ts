// React Native 的全局 __DEV__ 在 Node 测试环境不存在；测试按开发态处理，
// 让内置供应商种子等逻辑可被加载（生产构建的剥离逻辑由 builtinProvider 自身守卫）。
(globalThis as typeof globalThis & { __DEV__?: boolean }).__DEV__ = true;