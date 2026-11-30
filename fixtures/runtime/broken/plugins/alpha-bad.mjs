// 损坏样本：alpha 与 beta 在初始化期互相读取对方的一次性值 -> 硬环，不可装载。
import { mark } from './beta-bad.mjs';

export const stamp = mark + '-alpha';
