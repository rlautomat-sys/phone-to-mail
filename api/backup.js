import nodemailer from 'nodemailer';

const db = (path, options = {}) =>
  fetch(process.env.SUPABASE_URL + '/rest/v1/' + path, {
    ...options,
    headers: { apikey: process.env.SUPABASE_KEY, ...options.headers }
  });

// מונע הפעלת נוסחאות באקסל ומטפל בגרשיים ופסיקים
const cell = (value) => {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
};

async function fetchAll(table, columns) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const r = await db(`${table}?select=${columns.join(',')}&order=created_at.asc`, {
      headers: { Range: `${from}-${from + 999}` }
    });
    if (!r.ok) throw new Error(await r.text());
    const part = await r.json();
    rows.push(...part);
    if (part.length < 1000) break;
  }
  return rows;
}

export default async function handler(req, res) {
  // רק Vercel Cron (או מי שמחזיק את הסוד) יכול להפעיל
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`)
    return res.status(401).json({ message: 'לא מורשה' });

  try {
    const columns = ['phone', 'name', 'email', 'email2', 'label1', 'label2', 'marketing_consent', 'consent_at', 'created_at'];
    const users = await fetchAll('users', columns);
    const csv = '\uFEFF' + [columns.join(',')]
      .concat(users.map((u) => columns.map((c) => cell(u[c])).join(',')))
      .join('\r\n');

    const day = new Date().toISOString().slice(0, 10);
    const mailer = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_PASS }
    });
    await mailer.sendMail({
      from: `"TalkMail" <${process.env.MAIL_USER}>`,
      to: process.env.BACKUP_TO || process.env.MAIL_USER,
      subject: `גיבוי TalkMail ${day} (${users.length} משתמשים)`,
      text: `מצורף גיבוי יומי של רשימת המשתמשים.\nמספר משתמשים: ${users.length}`,
      attachments: [{ filename: `talkmail-users-${day}.csv`, content: csv, contentType: 'text/csv; charset=utf-8' }]
    });
    return res.status(200).json({ ok: true, users: users.length });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: 'שגיאה בגיבוי' });
  }
}
