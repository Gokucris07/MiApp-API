 import jwt from 'jsonwebtoken';

const ACCESS_SECRET = process.env.JWT_SECRET!;
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET!;

export const generateAccessToken = (userId: string): string => {
  return jwt.sign({ userId }, ACCESS_SECRET, { expiresIn: '15m' });
};

export const generateRefreshToken = (userId: string): string => {
  return jwt.sign({ userId }, REFRESH_SECRET, { expiresIn: '30d' });
};

export const verifyAccessToken = (token: string): { userId: string } => {
  return jwt.verify(token, ACCESS_SECRET) as { userId: string };
};

export const verifyRefreshToken = (token: string): { userId: string } => {
  return jwt.verify(token, REFRESH_SECRET) as { userId: string };
};

// Token temporal para el segundo paso del login (2FA).
// Usa un secreto distinto para que NO sirva como access token.
const TWO_FA_SECRET = () => `${process.env.JWT_SECRET}::2fa`;

export const generateTwoFactorToken = (userId: string): string => {
  return jwt.sign({ userId, stage: '2fa' }, TWO_FA_SECRET(), { expiresIn: '10m' });
};

export const verifyTwoFactorToken = (token: string): { userId: string } => {
  const decoded = jwt.verify(token, TWO_FA_SECRET()) as { userId: string; stage?: string };
  if (decoded.stage !== '2fa') throw new Error('Token inválido');
  return { userId: decoded.userId };
};
