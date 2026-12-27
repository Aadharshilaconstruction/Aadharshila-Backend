import path from "node:path";
import nodemailer from "nodemailer";
import { Content } from "../models/Content.js";
import type { SendMailOptions } from "nodemailer";

const smtpPort = Number(process.env.SMTP_PORT ?? 465);

const transporter = () =>
  process.env.SMTP_HOST
    ? nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: smtpPort,
        secure: smtpPort === 465,
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      })
    : nodemailer.createTransport({
        service: "gmail",
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      });

// The name people see, with an address on your verified domain
const sender = (name: string) => `"${name}" <${process.env.MAIL_FROM ?? process.env.SMTP_USER}>`;

interface Mail {
  from: string;
  to?: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  attachments?: SendMailOptions["attachments"];
}

// Uses Resend's web API when RESEND_API_KEY is set (needed on Render's free plan), otherwise SMTP
async function deliver(mail: Mail) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    await transporter().sendMail(mail);
    return;
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: mail.from,
      to: (mail.to ?? "").split(",").map((address) => address.trim()).filter(Boolean),
      subject: mail.subject,
      text: mail.text,
      // the logo is attached in SMTP mode; over the web API it loads from LOGO_URL instead
      html: mail.html?.replaceAll("cid:logo", process.env.LOGO_URL ?? ""),
      reply_to: mail.replyTo,
    }),
  });
  if (!response.ok) throw new Error(`Email API error ${response.status}: ${await response.text()}`);
}

interface InquiryEmail {
  customerName: string;
  email: string;
  phone: string;
  service: string;
  location: string;
  budget: string;
  message: string;
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!,
  );

