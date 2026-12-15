import svgCaptcha from 'svg-captcha';
import prisma from '../utils/prisma';
import { hashValue, safeEqual } from './codes.service';

const CAPTCHA_TTL_MINUTES = 5;

/** Genera un CAPTCHA de imagen (SVG). La respuesta solo se guarda hasheada. */
export async function createCaptcha(): Promise<{ captcha_id: string; svg: string; expires_in: number }> {
  const captcha = svgCaptcha.create({
    size: 5,
    noise: 3,
    color: true,
    ignoreChars: '0oO1ilI',
    background: '#ffffff',
    width: 160,
    height: 60
  });

  // limpieza de captchas vencidos
  await prisma.captcha.deleteMany({ where: { expires_at: { lt: new Date() } } });

  const record = await prisma.captcha.create({
    data: {
      answer_hash: hashValue(captcha.text.toLowerCase()),
      expires_at: new Date(Date.now() + CAPTCHA_TTL_MINUTES * 60_000)
    }
  });

  return { captcha_id: record.id, svg: captcha.data, expires_in: CAPTCHA_TTL_MINUTES * 60 };
}

/** Valida el CAPTCHA y lo elimina (un solo uso, aunque falle). */
export async function verifyCaptcha(captchaId?: string, answer?: string): Promise<boolean> {
  if (!captchaId || !answer) return false;
  const record = await prisma.captcha.findUnique({ where: { id: String(captchaId) } });
  if (!record) return false;
  await prisma.captcha.delete({ where: { id: record.id } }).catch(() => undefined);
  if (record.expires_at < new Date()) return false;
  return safeEqual(record.answer_hash, hashValue(String(answer).trim().toLowerCase()));
}
