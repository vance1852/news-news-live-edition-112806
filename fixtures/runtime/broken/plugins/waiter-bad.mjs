// 损坏样本：等待一个没有异步初始化来源的模块。
import { token } from './silent-v1.mjs';

export let ready = false;

export async function boot() {
  ready = Boolean(token);
}
