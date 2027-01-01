import express, { Request, Response } from "express";
import requireAuth from "../middleware/requireAuth.js";
import { supabaseAdmin } from "../config/supabase.js";
import type { AuthUser, UserRole } from "../types/domain.js";

const router = express.Router();

interface SetRoleBody {
  role?: UserRole;
}

interface SetRoleSuccessResponse {
  ok: true;
  role: UserRole;
}

interface MeResponse {
  user: AuthUser | null;
}

interface ErrorResponse {
  message: string;
}

const VALID_ROLES: UserRole[] = ["fighter", "scout", "coach"];

router.post(
  "/set-role",
  requireAuth,
  async (
    req: Request<unknown, SetRoleSuccessResponse | ErrorResponse, SetRoleBody>,
    res: Response<SetRoleSuccessResponse | ErrorResponse>,
  ) => {
    const { role } = req.body;

    if (!role || !VALID_ROLES.includes(role)) {
      return res.status(400).json({ message: "Invalid role" });
    }

    if (!req.supabaseUser) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const userId = req.supabaseUser.id;
    // Do not allow an existing account to silently change its authorization role.
    if (req.user?.role && req.user.role !== role) {
      return res.status(409).json({ message: "Account role is already set" });
    }

    const { error: upsertError } = await supabaseAdmin.from("users").upsert({
      id: userId,
      role,
    }, { onConflict: "id", ignoreDuplicates: true });

    if (upsertError) {
      return res.status(400).json({ message: "Failed to initialize account" });
    }

    // A conditional write prevents concurrent initial-role requests from overwriting each other.
    const { error: assignError } = await supabaseAdmin.from("users").update({ role }).eq("id", userId).is("role", null);
    if (assignError) return res.status(500).json({ message: "Failed to set role" });
    const { data: assigned, error: assignedError } = await supabaseAdmin.from("users").select("role").eq("id", userId).single();
    if (assignedError) return res.status(500).json({ message: "Failed to check assigned role" });
    if (assigned?.role !== role) return res.status(409).json({ message: "Account role is already set" });

    if (role === "fighter") {
      const { error: fighterError } = await supabaseAdmin
        .from("fighters")
        .upsert({ user_id: userId });

      if (fighterError) {
        return res.status(500).json({ message: "Failed to initialize account" });
      }
    }

    if (role === "scout") {
      const { error: scoutError } = await supabaseAdmin
        .from("scouts")
        .upsert({ user_id: userId });

      if (scoutError) {
        return res.status(500).json({ message: "Failed to initialize account" });
      }
    }

    if (role === "coach") {
      const { error: coachError } = await supabaseAdmin
        .from("coaches")
        .upsert({ user_id: userId });

      if (coachError) {
        return res.status(500).json({ message: "Failed to initialize account" });
      }
    }

    return res.json({ ok: true, role });
  },
);

router.get(
  "/me",
  requireAuth,
  async (req: Request, res: Response<MeResponse | ErrorResponse>) => {
    return res.json({ user: req.user });
  },
);

export default router;
