// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*'],
    rules: {
      // 各页面在 async load 里 setLoading(false) 等属于数据加载的常规写法，
      // 该规则（React Compiler 新规则）会把「effect 内调用 async 函数」误判为同步 setState，
      // 这里降级为 off，避免把正常加载流程当错误。
      'react-hooks/set-state-in-effect': 'off',
    },
  },
]);