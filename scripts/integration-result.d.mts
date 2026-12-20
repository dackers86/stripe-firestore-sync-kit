export const RESULT_PATH: string;
export function safeName(name: string): string;
export function finishResult(
  path: string,
  run: { exitCode: number; commit: string | undefined; date: string },
): void;
export function removeResult(path: string): void;
