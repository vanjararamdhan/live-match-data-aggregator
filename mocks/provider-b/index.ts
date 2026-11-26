// Starts the Provider B mock.
//
//   npm run mock:b
//
// MOCK_B_PORT       port to listen on (default 4002)
// MOCK_B_STEP_MS    move to the next timeline step every N ms (default 5000).
//                   Set 0 to only move on POST /control/next.
import 'dotenv/config';
import { createProviderB, timeline } from './app';

const port = Number(process.env.MOCK_B_PORT || 4002);
const stepMs = Number(process.env.MOCK_B_STEP_MS ?? 5000);

const { app, control } = createProviderB();

app.listen(port, () => {
  console.log(`Provider B mock on http://localhost:${port}`);
  console.log(`Step 0: ${timeline[0].name}`);
});

if (stepMs > 0) {
  const timer = setInterval(() => {
    const { step, name, total } = control.next();
    console.log(`Step ${step}: ${name}`);
    if (step === total - 1) {
      console.log('Reached the last step; staying here.');
      clearInterval(timer);
    }
  }, stepMs);
}
