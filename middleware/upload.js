// middleware/upload.js
// Images are held in memory briefly, then stored on Cloudinary (Render's disk is wiped on restart).
const multer = require('multer');
const cloudinary = require('../config/cloudinary');
const { UserError } = require('../lib/util');

const ALLOWED = ['image/jpeg', 'image/png', 'image/webp'];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) => {
    if (ALLOWED.includes(file.mimetype)) return cb(null, true);
    cb(new UserError('Please upload a JPG, PNG or WebP image.'));
  },
});

function store(file, folder, extra = {}) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: `vaishya-vani-parivar/${folder}`, resource_type: 'image', ...extra },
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

// A separate, already blurred copy. The sharp photo's address is never sent while photos are hidden.
const BLUR = { transformation: [{ width: 60, crop: 'limit' }, { effect: 'blur:600' }, { width: 400, crop: 'scale' }, { effect: 'blur:800' }] };
const storeBlurred = (file) => store(file, 'matrimony-blurred', BLUR);
async function blurFromUrl(url) {
  try { const r = await cloudinary.uploader.upload(url, { folder: 'vaishya-vani-parivar/matrimony-blurred', ...BLUR }); return { url: r.secure_url, public_id: r.public_id }; }
  catch (e) { console.error('Blur failed:', e.message); return { url: null, public_id: null }; }
}

// Best effort: a failed clean-up must never fail the person's request
async function remove(publicIds) {
  for (const id of publicIds.filter(Boolean)) {
    try { await cloudinary.uploader.destroy(id); } catch (e) { console.error('Cloudinary delete failed:', e.message); }
  }
}

module.exports = { upload, store, storeBlurred, blurFromUrl, remove };
