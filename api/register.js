import nodemailer from 'nodemailer';
import { randomInt, randomBytes } from 'node:crypto';

const SITE = process.env.SITE_URL || 'https://phone-to-mail.vercel.app';
const cleanLabel = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const validLabel = (value) => /^[א-ת]+( [א-ת]+)*$/.test(value) && value.length >= 2 && value.length <= 15;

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
  const say = (status, message, extra = {}) => res.status(status).json({ message, ...extra });
  if (req.method !== 'POST') return say(405, 'בקשה לא תקינה');

  const name = String(req.body?.name || '').trim().slice(0, 60);
  const phone = String(req.body?.phone || '').replace(/\D/g, '');
  const email = String(req.body?.email || '').trim().toLowerCase();
  const consent = req.body?.consent === true;
  const email2 = String(req.body?.email2 || '').trim().toLowerCase();
  const label1 = cleanLabel(req.body?.label1) || 'ראשון';
  const label2 = cleanLabel(req.body?.label2) || 'שני';
  if (name.length < 2) return say(400, 'נא להזין שם');
  if (!/^0\d{8,9}$/.test(phone)) return say(400, 'מספר הטלפון לא תקין');
  if (!/^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/.test(email))
    return say(400, 'כתובת המייל לא תקינה');
  if (email2) {
    if (!/^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/.test(email2))
      return say(400, 'כתובת המייל השנייה לא תקינה');
    if (email2 === email) return say(400, 'המייל השני זהה לראשון');
    if (!validLabel(label1) || !validLabel(label2))
      return say(400, 'השמות צריכים להיות בעברית בלבד, 2 עד 15 אותיות');
    if (label1 === label2) return say(400, 'יש לבחור שני שמות שונים לכתובות');
  }

  try {
    const found = await db(`users?phone=eq.${phone}&select=phone`);
    if (!found.ok) throw new Error(await found.text());
    if ((await found.json()).length) return say(400, 'המספר כבר רשום. אפשר להתקשר ישירות לקו 0795420834 ולהקליט הודעה.', { registered: true });

    const since = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const filter = `or=(phone.eq.${phone},email.eq."${encodeURIComponent(email)}")`;
    const recent = await db(`pending?${filter}&created_at=gt.${since}&select=phone`);
    if (!recent.ok) throw new Error(await recent.text());
    if ((await recent.json()).length)
      return say(429, 'כבר נשלח קוד, נסו שוב בעוד 2 דקות');

    if (email2) {
      // הגנה מהטרדה: לא יותר ממייל אימות אחד לשעה לאותה כתובת
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const spam = await db(`pending?email2=eq."${encodeURIComponent(email2)}"&created_at=gt.${hourAgo}&select=phone`);
      if (!spam.ok) throw new Error(await spam.text());
      if ((await spam.json()).length)
        return say(429, 'למייל השני כבר נשלחה בקשת אימות, נסו שוב מאוחר יותר');
    }

    const code = String(randomInt(100000, 1000000));
    const token = email2 ? randomBytes(16).toString('hex') : null;
    const saved = await db('pending', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ phone, email, name, marketing_consent: consent,
        code, attempts: 0, created_at: new Date().toISOString(),
        email2: email2 || null, label1: email2 ? label1 : null, label2: email2 ? label2 : null,
        email2_token: token, email2_verified: false })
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
      text: `שלום ${name},\nקוד הרישום שלכם: ${code}\nהתקשרו לקו 0795420834 מהמספר ${phone}, הזינו את הקוד פעם אחת והתחילו ליהנות מהשירות.\n\nשימו לב: השירות בהרצה, והחודש הראשון ללא עלות.`
    });
    if (email2) {
      await mailer.sendMail({
        from: `"TalkMail" <${process.env.MAIL_USER}>`,
        to: email2,
        subject: 'אישור כתובת מייל – TalkMail',
        text: `התבקשה הוספה של כתובת מייל זו לשירות TalkMail, שירות שמעביר הודעות קוליות למייל כטקסט.\n\nאם את/ה מאשר/ת, לחצו על הקישור ובדף שייפתח לחצו על "אישור":\n${SITE}/api/verify-email?t=${token}\n\nאם לא ביקשתם זאת, התעלמו מהמייל. עד שתאשרו, שום הודעה לא תישלח לכתובת זו.`
      });
      return say(200, 'נשלח קוד למייל הראשון, ובנוסף נשלח קישור אישור למייל השני. יש ללחוץ על הקישור במייל השני ולאשר, ורק אז להתקשר לקו 0795420834 ולהקיש את הקוד מהמייל הראשון. השירות בהרצה, והחודש הראשון ללא עלות.');
    }
    return say(200, 'קוד הרישום שלכם נשלח למייל. התקשרו לקו 0795420834, הזינו את הקוד פעם אחת והתחילו ליהנות מהשירות. שימו לב: השירות בהרצה, והחודש הראשון ללא עלות.');
  } catch (error) {
    console.error(error);
    return say(500, 'משהו השתבש, נסו שוב');
  }
}
