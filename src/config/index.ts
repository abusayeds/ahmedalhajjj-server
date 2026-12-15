import dotenv from "dotenv";
import path from "path";
dotenv.config({ path: path.join((process.cwd(), ".env")) });
export const PORT = process.env.PORT || 5000;
export const DATABASE_URL = process.env.DATABASE_URL;
export const JWT_SECRET_KEY = process.env.JWT_SECRET_KEY;
export const Nodemailer_GMAIL = process.env.Nodemailer_GMAIL;
export const Nodemailer_GMAIL_PASSWORD = process.env.Nodemailer_GMAIL_PASSWORD;
export const UPLOAD_FOLDER = process.env.UPLOAD_FOLDER;
export const max_file_size = Number(process.env.max_file_size);
export const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY;
export const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;
export const STRIPE_PUBLISHABLE_KEY = process.env.STRIPE_PUBLISHABLE_KEY;
export const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:5173";
export const NODE_ENV = process.env.NODE_ENV;
// Public support address: shown in the app until the admin sets one, and the
// inbox that receives new-ticket alerts.
export const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || "support@elitetradersignals.com";
export const APP_NAME = process.env.APP_NAME || "Elite Trader Signals";
// Uploaded images must live in public/images: app.ts serves "public" statically, so
// /images/<file> only resolves there. Not read from .env on purpose (a malformed
// UPLOAD_FOLDER line once sent uploads to a folder that was never served).
export const IMAGES_DIR = "public/images";
const parsedMaxSize = parseInt(String(process.env.max_file_size || ""), 10);
export const MAX_UPLOAD_BYTES = Number.isFinite(parsedMaxSize) && parsedMaxSize > 0 ? parsedMaxSize : 5 * 1024 * 1024;
