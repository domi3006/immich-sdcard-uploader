// SPDX-FileCopyrightText: 2026 Dominik Laton
// SPDX-License-Identifier: MIT
// node --test: time ranges for the quick check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchRanges } from './ranges.js';

const it = (day) => ({ shot: { day } });

test('±1 day per capture day, adjacent days merged', () => {
  const r = searchRanges([it('2025-07-15'), it('2025-07-14'), it('2025-07-14'), it('2025-07-16'), it('2025-09-01')]);
  assert.equal(r.length, 2);
  const iso = (y, m, d) => new Date(y, m - 1, d).toISOString();
  assert.deepEqual(r[0], { after: iso(2025, 7, 13), before: iso(2025, 7, 18) });
  assert.deepEqual(r[1], { after: iso(2025, 8, 31), before: iso(2025, 9, 3) });
});

test('without shot group: date of the file', () => {
  const r = searchRanges([{ date: new Date(2025, 0, 1, 12) }]);
  assert.deepEqual(r, [{ after: new Date(2024, 11, 31).toISOString(), before: new Date(2025, 0, 3).toISOString() }]);
});
