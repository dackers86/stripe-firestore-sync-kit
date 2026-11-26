// The blocks of AGENTS.md that a block study removes one at a time: each paragraph and each numbered rule. Headings and comment markers are no
// blocks. A block is removed only in the working copy of a run, never in the repository.
import { createHash } from 'node:crypto';

const HEADING = /^#{1,6}\s/;
const COMMENT = /^<!--.*-->\s*$/;
const NUMBERED = /^\d+\.\s/;
const FENCE = /^\s*(?:```|~~~)/;
const MINUS = /^minus-(b\d{2})$/;

/** The blocks of a text in order: { id, from, to, text, hash }, where `from` and `to` are line numbers from 1. */
export function parseBlocks(text) {
  const lines = String(text).split('\n');
  const found = [];
  let open;
  let fenced = false;
  const close = () => {
    if (open === undefined) return;
    const body = lines.slice(open.from, open.to + 1).join('\n');
    found.push({
      id: `b${String(found.length + 1).padStart(2, '0')}`,
      from: open.from + 1,
      to: open.to + 1,
      text: body,
      hash: createHash('sha256').update(body).digest('hex').slice(0, 12),
    });
    open = undefined;
  };
  lines.forEach((line, i) => {
    if (!fenced && (line.trim() === '' || HEADING.test(line) || COMMENT.test(line))) {
      close();
      return;
    }
    if (!fenced && NUMBERED.test(line)) close();
    if (FENCE.test(line)) fenced = !fenced;
    if (open === undefined) open = { from: i, to: i };
    else open.to = i;
  });
  close();
  if (found.length > 99) throw new Error('too many blocks');
  return found;
}

/** The text without the lines of one block, and without the empty line that it would leave doubled. Throws when there is no such block. */
export function removeBlock(text, id) {
  const block = parseBlocks(text).find((b) => b.id === id);
  if (block === undefined) throw new Error(`there is no block ${String(id)} in AGENTS.md`);
  const lines = String(text).split('\n');
  const before = lines.slice(0, block.from - 1);
  const after = lines.slice(block.to);
  if (before.at(-1)?.trim() === '' && after[0]?.trim() === '') after.shift();
  return [...before, ...after].join('\n');
}

/** The block that an arm named `minus-bNN` leaves out, or undefined for any other arm name. */
export const blockOfArm = (arm) => MINUS.exec(String(arm))?.[1];
