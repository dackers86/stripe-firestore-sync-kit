import { MAX_USER_ID } from '../../src/user-id.js';

/** User ids that every part of the kit must accept: what identity providers and custom tokens produce, and ids that only look odd. */
export const GOOD = [
  'uid-1',
  'user_1',
  'auth0|123',
  'github|456',
  'a+b',
  'a b',
  ' leading',
  'trailing ',
  'a#b',
  'a?b',
  'me@example.test',
  'é',
  '😀',
  'a.b',
  '.a',
  'a.',
  '...',
  '__a',
  'a__',
  'A'.repeat(MAX_USER_ID),
];

/** Ids that every entry point must refuse: not valid in a Firestore document id, or empty, too long or holding control or invisible characters. */
export const BAD = [
  '',
  '.',
  '..',
  '__reserved__',
  '____',
  'a/b',
  '/',
  'a'.repeat(MAX_USER_ID + 1),
  'a\nb',
  'a\tb',
  'a\u0000b',
  '​x', // a zero width space
  '‮x', // a right-to-left override
  '\ud800', // a lone surrogate
];

/** Ids that erasure must still accept although the rest of the kit refuses them: it can hold records stored under an older rule. */
export const ERASABLE_ONLY = ['a/b', '/', '.', '..', '__reserved__', '____'];
