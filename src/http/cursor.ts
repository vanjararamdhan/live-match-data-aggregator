import { z } from 'zod';
import type { CommentaryCursor } from '../repositories/match-repository.js';
import { identifierSchema } from '../schemas/provider.js';
import { ApiError } from './errors.js';

const cursorSchema = z.tuple([z.int().min(0), identifierSchema]);

export function encodeCursor({ sequence, ballId }: CommentaryCursor): string {
  return Buffer.from(JSON.stringify([sequence, ballId])).toString('base64url');
}

export function decodeCursor(value: string): CommentaryCursor {
  try {
    const [sequence, ballId] = cursorSchema.parse(
      JSON.parse(Buffer.from(value, 'base64url').toString('utf8')),
    );
    return { sequence, ballId };
  } catch {
    throw new ApiError(400, 'INVALID_CURSOR', 'The cursor is not valid');
  }
}
