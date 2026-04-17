import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { config } from '../config';
import type { Request } from 'express';

// Ensure the temp upload directory exists
if (!fs.existsSync(config.upload.tempDir)) {
  fs.mkdirSync(config.upload.tempDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, config.upload.tempDir),
  filename: (_req, file, cb) => {
    // Prefix with timestamp to avoid name collisions for concurrent uploads
    const ext = path.extname(file.originalname);
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
  },
});

function fileFilter(
  _req: Request,
  file: Express.Multer.File,
  cb: multer.FileFilterCallback,
): void {
  if ((config.upload.allowedMimeTypes as readonly string[]).includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(
      Object.assign(new Error('UNSUPPORTED_FORMAT'), {
        code: 'UNSUPPORTED_FORMAT',
      }) as multer.MulterError,
    );
  }
}

export const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: config.upload.maxSizeBytes },
});
