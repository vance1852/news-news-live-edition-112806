// 与 clock 互相 live 引用，但双方初始化期都不读取对方值 -> 可共存。
import { now } from './clock-v1.mjs';

export let ready = false;

export function caption(text) {
  return `[${now()}] ${text.trim()}`;
}

export async function warmup() {
  // 异步初始化来源
  ready = true;
}
