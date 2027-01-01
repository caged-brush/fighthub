import express from "express";
import cors from "cors";
import env from "dotenv";
import cookieParser from "cookie-parser";
import fightsRoutes from "./routes/fights.js";
import path from "path";
import fs from "fs";
import passport from "passport";
import multer from "multer";
import authProfileRoutes from "./routes/authProfile.js";
import { createServer } from "http";
import { Server } from "socket.io";
import { fileURLToPath } from "url";
import fightersRoute from "./routes/fighter.js";
import bookingRoutes from "./routes/booking.js";
import postsRoute from "./routes/posts.js";
import followersRoute from "./routes/followers.js";
import likesRoute from "./routes/likes.js";
import usersRoute from "./routes/users.js";
import profileRoutes from "./routes/profile.js";
import setupSocket from "./socket.js";
import requireAuth from "./middleware/requireAuth.js";
import scoutsRoutes from "./routes/scout.js";
import scoutWatchlistRoutes from "./routes/scoutWatchlistRoutes.js";
import inboxRoutes from "./routes/inbox.js";
import fightClipsRoutes from "./routes/fightClipsRoutes.js";
import supabase, { supabaseAdmin } from "./config/supabase.js";
import gymRoutes from "./routes/gymRoutes.js";
import coachRoutes from "./routes/coachRoutes.js";
import { createRateLimiter, uploadFilename, IMAGE_MIME } from "./middleware/security.js";
env.config();

const app = express();

// ===== CORS CONFIG (no more manual IP switching) =====
const allowedOrigins = [
  "https://kavyx.tech", "https://www.kavyx.tech", "https://fighthub.onrender.com",
  ...(process.env.CORS_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean),
  ...(process.env.NODE_ENV !== "production" ? ["http://localhost:3000", "http://localhost:19006"] : []),
];

// ===== PATH SETUP =====
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ===== JWT UTILITY =====

// ===== MIDDLEWARE =====

app.disable("x-powered-by");
// Set TRUST_PROXY_HOPS=1 on Render when requests pass through one trusted proxy.
if (/^[1-9]\d*$/.test(process.env.TRUST_PROXY_HOPS || "")) app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS));
app.use(createRateLimiter({ limit: 300, windowMs: 60_000 }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

app.use(
  cors({
    origin: function (origin, callback) {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  }),
);

app.use(cookieParser());
app.use(passport.initialize());

app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    console.log(
      "[REQ]",
      res.statusCode,
      req.method,
      req.route?.path || "[unmatched]",
      `${Date.now() - start}ms`,
    );
  });
  next();
});

// ===== EMAIL SETUP =====

// ===== FILE UPLOAD SETUP =====
const uploadDir = path.join(__dirname, "private-uploads");
fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, uploadDir),
  filename: (_, file, cb) => {
    const name = uploadFilename(file.mimetype);
    if (!name) return cb(new Error("Unsupported media type"));
    cb(null, name);
  },
});
const upload = multer({ storage, limits: { fileSize: 100 * 1024 * 1024, files: 1, fields: 10, parts: 12 },
  fileFilter: (_, file, cb) => cb(null, Boolean(uploadFilename(file.mimetype))) });
const imageUpload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 5, parts: 7 },
  fileFilter: (_, file, cb) => cb(null, Object.hasOwn(IMAGE_MIME, file.mimetype)) });
const mediaLimiter = createRateLimiter({ limit: 15, windowMs: 60_000, key: req => req.user?.id || req.ip });

// ===== ROUTES =====

app.use(postsRoute(supabase, upload, uploadDir, requireAuth, mediaLimiter));
app.use(followersRoute(supabase, requireAuth));
app.use(likesRoute(supabase, requireAuth));
app.use("/", usersRoute(supabase, requireAuth));
app.use(profileRoutes(supabase, imageUpload, requireAuth, mediaLimiter));
app.use("/fighters", fightersRoute(supabase, requireAuth));
app.use("/scouts", scoutsRoutes(supabase, requireAuth));
app.use("/scout", scoutWatchlistRoutes(supabase, requireAuth));
app.use("/inbox", inboxRoutes(supabase, requireAuth));
app.use("/fight-clips", fightClipsRoutes(supabase, supabaseAdmin, requireAuth, mediaLimiter));
app.use("/booking", bookingRoutes);
app.use("/auth", authProfileRoutes);
app.use("/fights", fightsRoutes);
app.use("/coach", coachRoutes);
app.use("/gyms", gymRoutes);
// ===== SOCKET.IO SETUP =====
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: allowedOrigins, methods: ["GET", "POST"], credentials: true },
  maxHttpBufferSize: 64 * 1024,
  allowRequest: (req, cb) => cb(null, !req.headers.origin || allowedOrigins.includes(req.headers.origin)),
});

setupSocket(io, supabaseAdmin);

// ===== HEALTH CHECK =====
app.get("/", (req, res) => res.send("FightHub backend is running ✅"));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof multer.MulterError) return res.status(err.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ message: "Upload exceeds allowed limits" });
  if (err.status === 413) return res.status(413).json({ message: "Request too large" });
  if (err.status === 400) return res.status(400).json({ message: "Invalid request" });
  console.error("[REQUEST] failed");
  return res.status(500).json({ message: "Internal server error" });
});

// ===== SERVER START =====
const port = process.env.PORT || 5001;
httpServer.listen(port, () => {
  console.log(`🔥 Server live on port ${port}`);
});
