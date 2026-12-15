import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import QRCode from 'qrcode';
import { authenticator } from 'otplib';
import { User } from '@prisma/client';
import prisma from '../utils/prisma';
import { AuthRequest } from '../middlewares/auth.middleware';
import { generateAccessToken, generateRefreshToken, verifyTwoFactorToken } from '../utils/jwt';
import { createCaptcha } from '../services/captcha.service';
import { createCode, consumeCode } from '../services/codes.service';
import { sendCode, Channel } from '../services/notifier.service';

authenticator.options = { window: 1 }; // tolera ±30 s de desfase del reloj

const APP_NAME = () => process.env.APP_NAME || 'ScanEat';
const serverError = (res: Response, e?: unknown) => {
  if (e) console.error(e);
  res.status(500).json({ error: 'SERVER_ERROR', message: 'Error del servidor. Intenta de nuevo.' });
};

const maskEmail = (email: string) => {
  const [name, domain] = email.split('@');
  return `${name.slice(0, 2)}${'*'.repeat(Math.max(name.length - 2, 1))}@${domain}`;
};
const maskPhone = (phone: string) => `${phone.slice(0, 3)}****${phone.slice(-3)}`;

const destinationFor = (user: User, channel: Channel) => (channel === 'sms' ? user.phone : user.email);
const maskFor = (user: User, channel: Channel) =>
  channel === 'sms' ? maskPhone(user.phone || '') : maskEmail(user.email);

// ───────────────────────── CAPTCHA ─────────────────────────

/** GET /auth/captcha → { captcha_id, svg, expires_in } */
export const getCaptcha = async (_req: Request, res: Response): Promise<void> => {
  try {
    res.status(200).json(await createCaptcha());
  } catch (e) {
    serverError(res, e);
  }
};

// ─────────────────── RECUPERAR CONTRASEÑA ───────────────────

/** POST /auth/forgot-password  { email } o { phone } */
export const forgotPassword = async (req: Request, res: Response): Promise<void> => {
  const { email, phone } = req.body;
  if (!email && !phone) {
    res.status(422).json({ error: 'VALIDATION_ERROR', message: 'Escribe tu correo o tu número de celular' });
    return;
  }

  const channel: Channel = phone ? 'sms' : 'email';
  // Respuesta genérica para no revelar si la cuenta existe
  const generic = {
    message: channel === 'sms'
      ? 'Si el número está registrado, te enviamos un código por SMS.'
      : 'Si el correo está registrado, te enviamos un código de recuperación.',
    channel,
    expires_in: 600
  };

  try {
    const user = await prisma.user.findUnique({ where: phone ? { phone: String(phone) } : { email: String(email) } });
    if (user && user.password_hash) {
      const code = await createCode(user.id, 'password_reset', channel);
      await sendCode(channel, destinationFor(user, channel)!, code, 'password_reset').catch(e => console.error(e));
    }
    res.status(200).json(generic);
  } catch (e) {
    serverError(res, e);
  }
};

/** POST /auth/reset-password  { email | phone, code, new_password } */
export const resetPassword = async (req: Request, res: Response): Promise<void> => {
  const { email, phone, code, new_password } = req.body;

  if ((!email && !phone) || !code || !new_password) {
    res.status(422).json({ error: 'VALIDATION_ERROR', message: 'Correo o teléfono, código y nueva contraseña son requeridos' });
    return;
  }
  if (String(new_password).length < 8) {
    res.status(422).json({ error: 'VALIDATION_ERROR', message: 'La contraseña debe tener al menos 8 caracteres', field: 'new_password' });
    return;
  }

  try {
    const user = await prisma.user.findUnique({ where: phone ? { phone: String(phone) } : { email: String(email) } });
    if (!user || !(await consumeCode(user.id, 'password_reset', String(code)))) {
      res.status(400).json({ error: 'INVALID_CODE', message: 'El código es incorrecto o ya venció.' });
      return;
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { password_hash: await bcrypt.hash(String(new_password), 10) }
    });
    res.status(200).json({ message: 'Contraseña actualizada. Ya puedes iniciar sesión.' });
  } catch (e) {
    serverError(res, e);
  }
};

// ─────────────────── VERIFICACIÓN EN 2 PASOS ───────────────────

/** Se llama desde login cuando el usuario tiene 2FA activo. Envía el código si el método es email/sms. */
export async function startTwoFactorChallenge(user: User): Promise<{ method: string; destination?: string }> {
  const method = user.two_factor_method!;
  if (method === 'totp') return { method };

  const channel = method as Channel;
  const code = await createCode(user.id, '2fa_login', channel);
  await sendCode(channel, destinationFor(user, channel)!, code, '2fa_login').catch(e => console.error(e));
  return { method, destination: maskFor(user, channel) };
}

/** POST /auth/2fa/verify  { temp_token, code } → access_token + refresh_token */
export const verifyTwoFactorLogin = async (req: Request, res: Response): Promise<void> => {
  const { temp_token, code } = req.body;
  if (!temp_token || !code) {
    res.status(422).json({ error: 'VALIDATION_ERROR', message: 'temp_token y código son requeridos' });
    return;
  }

  let userId: string;
  try {
    userId = verifyTwoFactorToken(String(temp_token)).userId;
  } catch {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'La verificación expiró. Inicia sesión de nuevo.' });
    return;
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.two_factor_enabled) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Inicia sesión de nuevo.' });
      return;
    }

    const valid = user.two_factor_method === 'totp'
      ? !!user.totp_secret && authenticator.check(String(code).trim(), user.totp_secret)
      : await consumeCode(user.id, '2fa_login', String(code));

    if (!valid) {
      res.status(400).json({ error: 'INVALID_CODE', message: 'El código es incorrecto o ya venció.' });
      return;
    }

    res.status(200).json({
      access_token: generateAccessToken(user.id),
      refresh_token: generateRefreshToken(user.id),
      user: { id: user.id, email: user.email, full_name: user.full_name }
    });
  } catch (e) {
    serverError(res, e);
  }
};

