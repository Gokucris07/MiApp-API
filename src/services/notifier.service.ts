// Envío de correos (Brevo, por HTTPS) y SMS (Twilio, por HTTPS).
// Render (plan gratis) bloquea los puertos SMTP, por eso se usa API HTTP y no nodemailer.
// Si no hay credenciales configuradas, el mensaje se imprime en los logs (modo demo).

const APP_NAME = () => process.env.APP_NAME || 'ScanEat';

export type Channel = 'email' | 'sms';

export async function sendEmail(to: string, subject: string, text: string, html?: string): Promise<boolean> {
  const apiKey = process.env.BREVO_API_KEY;
  const from = process.env.MAIL_FROM;

  if (!apiKey || !from) {
    console.log(`📧 [DEMO] Email a ${to} | ${subject} | ${text}`);
    return false;
  }

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: APP_NAME(), email: from },
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html || `<p>${text}</p>`
    })
  });

  if (!res.ok) {
    console.error('❌ Error enviando email:', res.status, await res.text());
    throw new Error('EMAIL_SEND_FAILED');
  }
  return true;
}

export async function sendSms(to: string, body: string): Promise<boolean> {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;

  if (!sid || !token || !from) {
    console.log(`📱 [DEMO] SMS a ${to} | ${body}`);
    return false;
  }

  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: {
      authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'),
      'content-type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ From: from, To: to, Body: body }).toString()
  });

  if (!res.ok) {
    console.error('❌ Error enviando SMS:', res.status, await res.text());
    throw new Error('SMS_SEND_FAILED');
  }
  return true;
}

export async function sendCode(channel: Channel, destination: string, code: string, purpose: string): Promise<boolean> {
  const what = purpose === 'password_reset' ? 'recuperar tu contraseña' : 'verificar tu inicio de sesión';
  const text = `Tu código de ${APP_NAME()} para ${what} es: ${code}. Vence en 10 minutos. Si no fuiste tú, ignora este mensaje.`;

  if (channel === 'sms') return sendSms(destination, text);

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:420px;margin:auto">
      <h2 style="color:#e85d04">${APP_NAME()}</h2>
      <p>Tu código para ${what} es:</p>
      <p style="font-size:32px;letter-spacing:8px;font-weight:bold">${code}</p>
      <p style="color:#666">Vence en 10 minutos. Si no fuiste tú, ignora este correo.</p>
    </div>`;
  return sendEmail(destination, `${APP_NAME()} - Código de verificación`, text, html);
}
