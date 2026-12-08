export interface Shrinkwrap {
  readonly lockfileVersion: number;
  readonly packages: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}
export function shrinkwrapFor(rootLock: unknown, pkg: unknown): Shrinkwrap;
export function shrinkwrapProblems(lock: unknown, pkg: unknown): string[];
export function writeShrinkwrap(root: string): string;
export function main(argv?: readonly string[]): number;
