/**
 * Loads content/legal/{privacy,terms,about}.html into the Privacy, Terms and About
 * pages (the same records the dashboard editor saves), replacing what is there.
 *
 *   LEGAL_NAME="Elite Trading LLC" POSTAL_ADDRESS="..." GOVERNING_LAW="..." npm run content:legal
 *   ... npm run content:legal -- --dry-run      (print the result, change nothing)
 *   ... npm run content:legal -- privacy terms  (only some pages)
 *
 * SUPPORT_EMAIL comes from .env (default support@elitetradersignals.com).
 * Refuses to run while any {{PLACEHOLDER}} is left unfilled.
 */
import fs from "fs";
import mongoose from "mongoose";
import path from "path";
import sanitizeHtml from "sanitize-html";

import { DATABASE_URL, SUPPORT_EMAIL } from "../config";
import { sanitizeOptions } from "../modules/basic_modules/management/management.controller";
import { AboutModel, PrivacyModel, TermsModel } from "../modules/basic_modules/management/management.model";

const MODELS = { privacy: PrivacyModel, terms: TermsModel, about: AboutModel } as const;
type Page = keyof typeof MODELS;

const VALUES: Record<string, string | undefined> = {
  LEGAL_NAME: process.env.LEGAL_NAME,
  POSTAL_ADDRESS: process.env.POSTAL_ADDRESS,
  GOVERNING_LAW: process.env.GOVERNING_LAW,
  SUPPORT_EMAIL,
};

const escape = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const requested = args.filter((a) => !a.startsWith("--")) as Page[];
  const pages = (requested.length ? requested : (Object.keys(MODELS) as Page[])).filter((p) => p in MODELS);

  const rendered: Record<string, string> = {};
  const missing = new Set<string>();
  for (const page of pages) {
    const file = path.join(process.cwd(), "content", "legal", `${page}.html`);
    const html = fs.readFileSync(file, "utf8").replace(/\{\{(\w+)\}\}/g, (token, key) => {
      const value = VALUES[key]?.trim();
      if (!value) {
        missing.add(key);
        return token;
      }
      return escape(value);
    });
    rendered[page] = sanitizeHtml(html, sanitizeOptions);
  }
  if (missing.size) {
    throw new Error(`Set these environment variables first: ${[...missing].join(", ")}`);
  }

  if (dryRun) {
    for (const page of pages) console.log(`\n===== ${page} =====\n${rendered[page]}`);
    return;
  }

  await mongoose.connect(DATABASE_URL as string);
  for (const page of pages) {
    await (MODELS[page] as any).updateOne({}, { description: rendered[page] }, { upsert: true });
    console.log(`Updated ${page} (${rendered[page].length} characters)`);
  }
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error("Failed:", error.message);
  await mongoose.disconnect();
  process.exit(1);
});
