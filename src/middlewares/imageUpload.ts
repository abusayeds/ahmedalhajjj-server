import type { NextFunction, Request, Response } from "express";
import fs from "fs";
import multer from "multer";
import path from "path";
import { v4 as uuidv4 } from "uuid";

import { UPLOAD_FOLDER } from "../config";
import AppError from "../errors/AppError";

const UPLOAD_PATH = UPLOAD_FOLDER || "public/images";
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED = [".jpg", ".jpeg", ".png", ".webp"];

if (!fs.existsSync(UPLOAD_PATH)) fs.mkdirSync(UPLOAD_PATH, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_PATH),
    filename: (_req, file, cb) => cb(null, uuidv4() + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED.includes(ext) || !file.mimetype.startsWith("image/")) {
      return cb(new AppError(400, "Please upload a JPG, PNG or WebP image."));
    }
    cb(null, true);
  },
});

/**
 * Accepts one optional image in a multipart field (JSON requests pass straight through),
 * and turns multer errors into friendly 400 messages.
 */
export const singleImage =
  (field: string) => (req: Request, res: Response, next: NextFunction) => {
    upload.single(field)(req, res, (err: unknown) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        const message =
          err.code === "LIMIT_FILE_SIZE"
            ? "Image is too large. The maximum size is 5 MB."
            : err.code === "LIMIT_UNEXPECTED_FILE"
              ? `Send the image in the "${field}" field.`
              : "Image upload failed.";
        return next(new AppError(400, message));
      }
      next(err);
    });
  };
