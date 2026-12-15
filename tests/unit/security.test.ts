// Pruebas de los flujos de seguridad (CAPTCHA, recuperación de contraseña y 2FA)
// con una base de datos falsa en memoria: no necesitan conexión a Neon.
process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';

import express from 'express';
import request from 'supertest';
import { authenticator } from 'otplib';

// ── Base de datos falsa ──────────────────────────────────────
type Row = Record<string, any>;
const db: Record<string, Row[]> = { user: [], verificationCode: [], captcha: [] };
let seq = 0;

const matches = (row: Row, where: Row = {}): boolean =>
  Object.entries(where).every(([k, v]) => {
    if (k === 'NOT') return !matches(row, v);
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('gt' in v) return row[k] > v.gt;
      if ('lt' in v) return row[k] < v.lt;
    }
    return (row[k] ?? null) === v;
  });

const applyData = (row: Row, data: Row) => {
  for (const [k, v] of Object.entries(data)) {
    row[k] = v && typeof v === 'object' && 'increment' in v ? (row[k] || 0) + v.increment : v;
  }
  return row;
};

const model = (name: string, defaults: () => Row) => ({
  findUnique: async ({ where }: any) => db[name].find(r => matches(r, where)) || null,
  findFirst: async ({ where, orderBy }: any) => {
    const rows = db[name].filter(r => matches(r, where));
    if (orderBy?.created_at === 'desc') rows.sort((a, b) => b._seq - a._seq);
    return rows[0] || null;
  },
  create: async ({ data }: any) => {
    const row = { id: `id-${++seq}`, _seq: seq, created_at: new Date(), ...defaults(), ...data };
    db[name].push(row);
    return row;
  },
  update: async ({ where, data }: any) => applyData(db[name].find(r => matches(r, where))!, data),
  updateMany: async ({ where, data }: any) => {
    const rows = db[name].filter(r => matches(r, where));
    rows.forEach(r => applyData(r, data));
    return { count: rows.length };
  },
  delete: async ({ where }: any) => {
    const i = db[name].findIndex(r => matches(r, where));
    return db[name].splice(i, 1)[0];
  },
  deleteMany: async ({ where }: any) => {
    const before = db[name].length;
    db[name] = db[name].filter(r => !matches(r, where));
    return { count: before - db[name].length };
  }
});

jest.mock('../../src/utils/prisma', () => ({
  __esModule: true,
  default: {
    user: model('user', () => ({ two_factor_enabled: false, two_factor_method: null, totp_secret: null, phone: null })),
    verificationCode: model('verificationCode', () => ({ attempts: 0, used_at: null })),
    captcha: model('captcha', () => ({}))
  }
}));

// Captura los códigos "enviados" en lugar de mandarlos
const sent: { channel: string; to: string; code: string }[] = [];
jest.mock('../../src/services/notifier.service', () => ({
  sendCode: async (channel: string, to: string, code: string) => { sent.push({ channel, to, code }); return true; }
}));

// Captura el texto del CAPTCHA generado
let lastCaptchaText = '';
jest.mock('svg-captcha', () => {
  const real = jest.requireActual('svg-captcha');
  return { __esModule: true, default: { create: (o: any) => { const c = real.create(o); lastCaptchaText = c.text; return c; } } };
});

// eslint-disable-next-line @typescript-eslint/no-var-requires
const authRoutes = require('../../src/routes/auth.routes').default;
const app = express();
app.use(express.json());
app.use('/auth', authRoutes);

const lastCode = () => sent[sent.length - 1].code;
const USER = { email: 'cris@test.com', password: 'Secreta123', full_name: 'Cris', phone: '+526671234567' };

describe('CAPTCHA en registro', () => {
  test('rechaza registro sin CAPTCHA', async () => {
    const res = await request(app).post('/auth/register').send(USER);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('CAPTCHA_INVALID');
  });

  test('rechaza CAPTCHA incorrecto y no se puede reusar', async () => {
    const cap = await request(app).get('/auth/captcha');
    expect(cap.body.svg).toContain('<svg');
    const bad = await request(app).post('/auth/register').send({ ...USER, captcha_id: cap.body.captcha_id, captcha_answer: 'zzzzz' });
    expect(bad.status).toBe(400);
    const reuse = await request(app).post('/auth/register').send({ ...USER, captcha_id: cap.body.captcha_id, captcha_answer: lastCaptchaText });
    expect(reuse.status).toBe(400);
  });

  test('registra con CAPTCHA correcto (sin importar mayúsculas)', async () => {
    const cap = await request(app).get('/auth/captcha');
    const res = await request(app).post('/auth/register')
      .send({ ...USER, captcha_id: cap.body.captcha_id, captcha_answer: lastCaptchaText.toUpperCase() });
    expect(res.status).toBe(201);
    expect(res.body.access_token).toBeDefined();
    expect(res.body.user.phone).toBe(USER.phone);
  });
});

