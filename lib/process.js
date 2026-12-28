import nodemailer from 'nodemailer';

const mailer = nodemailer.createTransport({
  service: 'gmail',
  auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_PASS }
});

export async function processMessage(path, phone, email) {
  const url = 'https://www.call2all.co.il/ym/api/DownloadFile?' +
    new URLSearchParams({ token: process.env.YEMOT_TOKEN, path: 'ivr2:' + path });
  const res = await fetch(url);
  if (!res.ok) throw new Error('download failed');
  const buffer = Buffer.from(await res.arrayBuffer());

  let text = '';
  try {
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: 'audio/wav' }), 'message.wav');
    form.append('model_id', 'scribe_v2');
    form.append('language_code', 'he');
    const tr = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
      method: 'POST',
      headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY },
      body: form
    });
    if (!tr.ok) throw new Error('transcription failed: ' + await tr.text());
    text = String((await tr.json()).text || '').trim();
  } catch (error) {
    console.error(error);
  }
  if (!text) text = '(לא ניתן היה לתמלל את ההודעה, ההקלטה מצורפת)';

  await mailer.sendMail({
    from: `"TalkMail" <${process.env.MAIL_USER}>`,
    to: email,
    subject: `הודעה קולית מהמספר ${phone}`,
    text,
    attachments: [{ filename: 'message.wav', content: buffer }]
  });
}
