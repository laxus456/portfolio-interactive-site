// Vercel Function: POST /api/contact sends the contact form to Jan's inbox through Postmark.
// Secrets live only in Vercel environment variables (never in the browser bundle):
//   POSTMARK_SERVER_TOKEN  Postmark server API token
//   CONTACT_TO             the inbox that receives messages (never shown on the page)
//   CONTACT_FROM           a Postmark-verified sender address
// Spam defences: a hidden honeypot field, a minimum fill time, strict length and format checks.

declare const process: { env: Record<string, string | undefined> }; // Node global; declared so the file needs no @types/node

const EMAIL = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[a-z]{2,24}$/i;
const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export async function POST(request: Request): Promise<Response> {
  let data: Record<string, unknown>;
  try { data = await request.json(); } catch { return json(400, { error: 'Invalid request.' }); }

  const name = String(data.name ?? '').trim(), email = String(data.email ?? '').trim(), message = String(data.message ?? '').trim();
  const honeypot = String(data.website ?? ''), elapsed = Number(data.elapsed ?? 0);

  // Bots fill the hidden field or submit instantly: answer as if it worked, send nothing.
  if (honeypot || !Number.isFinite(elapsed) || elapsed < 3000) return json(200, { ok: true });
  if (!name || name.length > 80) return json(400, { error: 'Please add your name (up to 80 characters).' });
  if (!EMAIL.test(email) || email.length > 254) return json(400, { error: 'Please use a valid email address.' });
  if (message.length < 10 || message.length > 2000) return json(400, { error: 'Please write between 10 and 2,000 characters.' });

  const token = process.env.POSTMARK_SERVER_TOKEN, to = process.env.CONTACT_TO, from = process.env.CONTACT_FROM;
  if (!token || !to || !from) return json(503, { error: 'The contact form is not set up yet.' });

  const res = await fetch('https://api.postmarkapp.com/email', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Postmark-Server-Token': token },
    body: JSON.stringify({
      From: from, To: to, ReplyTo: email, MessageStream: 'outbound',
      Subject: `Portfolio message from ${name.replace(/[\r\n]+/g, ' ')}`,
      TextBody: `From: ${name} <${email}>\n\n${message}`,
    }),
  });
  if (!res.ok) return json(502, { error: 'The message could not be sent. Please try again later.' });
  return json(200, { ok: true });
}
