const express  = require('express');
const bcrypt   = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const prisma   = require('../src/db');
const {
  setVerifyToken, getVerifyToken, delVerifyToken,
  setResetToken,  getResetToken,  delResetToken,
} = require('../src/redis');
const { sendVerification, sendPasswordReset } = require('../src/mailer');

const router = express.Router();

// ── Register ──────────────────────────────────────────
router.get('/register', (req, res) => {
  if (req.session.userId) return res.redirect('/chat');
  res.render('register', { error: null, values: {} });
});

router.post('/register', async (req, res) => {
  const { username, email, password, confirm } = req.body;
  const values = { username, email };

  if (!username || !email || !password || !confirm)
    return res.render('register', { error: 'All fields are required.', values });
  if (password !== confirm)
    return res.render('register', { error: 'Passwords do not match.', values });
  if (password.length < 6)
    return res.render('register', { error: 'Password must be at least 6 characters.', values });

  try {
    const exists = await prisma.user.findFirst({
      where: { OR: [{ email: email.toLowerCase() }, { username }] },
    });
    if (exists) {
      const field = exists.email === email.toLowerCase() ? 'Email' : 'Username';
      return res.render('register', { error: `${field} is already taken.`, values });
    }

    const hash = await bcrypt.hash(password, 12);
    await prisma.user.create({
      data: { id: uuidv4(), username: username.trim(), email: email.toLowerCase(), password: hash },
    });

    const token = uuidv4();
    await setVerifyToken(token, email.toLowerCase());
    await sendVerification(email.toLowerCase(), token);

    res.render('verify-pending', { email });
  } catch (err) {
    console.error('[register]', err);
    res.render('register', { error: 'Server error. Please try again.', values });
  }
});

// ── Email verification ────────────────────────────────
router.get('/verify/:token', async (req, res) => {
  const email = await getVerifyToken(req.params.token);
  if (!email) return res.render('message', { type: 'error', title: 'Invalid or expired link', body: 'Request a new verification email by logging in.' });

  await prisma.user.update({ where: { email }, data: { verified: true } });
  await delVerifyToken(req.params.token);
  res.render('message', { type: 'success', title: 'Email verified!', body: 'Your account is now active. <a href="/auth/login">Log in</a>' });
});

// ── Login ─────────────────────────────────────────────
router.get('/login', (req, res) => {
  if (req.session.userId) return res.redirect('/chat');
  res.render('login', { error: null, email: '' });
});

router.post('/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password)
    return res.render('login', { error: 'All fields are required.', email });

  try {
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user || !(await bcrypt.compare(password, user.password)))
      return res.render('login', { error: 'Invalid email or password.', email });

    if (!user.verified) {
      // Resend token
      const token = uuidv4();
      await setVerifyToken(token, user.email);
      await sendVerification(user.email, token);
      return res.render('verify-pending', { email: user.email });
    }

    req.session.userId   = user.id;
    req.session.username = user.username;
    req.session.email    = user.email;
    res.redirect('/chat');
  } catch (err) {
    console.error('[login]', err);
    res.render('login', { error: 'Server error. Please try again.', email });
  }
});

// ── Forgot password ───────────────────────────────────
router.get('/forgot', (req, res) => res.render('forgot', { error: null, success: null }));

router.post('/forgot', async (req, res) => {
  const { email } = req.body;
  try {
    const user = await prisma.user.findUnique({ where: { email: email?.toLowerCase() } });
    if (user) {
      const token = uuidv4();
      await setResetToken(token, user.email);
      await sendPasswordReset(user.email, token);
    }
    // Always show success to avoid email enumeration
    res.render('forgot', { error: null, success: 'If that email exists, a reset link has been sent.' });
  } catch (err) {
    console.error('[forgot]', err);
    res.render('forgot', { error: 'Server error.', success: null });
  }
});

router.get('/reset/:token', async (req, res) => {
  const email = await getResetToken(req.params.token);
  if (!email) return res.render('message', { type: 'error', title: 'Invalid or expired link', body: '<a href="/auth/forgot">Request a new reset link</a>' });
  res.render('reset', { token: req.params.token, error: null });
});

router.post('/reset/:token', async (req, res) => {
  const { password, confirm } = req.body;
  const email = await getResetToken(req.params.token);
  if (!email) return res.render('message', { type: 'error', title: 'Invalid or expired link', body: '<a href="/auth/forgot">Request a new reset link</a>' });

  if (!password || password !== confirm)
    return res.render('reset', { token: req.params.token, error: 'Passwords do not match.' });
  if (password.length < 6)
    return res.render('reset', { token: req.params.token, error: 'Password must be at least 6 characters.' });

  const hash = await bcrypt.hash(password, 12);
  await prisma.user.update({ where: { email }, data: { password: hash } });
  await delResetToken(req.params.token);
  res.render('message', { type: 'success', title: 'Password reset!', body: '<a href="/auth/login">Log in with your new password</a>' });
});

// ── Logout ────────────────────────────────────────────
router.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/auth/login'));
});

module.exports = router;
