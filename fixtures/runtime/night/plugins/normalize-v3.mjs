// 夜班 normalize：初始化期以 value 模式读取私有字典，构成硬先后关系。
import { places } from './places-private.mjs';

const home = places;

export function caption(text) {
  return `${home} · ${text.trim()}`;
}