export async function sendInquiryEmail(data: InquiryEmail) {
  const digits = data.phone.replace(/\D/g, "");
  const whatsapp = digits.length === 10 && digits.startsWith("9") ? `977${digits}` : digits;
  const adminUrl = `${process.env.CLIENT_ORIGIN?.split(",")[0].trim()}${process.env.ADMIN_LOGIN_PATH ?? "/admin/login"}`;
  const received = new Date().toLocaleString("en-GB", {
    timeZone: "Asia/Kathmandu",
    dateStyle: "medium",
    timeStyle: "short",
  });

  const row = (label: string, value: string) => `
    <tr>
      <td style="padding:12px 0;border-bottom:1px solid #eee6da;width:110px;color:#b18a62;font-size:11px;letter-spacing:2px;text-transform:uppercase;vertical-align:top">${label}</td>
      <td style="padding:12px 0;border-bottom:1px solid #eee6da;color:#252622;font-size:15px">${value}</td>
    </tr>`;

  const button = (href: string, label: string, filled: boolean) => `
    <a href="${href}" style="display:inline-block;margin:4px;padding:13px 26px;border-radius:6px;font-size:13px;font-weight:bold;text-decoration:none;${
      filled
        ? "background:#252622;color:#ffffff;"
        : "border:1px solid #252622;color:#252622;"
    }">${label}</a>`;

  await deliver({
    from: sender("Aadharshila Website"),
    to: process.env.NOTIFY_EMAIL,
    replyTo: data.email,
    subject: `New inquiry: ${data.service} from ${data.customerName}`,
    text: [
      `New inquiry received ${received}`,
      `Name: ${data.customerName}`,
      `Email: ${data.email}`,
      `Phone: ${data.phone}`,
      `Service: ${data.service}`,
      `Location: ${data.location}`,
      `Budget: ${data.budget}`,
      "",
      data.message,
    ].join("\n"),
    html: `
      <div style="background:#f6f4ef;padding:28px 12px;font-family:Arial,Helvetica,sans-serif">
        <div style="max-width:560px;margin:auto;background:#ffffff;border-radius:14px;border-top:5px solid #b18a62;padding:34px 30px">
          <div style="text-align:center">
            <img src="cid:logo" alt="Aadharshila Construction" width="96" />
            <p style="margin:22px 0 6px;color:#b18a62;font-size:11px;letter-spacing:3px">NEW INQUIRY</p>
            <h1 style="margin:0;font:normal 26px Georgia,serif;color:#252622;line-height:1.3">
              ${escapeHtml(data.customerName)} would like to start a project
            </h1>
            <p style="margin:10px 0 0;color:#8a8d85;font-size:13px">Received ${received} (Nepal time)</p>
          </div>

          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:28px;border-top:1px solid #eee6da">
            ${row("Service", escapeHtml(data.service))}
            ${row("Location", escapeHtml(data.location))}
            ${row("Budget", escapeHtml(data.budget))}
            ${row("Phone", `<a href="tel:${escapeHtml(data.phone)}" style="color:#252622">${escapeHtml(data.phone)}</a>`)}
            ${row("Email", `<a href="mailto:${escapeHtml(data.email)}" style="color:#252622">${escapeHtml(data.email)}</a>`)}
          </table>

          <p style="margin:26px 0 8px;color:#b18a62;font-size:11px;letter-spacing:2px">THEIR MESSAGE</p>
          <div style="padding:16px 18px;background:#f6f4ef;border-left:3px solid #b18a62;border-radius:4px;color:#252622;font-size:15px;line-height:1.7">
            ${escapeHtml(data.message).replace(/\n/g, "<br>")}
          </div>

          <div style="margin-top:30px;text-align:center">
            ${button(`mailto:${escapeHtml(data.email)}`, "Reply by email", true)}
            ${button(`tel:${escapeHtml(data.phone)}`, "Call now", false)}
            ${whatsapp.length >= 10 ? button(`https://wa.me/${whatsapp}`, "WhatsApp", false) : ""}
          </div>

          <p style="margin:30px 0 0;text-align:center;color:#8a8d85;font-size:12px">
            Sent automatically from your website.
            <a href="${adminUrl}" style="color:#b18a62">View in admin</a>
          </p>
        </div>
      </div>`,
    attachments: [{ filename: "logo.png", path: path.resolve("assets/logo.png"), cid: "logo" }],
  });
}

export async function sendResetCode(code: string) {
  const boxes = [...code]
    .map(
      (digit) =>
        `<td style="padding:0 3px"><div style="width:38px;line-height:48px;border:1px solid #b18a62;border-radius:6px;font-size:24px;font-weight:bold;text-align:center">${digit}</div></td>`,
    )
    .join("");

  await deliver({
    from: sender("Aadharshila Construction"),
    to: process.env.ADMIN_EMAIL,
    subject: "Your Aadharshila verification code",
    text: `Your code is ${code}. It expires in 2 minutes.`,
    html: `
      <div style="background:#f6f4ef;padding:24px 12px;font-family:Arial,sans-serif;color:#252622">
        <div style="max-width:420px;margin:auto;background:#fff;border-radius:12px;padding:28px 16px;text-align:center;border-top:5px solid #b18a62">
          <img src="cid:logo" alt="Aadharshila" width="110" />
          <h2 style="margin:16px 0 6px">Reset your password</h2>
          <p style="margin:0 0 20px;color:#666">Enter this code on the reset page.</p>
          <table role="presentation" align="center" cellpadding="0" cellspacing="0"><tr>${boxes}</tr></table>
          <p style="margin:20px 0 4px;color:#666;font-size:13px">Select to copy:</p>
          <div style="display:inline-block;background:#f6f4ef;padding:8px 18px;border-radius:6px;font:bold 22px monospace;letter-spacing:4px">${code}</div>
          <p style="margin:20px 0 0;color:#8f2f24;font-size:13px">Expires in 2 minutes.</p>
          <p style="color:#999;font-size:12px">If you didn't request this, ignore this email.</p>
        </div>
      </div>`,
    attachments: [{ filename: "logo.png", path: path.resolve("assets/logo.png"), cid: "logo" }],
  });
}
async function getSiteInfo() {
  const doc = await Content.findById("aadharshila-admin-settings").lean();
  const s = (doc?.data ?? {}) as Record<string, any>;
  const safeUrl = (url: unknown) => (typeof url === "string" && /^https?:\/\//i.test(url.trim()) ? url.trim() : "");

  const socials = [
    { label: "Instagram", url: safeUrl(s.instagram) },
    { label: "Facebook", url: safeUrl(s.facebook) },
    ...(Array.isArray(s.extraLinks)
      ? s.extraLinks.map((link: any) => ({ label: String(link?.label ?? "").trim(), url: safeUrl(link?.url) }))
      : []),
  ].filter((link) => link.label && link.url);

  const origin = process.env.CLIENT_ORIGIN?.split(",")[0].trim() ?? "";
  return {
    socials,
    phone: String(s.phone ?? "").trim(),
    email: String(s.email ?? "").trim(),
    address: String(s.address ?? "").trim(),
    website: origin.startsWith("https://") ? origin : "",
  };
}


export async function sendCustomerConfirmation(data: InquiryEmail) {
  const info = await getSiteInfo().catch(() => ({
    socials: [] as { label: string; url: string }[],
    phone: "",
    email: "",
    address: "",
    website: "",
  }));

  const pills = info.socials
    .map(
      (link) =>
        `<a href="${escapeHtml(link.url)}" style="display:inline-block;margin:4px;padding:9px 20px;border:1px solid #b18a62;border-radius:999px;color:#252622;font-size:12px;font-weight:bold;text-decoration:none">${escapeHtml(link.label)}</a>`,
    )
    .join("");

  const contactLine = [info.phone, info.email, info.address].filter(Boolean).map(escapeHtml).join(" &nbsp;·&nbsp; ");

  const followBlock =
    pills || contactLine
      ? `
        <div style="margin-top:30px;padding-top:26px;border-top:1px solid #eee6da">
          ${
            pills
              ? `<p style="margin:0 0 10px;color:#b18a62;font-size:11px;letter-spacing:3px">FOLLOW OUR WORK</p>${pills}`
              : ""
          }
          ${
            info.website
              ? `<p style="margin:14px 0 0"><a href="${escapeHtml(info.website)}" style="color:#252622;font-size:13px">Visit our website</a></p>`
              : ""
          }
          ${contactLine ? `<p style="margin:16px 0 0;color:#6f726a;font-size:12px;line-height:1.7">${contactLine}</p>` : ""}
        </div>`
      : "";

  await deliver({
    from: sender("Aadharshila Construction"),
    to: data.email,
    subject: "We received your inquiry | Aadharshila Construction",
    text: `Dear ${data.customerName}, thank you for contacting Aadharshila Construction. We have received your inquiry about ${data.service} and will get back to you soon.${
      info.socials.length ? "\n\nFollow us: " + info.socials.map((l) => `${l.label} ${l.url}`).join(" | ") : ""
    }`,
    html: `
      <div style="background:#f6f4ef;padding:28px 12px;font-family:Arial,Helvetica,sans-serif">
        <div style="max-width:520px;margin:auto;background:#ffffff;border-radius:14px;border-top:5px solid #b18a62;padding:36px 30px;text-align:center">
          <img src="cid:logo" alt="Aadharshila Construction" width="96" />
          <p style="margin:24px 0 6px;color:#b18a62;font-size:11px;letter-spacing:3px">THANK YOU</p>
          <h1 style="margin:0 0 16px;font:normal 26px Georgia,serif;color:#252622;line-height:1.3">
            We've received your inquiry, ${escapeHtml(data.customerName.split(" ")[0])}.
          </h1>
          <p style="margin:0;color:#4a4c46;font-size:15px;line-height:1.7">
            Thank you for reaching out about <strong>${escapeHtml(data.service)}</strong>.
            Our team will review your message and get back to you soon.
          </p>
          <div style="margin:26px 0;padding:16px 18px;background:#f6f4ef;border-radius:8px;text-align:left;color:#252622;font-size:14px;line-height:1.8">
            <span style="color:#b18a62;font-size:11px;letter-spacing:2px">YOUR REQUEST</span><br>
            Service: ${escapeHtml(data.service)}<br>
            Location: ${escapeHtml(data.location)}<br>
            Budget: ${escapeHtml(data.budget)}
          </div>
          <p style="margin:0;color:#8a8d85;font-size:12px;line-height:1.6">
            You can reply to this email if you'd like to add anything.<br>
            If you didn't make this request, you can safely ignore this message.
          </p>
          ${followBlock}
        </div>
      </div>`,
    attachments: [{ filename: "logo.png", path: path.resolve("assets/logo.png"), cid: "logo" }],
  });
}
export async function sendSecurityAlert(title: string, details: string[]) {
  const when = new Date().toLocaleString("en-GB", { timeZone: "Asia/Kathmandu", dateStyle: "medium", timeStyle: "short" });
  const lines = [...details, `Time: ${when} (Nepal time)`];

  await deliver({
    from: sender("Aadharshila Security"),
    to: process.env.ADMIN_EMAIL,
    subject: `Security alert: ${title}`,
    text: [title, ...lines].join("\n"),
    html: `
      <div style="background:#f6f4ef;padding:28px 12px;font-family:Arial,Helvetica,sans-serif">
        <div style="max-width:480px;margin:auto;background:#fff;border-radius:14px;border-top:5px solid #d64541;padding:32px 28px;text-align:center">
          <img src="cid:logo" alt="Aadharshila" width="80" />
          <p style="margin:22px 0 6px;color:#d64541;font-size:11px;letter-spacing:3px">SECURITY ALERT</p>
          <h1 style="margin:0 0 18px;font:normal 22px Georgia,serif;color:#252622">${escapeHtml(title)}</h1>
          <div style="text-align:left;background:#f6f4ef;border-radius:8px;padding:12px 16px">
            ${lines.map((line) => `<p style="margin:6px 0;color:#4a4c46;font-size:14px">${escapeHtml(line)}</p>`).join("")}
          </div>
          <p style="margin:18px 0 0;color:#8a8d85;font-size:12px;line-height:1.6">
            If this wasn't you, open Admin → Settings → Password and change your password right away,
            then use "Sign out of all devices".
          </p>
        </div>
      </div>`,
    attachments: [{ filename: "logo.png", path: path.resolve("assets/logo.png"), cid: "logo" }],
  });
}

export async function sendLoginCode(code: string, details: string[]) {
  const boxes = [...code]
    .map(
      (digit) =>
        `<td style="padding:0 3px"><div style="width:38px;line-height:48px;border:1px solid #b18a62;border-radius:6px;font-size:24px;font-weight:bold;text-align:center">${digit}</div></td>`,
    )
    .join("");

  await deliver({
    from: sender("Aadharshila Security"),
    to: process.env.ADMIN_EMAIL,
    subject: "Your Aadharshila sign-in code",
    text: `Your sign-in code is ${code}. It expires in 5 minutes.\n\n${details.join("\n")}\n\nIf this wasn't you, do not share this code and change your password.`,
    html: `
      <div style="background:#f6f4ef;padding:24px 12px;font-family:Arial,sans-serif;color:#252622">
        <div style="max-width:420px;margin:auto;background:#fff;border-radius:12px;padding:28px 16px;text-align:center;border-top:5px solid #b18a62">
          <img src="cid:logo" alt="Aadharshila" width="100" />
          <h2 style="margin:16px 0 6px">Confirm it's you</h2>
          <p style="margin:0 0 20px;color:#666;font-size:14px">Enter this code to finish signing in to the admin panel.</p>
          <table role="presentation" align="center" cellpadding="0" cellspacing="0"><tr>${boxes}</tr></table>
          <p style="margin:20px 0 4px;color:#666;font-size:13px">Select to copy:</p>
          <div style="display:inline-block;background:#f6f4ef;padding:8px 18px;border-radius:6px;font:bold 22px monospace;letter-spacing:4px">${code}</div>
          <p style="margin:20px 0 0;color:#8f2f24;font-size:13px">Expires in 5 minutes.</p>
          <div style="margin:20px 0 0;padding:12px 14px;background:#f6f4ef;border-radius:8px;text-align:left;color:#6f726a;font-size:12px;line-height:1.7">
            ${details.map((line) => escapeHtml(line)).join("<br>")}
          </div>
          <p style="color:#999;font-size:12px;line-height:1.6">If this wasn't you, don't share this code and change your password right away.</p>
        </div>
      </div>`,
    attachments: [{ filename: "logo.png", path: path.resolve("assets/logo.png"), cid: "logo" }],
  });
}