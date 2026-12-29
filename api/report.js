import nodemailer from 'nodemailer';

const db = (path, options = {}) =>
  fetch(process.env.SUPABASE_URL + '/rest/v1/' + path, {
    ...options,
    headers: { apikey: process.env.SUPABASE_KEY, Prefer: 'count=exact', Range: '0-0', ...options.headers }
  });

async function count(table, filter = '') {
  const r = await db(`${table}?select=phone${filter ? '&' + filter : ''}`);
  if (!r.ok) throw new Error(await r.text());
  return Number((r.headers.get('content-range') || '').split('/')[1]) || 0;
}

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`)
    return res.status(401).json({ message: 'לא מורשה' });

  try {
    const since = (h) => encodeURIComponent(new Date(Date.now() - h * 3600e3).toISOString());
    const [users, consent, pending, users24, users6, msgs, msgs24, msgs6] = await Promise.all([
      count('users'),
      count('users', 'marketing_consent=eq.true'),
      count('pending'),
      count('users', `created_at=gte.${since(24)}`),
      count('users', `created_at=gte.${since(6)}`),
      count('messages'),
      count('messages', `created_at=gte.${since(24)}`),
      count('messages', `created_at=gte.${since(6)}`)
    ]);
    const when = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' }).format(new Date());
    const text =
`דוח טוקמייל – ${when}

נרשמות
סה"כ רשומות: ${users}
נרשמו ב־6 השעות האחרונות: ${users6}
נרשמו ב־24 השעות האחרונות: ${users24}
אישרו קבלת דיוור: ${consent}
התחילו הרשמה ולא סיימו: ${pending}

הודעות
סה"כ הודעות: ${msgs}
ב־6 השעות האחרונות: ${msgs6}
ב־24 השעות האחרונות: ${msgs24}`;
    const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:16px;line-height:1.7;text-align:right">${text
      .split('\n').map((l) => (l === '' ? '<br>' : /^(נרשמות|הודעות)$/.test(l) ? `<b>${l}</b>` : l.startsWith('דוח') ? `<h2>${l}</h2>` : l + '<br>')).join('')}</div>`;

    const mailer = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_PASS }
    });
    await mailer.sendMail({
      from: `"TalkMail" <${process.env.MAIL_USER}>`,
      to: process.env.BACKUP_TO || process.env.MAIL_USER,
      subject: `דוח טוקמייל: ${users} רשומות (${users6} חדשות ב־6 שעות)`,
      text, html
    });
    return res.status(200).json({ ok: true, users });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: 'שגיאה בדוח' });
  }
}
