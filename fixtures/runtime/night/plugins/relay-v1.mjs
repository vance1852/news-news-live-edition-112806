// 等待 feishou 的异步初始化完成后才能工作。
import { signal } from './feishou-v1.mjs';

export let ready = false;

export async function boot() {
  // awaitsInit 在清单中声明：必须等 feishou.init 完成
  ready = Boolean(signal);
}

export function relay(text) {
  return ready ? `${signal}:${text}` : `未就绪:${text}`;
}
