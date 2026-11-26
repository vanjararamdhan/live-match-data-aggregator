import type { FastifyError, FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from 'fastify-type-provider-zod';
import { UnknownProviderMatchError } from '../services/ingestion-service.js';

export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Failures that are expected to clear up, so the caller should retry. */
const TRANSIENT_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  '40001', // serialization failure
  '40P01', // deadlock
  '53300', // too many connections
  '57014', // statement timeout
  '57P01', // server shutting down
  '57P02',
  '57P03', // server starting up
]);

export function isTransientStorageError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as Error & { code?: unknown }).code;
  if (typeof code === 'string' && (TRANSIENT_CODES.has(code) || code.startsWith('08'))) {
    return true;
  }
  return /connection terminated|timeout exceeded when trying to connect|connection timeout/i.test(
    error.message,
  );
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) =>
    reply.status(404).send({
      error: { code: 'ROUTE_NOT_FOUND', message: 'Route not found', requestId: request.id },
    }),
  );

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const send = (status: number, code: string, message: string, details?: unknown) =>
      reply.status(status).send({ error: { code, message, details, requestId: request.id } });

    if (hasZodFastifySchemaValidationErrors(error)) {
      const details = error.validation.map((issue) => ({
        path: `${error.validationContext ?? 'request'}${issue.instancePath}`,
        message: issue.message,
      }));
      return send(400, 'VALIDATION_ERROR', 'Request validation failed', details);
    }
    if (error instanceof ApiError) return send(error.statusCode, error.code, error.message);
    if (error instanceof UnknownProviderMatchError) {
      return send(404, 'UNKNOWN_PROVIDER_MATCH', error.message);
    }
    if (isTransientStorageError(error)) {
      request.log.error({ err: error }, 'storage unavailable');
      reply.header('retry-after', '1');
      return send(503, 'STORAGE_UNAVAILABLE', 'Storage is unavailable; retry later');
    }

    const status = isResponseSerializationError(error) ? 500 : (error.statusCode ?? 500);
    if (status < 500) {
      const code = status === 429 ? 'RATE_LIMITED' : 'BAD_REQUEST';
      return send(status, code, error.message);
    }
    // Log everything, reveal nothing.
    request.log.error({ err: error }, 'unhandled error');
    return send(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
  });
}
