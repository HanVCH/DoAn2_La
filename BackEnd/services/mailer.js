import nodemailer from 'nodemailer';
import { createConnection } from 'node:net';
import { createResend } from './resend.js';

// Use the OS resolver (including Windows DNS policy) instead of direct DNS queries.
// The socket is plaintext here; Nodemailer must upgrade it with required STARTTLS.
export function connectSmtpWithSystemDns(options, callback) {
  const socket = createConnection({ host: options.host, port: options.port });
  let settled = false;
  const timer = setTimeout(() => finish(Object.assign(new Error('SMTP connection timed out'), { code: 'ETIMEDOUT' })), 10000);
  function finish(error) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    socket.removeListener('error', finish);
    socket.removeListener('connect', connected);
    if (error) { socket.destroy(); callback(error); }
    else callback(null, { connection: socket });
  }
  function connected() { finish(); }
  socket.once('error', finish);
  socket.once('connect', connected);
}

export function createMailer(config, options = {}) {
  const resend = createResend(config, options.resendFetch);
  const provider = config.mailProvider || config.otpEmailProvider || 'smtp';
  const recoveryProvider = config.mailProvider || 'smtp';
  if (![provider, recoveryProvider].every(value => ['gmail', 'smtp', 'resend'].includes(value))) {
    throw new Error('MAIL_PROVIDER phải là gmail, smtp hoặc resend.');
  }
  // Gmail always uses authenticated STARTTLS. Generic SMTP remains available.
  const smtp = config.mailProvider === 'gmail' ? {
    ...config.smtp, host: 'smtp.gmail.com', port: 587, secure: false, requireTLS: true,
    from: config.smtp.user, pass: config.smtp.pass.replace(/\s/g, ''),
  } : config.smtp;
  const smtpReady = Boolean(smtp.host && smtp.from && (config.mailProvider === 'gmail'
    ? smtp.user && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(smtp.user) && /^[a-zA-Z0-9]{16}$/.test(smtp.pass)
    : !smtp.user || smtp.pass));
  const transport = smtpReady && [provider, recoveryProvider].some(value => value !== 'resend') ? (options.createTransport || nodemailer.createTransport)({
    host: smtp.host, port: smtp.port, secure: smtp.secure,
    requireTLS: smtp.requireTLS,
    tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true,
      ...(config.mailProvider === 'gmail' ? { servername: 'smtp.gmail.com' } : {}) },
    getSocket: config.mailProvider === 'gmail' ? connectSmtpWithSystemDns : undefined,
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    logger: false, debug: false, disableFileAccess: true, disableUrlAccess: true,
  }) : null;
  async function send(to, subject, text, html, selected = recoveryProvider) {
    if (selected === 'resend') return resend.sendEmail(to, { subject, text, html });
    if (!transport) throw new Error('MAIL_NOT_CONFIGURED');
    let result;
    try { result = await transport.sendMail({ from: smtp.from, to, subject, text, html }); }
    catch { throw new Error('MAIL_SEND_FAILED'); }
    if (!result.accepted?.length || result.rejected?.length) throw new Error('MAIL_NOT_ACCEPTED');
  }
  return {
    ready: Boolean(config.appBaseUrl && (recoveryProvider === 'resend' ? resend.ready : smtpReady)),
    otpReady: provider === 'resend' ? resend.ready : smtpReady,
    otpConfigurationMessage: provider === 'resend' ? resend.configurationMessage : provider === 'gmail'
      ? 'Cấu hình SMTP_USER là email Google và SMTP_PASS là Google App Password 16 ký tự trong BackEnd/.env.'
      : 'Chưa cấu hình SMTP để gửi email xác thực.',
    async sendOtp(email, otp) {
      if (typeof otp !== 'string' || !/^\d{6}$/.test(otp)) throw new Error('OTP_INVALID');
      const subject = 'LÁ - Xác thực email';
      const note = 'Mã có hiệu lực 5 phút và chỉ dùng một lần để xác thực email. Không chia sẻ mã với người khác. Nếu bạn không yêu cầu, hãy bỏ qua email này.';
      const text = `Mã xác thực email tài khoản LÁ: ${otp}\n\n${note}`;
      const html = `<div style="font-family:Arial,sans-serif;color:#233C32;background:#F6F7F2;padding:28px"><h1>lá</h1><h2>Xác thực email</h2><p>Mã xác thực của bạn: <strong>${otp}</strong></p><p>${note}</p></div>`;
      await send(email, subject, text, html, provider);
    },
    async sendReset(email, token) {
      // Only the configured origin may appear in the link. Never trust Host.
      const url = new URL('/reset-password', config.appBaseUrl);
      url.searchParams.set('token', token);
      const minutes = config.tokenTtlMs / 60000;
      const text = `Bạn vừa yêu cầu đặt lại mật khẩu tài khoản LÁ.\n\nĐặt lại mật khẩu: ${url.href}\n\nLiên kết có hiệu lực ${minutes} phút và chỉ dùng một lần. Nếu bạn không yêu cầu, hãy bỏ qua email này. Mật khẩu hiện tại của bạn vẫn được giữ nguyên.`;
      const html = `<div style="font-family:Arial,sans-serif;background:#F6F7F2;padding:32px;color:#233C32"><h1 style="font-size:28px">lá</h1><h2>Đặt lại mật khẩu của bạn</h2><p>Bạn vừa yêu cầu đặt lại mật khẩu tài khoản LÁ.</p><p style="margin:28px 0"><a href="${url.href}" style="display:inline-block;padding:14px 24px;background:#39664D;border-radius:12px;color:white;text-decoration:none;font-weight:bold">Đặt lại mật khẩu</a></p><p>Liên kết có hiệu lực <strong>${minutes} phút</strong> và chỉ dùng một lần.</p><p>Nếu bạn không yêu cầu, hãy bỏ qua email này. Mật khẩu hiện tại của bạn vẫn được giữ nguyên.</p><p>LÁ · QUẢN LÝ THU CHI CÁ NHÂN</p></div>`;
      await send(email, 'LÁ - Yêu cầu đặt lại mật khẩu', text, html);
    },
    async sendPasswordChanged(email) {
      await send(email, 'LÁ - Mật khẩu đã được thay đổi',
        'Mật khẩu tài khoản LÁ của bạn vừa được thay đổi. Các phiên đăng nhập cũ đã được thu hồi. Nếu bạn không thực hiện thay đổi này, hãy khôi phục tài khoản hoặc liên hệ hỗ trợ ngay. Chúng tôi không bao giờ gửi mật khẩu qua email.',
        '<div style="font-family:Arial,sans-serif;color:#233C32"><h2>Mật khẩu đã được thay đổi</h2><p>Mật khẩu tài khoản LÁ của bạn vừa được thay đổi. Các phiên đăng nhập cũ đã được thu hồi.</p><p>Nếu bạn không thực hiện thay đổi này, hãy khôi phục tài khoản hoặc liên hệ hỗ trợ ngay.</p><p>Chúng tôi không bao giờ gửi mật khẩu qua email.</p></div>');
    },
    close() { transport?.close(); },
  };
}
