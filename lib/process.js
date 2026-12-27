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
  const audio = await res.blob();

  const form = new FormData();
  form.append('file', audio, 'message.wav');
    form.append('model', 'whisper-large-v3');
  form.append('language', 'he');
    form.append('temperature', '0');
  form.append('prompt', 'הודעה קולית בעברית, בשיחת טלפון.');
    const tr = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },    body: form
  });
  if (!tr.ok) throw new Error('transcription failed');
  const { text } = await tr.json();
  
  await mailer.sendMail({
    from: '"TalkMail" <' + process.env.MAIL_USER + '>',
    to: email,
   subject: `הודעה חדשה מ-TalkMail | ${phone}`,
    text,
    attachments: [{ filename: 'message.wav',
      content: Buffer.from(await audio.arrayBuffer()) }]
  });
}
