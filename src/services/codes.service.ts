import crypto from 'crypto';
import prisma from '../utils/prisma';

export const CODE_TTL_MINUTES = 10;
export const MAX_ATTEMPTS = 5;

export type CodePurpose = 'password_reset' | '2fa_login' | '2fa_setup';

export function generateNumericCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function hashValue(value: string): string {
  const pepper = process.env.JWT_SECRET || '';
  return crypto.createHash('sha256').update(`${value}:${pepper}`).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** Crea un código nuevo (invalida los anteriores del mismo propósito) y lo devuelve en claro para enviarlo. */
export async function createCode(userId: string, purpose: CodePurpose, channel: 'email' | 'sms'): Promise<string> {
  const code = generateNumericCode();
  await prisma.verificationCode.updateMany({
    where: { user_id: userId, purpose, used_at: null },
    data: { used_at: new Date() }
  });
  await prisma.verificationCode.create({
    data: {
      user_id: userId,
      purpose,
      channel,
      code_hash: hashValue(code),
      expires_at: new Date(Date.now() + CODE_TTL_MINUTES * 60_000)
    }
  });
  return code;
}

/** Verifica y consume un código. Máximo 5 intentos por código. */
export async function consumeCode(userId: string, purpose: CodePurpose, code: string): Promise<boolean> {
  const record = await prisma.verificationCode.findFirst({
    where: { user_id: userId, purpose, used_at: null, expires_at: { gt: new Date() } },
    orderBy: { created_at: 'desc' }
  });
  if (!record || record.attempts >= MAX_ATTEMPTS) return false;

  if (!safeEqual(record.code_hash, hashValue(String(code).trim()))) {
    await prisma.verificationCode.update({ where: { id: record.id }, data: { attempts: { increment: 1 } } });
    return false;
  }

  await prisma.verificationCode.update({ where: { id: record.id }, data: { used_at: new Date() } });
  return true;
}
