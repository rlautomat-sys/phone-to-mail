import { ImapFlow } from 'imapflow';

const YEMOT = 'https://www.call2all.co.il/ym/api/FileAction?';

async function yemotDelete(path) {
  const r = await fetch(YEMOT + new URLSearchParams({
    token: process.env.YEMOT_TOKEN, action: 'delete', what: 'ivr2:' + path
  }), { signal: AbortSignal.timeout(15000) });
  const data = await r.json().catch(() => ({}));
  return r.ok && data.success === true;
}

async function listWav(path) {
  const r = await fetch('https://www.call2all.co.il/ym/api/GetIVR2Dir?' + new URLSearchParams({
    token: process.env.YEMOT_TOKEN, path: 'ivr2:' + path
  }), { signal: AbortSignal.timeout(20000) });
  const files = (await r.json()).files || [];
  return files.filter((f) => /^[\w-]+\.wav$/i.test(String(f.name)));
}

// מוחק קבצי wav בודדים בלבד, ארבעה במקביל. מחזיר כמה נמחקו מתוך כמה.
async function deleteAll(folder, names) {
  const queue = names.slice(0, 250);
  const total = queue.length;
  let done = 0;
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let name = queue.shift(); name; name = queue.shift())
      if (await yemotDelete(`${folder}/${name}`).catch(() => false)) done++;
  }));
  return `${done}/${total}`;
}

