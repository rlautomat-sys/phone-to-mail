import { waitUntil } from '@vercel/functions';
import { processMessage } from '../lib/process.js';

const users = { '0527680905': 'rlayosh@gmail.com' };

export default function handler(req, res) {
  const { ApiPhone, rec, hangup } = req.query;
  const reply = (text) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(text);
  };

  const email = users[ApiPhone];
  if (!email) return reply('id_list_message=t-המספר אינו רשום במערכת');

  if (!rec) {
    if (hangup === 'yes') return reply('ok');
    return reply('read=t-נא להקליט את ההודעה=rec,no,record');
  }

  if (hangup !== 'yes') {
    waitUntil(processMessage(rec, ApiPhone, email).catch(console.error));
  }
  return reply('id_list_message=t-ההודעה התקבלה');
}
