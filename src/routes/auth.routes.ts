import { Router } from 'express';
import { register, login, refreshToken, getMe, logout } from '../controllers/auth.controller';
import {
  getCaptcha, forgotPassword, resetPassword,
  verifyTwoFactorLogin, resendTwoFactorCode, setupTwoFactor, enableTwoFactor, disableTwoFactor
} from '../controllers/security.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import { authLimiter, codeLimiter } from '../middlewares/rateLimit.middleware';

const router = Router();

// Registro con CAPTCHA
router.get('/captcha', getCaptcha);
router.post('/register', authLimiter, register);

// Login (+ segundo paso si tiene 2FA)
router.post('/login', authLimiter, login);
router.post('/2fa/verify', authLimiter, verifyTwoFactorLogin);
router.post('/2fa/resend', codeLimiter, resendTwoFactorCode);

// Recuperar contraseña por correo o SMS
router.post('/forgot-password', codeLimiter, forgotPassword);
router.post('/reset-password', authLimiter, resetPassword);

// Configurar 2FA (requiere sesión)
router.post('/2fa/setup', authMiddleware, setupTwoFactor);
router.post('/2fa/enable', authMiddleware, enableTwoFactor);
router.post('/2fa/disable', authMiddleware, disableTwoFactor);

router.post('/refresh', refreshToken);
router.post('/logout', authMiddleware, logout);
router.get('/me', authMiddleware, getMe);

export default router;
