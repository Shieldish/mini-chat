const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
  host:   process.env.SMTP_HOST || 'mailhog',
  port:   parseInt(process.env.SMTP_PORT || '1025'),
  secure: process.env.SMTP_SECURE === 'true',
  auth:   process.env.SMTP_USER
    ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    : undefined,
});

const FROM = process.env.SMTP_FROM || 'MiniChat <noreply@minichat.dev>';
const BASE = process.env.APP_URL   || 'http://localhost:3000';

async function sendVerification(email, token) {
  const link = `${BASE}/auth/verify/${token}`;
  try {
    await transporter.sendMail({
    from:    FROM,
    to:      email,
    subject: 'Verify your MiniChat account',
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto">
        <h2 style="color:#5865f2">Welcome to MiniChat!</h2>
        <p>Click the button below to verify your email address. The link expires in 24 hours.</p>
        <a href="${link}" style="display:inline-block;margin:18px 0;padding:12px 28px;background:#5865f2;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">
          Verify Email
        </a>
        <p style="color:#888;font-size:12px">Or copy this link: ${link}</p>
      </div>`,
    text: `Verify your MiniChat account: ${link}`,
  });
    console.log('[sendVerification] Email sent to:', email);
  } catch (err) {
    console.error('[sendVerification] Error:', err.message);
    throw err;
  }
}

async function sendPasswordReset(email, token) {
  const link = `${BASE}/auth/reset/${token}`;
  try {
    await transporter.sendMail({
    from:    FROM,
    to:      email,
    subject: 'Reset your MiniChat password',
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto">
        <h2 style="color:#5865f2">Password Reset</h2>
        <p>Click the button below to reset your password. The link expires in 1 hour.</p>
        <a href="${link}" style="display:inline-block;margin:18px 0;padding:12px 28px;background:#5865f2;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">
          Reset Password
        </a>
        <p style="color:#888;font-size:12px">If you didn't request this, ignore this email.</p>
      </div>`,
    text: `Reset your MiniChat password: ${link}`,
  });
    console.log('[sendPasswordReset] Email sent to:', email);
  } catch (err) {
    console.error('[sendPasswordReset] Error:', err.message);
    throw err;
  }
}

module.exports = { sendVerification, sendPasswordReset };
