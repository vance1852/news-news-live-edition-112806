import {shared} from './dictionary-v1.mjs';

export const ready = true;

export function caption(text) {
  return shared + ' · ' + text.trim();
}
