import express, { type Request, type Response } from "express";

import { APP_NAME } from "../../../config";
import { logger } from "../../../logger/logger";
import { escapeHtml } from "../support/support.email";
import { getSupportInfo } from "../support/support.service";
import { AboutModel, PrivacyModel, TermsModel } from "./management.model";

/**
 * Public, login-free HTML pages required by the App Store:
 *   /privacy-policy, /terms, /about, /support
 * They render the same content the app reads from /api/v1/management/:type and
 * /api/v1/support/info, so the dashboard stays the single place to edit it.
 */

const page = (title: string, body: string, updatedAt?: Date | null) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · ${escapeHtml(APP_NAME)}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; font: 16px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; background: #fff; color: #1a1a1a; }
  main { max-width: 760px; margin: 0 auto; padding: 40px 20px 64px; }
  header { border-bottom: 1px solid #e5e5e5; margin-bottom: 28px; padding-bottom: 16px; }
  .brand { font-weight: 700; color: #6d28d9; text-decoration: none; }
  h1 { font-size: 30px; line-height: 1.25; margin: 12px 0 4px; }
  .updated { color: #777; font-size: 14px; margin: 0; }
  h2 { font-size: 21px; margin-top: 32px; } h3 { font-size: 18px; }
  a { color: #6d28d9; } hr { border: none; border-top: 1px solid #e5e5e5; margin: 28px 0; }
  img { max-width: 100%; height: auto; }
  .card { border: 1px solid #e5e5e5; border-radius: 10px; padding: 16px 18px; margin: 12px 0; }
  details { border-bottom: 1px solid #eee; padding: 12px 0; } summary { cursor: pointer; font-weight: 600; }
  footer { margin-top: 48px; color: #888; font-size: 13px; }
  footer a { color: inherit; margin-right: 14px; }
  @media (prefers-color-scheme: dark) {
    body { background: #0b0a14; color: #ececf1; }
    header, hr, .card, details { border-color: #2a2840; }
    a, .brand { color: #a78bfa; } .updated, footer { color: #9a98ad; }
  }
</style>
</head>
<body>
<main>
  <header>
    <a class="brand" href="/support">${escapeHtml(APP_NAME)}</a>
    <h1>${escapeHtml(title)}</h1>
    ${updatedAt ? `<p class="updated">Updated ${new Date(updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</p>` : ""}
  </header>
  ${body}
  <footer>
    <a href="/privacy-policy">Privacy Policy</a><a href="/terms">Terms</a><a href="/about">About</a><a href="/support">Support</a>
    <p>&copy; ${new Date().getFullYear()} ${escapeHtml(APP_NAME)}</p>
  </footer>
</main>
</body>
</html>`;

const send = (res: Response, html: string) => {
  res.set("Cache-Control", "public, max-age=300").type("html").send(html);
};

const contentPage = (title: string, model: any) => async (_req: Request, res: Response) => {
  try {
    const doc: any = await model.findOne({}).lean();
    // description was sanitized with sanitize-html when the admin saved it.
    const body = doc?.description?.trim()
      ? `<article>${doc.description}</article>`
      : `<p>This page is coming soon. For questions, visit <a href="/support">Support</a>.</p>`;
    send(res, page(title, body, doc?.updatedAt));
  } catch (error: any) {
    logger.error(`Public page ${title} failed: ${error?.message}`);
    res.status(500).type("html").send(page(title, "<p>Something went wrong. Please try again later.</p>"));
  }
};

const supportPage = async (_req: Request, res: Response) => {
  try {
    const info = await getSupportInfo();
    const cards: string[] = [];
    if (info.email) {
      cards.push(
        `<div class="card"><strong>Email</strong><br><a href="mailto:${escapeHtml(info.email)}">${escapeHtml(info.email)}</a></div>`,
      );
    }
    if (info.whatsapp) {
      const digits = info.whatsapp.replace(/\D/g, "");
      cards.push(
        `<div class="card"><strong>WhatsApp</strong><br><a href="https://wa.me/${digits}">${escapeHtml(info.whatsapp)}</a></div>`,
      );
    }
    const faqs = info.faqs.length
      ? `<h2>Common questions</h2>${info.faqs
          .map(
            (f) =>
              `<details><summary>${escapeHtml(f.question)}</summary><p>${escapeHtml(f.answer).replace(/\r?\n/g, "<br>")}</p></details>`,
          )
          .join("")}`
      : "";
    const body = `
      <p>Need help with your account, subscription, or the app? Contact us and we usually reply within ${escapeHtml(info.responseTime)}.</p>
      ${cards.join("")}
      <p>You can also send a request from the app: open <strong>Profile → Help &amp; Support</strong>, or tap <strong>Help</strong> on the sign-in screen.</p>
      ${faqs}`;
    send(res, page("Help & Support", body, null));
  } catch (error: any) {
    logger.error(`Public support page failed: ${error?.message}`);
    res.status(500).type("html").send(page("Help & Support", "<p>Something went wrong. Please try again later.</p>"));
  }
};

const router = express.Router();
router.get(["/privacy-policy", "/privacy"], contentPage("Privacy Policy", PrivacyModel));
router.get(["/terms", "/terms-and-conditions"], contentPage("Terms & Conditions", TermsModel));
router.get("/about", contentPage("About Us", AboutModel));
router.get("/support", supportPage);

export const publicPageRoutes = router;
