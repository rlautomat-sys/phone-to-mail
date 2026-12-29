const db = async (path, options = {}) => {
  const res = await fetch(process.env.SUPABASE_URL + '/rest/v1/' + path, {
    ...options,
    headers: {
      apikey: process.env.SUPABASE_KEY,
      'Content-Type': 'application/json',
      ...options.headers
    }
  });
  if (!res.ok) throw new Error(await res.text());
  const text = await res.text();
  return text ? JSON.parse(text) : [];
};

const page = (title, body) => `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TalkMail</title>
<style>body{font-family:Arial,sans-serif;background:#f4f6f8;color:#222;padding:20px}
main{max-width:360px;margin:40px auto;background:#fff;padding:24px;border-radius:12px;text-align:center}
button{width:100%;padding:12px;font-size:16px;background:#1f6feb;color:#fff;border:0;border-radius:8px}</style>
</head><body><main><h2>${title}</h2>${body}</main></body></html>`;

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const token = String(req.query?.t || req.body?.t || '');
  if (!/^[0-9a-f]{32}$/.test(token))
    return res.status(400).send(page('קישור לא תקין', '<p>הקישור לא תקין או שפג תוקפו.</p>'));

  // GET רק מציג כפתור. האישור קורה ב-POST, כדי שסורקי קישורים אוטומטיים לא יאשרו בטעות
  if (req.method !== 'POST')
    return res.status(200).send(page('אישור כתובת מייל', `
      <p>לאישור קבלת הודעות משירות TalkMail לכתובת זו, לחצו על הכפתור.</p>
      <form method="POST"><input type="hidden" name="t" value="${token}">
      <button>אישור</button></form>
      <p style="font-size:13px;color:#666">אם לא ביקשתם זאת, סגרו את הדף ושום דבר לא ישתנה.</p>`));

  try {
    const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const done = await db(
      `pending?email2_token=eq.${token}&created_at=gt.${since}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ email2_verified: true })
      });
    if (done.length)
      return res.status(200).send(page('הכתובת אושרה ✔', '<p>עכשיו אפשר להתקשר לקו ולהשלים את ההרשמה.</p>'));
    return res.status(400).send(page('הקישור פג תוקף', '<p>הקישור פג תוקף. יש להירשם מחדש באתר.</p>'));
  } catch (error) {
    console.error(error);
    return res.status(500).send(page('שגיאה', '<p>משהו השתבש, נסו שוב.</p>'));
  }
}
