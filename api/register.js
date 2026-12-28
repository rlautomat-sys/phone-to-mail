import nodemailer from 'nodemailer';
import { randomInt } from 'node:crypto';

const db = (path, options = {}) =>
  fetch(process.env.SUPABASE_URL + '/rest/v1/' + path, {
    ...options,
    headers: {
      apikey: process.env.SUPABASE_KEY,
      'Content-Type': 'application/json',
      ...options.headers
    }
  });

export default async function handler(req, res) {
  const say = (status, message) => res.status(status).json({ message });
  if (req.method !== 'POST') return say(405, 'בקשה לא תקינה');

  const name = String(req.body?.name || '').trim().slice(0, 60);
  const phone = String(req.body?.phone || '').replace(/\D/g, '');
  const email = String(req.body?.email || '').trim().toLowerCase();
  const consent = req.body?.consent === true;
  if (name.length < 2) return say(400, 'נא להזין שם');
  if (!/^0\d{8,9}$/.test(phone)) return say(400, 'מספר הטלפון לא תקין');
  if (!/^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/.test(email))
    return say(400, 'כתובת המייל לא תקינה');

  try {
    const found = await db(`users?phone=eq.${phone}&select=phone`);
    if (!found.ok) throw new Error(await found.text());
    if ((await found.json()).length) return say(400, 'המספר כבר רשום');

    const since = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const filter = `or=(phone.eq.${phone},email.eq."${encodeURIComponent(email)}")`;
    const recent = await db(`pending?${filter}&created_at=gt.${since}&select=phone`);
    if (!recent.ok) throw new Error(await recent.text());
    if ((await recent.json()).length)
      return say(429, 'כבר נשלח קוד, נסו שוב בעוד 2 דקות');

    const code = String(randomInt(100000, 1000000));
    const saved = await db('pending', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ phone, email, name, marketing_consent: consent,
        code, attempts: 0, created_at: new Date().toISOString() })
    });
    if (!saved.ok) throw new Error(await saved.text());

    const mailer = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_PASS }
    });
    await mailer.sendMail({
           from: `"TalkMail" <${process.env.MAIL_USER}>`,
      to: email,
      subject: 'קוד ההרשמה שלך',
      text: `שלום ${name},\nקוד הרישום שלכם: ${code}\nהתקשרו לקו 0795420834 מהמספר ${phone}, הזינו את הקוד פעם אחת והתחילו ליהנות מהשירות.\n\nשימו לב: השירות ניסיוני ובחינם כרגע!`
    });
    return say(200, 'קוד הרישום שלכם נשלח למייל. התקשרו לקו 0795420834, הזינו את הקוד פעם אחת והתחילו ליהנות מהשירות. שימו לב: השירות ניסיוני ובחינם כרגע!');
  } catch (error) {
    console.error(error);
    return say(500, 'משהו השתבש, נסו שוב');
  }
}
