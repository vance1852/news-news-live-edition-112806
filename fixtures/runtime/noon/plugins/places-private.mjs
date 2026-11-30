// 私有字典：栏目私有，同名 places 在不同班次/频道各持一份，互不共享。
export let places = '东门';

export function setPlaces(term) {
  places = term;
}
