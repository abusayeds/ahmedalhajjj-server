import nodemailer from "nodemailer";

import { APP_NAME, Nodemailer_GMAIL, Nodemailer_GMAIL_PASSWORD } from "../../../config";
import { logger } from "../../../logger/logger";

const transporter = nodemailer.createTransport({
  service: "gmail",
  secure: true,
  auth: { user: Nodemailer_GMAIL, pass: Nodemailer_GMAIL_PASSWORD },
});

export const escapeHtml = (value: unknown) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const nl2br = (value: string) => escapeHtml(value).replace(/\r?\n/g, "<br>");

const layout = (body: string) => `
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#1a1a1a">
  <h2 style="margin:0 0 16px">${escapeHtml(APP_NAME)}</h2>
  ${body}
  <hr style="border:none;border-top:1px solid #e5e5e5;margin:24px 0">
  <p style="font-size:12px;color:#888">${escapeHtml(APP_NAME)} Support</p>
</div>`;

const send = async (options: nodemailer.SendMailOptions) => {
  try {
    await transporter.sendMail({ from: `"${APP_NAME}" <${Nodemailer_GMAIL}>`, ...options });
  } catch (error: any) {
    // Email problems must never lose a ticket: it is already saved.
    logger.error(`Support email to ${options.to} failed: ${error?.message}`);
  }
};

type TicketForEmail = {
  ticketNumber: string;
  name: string;
  email: string;
  category: string;
  subject: string;
  message: string;
  platform?: string;
  appVersion?: string;
  createdAt: Date;
};

export type TicketUserInfo = {
  id: string;
  plan: string;
  subscriptionStatus: string;
} | null;

export const sendTeamNotification = (
  to: string,
  ticket: TicketForEmail,
  categoryLabel: string,
  user: TicketUserInfo,
) => {
  const row = (label: string, value: unknown) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#666;vertical-align:top">${label}</td><td style="padding:4px 0">${escapeHtml(value) || "-"}</td></tr>`;
  const html = layout(`
    <p>New support request <strong>${escapeHtml(ticket.ticketNumber)}</strong></p>
    <table style="font-size:14px;border-collapse:collapse">
      ${row("Name", ticket.name)}
      ${row("Email", ticket.email)}
      ${row("Topic", categoryLabel)}
      ${row("Subject", ticket.subject)}
      ${row("Platform", [ticket.platform, ticket.appVersion].filter(Boolean).join(" · "))}
      ${row("User", user ? user.id : "Guest (not signed in)")}
      ${user ? row("Plan", `${user.plan} (${user.subscriptionStatus})`) : ""}
      ${row("Received", ticket.createdAt.toISOString())}
    </table>
    <div style="margin-top:16px;padding:12px;background:#f6f6f6;border-radius:6px;font-size:14px">${nl2br(ticket.message)}</div>
    <p style="font-size:13px;color:#666">Reply to this email to answer the user directly.</p>`);
  return send({
    to,
    replyTo: ticket.email,
    subject: `[${ticket.ticketNumber}] ${ticket.subject}`,
    html,
  });
};

export const sendUserConfirmation = (ticket: TicketForEmail, responseTime: string, supportEmail: string) => {
  const html = layout(`
    <p>Hi ${escapeHtml(ticket.name)},</p>
    <p>We received your request <strong>${escapeHtml(ticket.ticketNumber)}</strong> and will reply within ${escapeHtml(responseTime)}.</p>
    <p style="color:#666;font-size:14px"><strong>${escapeHtml(ticket.subject)}</strong></p>
    <div style="padding:12px;background:#f6f6f6;border-radius:6px;font-size:14px">${nl2br(ticket.message)}</div>
    <p style="font-size:13px;color:#666">You can reply to this email to add more details.</p>`);
  return send({
    to: ticket.email,
    replyTo: supportEmail || undefined,
    subject: `We received your request ${ticket.ticketNumber}`,
    html,
  });
};

export const sendTicketReply = (ticket: TicketForEmail, message: string, supportEmail: string) => {
  const html = layout(`
    <p>Hi ${escapeHtml(ticket.name)},</p>
    <div style="font-size:14px;line-height:1.6">${nl2br(message)}</div>
    <p style="margin-top:24px;font-size:13px;color:#666">Ticket ${escapeHtml(ticket.ticketNumber)}: ${escapeHtml(ticket.subject)}</p>`);
  // Awaited by the caller (unlike notifications) so the admin knows if it failed.
  return transporter.sendMail({
    from: `"${APP_NAME}" <${Nodemailer_GMAIL}>`,
    to: ticket.email,
    replyTo: supportEmail || undefined,
    subject: `Re: [${ticket.ticketNumber}] ${ticket.subject}`,
    html,
  });
};
