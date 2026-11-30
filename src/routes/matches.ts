import { Router } from 'express';
import { HttpError } from '../errors';
import { getCommentary, getMatch, listMatches, type MatchView } from '../services/matches';

const router = Router();

async function findMatchOr404(matchId: string): Promise<MatchView> {
  const match = await getMatch(matchId);
  if (!match) {
    throw new HttpError(404, `Match "${matchId}" not found`);
  }
  return match;
}

router.get('/', async (_req, res) => {
  res.json({ matches: await listMatches() });
});

router.get('/:id', async (req, res) => {
  res.json(await findMatchOr404(req.params.id));
});

router.get('/:id/score', async (req, res) => {
  const match = await findMatchOr404(req.params.id);
  const score = match.score;
  res.json({
    matchId: match.id,
    status: match.status,
    innings: score?.innings ?? null,
    runs: score?.runs ?? null,
    wickets: score?.wickets ?? null,
    overs: score?.overs ?? null,
    provider: match.primaryProvider,
    providerTime: score?.providerTime ?? null,
    updatedAt: score?.updatedAt ?? null,
  });
});

router.get('/:id/commentary', async (req, res) => {
  const match = await findMatchOr404(req.params.id);
  res.json({ matchId: match.id, items: await getCommentary(match.id) });
});

export default router;
//
