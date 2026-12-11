/**
 * Fractional sort keys for manual ordering (the rocicorp/fractional-indexing
 * scheme, base 62).
 *
 * A key is a variable-length integer head ("a0", "a1" … "az", "b00" …) plus an
 * optional fraction, compared as a plain string. Adding at either end bumps the
 * integer, so a list that always grows at the top stays short-keyed; moving an
 * item between two neighbours mints a fraction strictly between theirs, so a
 * reorder rewrites one row instead of renumbering a list.
 */

const DIGITS =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ZERO = DIGITS[0]!;
const LAST = DIGITS[DIGITS.length - 1]!;
const SMALLEST_INTEGER = `A${ZERO.repeat(26)}`;

export const MAX_SORT_KEY_LENGTH = 64;

export function isValidSortKey(key: string): boolean {
  if (!key || key.length > MAX_SORT_KEY_LENGTH) return false;
  for (const ch of key) if (!DIGITS.includes(ch)) return false;
  try {
    validateKey(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * A key sorting strictly between `before` and `after`; either may be null for
 * "the start" / "the end". Throws when the bounds are out of order, which
 * means the caller read a stale or concurrent order — recompute from fresh
 * neighbours instead of forcing a key.
 */
export function keyBetween(before: string | null, after: string | null): string {
  if (before !== null) validateKey(before);
  if (after !== null) validateKey(after);
  if (before !== null && after !== null && before >= after) {
    throw new Error("Sort keys out of order");
  }
  if (before === null) {
    if (after === null) return `a${ZERO}`;
    const ib = integerPart(after);
    const fb = after.slice(ib.length);
    if (ib === SMALLEST_INTEGER) return ib + midpoint("", fb);
    if (ib < after) return ib;
    const decremented = decrementInteger(ib);
    if (decremented === null) throw new Error("Cannot sort before this key");
    return decremented;
  }
  if (after === null) {
    const ia = integerPart(before);
    const fa = before.slice(ia.length);
    const incremented = incrementInteger(ia);
    return incremented === null ? ia + midpoint(fa, null) : incremented;
  }
  const ia = integerPart(before);
  const fa = before.slice(ia.length);
  const ib = integerPart(after);
  const fb = after.slice(ib.length);
  if (ia === ib) return ia + midpoint(fa, fb);
  const incremented = incrementInteger(ia);
  if (incremented === null) throw new Error("Cannot sort after this key");
  if (incremented < after) return incremented;
  return ia + midpoint(fa, null);
}

/** `n` ascending keys between the bounds, for seeding a batch in order. */
export function keysBetween(
  before: string | null,
  after: string | null,
  n: number,
): string[] {
  const keys: string[] = [];
  let lower = before;
  for (let i = 0; i < n; i += 1) {
    const key = keyBetween(lower, after);
    keys.push(key);
    lower = key;
  }
  return keys;
}

/** A fraction strictly between two fractions ("" = 0, null = 1). */
function midpoint(a: string, b: string | null): string {
  if (b !== null && a >= b) throw new Error("Sort keys out of order");
  if (a.endsWith(ZERO) || (b !== null && b.endsWith(ZERO))) {
    throw new Error("Sort key has a trailing zero");
  }
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? ZERO) === b[n]) n += 1;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const digitA = a ? DIGITS.indexOf(a[0]!) : 0;
  const digitB = b !== null ? DIGITS.indexOf(b[0]!) : DIGITS.length;
  if (digitB - digitA > 1) return DIGITS[Math.round((digitA + digitB) / 2)]!;
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[digitA]! + midpoint(a.slice(1), null);
}

function integerLength(head: string): number {
  if (head >= "a" && head <= "z") return head.charCodeAt(0) - 97 + 2;
  if (head >= "A" && head <= "Z") return 90 - head.charCodeAt(0) + 2;
  throw new Error(`Invalid sort key head: ${head}`);
}

function integerPart(key: string): string {
  const length = integerLength(key[0]!);
  if (length > key.length) throw new Error(`Invalid sort key: ${key}`);
  return key.slice(0, length);
}

function validateKey(key: string): void {
  if (key === SMALLEST_INTEGER) throw new Error(`Invalid sort key: ${key}`);
  const integer = integerPart(key);
  if (key.slice(integer.length).endsWith(ZERO)) {
    throw new Error(`Invalid sort key: ${key}`);
  }
}

function incrementInteger(x: string): string | null {
  const [head, ...digits] = x.split("") as [string, ...string[]];
  let carry = true;
  for (let i = digits.length - 1; carry && i >= 0; i -= 1) {
    const d = DIGITS.indexOf(digits[i]!) + 1;
    if (d === DIGITS.length) {
      digits[i] = ZERO;
    } else {
      digits[i] = DIGITS[d]!;
      carry = false;
    }
  }
  if (!carry) return head + digits.join("");
  if (head === "Z") return `a${ZERO}`;
  if (head === "z") return null;
  const next = String.fromCharCode(head.charCodeAt(0) + 1);
  if (next > "a") digits.push(ZERO);
  else digits.pop();
  return next + digits.join("");
}

function decrementInteger(x: string): string | null {
  const [head, ...digits] = x.split("") as [string, ...string[]];
  let borrow = true;
  for (let i = digits.length - 1; borrow && i >= 0; i -= 1) {
    const d = DIGITS.indexOf(digits[i]!) - 1;
    if (d === -1) {
      digits[i] = LAST;
    } else {
      digits[i] = DIGITS[d]!;
      borrow = false;
    }
  }
  if (!borrow) return head + digits.join("");
  if (head === "a") return `Z${LAST}`;
  if (head === "A") return null;
  const next = String.fromCharCode(head.charCodeAt(0) - 1);
  if (next < "Z") digits.push(LAST);
  else digits.pop();
  return next + digits.join("");
}
