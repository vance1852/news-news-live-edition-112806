// 夜班私有字典：与午班同名为 places，但属不同私有作用域，绝不共享。
export let places = '西门';

export function setPlaces(term) {
  places = term;
}
