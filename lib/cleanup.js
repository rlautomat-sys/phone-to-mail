import { ImapFlow } from 'imapflow';

const YEMOT = 'https://www.call2all.co.il/ym/api/FileAction?';

async function yemotDelete(path) {
  const r = await fetch(YEMOT + new URLSearchParams({
    token: process.env.YEMOT_TOKEN, action: 'delete', what: 'ivr2:' + path
  }), { signal: AbortSignal.timeout(15000) });
  const data = await r.json().catch(() => ({}));
  return r.ok && data.success === true;
}

// מחיקת ההקלטה מהקו. ימות מעבירים קובץ שנמחק לסל המחזור (Trash), ולכן מנסים למחוק גם משם.
export async function deleteRecording(path) {
  // רק קובץ wav בודד, לעולם לא תיקייה
  if (!/^\/?(?:[\w-]+\/)*[\w-]+\.wav$/i.test(path)) throw new Error('unexpected recording path');
  const clean = '/' + path.replace(/^\//, '');
  if (!await yemotDelete(clean)) throw new Error('yemot delete failed');
  if (/^\/trash\//i.test(clean)) return 'ok';
  if (await yemotDelete('/Trash' + clean)) return 'ok';
  return 'trash-copy-not-confirmed ' + await describeTrash(clean).catch((e) => 'diag-failed:' + e.message);
}

// אבחון זמני: איפה ימות שומרים את העותק שנמחק. רצפי ספרות ארוכים (טלפונים) מוסתרים.
const mask = (s) => String(s).replace(/\d{5,}/g, '#').slice(0, 60);
async function listDir(path) {
  const r = await fetch('https://www.call2all.co.il/ym/api/GetIVR2Dir?' + new URLSearchParams({
    token: process.env.YEMOT_TOKEN, path: 'ivr2:' + path
  }), { signal: AbortSignal.timeout(15000) });
  return r.json();
}
const pattern = (s) => String(s).replace(/\d/g, '9').slice(0, 40);
async function describeTrash(clean) {
  const parts = clean.split('/');
  const stem = parts.pop().replace(/\.wav$/i, '');
  const folder = parts.join('/');
  const lines = [];
  const walk = async (dir, depth) => {
    const list = await listDir(dir).catch(() => ({}));
    const files = list.files || [], dirs = list.dirs || [];
    const wav = files.filter((f) => /\.wav$/i.test(String(f.name)));
    const hit = files.filter((f) => String(f.name).includes(stem)).length;
    lines.push(`${mask(dir)}:wav=${wav.length},hit=${hit},like=${[...new Set(wav.map((f) => pattern(f.name)))].slice(0, 3).join('/')}`);
    if (depth) for (const d of dirs.slice(0, 12)) await walk(`${dir}/${d.name}`, depth - 1);
  };
  await walk('/Trash', 2);
  await walk(folder || '/', 0);
  return `file=${pattern(stem)} ` + lines.slice(0, 30).join(' ; ');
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
    const old = { gmraw: `from:${process.env.MAIL_USER} -to:${process.env.MAIL_USER} filename:message.wav` };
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
export async function cleanup({ path, transcriptId, messageId, recipient }) {
  const names = ['yemot', 'elevenlabs', 'gmail'];
  const results = await Promise.allSettled([
    deleteRecording(path), deleteTranscript(transcriptId), deleteSentMail(messageId, recipient)
  ]);
  const line = results.map((r, i) =>
    `${names[i]}=${r.status === 'fulfilled' ? r.value : 'FAILED(' + (r.reason?.responseText || r.reason?.message) + ')'}`).join(' ');
  (results.some((r) => r.status === 'rejected') ? console.error : console.log)('cleanup:', line);
}
