// socket.js
import { supabaseAsUser } from "./config/supabaseUser.js";
import { isUuid } from "./middleware/security.js";
import { sendPushNotification } from "./utils/sendPushNotification.js";

export default function setupSocket(io, supabaseAdmin) {
  const users = new Map();
  const norm = (v) => String(v ?? "").trim();

  io.use(async (socket, next) => {
    const raw = socket.handshake?.auth?.token;
    if (typeof raw !== "string") return next(new Error("unauthorized"));
    const token = raw.startsWith("Bearer ") ? raw.slice(7) : raw;
    try {
      const { data, error } = await supabaseAdmin.auth.getUser(token);
      if (error || !isUuid(data?.user?.id)) return next(new Error("unauthorized"));
      socket.data.userId = data.user.id;
      socket.data.accessToken = token;
      return next();
    } catch {
      return next(new Error("unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const uid = socket.data.userId;
    const supabase = supabaseAsUser(socket.data.accessToken);
    let windowStart = Date.now(), events = 0;
    socket.use(async (_, next) => {
      if (Date.now() - windowStart >= 60_000) { windowStart = Date.now(); events = 0; }
      if (++events > 60) return next(new Error("rate limited"));
      try {
        const { data, error } = await supabaseAdmin.auth.getUser(socket.data.accessToken);
        if (error || data?.user?.id !== uid) { socket.disconnect(true); return; }
        return next();
      } catch { return next(new Error("unauthorized")); }
    });

    if (!users.has(uid)) users.set(uid, new Set());
    users.get(uid).add(socket.id);

    socket.on("load-messages", async (payload) => {
      const { recipientId } = payload || {};
      const rid = norm(recipientId);
      if (!isUuid(rid)) return;

      try {
        const { data, error } = await supabase
          .from("messages")
          .select("id, sender_id, recipient_id, message, timestamp")
          .or(
            `and(sender_id.eq.${uid},recipient_id.eq.${rid}),and(sender_id.eq.${rid},recipient_id.eq.${uid})`,
          )
          .order("timestamp", { ascending: false }).limit(100);

        if (error) throw error;

        io.to(socket.id).emit("message-history", (data || []).reverse());
      } catch (err) {
        console.error("Error loading message history:", err?.message || err);
      }
    });

    socket.on("private-message", async (payload) => {
      const { recipientId, message } = payload || {};
      const rid = norm(recipientId);
      const msg = typeof message === "string" ? message.trim() : "";

      if (!isUuid(rid) || !msg || msg.length > 4000) return;

      const sid = uid;

      let saved;

      try {
        const { data, error } = await supabase
          .from("messages")
          .insert([{ sender_id: sid, recipient_id: rid, message: msg }])
          .select("id, sender_id, recipient_id, message, timestamp")
          .single();

        if (error) throw error;

        saved = data;
      } catch (err) {
        console.error("Error saving message:", err?.message || err);
        return;
      }

      const outgoing = {
        id: saved.id,
        message: saved.message,
        senderId: saved.sender_id,
        recipientId: saved.recipient_id,
        timestamp: saved.timestamp,
      };

      const recipientSockets = users.get(rid);
      if (recipientSockets) {
        for (const socketId of recipientSockets) {
          io.to(socketId).emit("private-message", outgoing);
        }
      }

      const senderSockets = users.get(sid);
      if (senderSockets) {
        for (const socketId of senderSockets) {
          io.to(socketId).emit("private-message", outgoing);
        }
      }

      try {
        const { data: sender } = await supabase
          .from("users")
          .select("fname, lname")
          .eq("id", sid)
          .maybeSingle();

        const { data: recipient, error: recipientError } = await supabase
          .from("users")
          .select("expo_push_token")
          .eq("id", rid)
          .maybeSingle();

        if (recipientError) throw recipientError;

        const senderName =
          [sender?.fname, sender?.lname].filter(Boolean).join(" ") || "Someone";

        if (recipient?.expo_push_token) {
          await sendPushNotification(
            recipient.expo_push_token,
            senderName,
            msg.length > 80 ? `${msg.slice(0, 80)}...` : msg,
            {
              type: "message",
              senderId: sid,
              recipientId: rid,
              messageId: saved.id,
            },
          );
        }
      } catch (err) {
        console.error(
          "[push] message notification failed:",
          err?.message || err,
        );
      }
    });

    socket.on("disconnect", () => {
      if (users.has(uid)) {
        const set = users.get(uid);
        set.delete(socket.id);
        if (set.size === 0) users.delete(uid);
      }

      
    });
  });
}
