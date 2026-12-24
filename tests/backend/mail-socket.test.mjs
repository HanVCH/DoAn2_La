import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { connectSmtpWithSystemDns, createMailer } from '../../BackEnd/services/mailer.js';
import { readConfig } from '../../BackEnd/config.js';

test('system DNS socket connects to SMTP and returns connection errors without credentials', async () => {
  const server = net.createServer(socket => socket.end('220 local SMTP\r\n'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const socket = await new Promise((resolve, reject) => connectSmtpWithSystemDns({ host: 'localhost', port },
      (error, result) => error ? reject(error) : resolve(result.connection)));
    const greeting = await new Promise((resolve, reject) => {
      socket.once('data', data => resolve(data.toString())); socket.once('error', reject);
    });
    assert.match(greeting, /^220/); socket.destroy();
  } finally { await new Promise(resolve => server.close(resolve)); }
  await assert.rejects(new Promise((resolve, reject) => connectSmtpWithSystemDns({ host: '127.0.0.1', port },
    (error, result) => error ? reject(error) : resolve(result))), error => error.code === 'ECONNREFUSED');
});

test('Gmail keeps STARTTLS and certificate hostname verification with an OS-resolved socket', () => {
  let settings;
  const mailer = createMailer(readConfig({ MAIL_PROVIDER: 'gmail', SMTP_USER: 'sender@gmail.com', SMTP_PASS: 'abcdefghijklmnop' }), {
    createTransport(options) { settings = options; return { close() {} }; },
  });
  assert.equal(settings.getSocket, connectSmtpWithSystemDns);
  assert.equal(settings.host, 'smtp.gmail.com'); assert.equal(settings.port, 587);
  assert.equal(settings.secure, false); assert.equal(settings.requireTLS, true);
  assert.equal(settings.tls.servername, 'smtp.gmail.com'); assert.equal(settings.tls.rejectUnauthorized, true);
  assert.equal(settings.logger, false); assert.equal(settings.debug, false);
  mailer.close();
});
