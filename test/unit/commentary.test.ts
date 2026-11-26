import { describe, expect, it } from 'vitest';
import { latestPerBall } from '../../src/domain/commentary.js';
import { ball } from '../helpers/fixtures.js';

describe('latestPerBall', () => {
  it('keeps the highest revision of each ball', () => {
    const result = latestPerBall([ball('b1', 1, 1), ball('b1', 1, 3), ball('b1', 1, 2)]);
    expect(result).toHaveLength(1);
    expect(result[0]?.revision).toBe(3);
  });

  it('keeps the first of two equal revisions', () => {
    const first = ball('b1', 1, 2, { text: 'first' });
    const result = latestPerBall([first, ball('b1', 1, 2, { text: 'second' })]);
    expect(result[0]?.text).toBe('first');
  });

  it('orders by ballId so concurrent batches lock rows in one order', () => {
    const result = latestPerBall([ball('b3', 3, 1), ball('b1', 1, 1), ball('b2', 2, 1)]);
    expect(result.map((item) => item.ballId)).toEqual(['b1', 'b2', 'b3']);
  });

  it('returns an empty array unchanged', () => {
    expect(latestPerBall([])).toEqual([]);
  });
});
