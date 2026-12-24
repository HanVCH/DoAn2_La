import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { readConfig } from '../../BackEnd/config.js';
import { createMailer } from '../../BackEnd/services/mailer.js';
import { otpHash } from '../../BackEnd/services/onboarding.js';
import { startFixture, createClient, register, account, lastResetToken } from '../support/fixture.mjs';

const readOtp = (f, email = account.email) => f.messages.filter(m => m.to.includes(email))
  .map(m => m.text.match(/Mã xác thực email tài khoản LÁ: (\d{6})/)).filter(Boolean).at(-1)?.[1];
const send = f => f.client.post('/api/onboarding/verification/send', { channel: 'email', email: 'attacker@example.com' });
const confirm = (f, challengeId, otp) => f.client.post('/api/onboarding/verification/confirm', { challengeId, otp });
async function fixture(t, options) {
  const f = await startFixture(options); t.after(() => f.close());
  f.client = createClient(f.base); await f.client.init(); await register(f.client);
  await f.client.post('/api/auth/login', { type: 'email', identifier: account.email, password: account.password });
  return f;
}

test('Gmail configuration forces authenticated STARTTLS and keeps credentials inside the transport', async () => {
  const config = readConfig({ MAIL_PROVIDER: 'gmail', OTP_EMAIL_PROVIDER: 'resend', APP_BASE_URL: 'http://localhost:3000',
    SMTP_HOST: 'unsafe.example', SMTP_PORT: '25', SMTP_SECURE: 'true', SMTP_REQUIRE_TLS: 'false',
    SMTP_USER: 'sender@gmail.com', SMTP_PASS: 'abcd efgh ijkl mnop', MAIL_FROM: 'spoof@example.com' });
  let options, message;
  const mailer = createMailer(config, { createTransport(value) {
    options = value;
    return { async sendMail(mail) { message = mail; return { accepted: [mail.to], rejected: [] }; }, close() {} };
  } });
  assert.equal(mailer.ready, true); assert.equal(mailer.otpReady, true);
  assert.equal(options.host, 'smtp.gmail.com'); assert.equal(options.port, 587);
  assert.equal(options.secure, false); assert.equal(options.requireTLS, true);
  assert.equal(options.tls.rejectUnauthorized, true); assert.equal(options.tls.minVersion, 'TLSv1.2');
  assert.deepEqual(options.auth, { user: 'sender@gmail.com', pass: 'abcdefghijklmnop' });
  assert.equal(options.logger, false); assert.equal(options.debug, false);
  const otp = randomInt(0, 1000000).toString().padStart(6, '0');
  await mailer.sendOtp('recipient@gmail.com', otp);
  assert.equal(message.to, 'recipient@gmail.com'); assert.equal(message.from, 'sender@gmail.com');
  assert.ok(message.text.includes(otp)); assert.ok(!JSON.stringify(message).includes(options.auth.pass));
  mailer.close();
  assert.equal(createMailer(readConfig({ MAIL_PROVIDER: 'gmail' })).otpReady, false);
  assert.throws(() => createMailer(readConfig({ MAIL_PROVIDER: 'unknown' })), /MAIL_PROVIDER/);
});

test('MAIL_PROVIDER=resend routes verification and recovery through Resend; legacy selection still works', async () => {
  const config = readConfig({ MAIL_PROVIDER: 'resend', OTP_EMAIL_PROVIDER: 'smtp', APP_BASE_URL: 'http://localhost:3000',
    RESEND_API_KEY: 'test-only', RESEND_FROM: 'sender@example.com' });
  const messages = [];
  const mailer = createMailer(config, { resendFetch: async (_url, options) => {
    messages.push(JSON.parse(options.body)); return Response.json({ id: 'test-accepted' });
  } });
  assert.equal(mailer.ready, true); assert.equal(mailer.otpReady, true);
  await mailer.sendReset('recipient@gmail.com', 'a'.repeat(64));
  assert.deepEqual(messages[0].to, ['recipient@gmail.com']); assert.match(messages[0].text, /reset-password/);
  mailer.close();
  const legacy = createMailer(readConfig({ OTP_EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'test-only', RESEND_FROM: 'sender@example.com' }));
  assert.equal(legacy.otpReady, true); assert.equal(legacy.ready, false); legacy.close();
});

