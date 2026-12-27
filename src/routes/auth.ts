import { Router, type Request, type RequestHandler, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { createHmac, randomBytes, randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { Admin } from "../models/Admin.js";
import { sendLoginCode, sendResetCode, sendSecurityAlert } from "../utils/mailer.js";

const router = Router();

const limiter = (limit: number) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    message: { message: "Too many attempts. Try again in 15 minutes." },
  });

const hash = (value: string) =>
  createHmac("sha256", process.env.JWT_SECRET!).update(value).digest("hex");

// "none" is only for testing on separate free addresses (vercel.app + onrender.com).
// With your own domain, leave it unset.
const sameSite = (process.env.COOKIE_SAMESITE === "none" ? "none" : "lax") as "none" | "lax";

const cookieOptions = {
  httpOnly: true,
  sameSite,
  secure: process.env.NODE_ENV === "production",
};

const getAdmin = () =>
  Admin.findByIdAndUpdate(
    "admin",
    { $setOnInsert: { passwordHash: process.env.ADMIN_PASSWORD_HASH } },
    { upsert: true, returnDocument: "after" },
  );

const isAdminEmail = (email: string) =>
  email.trim().toLowerCase() === process.env.ADMIN_EMAIL?.toLowerCase();

const strongPassword = z
  .string()
  .min(8, "Use at least 8 characters")
  .max(64, "Use 64 characters or fewer")
  .regex(/[a-z]/, "Add a lowercase letter")
  .regex(/[A-Z]/, "Add an uppercase letter")
  .regex(/\d/, "Add a number")
  .regex(/[^A-Za-z0-9]/, "Add a symbol");

export async function isAdminRequest(req: Request) {
  try {
    const payload = jwt.verify(req.cookies.admin_token, process.env.JWT_SECRET!, { algorithms: ["HS256"] }) as { v: number };
    return payload.v === (await getAdmin())!.tokenVersion;
  } catch {
    return false;
  }
}

export const requireAdmin: RequestHandler = async (req, res, next) => {
  if (await isAdminRequest(req)) return next();
  res.status(401).json({ message: "Please sign in" });
};

const maskEmail = (email: string) => email.replace(/^(.{2}).*(@.*)$/, "$1•••$2");

function startSession(req: Request, res: Response, tokenVersion: number, remember: boolean) {
  const token = jwt.sign({ v: tokenVersion }, process.env.JWT_SECRET!, {
    algorithm: "HS256",
    expiresIn: remember ? "7d" : "12h",
  });
  res.cookie("admin_token", token, {
    ...cookieOptions,
    ...(remember ? { maxAge: 7 * 24 * 60 * 60 * 1000 } : {}),
  });

  sendSecurityAlert("New admin sign-in", [
    "Someone signed in to the admin panel.",
    `IP address: ${req.ip}`,
    `Device: ${(req.get("user-agent") ?? "unknown").slice(0, 120)}`,
  ]).catch((err) => console.error("Alert failed:", err));
}

router.post("/login", limiter(10), async (req, res) => {
  const { email, password, remember } = req.body ?? {};
  const admin = (await getAdmin())!;

  if (admin.lockUntil && admin.lockUntil > new Date()) {
    res.status(423).json({ message: "Too many failed attempts. Please try again in 15 minutes." });
    return;
  }

  // Always check the password, so response time doesn't reveal whether the email was right
  const passwordOk = typeof password === "string" && (await bcrypt.compare(password, admin.passwordHash));
  const valid = typeof email === "string" && isAdminEmail(email) && passwordOk;

  if (!valid) {
    const failed = admin.failedLogins + 1;
    await Admin.updateOne(
      { _id: "admin" },
      failed >= 5
        ? { $set: { failedLogins: 0, lockUntil: new Date(Date.now() + 15 * 60_000) } }
        : { $set: { failedLogins: failed } },
    );
    res.status(401).json({ message: "Wrong email or password" });
    return;
  }

    await Admin.updateOne({ _id: "admin" }, { $set: { failedLogins: 0 }, $unset: { lockUntil: 1 } });

  // LOGIN_2FA=off skips the email code (for local development only)
  if (process.env.LOGIN_2FA === "off") {
    startSession(req, res, admin.tokenVersion, Boolean(remember));
    res.json({ ok: true });
    return;
  }

  const code = String(randomInt(100000, 1000000));
  const challenge = randomBytes(32).toString("hex");
  await Admin.updateOne(
    { _id: "admin" },
    {
      $set: {
        loginOtpHash: hash(code),
        loginOtpExpires: new Date(Date.now() + 5 * 60_000),
        loginOtpAttempts: 0,
        loginChallengeHash: hash(challenge),
        loginRemember: Boolean(remember),
      },
    },
  );

  sendLoginCode(code, [
    `IP address: ${req.ip}`,
    `Device: ${(req.get("user-agent") ?? "unknown").slice(0, 120)}`,
  ]).catch((err) => console.error("Login code email failed:", err));

  res.json({ step: "verify", challenge, sentTo: maskEmail(process.env.ADMIN_EMAIL!) });
});

