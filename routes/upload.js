const express = require('express');
const multer  = require('multer');
const path    = require('path');
const { v4: uuidv4 } = require('uuid');

const router  = express.Router();

const storage = multer.diskStorage({
  destination(req, file, cb) {
    if (file.mimetype.startsWith('image/'))      cb(null, 'public/uploads/images');
    else if (file.mimetype.startsWith('audio/')) cb(null, 'public/uploads/audio');
    else if (file.mimetype.startsWith('video/')) cb(null, 'public/uploads/videos');
    else                                          cb(null, 'public/uploads/files');
  },
  filename(req, file, cb) {
    cb(null, uuidv4() + path.extname(file.originalname));
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter(req, file, cb) {
    const allowed = [
      'image/', 'audio/', 'video/',
      'application/pdf', 'application/zip',
      'text/plain',
    ];
    const ok = allowed.some(t => file.mimetype.startsWith(t));
    cb(ok ? null : new Error('File type not allowed'), ok);
  },
});

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

router.post('/', requireAuth, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file received' });

  let type = 'file';
  if (req.file.mimetype.startsWith('image/'))       type = 'image';
  else if (req.file.mimetype.startsWith('audio/'))  type = 'audio';
  else if (req.file.mimetype.startsWith('video/'))  type = 'video';
  else if (req.file.mimetype === 'application/pdf') type = 'pdf';

  const subfolder = type === 'image' ? 'images'
                  : type === 'audio' ? 'audio'
                  : type === 'video' ? 'videos'
                  : 'files'; // pdf and other files go here

  res.json({
    url:  `/uploads/${subfolder}/${req.file.filename}`,
    type,
    name: req.file.originalname,
    size: req.file.size,
  });
});

module.exports = router;
