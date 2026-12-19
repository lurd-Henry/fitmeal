import { Router } from "express";

const staffRoles = ["admin", "inventory_supervisor", "chef", "hostess"];

export function createStaffPermissionsRouter({ pool, authenticate, allow }) {
  const router = Router();

  router.get("/", authenticate, allow("admin", "inventory_supervisor"), async (req, res) => {
    try {
      const { rows } = await pool.query("SELECT id,full_name,email,role,is_active FROM users WHERE team_id=$1 AND is_active=TRUE AND ($2='admin' OR role<>'admin') ORDER BY lower(full_name)", [req.user.teamId, req.user.role]);
      res.json({ staff: rows });
    } catch (error) { console.error("Staff list failed:", error.code); res.status(500).json({ message: "Could not load staff." }); }
  });

  router.patch("/:id/role", authenticate, allow("admin"), async (req, res) => {
    const staffId = req.params.id;
    const role = req.body?.role;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(staffId) || !staffRoles.includes(role))
      return res.status(400).json({ message: "Choose a valid staff account and role." });
    if (staffId === req.user.sub) return res.status(400).json({ message: "You cannot change your own role." });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (role !== "admin") {
        const remaining = await client.query("SELECT COUNT(*) AS count FROM users WHERE team_id=$1 AND role='admin' AND is_active=TRUE AND id<>$2", [req.user.teamId, staffId]);
        if (Number(remaining.rows[0]?.count || 0) < 1) { await client.query("ROLLBACK"); return res.status(409).json({ message: "Keep at least one active administrator on the team." }); }
      }
      const { rows } = await client.query("UPDATE users SET role=$1,updated_at=NOW() WHERE id=$2 AND team_id=$3 AND is_active=TRUE RETURNING id,full_name,email,role", [role, staffId, req.user.teamId]);
      if (!rows[0]) { await client.query("ROLLBACK"); return res.status(404).json({ message: "Active staff member not found." }); }
      await client.query(`INSERT INTO operations_audit(team_id,actor_id,actor_name,action,entity_type,entity_id,details)
        VALUES($1,$2,$3,'staff.role.updated','staff',$4,$5::jsonb)`, [req.user.teamId, req.user.sub, req.user.name || "Administrator", staffId, JSON.stringify({ role })]);
      await client.query("COMMIT");
      res.json({ user: rows[0] });
    } catch (error) { await client.query("ROLLBACK"); console.error("Staff role update failed:", error.code); res.status(500).json({ message: "Could not update staff permissions." }); }
    finally { client.release(); }
  });

  return router;
}
