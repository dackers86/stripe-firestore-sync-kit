/**
 * Orders two strings the way Firestore orders document ids: by their UTF-8 bytes, which is the order of their code points. JavaScript's own string
 * order compares UTF-16 units, and for characters outside the basic plane that gives another answer than the store does.
 */
export function compareByBytes(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const x = (left[i] as string).codePointAt(0) as number;
    const y = (right[i] as string).codePointAt(0) as number;
    if (x !== y) return x < y ? -1 : 1;
  }
  return left.length === right.length ? 0 : left.length < right.length ? -1 : 1;
}