test('three registered email recipients receive generated OTP through real loopback SMTP and cannot bypass verification', async t => {
  const f = await startFixture(); t.after(() => f.close());
  for (const [index, email] of ['gmail-a@gmail.com', 'gmail-b@gmail.com', 'gmail-c@gmail.com'].entries()) {
    f.client = createClient(f.base); await f.client.init();
    assert.equal((await register(f.client, { ...account, email, phone: `090700000${index}` })).status, 201);
    assert.equal((await f.client.post('/api/auth/login', { type: 'email', identifier: email, password: account.password })).status, 200);
    assert.equal((await f.client.get('/api/home')).status, 403);
    const response = await send(f); assert.equal(response.status, 200);
    const { data, code } = await response.json(); assert.equal(code, 'VERIFY_CODE_SENT');
    const otp = readOtp(f, email); assert.match(otp, /^\d{6}$/);
    const [row] = await f.db.execute('SELECT * FROM user_contact_verifications WHERE request_key=?', [data.challengeId]);
    assert.equal(row.destination, email); assert.equal(row.token_hash, otpHash(f.config.otpPepper, data.challengeId, row.user_id, 'email', email, otp));
    assert.equal((row.expires_at - row.created_at) / 1000, 300); assert.equal(row.max_attempts, 5);
    const [before] = await f.db.execute('SELECT email_verified_at FROM users WHERE id=?', [row.user_id]);
    assert.equal(before.email_verified_at, null); assert.ok(!JSON.stringify(data).includes(otp));
    // A contact-verification OTP must never authorize a password reset or the legacy link endpoint.
    assert.equal((await f.client.post('/api/auth/reset-password', { token: otp, newPassword: 'NewPass123', confirmPassword: 'NewPass123' })).status, 400);
    assert.equal((await f.client.post('/onboarding/verify-email', { token: `${data.challengeId}.${otp}` })).status, 400);
    assert.equal((await confirm(f, data.challengeId, otp)).status, 200);
    assert.equal((await confirm(f, data.challengeId, otp)).status, 400);
  }
  assert.deepEqual(f.messages.map(m => m.to), [['gmail-a@gmail.com'], ['gmail-b@gmail.com'], ['gmail-c@gmail.com']]);
});

test('email OTP commits five failed attempts and rejects the correct code after lockout', async t => {
  const f = await fixture(t); const { data } = await (await send(f)).json(); const otp = readOtp(f);
  const wrong = otp === '000000' ? '111111' : '000000';
  for (let i = 1; i <= 5; i++) {
    const response = await confirm(f, data.challengeId, wrong);
    assert.equal(response.status, i === 5 ? 429 : 400);
    assert.equal((await response.json()).data.attemptsRemaining, 5 - i);
  }
  assert.notEqual((await confirm(f, data.challengeId, otp)).status, 200);
  const [row] = await f.db.execute('SELECT attempts,revoked_at FROM user_contact_verifications');
  assert.equal(row.attempts, 5); assert.ok(row.revoked_at);
  assert.equal((await f.db.execute('SELECT email_verified_at FROM users'))[0].email_verified_at, null);
});

