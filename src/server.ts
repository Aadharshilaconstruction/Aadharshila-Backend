import { rateLimit } from "express-rate-limit";
import "dotenv/config";
import { setServers } from "node:dns";
import express, { type ErrorRequestHandler } from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import authRoutes from "./routes/auth.js";
import inquiryRoutes from "./routes/inquiries.js";
import comparisonRoutes from "./routes/comparisons.js";
import contentRoutes from "./routes/content.js";

if (process.env.NODE_ENV !== "production") setServers(["8.8.8.8", "1.1.1.1"]);

const { PORT = "5000", MONGODB_URI, CLIENT_ORIGIN } = process.env;
if (!MONGODB_URI || !CLIENT_ORIGIN) {
  throw new Error("MONGODB_URI and CLIENT_ORIGIN are required");
}

const { JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD_HASH } = process.env;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must be at least 32 characters");
}
if (!ADMIN_EMAIL || !ADMIN_PASSWORD_HASH?.startsWith("$2")) {
  throw new Error("ADMIN_EMAIL and ADMIN_PASSWORD_HASH are required");
}

const allowedOrigins = CLIENT_ORIGIN.split(",").map((origin) => origin.trim());

const app = express();
app.set("trust proxy", 1); // for hosting behind one proxy
app.use(helmet());
app.use(cors({ origin: allowedOrigins, credentials: true }));

// Browsers always send Origin on writes, so other websites can't trigger actions as the admin
app.use((req, res, next) => {
  const origin = req.get("origin");
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && origin && !allowedOrigins.includes(origin)) {
    res.status(403).json({ message: "Blocked request" });
    return;
  }
  next();
});

// Private data must never be cached
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

// Private data must never be cached
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

// General limit for every API route
app.use("/api", rateLimit({ windowMs: 15 * 60 * 1000, limit: 600 }));

app.use(cookieParser());

app.use(cookieParser());
app.use("/api/content", contentRoutes);
app.use(express.json({ limit: "20kb" }));
app.use("/api/comparisons", comparisonRoutes);

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});
app.use("/api/auth", authRoutes);
app.use("/api/inquiries", inquiryRoutes);

const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  console.error(err);
  res.status(err.status ?? 500).json({ message: "Something went wrong" });
};
app.use(errorHandler);

await mongoose.connect(MONGODB_URI);
app.listen(Number(PORT), () => console.log(`API running on port ${PORT}`));