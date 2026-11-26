import { createMockProviderB } from './server.js';

const port = Number(process.env.MOCK_B_PORT ?? 4002);
const host = process.env.MOCK_B_HOST ?? '127.0.0.1';
const autoAdvanceMs = Number(process.env.MOCK_B_AUTO_ADVANCE_MS ?? 5_000);

const mock = createMockProviderB(process.env.PROVIDER_B_MATCH_ID ?? 'b-match-1001');

mock.server.listen(port, host, () => {
  console.log(`Mock Provider B listening on http://${host}:${port}`);
  console.log(
    autoAdvanceMs > 0
      ? `Advancing one frame every ${autoAdvanceMs} ms`
      : 'Manual mode: POST /control/next to advance',
  );
});

let timer: NodeJS.Timeout | undefined;
if (autoAdvanceMs > 0) {
  timer = setInterval(() => {
    const before = mock.currentFrame().step;
    mock.advance();
    const { step, name } = mock.currentFrame();
    if (step !== before) console.log(`Frame ${step}: ${name}`);
  }, autoAdvanceMs);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    clearInterval(timer);
    mock.server.close();
    mock.server.closeAllConnections();
  });
}
