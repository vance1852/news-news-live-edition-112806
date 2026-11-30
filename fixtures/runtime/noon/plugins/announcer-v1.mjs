// 通过依赖包装调用 dictionary 的开播后 gated 导出 broadcast。
import { broadcast } from 'dictionary-gated';

export function announce(text) {
  return broadcast(text);
}