// סל המחזור משותף לכל הקו, ולכן נמחקים ממנו רק עותקים של ההקלטות שלנו:
// ב-ApiRecord לפי מספר הטלפון שבשם הקובץ, וב-Delete רק קבצים שנוספו בעקבות המחיקה שלנו.
const BIN = '/Trash/Delete';
const binNames = async () => new Set((await listWav(BIN)).map((f) => f.name));
async function deleteOurCopies(before, phone) {
  const digits = String(phone || '').replace(/\D/g, '').replace(/^0/, '');
  const api = digits.length >= 8
    ? (await listWav('/Trash/ApiRecord')).map((f) => f.name).filter((n) => new RegExp(`(^|\\D)(0|972)?${digits}(\\D|$)`).test(n)) : [];
  const a = await deleteAll('/Trash/ApiRecord', api);
  const added = [...await binNames()].filter((n) => !before.has(n));
  return `ApiRecord=${a} Delete=${await deleteAll(BIN, added)} bin-untouched=${before.size}`;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitingPaths() {
  const r = await fetch(process.env.SUPABASE_URL + '/rest/v1/outbox?select=path', {
    headers: { apikey: process.env.SUPABASE_KEY }, signal: AbortSignal.timeout(10000)
  });
  if (!r.ok) throw new Error('waiting list unavailable');
  return new Set((await r.json()).map((x) => '/' + x.path.replace(/^\//, '')));
}

// מחיקת ההקלטה מהקו, ואחריה ניקוי הקלטות ישנות שנשארו בשלוחה ובסל המחזור
export async function deleteRecording(path, phone) {
  // רק קובץ wav בודד, לעולם לא תיקייה
  if (!/^\/?(?:[\w-]+\/)*[\w-]+\.wav$/i.test(path)) throw new Error('unexpected recording path');
  const clean = '/' + path.replace(/^\//, '');
  const before = await binNames();
  if (!await yemotDelete(clean)) throw new Error('yemot delete failed');

  const folder = clean.slice(0, clean.lastIndexOf('/'));
  let old = '';
  // רק בתיקיית שלוחה ממוספרת, ורק קבצים ששמם שלוש ספרות ומעלה (הקלטות)
  if (/^(\/\d+)+$/.test(folder)) {
    const recordings = async () => (await listWav(folder)).filter((f) => /^\d{3,}\.wav$/i.test(f.name));
    const seen = new Map((await recordings()).map((f) => [f.name, JSON.stringify(f)]));
    if (seen.size) {
      // המתנה, כדי לא למחוק הקלטה של שיחה אחרת שנמצאת בשליחה ברגע זה
      await wait(Number(process.env.PURGE_WAIT_MS || 90000));
      // הקלטות שעוד לא נשלחו נשארות בקו. אם אי אפשר לבדוק מה ממתין, לא מוחקים כלום.
      const waiting = await waitingPaths();
      const same = (await recordings()).filter((f) =>
        seen.get(f.name) === JSON.stringify(f) && !waiting.has(`${folder}/${f.name}`));
      old = ` old=${await deleteAll(folder, same.map((f) => f.name))}`;
    }
  }
  return `ok${old} ${await deleteOurCopies(before, phone)}`;
}

export async function deleteTranscript(id) {
  if (!id) return 'no-id';
  const r = await fetch('https://api.elevenlabs.io/v1/speech-to-text/transcripts/' + encodeURIComponent(id), {
    method: 'DELETE',
    headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY },
    signal: AbortSignal.timeout(15000)
  });
  // 404 = לא נשמר תמלול מלכתחילה
  if (!r.ok && r.status !== 404) throw new Error('elevenlabs delete failed: ' + r.status);
  return r.ok ? 'ok' : 'not-stored';
}

const normal = (mail) => {
  const [name, domain] = String(mail).trim().toLowerCase().split('@');
  return domain === 'gmail.com' ? name.split('+')[0].replace(/\./g, '') + '@gmail.com' : `${name}@${domain}`;
};

// מחיקה סופית של המייל הבודד שנשלח, לפי המזהה הייחודי שלו: "נשלח" -> אשפה -> מחיקה מהאשפה
export async function deleteSentMail(messageId, recipient) {
  if (!messageId) throw new Error('no message id');
  // אם ההודעה נשלחה לתיבת טוקמייל עצמה, מחיקה תמחק גם את העותק שהתקבל
  const own = normal(recipient) === normal(process.env.MAIL_USER);
  const client = new ImapFlow({
    host: 'imap.gmail.com', port: 993, secure: true, logger: false,
    auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_PASS }
  });
  client.on('error', () => {});
  await client.connect();
  try {
    const boxes = await client.list();
    const sent = boxes.find((b) => b.specialUse === '\\Sent')?.path;
    const trash = boxes.find((b) => b.specialUse === '\\Trash')?.path;
    if (!sent || !trash) throw new Error('sent/trash folder not found');
    const query = { header: { 'message-id': messageId } };

    let found = own;
    for (let i = 0; i < 5 && !found; i++) {
      if (i) await new Promise((r) => setTimeout(r, 3000));
      await client.mailboxOpen(sent);
      const uids = await client.search(query, { uid: true });
      if (uids && uids.length === 1) {
        if (!await client.messageMove(uids, trash, { uid: true })) throw new Error('move to trash failed');
        found = true;
      }
    }

    // שאריות: כל הודעה מוקלטת שנשארה ב"נשלח", לפי שם הקובץ המצורף. מיילים אחרים לא נכללים.
    const old = { gmraw: `from:${process.env.MAIL_USER} -to:${process.env.MAIL_USER} (filename:message.wav OR (filename:TalkMail filename:wav))` };
    await client.mailboxOpen(sent);
    const left = (await client.search(old, { uid: true }) || []).slice(0, 200);
    if (left.length && !await client.messageMove(left, trash, { uid: true })) throw new Error('old mails move failed');

    await client.mailboxOpen(trash);
    const inTrash = (await client.search(old, { uid: true }) || []).slice(0, 400);
    if (inTrash.length && !await client.messageDelete(inTrash, { uid: true })) throw new Error('trash delete failed');
    // ההודעה הנוכחית, למקרה שאינדקס החיפוש של ג'ימייל עוד לא כולל אותה
    const mine = own ? [] : await client.search(query, { uid: true }) || [];
    if (mine.length && !await client.messageDelete(mine, { uid: true })) throw new Error('trash delete failed');

    if (!found && !left.length) throw new Error('sent mail not found');
    return `ok old-moved=${left.length} trash-deleted=${inTrash.length + mine.length}${own ? ' own-kept' : ''}`;
  } finally {
    await client.logout().catch(() => client.close());
  }
}

// כל מחיקה עצמאית: כשל באחת לא עוצר את האחרות. ביומן נרשמת רק תוצאה, בלי תוכן ובלי פרטים אישיים.
export async function cleanup({ path, phone, transcriptId, messageId, recipient }) {
  const names = ['yemot', 'elevenlabs', 'gmail'];
  const results = await Promise.allSettled([
    deleteRecording(path, phone), deleteTranscript(transcriptId), deleteSentMail(messageId, recipient)
  ]);
  const line = results.map((r, i) =>
    `${names[i]}=${r.status === 'fulfilled' ? r.value : 'FAILED(' + (r.reason?.responseText || r.reason?.message) + ')'}`).join(' ');
  (results.some((r) => r.status === 'rejected') ? console.error : console.log)('cleanup:', line);
}
