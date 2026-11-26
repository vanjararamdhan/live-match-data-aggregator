import { createServer, type Server, type ServerResponse } from 'node:http';
import { timeline, type Frame } from './timeline.js';

export interface MockProviderB {
  server: Server;
  currentFrame: () => { step: number; name: string };
  goTo: (step: number) => void;
  advance: () => void;
}

/**
 * The frame changes only when asked (control endpoints or `advance`), never
 * because a client polled, so results do not depend on request timing.
 */
export function createMockProviderB(
  providerMatchId = 'b-match-1001',
  frames: readonly Frame[] = timeline,
): MockProviderB {
  let step = 0;
  const goTo = (next: number) => {
    step = Math.max(0, Math.min(frames.length - 1, next));
  };
  const currentFrame = () => ({ step, name: frames[step]!.name });

  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://mock');

    if (request.method === 'GET' && pathname === '/health') {
      return reply(response, 200, { status: 'ok' });
    }
    if (request.method === 'GET' && pathname === '/control/state') {
      return reply(response, 200, { ...currentFrame(), frames: frames.map((f) => f.name) });
    }
    if (request.method === 'POST') {
      const target = /^\/control\/step\/(\d{1,3})$/.exec(pathname)?.[1];
      if (pathname === '/control/next') goTo(step + 1);
      else if (pathname === '/control/reset') goTo(0);
      else if (target !== undefined) goTo(Number(target));
      else return reply(response, 404, { error: 'not found' });
      return reply(response, 200, currentFrame());
    }

    const match = /^\/provider\/matches\/([^/]+)\/(score|commentary)$/.exec(pathname);
    if (request.method !== 'GET' || !match || match[1] !== providerMatchId) {
      return reply(response, 404, { error: 'not found' });
    }
    const { state } = frames[step]!;
    if (!state) return reply(response, 503, { error: 'temporarily unavailable' });

    const identity = { provider: 'provider-b', providerMatchId };
    return reply(
      response,
      200,
      match[2] === 'score'
        ? { ...identity, snapshot: state.snapshot }
        : { ...identity, items: state.items },
    );
  });

  return { server, currentFrame, goTo, advance: () => goTo(step + 1) };
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}
