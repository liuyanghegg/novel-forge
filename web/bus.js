// 极简渲染总线：视图模块通过 rerender() 触发整页重渲染，避免循环依赖。
let renderFn = () => {};
export function bindRender(fn) {
  renderFn = fn;
}
export function rerender() {
  renderFn();
}

let bootFn = () => {};
export function bindBoot(fn) {
  bootFn = fn;
}
export function bootApp() {
  return bootFn();
}
