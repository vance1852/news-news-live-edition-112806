import {shared} from './dictionary-v1.mjs';

const opening = shared;

export function caption(text) {
  return {opening, actual: shared, text};
}
