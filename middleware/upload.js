// middleware/upload.js
// Images are held in memory briefly, then stored on Cloudinary (Render's disk is wiped on restart).
const multer = require('multer');
const cloudinary = require('../config/cloudinary');
const { UserError } = require('../lib/util');

const ALLOWED = ['image/jpeg', 'image/png', 'image/webp'];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 8 },
  fileFilter: (req, file, cb) => {
    if (ALLOWED.includes(file.mimetype)) return cb(null, true);
    cb(new UserError('Please upload a JPG, PNG or WebP image.'));
  },
});

function store(file, folder) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: `vaishya-vani-parivar/${folder}`, resource_type: 'image' },
      (err, result) => {
        if (err) {
          console.error('Cloudinary upload failed:', err.message);
          return reject(new UserError('The image could not be saved. Please try again.', 502));
        }
        resolve({ url: result.secure_url, public_id: result.public_id });
      });
    stream.end(file.buffer);
  });
}

// Best effort: a failed clean-up must never fail the person's request
async function remove(publicIds) {
  for (const id of publicIds.filter(Boolean)) {
    try { await cloudinary.uploader.destroy(id); } catch (e) { console.error('Cloudinary delete failed:', e.message); }
  }
}

module.exports = { upload, store, remove };
