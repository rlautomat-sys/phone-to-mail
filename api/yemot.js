
import { waitUntil } from '@vercel/functions';
import { claimRecording, enqueue, deliver, retryOutbox } from '../lib/outbox.js';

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

// ימות שולח את הערך האחרון בסוף
// שם בעברית בלבד, כדי שלא יוכל לשבש את פקודת ימות המשיח
const safeLabel = (value, fallback) =>
  String(value || '').replace(/[^א-ת ]/g, '').trim().slice(0, 15) || fallback;

// ניסוח טבעי בהקראה: "למייל האישי", "למייל של העבודה", "למייל של צביקה"
const ADJECTIVES = ['אישי', 'פרטי', 'ראשון', 'שני', 'ראשי', 'משני', 'נוסף', 'עסקי', 'משרדי', 'ביתי', 'משפחתי', 'רגיל', 'חדש', 'ישן'];
const PLACES = ['עבודה', 'בית', 'משרד', 'עסק', 'משפחה', 'כולל', 'ישיבה', 'סמינר', 'חנות'];
export const mailName = (label) => {
  const bare = label.replace(/^ה/, '');
  if (label.startsWith('של ')) return 'למייל ' + label;
  if (ADJECTIVES.includes(label) || ADJECTIVES.includes(bare)) return 'למייל ה' + (ADJECTIVES.includes(label) ? label : bare);
  if (PLACES.includes(label) || PLACES.includes(bare)) return 'למייל של ה' + (PLACES.includes(label) ? label : bare);
  return 'למייל של ' + label;
};

const last = (value) => Array.isArray(value) ? value.at(-1) : value;

export default async function handler(req, res) {
  const reply = (text) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(text);
  };
  const phone = String(last(req.query.ApiPhone) || '')
    .replace(/\D/g, '').replace(/^972/, '0');
  const rec = last(req.query.rec);
  const code = last(req.query.code);
  const callId = String(last(req.query.ApiCallId) || last(req.query.ApiYFCallId) || '').slice(0, 100);

  // המתקשרת ניתקה. אם הייתה הקלטה שעוד לא טופלה (ניתוק בלי סולמית), שולחים אותה.
  // קוד הרשמה לעולם לא נבדק כאן.
  if (last(req.query.hangup) === 'yes') {
    try {
      if (!rec || !callId) {
        // אבחון זמני: שמות הפרמטרים בלבד, בלי ערכים
        console.log('hangup without recording, params:', Object.keys(req.query).join(','));
        return reply('ok');
      }
      const [user] = await db(`users?phone=eq.${phone}&select=email,email2`);
      if (user && await claimRecording(callId, rec)) {
        const target = user.email2 && last(req.query.choice) === '2' ? user.email2 : user.email;
        const item = await enqueue(rec, phone, target);
        console.log('recording saved on hangup');
        waitUntil(deliver({ ...item, hungUp: true }, 4).then(retryOutbox).catch(console.error));
      }
    } catch (error) {
      console.error(error);
    }
    return reply('ok');
  }

  try {
    const [user] = await db(`users?phone=eq.${phone}&select=email,email2,label1,label2`);

    // משתמש רשום: הקלטת הודעה
    if (user) {
      if (code) return reply('id_list_message=t-נרשמת בהצלחה');
      // למי שיש שני מיילים: בחירה לאן לשלוח
      let target = user.email;
      if (user.email2) {
        const choice = last(req.query.choice);
        if (choice !== '1' && choice !== '2')
          return reply(`read=t-שלום הגעתם לטוקמייל לשליחה ${mailName(safeLabel(user.label1, 'ראשון'))} הקישו 1 לשליחה ${mailName(safeLabel(user.label2, 'שני'))} הקישו 2=choice,no,1,1,10,No,no,no`);
        if (choice === '2') target = user.email2;
      }
      if (!rec) return reply(`read=t-${user.email2 ? '' : 'שלום הגעתם לטוקמייל '}הקליטו את הודעתכם באופן ברור ובסיום סולמית=rec,no,record,,,,yes`);
      // אותה הקלטה באותה שיחה מטופלת פעם אחת בלבד
      if (await claimRecording(callId, rec)) {
        const item = await enqueue(rec, phone, target);
        // קודם ההודעה הנוכחית, ואחריה הודעות קודמות שנתקעו
        waitUntil(deliver(item, 4).then(retryOutbox).catch(console.error));
      }
      return reply('id_list_message=t-ההקלטה נשמרה ומחכה לכם כבר במייל');
    }

    // ממתין לאימות: הקשת קוד
    const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const [wait] = await db(`pending?phone=eq.${phone}&created_at=gt.${since}`);
    if (!wait || wait.attempts >= 5)
      return reply('id_list_message=t-יש להירשם באתר ולקבל קוד');
    // מייל שני חייב אימות בקישור לפני השלמת ההרשמה
    if (wait.email2 && !wait.email2_verified)
      return reply('id_list_message=t-יש ללחוץ על קישור האישור שנשלח למייל השני ואז להתקשר שוב');
    if (!code) return reply('read=t-נא להמתין לסיום ההודעה ואז להקיש את הקוד בן שש הספרות שקיבלתם במייל ובסיום סולמית=code,no,6,1,15,No,no,no');

    // אבחון בלבד: אורך הקוד שהתקבל (הקוד עצמו לא נרשם)
    console.log('code-entry length:', String(code).length);

    const counted = await db(
      `pending?phone=eq.${phone}&attempts=eq.${wait.attempts}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ attempts: wait.attempts + 1 })
      });
    if (!counted.length || code !== wait.code)
      return reply('id_list_message=t-הקוד שגוי נא להתקשר שוב');

    await db('users', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({
        phone,
        email: wait.email,
        name: wait.name,
        marketing_consent: wait.marketing_consent,
        email2: wait.email2 || null,
        label1: wait.email2 ? wait.label1 : null,
        label2: wait.email2 ? wait.label2 : null,
        consent_at: wait.marketing_consent ? new Date().toISOString() : null
      })
    });
    await db(`pending?phone=eq.${phone}`, { method: 'DELETE' });
    return reply('id_list_message=t-נרשמת בהצלחה תודה שהשתמשתם בטוקמייל');
  } catch (error) {
    console.error(error);
    return reply('id_list_message=t-יש תקלה נא לנסות שוב מאוחר יותר');
  }
}