/** POST /auth/2fa/resend  { temp_token }  (solo email/sms) */
export const resendTwoFactorCode = async (req: Request, res: Response): Promise<void> => {
  try {
    const { userId } = verifyTwoFactorToken(String(req.body.temp_token || ''));
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.two_factor_enabled || user.two_factor_method === 'totp') {
      res.status(400).json({ error: 'NOT_APPLICABLE', message: 'Usa el código de tu app autenticadora.' });
      return;
    }
    res.status(200).json({ message: 'Código reenviado', ...(await startTwoFactorChallenge(user)) });
  } catch {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'La verificación expiró. Inicia sesión de nuevo.' });
  }
};

/**
 * POST /auth/2fa/setup  (requiere sesión)  { method: 'totp' | 'email' | 'sms' }
 * totp  → devuelve secreto y QR para Google Authenticator / Authy
 * email/sms → envía un código para confirmar
 */
export const setupTwoFactor = async (req: AuthRequest, res: Response): Promise<void> => {
  const method = String(req.body.method || 'totp');
  if (!['totp', 'email', 'sms'].includes(method)) {
    res.status(422).json({ error: 'VALIDATION_ERROR', message: "Método inválido. Usa 'totp', 'email' o 'sms'" });
    return;
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    if (!user) {
      res.status(404).json({ error: 'USER_NOT_FOUND', message: 'Usuario no encontrado' });
      return;
    }
    if (user.two_factor_enabled) {
      res.status(409).json({ error: 'CONFLICT', message: 'La verificación en 2 pasos ya está activa. Desactívala primero para cambiar de método.' });
      return;
    }

    if (method === 'totp') {
      const secret = authenticator.generateSecret();
      await prisma.user.update({ where: { id: user.id }, data: { totp_secret: secret } });
      const otpauth_url = authenticator.keyuri(user.email, APP_NAME(), secret);
      res.status(200).json({
        method,
        secret,
        otpauth_url,
        qr_code: await QRCode.toDataURL(otpauth_url),
        message: 'Escanea el QR con Google Authenticator y envía el código de 6 dígitos a /auth/2fa/enable'
      });
      return;
    }

    if (method === 'sms' && !user.phone) {
      res.status(422).json({ error: 'VALIDATION_ERROR', message: 'Primero registra tu número de celular en tu perfil.' });
      return;
    }

    const channel = method as Channel;
    const code = await createCode(user.id, '2fa_setup', channel);
    await sendCode(channel, destinationFor(user, channel)!, code, '2fa_login');
    res.status(200).json({ method, destination: maskFor(user, channel), message: 'Te enviamos un código. Envíalo a /auth/2fa/enable' });
  } catch (e) {
    serverError(res, e);
  }
};

/** POST /auth/2fa/enable  (requiere sesión)  { method, code } */
export const enableTwoFactor = async (req: AuthRequest, res: Response): Promise<void> => {
  const method = String(req.body.method || 'totp');
  const code = String(req.body.code || '').trim();
  if (!code || !['totp', 'email', 'sms'].includes(method)) {
    res.status(422).json({ error: 'VALIDATION_ERROR', message: 'Método y código son requeridos' });
    return;
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    if (!user) {
      res.status(404).json({ error: 'USER_NOT_FOUND', message: 'Usuario no encontrado' });
      return;
    }

    const valid = method === 'totp'
      ? !!user.totp_secret && authenticator.check(code, user.totp_secret)
      : await consumeCode(user.id, '2fa_setup', code);

    if (!valid) {
      res.status(400).json({ error: 'INVALID_CODE', message: 'El código es incorrecto o ya venció.' });
      return;
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        two_factor_enabled: true,
        two_factor_method: method,
        ...(method !== 'totp' && { totp_secret: null })
      }
    });
    res.status(200).json({ message: 'Verificación en 2 pasos activada', two_factor_enabled: true, method });
  } catch (e) {
    serverError(res, e);
  }
};

/** POST /auth/2fa/disable  (requiere sesión)  { password, code? }  — code obligatorio si el método es totp */
export const disableTwoFactor = async (req: AuthRequest, res: Response): Promise<void> => {
  const { password, code } = req.body;
  if (!password) {
    res.status(422).json({ error: 'VALIDATION_ERROR', message: 'Tu contraseña es requerida' });
    return;
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    if (!user || !user.password_hash || !(await bcrypt.compare(String(password), user.password_hash))) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Contraseña incorrecta' });
      return;
    }
    if (user.two_factor_method === 'totp' && !(user.totp_secret && authenticator.check(String(code || '').trim(), user.totp_secret))) {
      res.status(400).json({ error: 'INVALID_CODE', message: 'Código de la app autenticadora incorrecto' });
      return;
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { two_factor_enabled: false, two_factor_method: null, totp_secret: null }
    });
    res.status(200).json({ message: 'Verificación en 2 pasos desactivada', two_factor_enabled: false });
  } catch (e) {
    serverError(res, e);
  }
};
