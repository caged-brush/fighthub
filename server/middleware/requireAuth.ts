import type { RequestHandler } from "express";
import { supabaseAdmin } from "../config/supabase.js";
import type { AuthUser } from "../types/domain.js";

const requireAuth: RequestHandler = async (req, res, next) => {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (!token) return res.status(401).json({ message: "No token" });

  try {
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !data?.user) return res.status(401).json({ message: "Invalid token" });

    const { data: profile, error: profileError } = await supabaseAdmin
      .from("users")
      .select("id, role, scout_onboarded, fighter_onboarded, coach_onboarded")
      .eq("id", data.user.id)
      .maybeSingle<AuthUser>();
    if (profileError) return res.status(500).json({ message: "Profile lookup failed" });

    if (!profile || !profile.role) {
      // Only this specific onboarding endpoint may accept an authenticated user without a profile.
      if (req.method !== "POST" || req.baseUrl !== "/auth" || req.path !== "/set-role") {
        return res.status(404).json({ message: "User profile not found" });
      }
      req.user = null;
    } else {
      req.user = profile;
    }
    req.accessToken = token;
    req.supabaseUser = data.user;
    return next();
  } catch {
    return res.status(503).json({ message: "Authentication service unavailable" });
  }
};
export default requireAuth;
