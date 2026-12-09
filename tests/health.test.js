import test from 'node:test';
import assert from 'node:assert/strict';
import { safeEqual } from '../src/lib/razorpay.js';
test('signature comparison rejects invalid signatures', () => {
  assert.equal(safeEqual('abc', 'def'), false);
  assert.equal(safeEqual('a'.repeat(64), 'a'.repeat(64)), true);
  assert.equal(safeEqual('a'.repeat(64), 'b'.repeat(64)), false);
});
