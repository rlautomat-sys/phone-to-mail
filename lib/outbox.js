import { processMessage, mailer } from './process.js';

// רשימת המתנה להודעות שעוד לא נשלחו: טלפון, מייל ומיקום ההקלטה בקו. בלי תוכן ההודעה.
const db = async (path, options = {}) => {
  const r = await fetch(process.env.SUPABASE_URL + '/rest/v1/' + path, {
    ...options,
    headers: { apikey: process.env.SUPABASE_KEY, 'Content-Type': 'application/json', ...options.headers },
    signal: AbortSignal.timeout(10000)
  });
  if (!r.ok) throw new Error('outbox db failed: ' + r.status);
  const text = await r.text();
  return text ? JSON.parse(text) : [];
};
const row = (path) => `outbox?path=eq.${encodeURIComponent(path)}`;
const at = (ms) => new Date(Date.now() + ms).toISOString();
// ארוך מזמן הריצה המרבי של הפונקציה, כדי ששתי ריצות לא ישלחו את אותה הודעה
const LOCK = 6 * 60 * 1000;

// true רק בפעם הראשונה שרואים את ההקלטה הזו בשיחה הזו
export async function claimRecording(callId, path) {
  if (!callId) return true;
  try {
    const added = await db('handled?on_conflict=call_id,path', {
      method: 'POST',
      headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
      body: JSON.stringify({ call_id: callId, path })
    });
    return added.length > 0;
  } catch (error) {
    // עדיף הודעה כפולה מהודעה אבודה
    console.error(error);
    return true;
  }
}

// נרשם לפני שעונים למתקשרת, כך שההודעה לא תאבד גם אם השרת נעצר באמצע
export async function enqueue(path, phone, email) {
  const created_at = at(0);
  try {
    await db('outbox?on_conflict=path', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({
        path, phone, email, attempts: 1, last_error: null, alerted: false, locked_until: at(LOCK), created_at
      })
    });
  } catch (error) {
    console.error(error);
  }
  return { path, phone, email, created_at };
}

const removeRow = async (path) => {
  for (let i = 0; i < 3; i++) {
    try { return await db(row(path), { method: 'DELETE' }); }
    catch (error) { console.error(error); await new Promise((r) => setTimeout(r, 2000)); }
  }
};

export async function deliver(item, tries) {
  try {
    // השורה נמחקת מיד אחרי השליחה ולפני הניקוי, כדי שההודעה לא תישלח פעמיים
    await processMessage(item.path, item.phone, item.email, {
      tries, when: item.created_at, hungUp: item.hungUp, onSent: () => removeRow(item.path)
    });
    return true;
  } catch (error) {
    console.error('delivery failed, kept for retry:', error.message);
    await db(row(item.path), {
      method: 'PATCH',
      body: JSON.stringify({ locked_until: null, last_error: String(error.message).slice(0, 200) })
    }).catch(console.error);
    return false;
  }
}

// ניסיון חוזר להודעות שנתקעו. כל הודעה ננעלת לפני הטיפול בה.
export async function retryOutbox() {
  try {
    const free = `or=(locked_until.is.null,locked_until.lt.${encodeURIComponent(at(0))})`;
    const due = await db(`outbox?${free}&order=created_at.asc&limit=5`);
    for (const item of due) {
      const mine = await db(`${row(item.path)}&${free}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ locked_until: at(LOCK), attempts: item.attempts + 1 })
      });
      if (mine.length) console.log('retry delivered:', await deliver(mine[0], 1));
    }
    await db(`handled?created_at=lt.${encodeURIComponent(at(-48 * 3600e3))}`, { method: 'DELETE' });
    const late = await db(`outbox?alerted=eq.false&created_at=lt.${encodeURIComponent(at(-24 * 3600e3))}&select=path,attempts,last_error`);
    if (late.length) {
      await mailer.sendMail({
        from: `"TalkMail" <${process.env.MAIL_USER}>`,
        to: process.env.MAIL_USER,
        subject: `טוקמייל: ${late.length} הודעות לא נשלחו כבר יותר מיום`,
        text: `יש ${late.length} הודעות שהמערכת לא מצליחה לשלוח. ההקלטות שמורות בקו, והמערכת ממשיכה לנסות.\n\n` +
          late.map((l) => `קובץ ${l.path}, ${l.attempts} ניסיונות, שגיאה: ${l.last_error || 'לא ידועה'}`).join('\n')
      });
      for (const l of late) await db(row(l.path), { method: 'PATCH', body: JSON.stringify({ alerted: true }) });
    }
  } catch (error) {
    console.error(error);
  }
}
