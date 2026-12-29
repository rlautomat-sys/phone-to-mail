import nodemailer from 'nodemailer';
import { randomInt } from 'node:crypto';

// שם חופשי בעברית בלבד (אותיות ורווחים), כדי שההקראה בקו תהיה תקינה ובטוחה
const cleanLabel = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const validLabel = (value) => /^[א-ת]+( [א-ת]+)*$/.test(value) && value.length >= 2 && value.length <= 15;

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

export default async function handler(req, res) {
  const say = (status, message, extra = {}) => res.status(status).json({ message, ...extra });
  if (req.method !== 'POST') return say(405, 'בקשה לא תקינה');

  const action = String(req.body?.action || '');
  const phone = String(req.body?.phone || '').replace(/\D/g, '');
  if (!/^0\d{8,9}$/.test(phone)) return say(400, 'מספר הטלפון לא תקין');

  try {
    // ---------- שלב 1: בקשה להוספת מייל שני ----------
    if (action === 'start') {
      const email2 = String(req.body?.email2 || '').trim().toLowerCase();
      const label1 = cleanLabel(req.body?.label1) || 'ראשון';
      const label2 = cleanLabel(req.body?.label2) || 'שני';
      if (!/^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/.test(email2))
        return say(400, 'כתובת המייל לא תקינה');
      if (!validLabel(label1) || !validLabel(label2))
        return say(400, 'השמות צריכים להיות בעברית בלבד, 2 עד 15 אותיות');
      if (label1 === label2) return say(400, 'יש לבחור שני שמות שונים לכתובות');

      const generic = 'אם המספר רשום, נשלחו שני קודים: אחד למייל הרשום ואחד למייל החדש. הזינו את שניהם כאן.';

      const [user] = await db(`users?phone=eq.${phone}&select=email`);
      if (!user || user.email.toLowerCase() === email2) return say(200, generic, { sent: true });

      const since = new Date(Date.now() - 2 * 60 * 1000).toISOString();
      const recent = await db(`email_pending?phone=eq.${phone}&created_at=gt.${since}&select=phone`);
      if (recent.length) return say(429, 'כבר נשלחו קודים, נסו שוב בעוד 2 דקות');

      const codeOld = newCode();
      let codeNew = newCode();
      while (codeNew === codeOld) codeNew = newCode();

      await db('email_pending', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify({ phone, email2, label1, label2,
          code_old: codeOld, code_new: codeNew, attempts: 0,
          created_at: new Date().toISOString() })
      });

      const mailer = nodemailer.createTransport({
        service: 'gmail',
        auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_PASS }
      });
      const from = `"TalkMail" <${process.env.MAIL_USER}>`;
      await mailer.sendMail({
        from, to: user.email,
        subject: 'אישור הוספת מייל שני – TalkMail',
        text: `התקבלה בקשה להוסיף את הכתובת ${email2} כמייל שני לקו TalkMail שלך.\nקוד האישור (מהמייל הרשום): ${codeOld}\n\nאם לא ביקשת זאת, התעלמי מהמייל ושום דבר לא ישתנה.`
      });
      await mailer.sendMail({
        from, to: email2,
        subject: 'אימות כתובת מייל – TalkMail',
        text: `התבקשה הוספה של כתובת זו כמייל שני בשירות TalkMail.\nקוד האימות (מהמייל החדש): ${codeNew}\n\nאם לא ביקשת זאת, התעלמי מהמייל.`
      });
      return say(200, generic, { sent: true });
    }

    // ---------- שלב 2: אישור שני הקודים ----------
    if (action === 'confirm') {
      const codeOld = String(req.body?.codeOld || '').trim();
      const codeNew = String(req.body?.codeNew || '').trim();
      const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
      const [wait] = await db(`email_pending?phone=eq.${phone}&created_at=gt.${since}`);
      if (!wait || wait.attempts >= 5)
        return say(400, 'הקודים פגו או שנוצלו הניסיונות. התחילו מחדש.');

      const counted = await db(
        `email_pending?phone=eq.${phone}&attempts=eq.${wait.attempts}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ attempts: wait.attempts + 1 })
        });
      if (!counted.length || codeOld !== wait.code_old || codeNew !== wait.code_new)
        return say(400, 'אחד הקודים שגוי, בדקו ונסו שוב');

      await db(`users?phone=eq.${phone}`, {
        method: 'PATCH',
        body: JSON.stringify({ email2: wait.email2, label1: wait.label1, label2: wait.label2 })
      });
      await db(`email_pending?phone=eq.${phone}`, { method: 'DELETE' });
      return say(200, `נשמר. כשתתקשרו לקו תישאלו לאיזה מייל לשלוח: ${wait.label1} (1) או ${wait.label2} (2).`, { done: true });
    }

    return say(400, 'בקשה לא תקינה');
  } catch (error) {
    console.error(error);
    return say(500, 'משהו השתבש, נסו שוב');
  }
}
