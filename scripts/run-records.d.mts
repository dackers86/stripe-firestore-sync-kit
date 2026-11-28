export interface RecordedRun {
  readonly id: string;
  readonly since: number;
  readonly cleaned: boolean;
  readonly account: string | undefined;
  readonly running: readonly number[];
}
export function readRuns(root: string): RecordedRun[];
export function recordAccount(root: string, id: string, account: string | undefined): void;
export function markCleaned(root: string, id: string, account: string | undefined): boolean;