describe('Recuperar contraseña', () => {
  test('por correo', async () => {
    const f = await request(app).post('/auth/forgot-password').send({ email: USER.email });
    expect(f.status).toBe(200);
    expect(sent[sent.length - 1]).toMatchObject({ channel: 'email', to: USER.email });

    const wrong = await request(app).post('/auth/reset-password').send({ email: USER.email, code: '000000', new_password: 'NuevaClave1' });
    expect(wrong.status).toBe(400);

    const ok = await request(app).post('/auth/reset-password').send({ email: USER.email, code: lastCode(), new_password: 'NuevaClave1' });
    expect(ok.status).toBe(200);

    const reuse = await request(app).post('/auth/reset-password').send({ email: USER.email, code: lastCode(), new_password: 'OtraClave1' });
    expect(reuse.status).toBe(400);

    const login = await request(app).post('/auth/login').send({ email: USER.email, password: 'NuevaClave1' });
    expect(login.status).toBe(200);
    USER.password = 'NuevaClave1';
  });

  test('por SMS', async () => {
    await request(app).post('/auth/forgot-password').send({ phone: USER.phone });
    expect(sent[sent.length - 1]).toMatchObject({ channel: 'sms', to: USER.phone });
    const ok = await request(app).post('/auth/reset-password').send({ phone: USER.phone, code: lastCode(), new_password: 'ClaveSms123' });
    expect(ok.status).toBe(200);
    USER.password = 'ClaveSms123';
  });

  test('no revela si el correo existe', async () => {
    const before = sent.length;
    const res = await request(app).post('/auth/forgot-password').send({ email: 'nadie@test.com' });
    expect(res.status).toBe(200);
    expect(sent.length).toBe(before);
  });
});

describe('Verificación en 2 pasos', () => {
  let access = '';

  beforeAll(async () => {
    const login = await request(app).post('/auth/login').send({ email: USER.email, password: USER.password });
    access = login.body.access_token;
  });

  test('TOTP (Google Authenticator): activar, login en 2 pasos y desactivar', async () => {
    const setup = await request(app).post('/auth/2fa/setup').set('Authorization', `Bearer ${access}`).send({ method: 'totp' });
    expect(setup.status).toBe(200);
    expect(setup.body.qr_code).toMatch(/^data:image\/png;base64,/);

    const enable = await request(app).post('/auth/2fa/enable').set('Authorization', `Bearer ${access}`)
      .send({ method: 'totp', code: authenticator.generate(setup.body.secret) });
    expect(enable.status).toBe(200);

    const step1 = await request(app).post('/auth/login').send({ email: USER.email, password: USER.password });
    expect(step1.body.requires_2fa).toBe(true);
    expect(step1.body.access_token).toBeUndefined();

    // el token temporal NO sirve como sesión
    const me = await request(app).get('/auth/me').set('Authorization', `Bearer ${step1.body.temp_token}`);
    expect(me.status).toBe(401);

    const bad = await request(app).post('/auth/2fa/verify').send({ temp_token: step1.body.temp_token, code: '123456' });
    expect(bad.status).toBe(400);

    const step2 = await request(app).post('/auth/2fa/verify')
      .send({ temp_token: step1.body.temp_token, code: authenticator.generate(setup.body.secret) });
    expect(step2.status).toBe(200);
    expect(step2.body.access_token).toBeDefined();

    const off = await request(app).post('/auth/2fa/disable').set('Authorization', `Bearer ${access}`)
      .send({ password: USER.password, code: authenticator.generate(setup.body.secret) });
    expect(off.status).toBe(200);
  });

  test('por correo: activar y login en 2 pasos', async () => {
    await request(app).post('/auth/2fa/setup').set('Authorization', `Bearer ${access}`).send({ method: 'email' });
    const enable = await request(app).post('/auth/2fa/enable').set('Authorization', `Bearer ${access}`)
      .send({ method: 'email', code: lastCode() });
    expect(enable.status).toBe(200);

    const step1 = await request(app).post('/auth/login').send({ email: USER.email, password: USER.password });
    expect(step1.body).toMatchObject({ requires_2fa: true, method: 'email' });
    expect(step1.body.destination).toContain('*');

    const step2 = await request(app).post('/auth/2fa/verify').send({ temp_token: step1.body.temp_token, code: lastCode() });
    expect(step2.status).toBe(200);
    expect(step2.body.refresh_token).toBeDefined();
  });
});
