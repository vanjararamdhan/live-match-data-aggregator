import { Router } from 'express';
import { ingestPush } from '../services/ingest';
import { pushEventSchema, pushEventToUpdate } from '../validation';

const router = Router();

// Provider A webhook.
//
// 200 = the event is stored (or was already stored earlier). The provider must
//       not resend it.
// 400 = the payload is invalid. Resending the same body won't help.
// 404 = we don't know this providerMatchId.
// 5xx, timeout or no response = we may or may not have stored it. The provider
//       should retry with the SAME deliveryId; we'll either process it or reply
//       "duplicate", never apply it twice.
router.post('/provider-a', async (req, res) => {
  const parsed = pushEventSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid event',
      details: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
    return;
  }

  const event = parsed.data;
  const result = await ingestPush(pushEventToUpdate(event), event.deliveryId);

  if (result.duplicate) {
    console.log(`[webhook] duplicate delivery ${event.deliveryId}, ignored`);
    res.json({ deliveryId: event.deliveryId, status: 'duplicate' });
    return;
  }

  console.log(
    `[webhook] processed ${event.deliveryId}: score ${result.score}, ${result.ballsApplied} ball(s) saved`,
  );
  res.json({
    deliveryId: event.deliveryId,
    status: 'processed',
    score: result.score,
    ballsApplied: result.ballsApplied,
  });
});

export default router;
