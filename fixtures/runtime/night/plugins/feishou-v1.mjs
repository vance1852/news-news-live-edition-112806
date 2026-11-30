// 提供异步初始化来源。
export let signal = null;

export async function init() {
  signal = '飞手就绪';
}
