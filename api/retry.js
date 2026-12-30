import { retryOutbox } from '../lib/outbox.js';

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`)
    return res.status(401).json({ message: 'לא מורשה' });
  await retryOutbox();
  return res.status(200).json({ ok: true });
}
