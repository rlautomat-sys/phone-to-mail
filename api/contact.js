import nodemailer from 'nodemailer';
import { createHash } from 'node:crypto';

const db = async (path, options = {}) => {
  const r = await fetch(process.env.SUPABASE_URL + '/rest/v1/' + path, {
    ...options,
    headers: { apikey: process.env.SUPABASE_KEY, 'Content-Type': 'application/json', ...options.headers },
    signal: AbortSignal.timeout(8000)
  });
  if (!r.ok) throw new Error('contact db failed: ' + r.status);
  return r;
};
const count = async (filter) => {
  const r = await db('contact_log?select=id&' + filter, { headers: { Prefer: 'count=exact', Range: '0-0' } });
  return Number((r.headers.get('content-range') || '').split('/')[1]) || 0;
};

const MAX_IMAGE = 3 * 1024 * 1024;
// סוג התמונה נקבע לפי תוכן הקובץ ולא לפי מה שהדפדפן הצהיר
const imageType = (b) => {
  if (b.length < 12) return null;
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return ['png', 'image/png'];
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ['jpg', 'image/jpeg'];
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return ['webp', 'image/webp'];
  return null;
};

export default async function handler(req, res) {
  const say = (status, message) => res.status(status).json({ message });
  if (req.method !== 'POST') return say(405, 'שיטה לא נתמכת');

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const str = (v) => (typeof v === 'string' ? v : '');
  // שדה מוסתר שרק רובוטים ממלאים
  if (str(body.website)) return say(200, 'ההודעה נשלחה, תודה!');

  const name = str(body.name).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
  const email = str(body.email).trim().toLowerCase();
  const message = str(body.message).trim();
  if (message.length < 2) return say(400, 'נא לכתוב הודעה');
  if (message.length > 4000) return say(400, 'ההודעה ארוכה מדי, עד 4000 תווים');
  if (email && (email.length > 254 || !/^[^\s@<>,;:"()]+@[^\s@<>,;:"()]+\.[^\s@<>,;:"()]+$/.test(email)))
    return say(400, 'כתובת המייל לא תקינה');

  const attachments = [];
  if (str(body.image)) {
    if (body.image.length > MAX_IMAGE * 1.4) return say(400, 'התמונה גדולה מדי, עד 3 מ״ב');
    const content = Buffer.from(body.image, 'base64');
    const type = imageType(content);
    if (!type) return say(400, 'אפשר לצרף רק תמונה מסוג PNG, JPG או WEBP');
    if (content.length > MAX_IMAGE) return say(400, 'התמונה גדולה מדי, עד 3 מ״ב');
    attachments.push({ filename: 'image.' + type[0], content, contentType: type[1] });
  }

  try {
    // הגבלת כמות, כדי שהצפה לא תגמור את מכסת המיילים של השירות
    const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const sender = createHash('sha256').update(ip + (process.env.CRON_SECRET || process.env.SUPABASE_KEY)).digest('hex').slice(0, 32);
    const since = (h) => encodeURIComponent(new Date(Date.now() - h * 3600e3).toISOString());
    const [mine, all] = await Promise.all([
      count(`sender=eq.${sender}&created_at=gte.${since(1)}`), count(`created_at=gte.${since(24)}`)
    ]);
    if (mine >= 5 || all >= 60) return say(429, 'נשלחו הרבה הודעות בזמן קצר. אפשר לכתוב לנו למייל rlautomat@gmail.com');
    await db('contact_log', { method: 'POST', body: JSON.stringify({ sender }) });

    await nodemailer.createTransport({
      service: 'gmail', auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_PASS }
    }).sendMail({
      from: `"TalkMail" <${process.env.MAIL_USER}>`,
      to: process.env.CONTACT_TO || 'rlautomat@gmail.com',
      ...(email ? { replyTo: email } : {}),
      subject: `פנייה מהאתר${name ? ' – ' + name : ''}`,
      text: `שם: ${name || 'לא נכתב'}\nמייל: ${email || 'לא נכתב'}\n\n${message}`,
      attachments
    });
    return say(200, 'ההודעה נשלחה, תודה!');
  } catch (error) {
    console.error(error);
    return say(500, 'ההודעה לא נשלחה. אפשר לכתוב לנו למייל rlautomat@gmail.com');
  }
}