test('email resend enforces 60 seconds, expires codes and revokes old challenges', async t => {
  const f = await fixture(t); const first = (await (await send(f)).json()).data; const oldOtp = readOtp(f);
  const early = await send(f); assert.equal(early.status, 429); assert.equal((await early.json()).code, 'VERIFY_RESEND_TOO_SOON');
  // Advance only isolated test timestamps to exercise time boundaries without replacing the generated OTP.
  await f.db.execute('UPDATE user_contact_verifications SET created_at=UTC_TIMESTAMP(6)-INTERVAL 6 MINUTE,expires_at=UTC_TIMESTAMP(6)-INTERVAL 1 SECOND');
  const expired = await confirm(f, first.challengeId, oldOtp);
  assert.equal(expired.status, 400); assert.equal((await expired.json()).code, 'VERIFY_EXPIRED');
  const second = (await (await send(f)).json()).data; const secondOtp = readOtp(f);
  await f.db.execute('UPDATE user_contact_verifications SET created_at=UTC_TIMESTAMP(6)-INTERVAL 61 SECOND');
  const third = (await (await send(f)).json()).data; const thirdOtp = readOtp(f);
  assert.equal((await confirm(f, second.challengeId, secondOtp)).status, 400);
  const results = await Promise.all([confirm(f, third.challengeId, thirdOtp), confirm(f, third.challengeId, thirdOtp)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
});

test('email and IP rate limits reject excessive send requests', async t => {
  const f = await fixture(t);
  assert.equal((await send(f)).status, 200);
  for (let i = 0; i < 9; i++) assert.equal((await send(f)).status, 429);
  const emailLimited = await send(f);
  assert.equal(emailLimited.status, 429); assert.equal((await emailLimited.json()).code, 'RATE_LIMITED');
  assert.ok(Number(emailLimited.headers.get('retry-after')) > 0);
  for (let i = 0; i < 4; i++) await f.client.post('/api/onboarding/verification/send', { channel: 'invalid' });
  const ipLimited = await f.client.post('/api/onboarding/verification/send', { channel: 'invalid' });
  assert.equal(ipLimited.status, 429); assert.equal((await ipLimited.json()).code, 'RATE_LIMITED');
  assert.equal(f.messages.length, 1);
});

for (const failure of ['disconnect', 'required STARTTLS unavailable']) {
  test(`SMTP ${failure} returns failure and revokes OTP and recovery token`, async t => {
    const f = await fixture(t, { smtpRequireTLS: failure !== 'disconnect' });
    if (failure === 'disconnect') await f.stopSmtp();
    const response = await send(f);
    assert.equal(response.status, 502); const result = await response.json();
    assert.equal(result.success, false); assert.equal(result.code, 'MAIL_SEND_FAILED');
    const [challenge] = await f.db.execute('SELECT revoked_at FROM user_contact_verifications'); assert.ok(challenge.revoked_at);
    assert.equal((await f.db.execute('SELECT email_verified_at FROM users'))[0].email_verified_at, null);
    const recovery = await f.client.post('/api/auth/forgot-password', { identifier: account.email });
    assert.equal(recovery.status, 502); assert.equal((await recovery.json()).code, 'MAIL_SEND_FAILED');
    assert.ok((await f.db.execute('SELECT revoked_at FROM password_reset_tokens'))[0].revoked_at);
    assert.equal(f.messages.length, 0);
  });
}

test('provider-selected Resend recovery resets once and invalidates the old password', async t => {
  const f = await fixture(t, { resendAvailable: true });
  // The legacy fixture selects OTP only; construct the shared-provider mailer for this request.
  const { createRecoveryService } = await import('../../BackEnd/services/recovery.js');
  f.config.mailProvider = 'resend';
  const mailer = createMailer(f.config, { resendFetch: async (_url, options) => {
    const message = JSON.parse(options.body); f.messages.push(message); return Response.json({ id: 'accepted' });
  } }); t.after(() => mailer.close());
  const service = createRecoveryService({ ...f, mailer });
  assert.equal((await service.requestReset(account.email)).sent, true);
  const token = lastResetToken(f);
  await service.resetPassword(token, 'NewPass123', 'NewPass123');
  await assert.rejects(service.resetPassword(token, 'NewPass123', 'NewPass123'), e => e.code === 'INVALID_RESET_TOKEN');
  assert.equal((await f.client.post('/api/auth/login', { type: 'email', identifier: account.email, password: account.password })).status, 401);
  assert.equal((await f.client.post('/api/auth/login', { type: 'email', identifier: account.email, password: 'NewPass123' })).status, 200);
});
