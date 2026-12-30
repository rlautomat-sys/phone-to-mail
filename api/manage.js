import nodemailer from 'nodemailer';
import { randomInt } from 'node:crypto';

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

const newCode = () => String(randomInt(100000, 1000000));
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/;
const OPS = ['change_email', 'remove_email2', 'delete'];

export default async function handler(req, res) {
  const say = (status, message, extra = {}) => res.status(status).json({ message, ...extra });
  if (req.method !== 'POST') return say(405, 'בקשה לא תקינה');

  const action = String(req.body?.action || '');
  const phone = String(req.body?.phone || '').replace(/\D/g, '');
  if (!/^0\d{8,9}$/.test(phone)) return say(400, 'מספר הטלפון לא תקין');

  try {
    // ---------- שלב 1: בקשה (נשלח קוד למייל הרשום) ----------
    if (action === 'start') {
      const op = String(req.body?.op || '');
      if (!OPS.includes(op)) return say(400, 'בקשה לא תקינה');
      const newEmail = String(req.body?.newEmail || '').trim().toLowerCase();
      if (op === 'change_email' && !EMAIL_RE.test(newEmail))
        return say(400, 'כתובת המייל החדשה לא תקינה');

      const generic = op === 'change_email'
        ? 'אם המספר רשום, נשלחו שני קודים: אחד למייל הרשום ואחד למייל החדש. הזינו את שניהם כאן.'
        : 'אם המספר רשום, נשלח קוד למייל הרשום. הזינו אותו כאן.';
      const needNew = op === 'change_email';

      const [user] = await db(`users?phone=eq.${phone}&select=email,email2`);
      if (!user) return say(200, generic, { sent: true, needNew });
      if (op === 'change_email' && (newEmail === user.email.toLowerCase() || newEmail === (user.email2 || '').toLowerCase()))
        return say(400, 'הכתובת החדשה זהה לכתובת קיימת בחשבון');
      if (op === 'remove_email2' && !user.email2)
        return say(400, 'אין מייל שני בחשבון');

      const since = new Date(Date.now() - 2 * 60 * 1000).toISOString();
      const recent = await db(`manage_pending?phone=eq.${phone}&created_at=gt.${since}&select=phone`);
      if (recent.length) return say(429, 'כבר נשלח קוד, נסו שוב בעוד 2 דקות');

      const codeOld = newCode();
      let codeNew = null;
      if (needNew) { do { codeNew = newCode(); } while (codeNew === codeOld); }

      await db('manage_pending', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify({ phone, op, new_email: needNew ? newEmail : null,
          code_old: codeOld, code_new: codeNew, attempts: 0,
          created_at: new Date().toISOString() })
      });

      const mailer = nodemailer.createTransport({
        service: 'gmail',
        auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_PASS }
      });
      const from = `"TalkMail" <${process.env.MAIL_USER}>`;
      const what = {
        change_email: `להחליף את כתובת המייל הרשומה בחשבון TalkMail שלך לכתובת ${newEmail}`,
        remove_email2: 'להסיר את המייל השני מחשבון TalkMail שלך',
        delete: 'למחוק את חשבון TalkMail שלך וכל הנתונים שלו'
      }[op];
      await mailer.sendMail({
        from, to: user.email,
        subject: 'אישור בקשה בחשבון TalkMail',
        text: `התקבלה בקשה ${what}.\nקוד האישור: ${codeOld}\n\nהקוד תקף 30 דקות. אם לא ביקשת זאת, התעלמי מהמייל ושום דבר לא ישתנה.`
      });
      if (needNew) {
        await mailer.sendMail({
          from, to: newEmail,
          subject: 'אימות כתובת מייל – TalkMail',
          text: `התבקשה הוספה של כתובת זו כמייל הרשום בשירות TalkMail.\nקוד האימות: ${codeNew}\n\nאם לא ביקשת זאת, התעלמי מהמייל.`
        });
      }
      return say(200, generic, { sent: true, needNew });
    }

    // ---------- שלב 2: אישור ----------
    if (action === 'confirm') {
      const codeOld = String(req.body?.codeOld || '').trim();
      const codeNew = String(req.body?.codeNew || '').trim();
      const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
      const [wait] = await db(`manage_pending?phone=eq.${phone}&created_at=gt.${since}`);
      if (!wait || wait.attempts >= 5)
        return say(400, 'הקוד פג או שנוצלו הניסיונות. התחילו מחדש.');

      const counted = await db(
        `manage_pending?phone=eq.${phone}&attempts=eq.${wait.attempts}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ attempts: wait.attempts + 1 })
        });
      const okNew = wait.op !== 'change_email' || codeNew === wait.code_new;
      if (!counted.length || codeOld !== wait.code_old || !okNew)
        return say(400, 'קוד שגוי, בדקו ונסו שוב');

      if (wait.op === 'change_email') {
        await db(`users?phone=eq.${phone}`, {
          method: 'PATCH', body: JSON.stringify({ email: wait.new_email })
        });
      } else if (wait.op === 'remove_email2') {
        await db(`users?phone=eq.${phone}`, {
          method: 'PATCH', body: JSON.stringify({ email2: null, label1: null, label2: null })
        });
      } else {
        for (const table of ['users', 'pending', 'email_pending', 'messages', 'outbox'])
          await db(`${table}?phone=eq.${phone}`, { method: 'DELETE' });
      }
      await db(`manage_pending?phone=eq.${phone}`, { method: 'DELETE' });

      const done = {
        change_email: 'כתובת המייל הוחלפה.',
        remove_email2: 'המייל השני הוסר.',
        delete: 'החשבון וכל הנתונים נמחקו.'
      }[wait.op];
      return say(200, done, { done: true });
    }

    return say(400, 'בקשה לא תקינה');
  } catch (error) {
    console.error(error);
    return say(500, 'משהו השתבש, נסו שוב');
  }
}
