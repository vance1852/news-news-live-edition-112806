// 同时以 value 与 live 两种模式引用 dictionary.shared：
// 两条说明符由清单分别声明模式；value 在本模块求值时固定，live 读取当前绑定。
import { shared as liveShared } from 'dictionary-live';
import { shared as onceShared } from 'dictionary-value';

const opening = onceShared;

export function caption(text) {
  return { opening, actual: liveShared, text };
}
