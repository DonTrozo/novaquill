export type EditHistory<T> = { past: { value: T; group: number | null }[]; future: T[] };
export function recordEdit<T>(history: EditHistory<T>, before: T, group: number | null): EditHistory<T> {
  if (group !== null && history.past.at(-1)?.group === group) return { ...history, future: [] };
  return { past: [...history.past.slice(-99), { value: before, group }], future: [] };
}
