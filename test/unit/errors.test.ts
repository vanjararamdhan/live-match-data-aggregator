import { describe, expect, it } from 'vitest';
import { isTransientStorageError } from '../../src/http/errors.js';

const withCode = (code: string) => Object.assign(new Error('failure'), { code });

describe('isTransientStorageError', () => {
  it.each([
    ['connection refused', withCode('ECONNREFUSED')],
    ['connection reset', withCode('ECONNRESET')],
    ['name resolution failure', withCode('ENOTFOUND')],
    ['a deadlock', withCode('40P01')],
    ['too many connections', withCode('53300')],
    ['a statement timeout', withCode('57014')],
    ['the server shutting down', withCode('57P01')],
    ['any class 08 connection error', withCode('08006')],
    ['a terminated connection by message', new Error('Connection terminated unexpectedly')],
    ['a pool connect timeout', new Error('timeout exceeded when trying to connect')],
  ])('treats %s as transient', (_name, error) => {
    expect(isTransientStorageError(error)).toBe(true);
  });

  it.each([
    ['a unique violation', withCode('23505')],
    ['a syntax error', withCode('42601')],
    ['a plain error', new Error('something else')],
    ['a non-error value', 'not an error'],
    ['null', null],
  ])('does not treat %s as transient', (_name, error) => {
    expect(isTransientStorageError(error)).toBe(false);
  });
});
