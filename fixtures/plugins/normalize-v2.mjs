import {current} from './topic-v2.mjs';

export const ready = Boolean(current);

export function caption(text) {
  return current + ' · ' + text.trim();
}
