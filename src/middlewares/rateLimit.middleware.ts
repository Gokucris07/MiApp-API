import { rateLimit } from 'express-rate-limit';

const message = (msg: string) => ({ error: 'TOO_MANY_REQUESTS', message: msg });

// Login / registro: 20 intentos cada 15 min por IP
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: message('Demasiados intentos. Espera unos minutos e intenta de nuevo.')
});

// Envío de códigos (recuperar contraseña, reenviar 2FA): 5 cada 15 min por IP
export const codeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: message('Has solicitado demasiados códigos. Espera unos minutos.')
});