router.post("/login/verify", limiter(10), async (req, res) => {
  const { challenge, code } = req.body ?? {};
  if (typeof challenge !== "string" || typeof code !== "string") {
    res.status(400).json({ message: "Wrong or expired code" });
    return;
  }

  // Count the attempt first, so the code can't be guessed endlessly
  const admin = await Admin.findOneAndUpdate(
    {
      _id: "admin",
      loginChallengeHash: hash(challenge),
      loginOtpExpires: { $gt: new Date() },
      loginOtpAttempts: { $lt: 5 },
    },
    { $inc: { loginOtpAttempts: 1 } },
  );

  if (!admin || admin.loginOtpHash !== hash(code.trim())) {
    res.status(400).json({ message: "Wrong or expired code" });
    return;
  }

  await Admin.updateOne(
    { _id: "admin" },
    { $unset: { loginOtpHash: 1, loginOtpExpires: 1, loginChallengeHash: 1, loginRemember: 1 } },
  );

  startSession(req, res, admin.tokenVersion, Boolean(admin.loginRemember));
  res.json({ ok: true });
});

router.post("/forgot-password", limiter(5), async (req, res) => {
  const email = z.string().trim().email().safeParse(req.body?.email);
  if (!email.success) {
    res.status(400).json({ message: "Enter a valid email address" });
    return;
  }
  if (!isAdminEmail(email.data)) {
    res.status(404).json({ message: "No admin account uses this email" });
    return;
  }

  const code = String(randomInt(100000, 1000000));
  await getAdmin();
  await Admin.updateOne(
    { _id: "admin" },
    {
      $set: { otpHash: hash(code), otpExpires: new Date(Date.now() + 120_000), otpAttempts: 0 },
      $unset: { resetTokenHash: 1, resetExpires: 1 },
    },
  );
  sendResetCode(code).catch((err) => console.error("Reset email failed:", err));
res.json({ message: "Code sent" });
});

router.post("/verify-otp", limiter(10), async (req, res) => {
  const code = String(req.body?.code ?? "");
  const admin = await Admin.findOneAndUpdate(
    { _id: "admin", otpExpires: { $gt: new Date() }, otpAttempts: { $lt: 5 } },
    { $inc: { otpAttempts: 1 } },
  );

  if (!admin || admin.otpHash !== hash(code)) {
    res.status(400).json({ message: "Wrong or expired code" });
    return;
  }

  const resetToken = randomBytes(32).toString("hex");
  await Admin.updateOne(
    { _id: "admin" },
    {
      $set: { resetTokenHash: hash(resetToken), resetExpires: new Date(Date.now() + 10 * 60_000) },
      $unset: { otpHash: 1, otpExpires: 1 },
    },
  );
  res.json({ resetToken });
});

router.post("/reset-password", limiter(10), async (req, res) => {
  const password = strongPassword.safeParse(req.body?.password);
  if (!password.success) {
    res.status(400).json({ message: password.error.issues[0].message });
    return;
  }

  const admin = await Admin.findOneAndUpdate(
    { _id: "admin", resetTokenHash: hash(String(req.body?.resetToken)), resetExpires: { $gt: new Date() } },
    {
      $set: { passwordHash: await bcrypt.hash(password.data, 12) },
      $unset: { resetTokenHash: 1, resetExpires: 1 },
      $inc: { tokenVersion: 1 },
    },
  );

  if (!admin) {
    res.status(400).json({ message: "Session expired. Please request a new code." });
    return;
  }
  res.json({ ok: true });
});

router.post("/change-password", limiter(5), requireAdmin, async (req, res) => {
  const { currentPassword, newPassword } = req.body ?? {};
  const password = strongPassword.safeParse(newPassword);
  if (!password.success) {
    res.status(400).json({ message: password.error.issues[0].message });
    return;
  }

  const admin = await getAdmin();
  if (typeof currentPassword !== "string" || !(await bcrypt.compare(currentPassword, admin!.passwordHash))) {
    res.status(400).json({ message: "Current password is wrong" });
    return;
  }
  if (currentPassword === newPassword) {
    res.status(400).json({ message: "Choose a password you haven't used now" });
    return;
  }

  const updated = await Admin.findByIdAndUpdate(
    "admin",
    { $set: { passwordHash: await bcrypt.hash(password.data, 12) }, $inc: { tokenVersion: 1 } },
    { returnDocument: "after" },
  );

  // Other signed-in devices are logged out; this one stays signed in
  const token = jwt.sign({ v: updated!.tokenVersion }, process.env.JWT_SECRET!, {
    algorithm: "HS256",
    expiresIn: "7d",
  });
  res.cookie("admin_token", token, { ...cookieOptions, maxAge: 7 * 24 * 60 * 60 * 1000 });

  sendSecurityAlert("Your admin password was changed", [
    `IP address: ${req.ip}`,
    `Device: ${(req.get("user-agent") ?? "unknown").slice(0, 120)}`,
  ]).catch((err) => console.error("Alert failed:", err));

  res.json({ ok: true });
});

router.post("/logout-all", requireAdmin, async (_req, res) => {
  await Admin.updateOne({ _id: "admin" }, { $inc: { tokenVersion: 1 } });
  res.clearCookie("admin_token", cookieOptions);
  res.json({ ok: true });
});

router.post("/logout", (_req, res) => {
  res.clearCookie("admin_token", cookieOptions);
  res.json({ ok: true });
});

export default router;