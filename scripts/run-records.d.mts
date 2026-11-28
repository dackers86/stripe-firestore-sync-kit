export interface RecordedRun {
  readonly id: string;
  readonly since: number;
  readonly cleaned: boolean;
  readonly running: readonly number[];
}
export function readRuns(root: string): RecordedRun[];
export function markCleaned(root: string, id: string): void;
