// Tells a script whether it was started as the program (`node scripts/x.mjs`) rather than imported. Node gives a module its resolved path in
// `import.meta.url`, but `process.argv[1]` keeps the path as typed, so a script started through a symbolic link (on macOS /tmp is a link to
// /private/tmp) never matched its own URL and silently did nothing. This resolves the path first and also accepts the unresolved one, which is what
// `--preserve-symlinks-main` leaves in the URL.
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** -> true when `metaUrl` (a module's `import.meta.url`) is the file named by `argv1` (default `process.argv[1]`), also through symbolic links. */
export function isMain(metaUrl, argv1 = process.argv[1]) {
  if (typeof argv1 !== 'string' || argv1 === '') return false;
  if (metaUrl === pathToFileURL(resolve(argv1)).href) return true;
  try {
    return metaUrl === pathToFileURL(realpathSync(argv1)).href;
  } catch {
    return false;
  }
}
