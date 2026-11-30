// 与 caption 互相 live 引用；初始化期不读 caption，仅运行时调用。
import { ready } from './caption-v1.mjs';

export function now() {
  return ready ? '现场' : '待机';
}

export function status() {
  return ready ? 'on' : 'off';
}
