import express from "express";
import cors from "cors";
import helmet from "helmet";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";
import crypto from "node:crypto";
import { createOperationsRouter } from "./operations.js";
import { createStaffPermissionsRouter } from "./staff-permissions.js";
import { createInventoryWorkflows, lockInventoryName, inventoryEvent, convertStockUnits } from "./inventory-workflows.js";
import { createDailySupplyRouter } from "./daily-supply.js";

import pool from "./config/db.js";

dotenv.config();

const app = express();

app.use(helmet());

app.use(cors({
    origin: process.env.CLIENT_URL || "https://mystock-gmpr.onrender.com",
    credentials: true
}));

// Shopify signs the original request bytes; preserve them for webhook verification.
app.use(express.json({ verify: (req, res, buffer) => { req.rawBody = Buffer.from(buffer); } }));


const PORT = process.env.PORT || 5000;
const roles = ["admin", "inventory_supervisor", "chef", "hostess"];

function issueToken(user) {
    return jwt.sign({ sub: user.id, role: user.role, name: user.full_name, teamId: user.team_id }, process.env.JWT_SECRET, { expiresIn: "12h" });
}

function authenticate(req, res, next) {
    const token = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : null;
    if (!token) return res.status(401).json({ message: "Please sign in." });
    try { req.user = jwt.verify(token, process.env.JWT_SECRET); next(); }
    catch { return res.status(401).json({ message: "Session expired. Please sign in again." }); }
}

function allow(...allowed) {
    return (req, res, next) => allowed.includes(req.user.role) ? next() : res.status(403).json({ message: "Your role does not allow this action." });
}

app.use("/api/operations", createOperationsRouter({ pool, authenticate, allow }));
app.use("/api/staff", createStaffPermissionsRouter({ pool, authenticate, allow }));
app.use("/api/daily-supply", createDailySupplyRouter({ pool, authenticate }));

function isUsageTracked(item) {
    const category = String(item.category || "").toLowerCase().replace(/[^a-z]/g, "");
    return !["stationery", "stationary", "cutlery", "cutleries", "tissue", "tissues", "cleaningmaterial", "cleaningmaterials"].includes(category);
}

function isRestockDay(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value && [1, 4].includes(date.getUTCDay());
}

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });

app.post("/api/auth/register-team", loginLimiter, async (req, res) => {
    const { teamName, fullName, email, password } = req.body || {};
    if (!teamName?.trim() || !fullName?.trim() || !email?.trim() || typeof password !== "string" || password.length < 10)
        return res.status(400).json({ message: "Provide a restaurant/team name, your name, email, and a password of at least 10 characters." });
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const team = await client.query("INSERT INTO teams(name) VALUES($1) RETURNING id,name", [teamName.trim()]);
        const passwordHash = await bcrypt.hash(password, 12);
        const result = await client.query(`INSERT INTO users(full_name,email,password_hash,role,team_id)
          VALUES($1,lower($2),$3,'inventory_supervisor',$4) RETURNING id,full_name,email,role,team_id`, [fullName.trim(), email.trim(), passwordHash, team.rows[0].id]);
        await client.query("COMMIT");
        const user = { ...result.rows[0], team_name: team.rows[0].name };
        res.status(201).json({ token: issueToken(user), user });
    } catch (error) {
        await client.query("ROLLBACK");
        if (error.code === "23505") return res.status(409).json({ message: "An account with that email already exists. Sign in or use a different email." });
        console.error(error); res.status(500).json({ message: "Could not create your restaurant team." });
    } finally { client.release(); }
});

app.get("/api/auth/setup-status", async (req, res) => {
    try {
        const { rows } = await pool.query("SELECT EXISTS(SELECT 1 FROM users WHERE role = 'inventory_supervisor' AND is_active = TRUE) AS ready");
        res.json({ setupRequired: !rows[0].ready });
    } catch (error) { console.error(error); res.status(503).json({ message: "Could not check setup status." }); }
});

app.post("/api/auth/register", loginLimiter, async (req, res) => {
    const { fullName, email, password, bootstrapSecret } = req.body || {};
    if (!fullName?.trim() || !email?.trim() || typeof password !== "string" || password.length < 10 || !bootstrapSecret)
        return res.status(400).json({ message: "Provide your name, email, a password of at least 10 characters, and setup key." });
    const suppliedSecret = Buffer.from(String(bootstrapSecret));
    const configuredSecret = Buffer.from(process.env.BOOTSTRAP_SECRET || "");
    if (!configuredSecret.length || suppliedSecret.length !== configuredSecret.length || !crypto.timingSafeEqual(suppliedSecret, configuredSecret))
        return res.status(403).json({ message: "Invalid setup key." });
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const exists = await client.query("SELECT 1 FROM users WHERE role = 'inventory_supervisor' AND is_active = TRUE LIMIT 1");
        if (exists.rowCount) { await client.query("ROLLBACK"); return res.status(403).json({ message: "Initial setup is already complete. Ask a supervisor to add your account." }); }
        const team = await client.query("INSERT INTO teams(name) VALUES($1) RETURNING id,name", [`${fullName.trim()}'s team`]);
        const hash = await bcrypt.hash(password, 12);
        const { rows } = await client.query("INSERT INTO users(full_name,email,password_hash,role,team_id) VALUES($1,lower($2),$3,'inventory_supervisor',$4) RETURNING id,full_name,email,role,team_id", [fullName.trim(), email.trim(), hash, team.rows[0].id]);
        await client.query("COMMIT");
        res.status(201).json({ token: issueToken(rows[0]), user: { ...rows[0], team_name: team.rows[0].name } });
    } catch (error) {
        await client.query("ROLLBACK");
        if (error.code === "23505") return res.status(409).json({ message: "An account with that email already exists." });
        console.error(error); res.status(500).json({ message: "Could not complete setup." });
    } finally { client.release(); }
});

app.post("/api/auth/login", loginLimiter, async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    try {
        const { rows } = await pool.query(`SELECT u.id,u.full_name,u.email,u.password_hash,u.role,u.is_active,u.team_id,t.name AS team_name
          FROM users u JOIN teams t ON t.id=u.team_id WHERE u.email=lower($1)`, [email]);
        const user = rows[0];
        if (!user || !user.is_active || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ message: "Email or password is incorrect." });
        res.json({ token: issueToken(user), user: { id: user.id, full_name: user.full_name, email: user.email, role: user.role, team_id: user.team_id, team_name: user.team_name } });
    } catch (error) { console.error(error); res.status(500).json({ message: "Could not sign in." }); }
});

app.get("/api/auth/me", authenticate, async (req, res) => {
    const { rows } = await pool.query("SELECT u.id,u.full_name,u.email,u.role,u.team_id,t.name AS team_name FROM users u JOIN teams t ON t.id=u.team_id WHERE u.id=$1 AND u.is_active=TRUE", [req.user.sub]);
    if (!rows[0]) return res.status(401).json({ message: "Account is inactive." });
    res.json({ user: rows[0] });
});

app.use("/api/inventory", createInventoryWorkflows({pool,authenticate,allow}));

app.get("/api/inventory", authenticate, async (req, res) => {
    try {
        const { rows } = await pool.query(`SELECT inventory_items.*,
            ROUND(inventory_items.quantity * inventory_items.unit_value + inventory_items.count_quantity * inventory_items.count_unit_value,2) AS total_value,
            CASE WHEN inventory_items.physically_unavailable OR (inventory_items.quantity=0 AND inventory_items.count_quantity=0) THEN 'Out of Stock'
                 WHEN inventory_items.minimum_stock>0 AND inventory_items.quantity<=inventory_items.minimum_stock THEN 'Low on Stock'
                 WHEN inventory_items.minimum_count_quantity>0 AND inventory_items.count_quantity<=inventory_items.minimum_count_quantity THEN 'Low on Stock'
                 ELSE 'In Stock' END AS stock_status,
            CASE WHEN inventory_items.essential_item AND NOT inventory_items.physically_unavailable AND inventory_items.quantity+inventory_items.count_quantity>0
              AND ((inventory_items.minimum_stock>0 AND inventory_items.quantity<=inventory_items.minimum_stock/2)
                OR (inventory_items.minimum_count_quantity>0 AND inventory_items.count_quantity<=inventory_items.minimum_count_quantity/2))
              THEN 'Critical' ELSE NULL END AS alert_level,
            CASE WHEN inventory_items.minimum_stock>0 THEN ROUND(inventory_items.quantity/inventory_items.minimum_stock*100,1) ELSE NULL END AS stock_percentage
            ,COALESCE((SELECT SUM(t.quantity) FROM inventory_transactions t
              WHERE t.item_id=inventory_items.id AND t.transaction_type='stock_withdrawn'
                AND (t.created_at AT TIME ZONE 'Africa/Lagos')::date=(NOW() AT TIME ZONE 'Africa/Lagos')::date),0) AS used_today,
            COALESCE((SELECT SUM(t.count_quantity) FROM inventory_transactions t
              WHERE t.item_id=inventory_items.id AND t.transaction_type='stock_withdrawn'
                AND (t.created_at AT TIME ZONE 'Africa/Lagos')::date=(NOW() AT TIME ZONE 'Africa/Lagos')::date),0) AS used_count_today
          FROM inventory_items
          WHERE inventory_items.team_id=$1
          ORDER BY lower(COALESCE(inventory_items.category,'Uncategorized')), lower(inventory_items.item_name)`, [req.user.teamId]);
        res.json({ items: rows });
    } catch (error) {
        console.error("Could not load inventory:", { code: error.code, message: error.message });
        if (error.code === "42703" || error.code === "42P01") return res.status(503).json({ message: "The inventory database is missing columns or tables required by this app. Apply pending migrations 001-006 in order in Neon, then reload." });
        if (error.code === "28P01" || error.code === "3D000" || error.code === "ECONNREFUSED" || error.code === "ETIMEDOUT") return res.status(503).json({ message: "The API cannot connect to Neon. Check DATABASE_URL in the Render API service environment." });
        res.status(500).json({ message: "Could not load inventory. Check the backend logs for the database error." });
    }
});

app.post("/api/inventory", authenticate, allow("inventory_supervisor"), async (req, res) => {
    const { specialId = "", itemName, category = "", unit = "kg", countUnit = "pieces", quantity = 0, countQuantity = 0, unitValue = 0, countUnitValue = 0, shopifyVariantId = "" } = req.body || {};
    const qty = Number(quantity || 0), countQty = Number(countQuantity || 0);
    const min = qty > 0 ? Math.max(0.001, Math.round(qty * 250) / 1000) : 0, minCount = countQty / 4;
    const price = Number(unitValue || 0), countPrice = Number(countUnitValue || 0);
    if (!itemName?.trim() || String(specialId).trim().length > 40 || !Number.isFinite(qty) || qty < 0 || !Number.isFinite(countQty) || !Number.isInteger(countQty) || countQty < 0 || (qty > 0 && !unit?.trim()) || (countQty > 0 && !countUnit?.trim()) || !Number.isFinite(min) || min < 0 || !Number.isFinite(minCount) || minCount < 0 || !Number.isFinite(price) || price < 0 || !Number.isFinite(countPrice) || countPrice < 0)
        return res.status(400).json({ message: "Enter a name and valid stock amounts. Add a unit for each amount you enter." });
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const duplicate = await lockInventoryName(client,req.user.teamId,itemName);
        if (duplicate) {await client.query("ROLLBACK");return res.status(409).json({code:"DUPLICATE_ITEM",message:"An item with this name already exists. Select it to receive stock.",item:duplicate});}
        const resolvedSpecialId = String(specialId).trim() || `MS-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
        const result = await client.query(`INSERT INTO inventory_items(team_id,special_id,item_name,category,unit,count_unit,quantity,count_quantity,minimum_stock,minimum_count_quantity,unit_value,count_unit_value,shopify_variant_id,created_by,initial_weight,initial_count)
          VALUES($1,$2,$3,$4,NULLIF($5,''),$6,$7,$8,$9,$10,$11,$12,NULLIF($13,''),$14,NULLIF($7::numeric,0),NULLIF($8::numeric,0)) RETURNING *`, [req.user.teamId, resolvedSpecialId, itemName.trim(), category.trim(), String(unit).trim(), String(countUnit).trim() || "pieces", qty, countQty, min, minCount, price, countPrice, String(shopifyVariantId).trim(), req.user.sub]);
        await inventoryEvent(client,req.user,result.rows[0].id,"item_added");
        if (qty > 0 || countQty > 0) await client.query(`INSERT INTO inventory_transactions(item_id,performed_by,transaction_type,quantity,count_quantity,balance_before,balance_after,count_balance_before,count_balance_after,notes,weight_unit_snapshot,count_unit_snapshot)
          VALUES($1,$2,'stock_received',$3,$4,0,$3,0,$4,'Opening stock',$5,$6)`, [result.rows[0].id, req.user.sub, qty, countQty, result.rows[0].unit,result.rows[0].count_unit]);
        await client.query("COMMIT"); res.status(201).json({ item: result.rows[0] });
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("Could not add inventory item:", { code: error.code, constraint: error.constraint, message: error.message });
        if (error.code === "23505" && error.constraint?.includes("special_id")) return res.status(409).json({ message: "That special ID is already in use in this team." });
        if (error.code === "23505") return res.status(409).json({ message: "That Shopify variant is already linked to an item." });
        if (error.code === "42703" || error.code === "42P01") return res.status(503).json({ message: "The database is missing columns or tables required by this app. Apply any pending migrations 001-006 in order in Neon, then try again." });
        if (error.code === "23502") return res.status(409).json({ message: "Your session or database setup is out of date. Sign out and sign in again after updating the database." });
        res.status(500).json({ message: "Could not add item. Check the backend logs for the database error." });
    }
    finally { client.release(); }
});

app.patch("/api/inventory/:id/details", authenticate, allow("inventory_supervisor"), async (req, res) => {
    const { itemName, category, price, priceBasis } = req.body || {};
    const amount = price === "" || price == null ? 0 : Number(price);
    if (typeof itemName !== "string" || !itemName.trim() || itemName.trim().length > 150 ||
        typeof category !== "string" || !category.trim() || category.trim().length > 100 ||
        !["weight", "count"].includes(priceBasis) || !Number.isFinite(amount) || amount < 0)
        return res.status(400).json({ message: "Enter a valid name, category and optional price." });
    const client=await pool.connect();
    try {
        await client.query("BEGIN");
        const existing=(await client.query("SELECT * FROM inventory_items WHERE id=$1 AND team_id=$2 FOR UPDATE",[req.params.id,req.user.teamId])).rows[0];
        if (!existing) {await client.query("ROLLBACK");return res.status(404).json({message:"Item not found."});}
        const duplicate=await lockInventoryName(client,req.user.teamId,itemName,req.params.id);
        if (duplicate) {await client.query("ROLLBACK");return res.status(409).json({code:"DUPLICATE_ITEM",message:"Another item already has this name.",item:duplicate});}
        let converted;
        try {converted=convertStockUnits(existing,req.body || {});}
        catch (error) {await client.query("ROLLBACK");return res.status(400).json({message:error.message});}
        const { rows } = await client.query(`UPDATE inventory_items SET item_name=$1,category=$2,
          unit_value=$3,count_unit_value=$4,unit=$5,count_unit=$6,quantity=$7,count_quantity=$8,
          minimum_stock=$9,minimum_count_quantity=$10,initial_weight=$11,initial_count=$12,
          updated_at=NOW() WHERE id=$13 AND team_id=$14 RETURNING *`,
          [itemName.trim(),category.trim(),priceBasis==="weight"?amount:converted.unit_value,
           priceBasis==="count"?amount:converted.count_unit_value,converted.unit,converted.count_unit,
           converted.quantity,converted.count_quantity,converted.minimum_stock,converted.minimum_count_quantity,
           converted.initial_weight,converted.initial_count,req.params.id,req.user.teamId]);
        const conversions=[];
        if (converted.unit!==existing.unit) conversions.push("Weight unit "+existing.unit+" to "+converted.unit+" × "+req.body.weightFactor);
        if (converted.count_unit!==existing.count_unit) conversions.push("Count unit "+existing.count_unit+" to "+converted.count_unit+" × "+req.body.countFactor);
        await inventoryEvent(client,req.user,req.params.id,"item_updated",conversions.join("; ")||"Item details updated");
        await client.query("COMMIT");
        res.json({ item: rows[0] });
    } catch (error) { await client.query("ROLLBACK"); res.status(500).json({ message: "Could not update item details." }); }
    finally {client.release();}
});

app.post("/api/inventory/:id/receive", authenticate, allow("inventory_supervisor"), async (req, res) => {
    const amount = Number(req.body?.amount || 0), countAmount = Number(req.body?.countAmount || 0);
    const requestedCountUnit = typeof req.body?.countUnit === "string" ? req.body.countUnit.trim() : "";
    if (!Number.isFinite(amount) || amount < 0 || !Number.isFinite(countAmount) || !Number.isInteger(countAmount) || countAmount < 0 || (amount === 0 && countAmount === 0)) return res.status(400).json({ message: "Enter a positive amount by weight or a whole count amount, or both." });
    if (countAmount > 0 && (!requestedCountUnit || requestedCountUnit.length > 30)) return res.status(400).json({ message: "Choose a count unit for the amount received." });
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const { rows } = await client.query("SELECT * FROM inventory_items WHERE id=$1 AND team_id=$2 FOR UPDATE", [req.params.id, req.user.teamId]);
        if (!rows[0]) { await client.query("ROLLBACK"); return res.status(404).json({ message: "Item not found." }); }
        const requestId = req.body?.requestId || null;
        if (requestId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {await client.query("ROLLBACK");return res.status(400).json({message:"Invalid receipt reference."});}
        if (requestId && (await client.query("SELECT id FROM inventory_transactions WHERE request_id=$1 AND item_id=$2",[requestId,req.params.id])).rowCount) {
            await client.query("COMMIT");return res.json({quantity:rows[0].quantity,countQuantity:rows[0].count_quantity});
        }
        const before = Number(rows[0].quantity), after = before + amount, countBefore = Number(rows[0].count_quantity), countAfter = countBefore + countAmount;
        if (countAmount > 0 && countBefore > 0 && requestedCountUnit !== rows[0].count_unit) { await client.query("ROLLBACK"); return res.status(409).json({ message: "Use up the existing count stock before changing its unit." }); }
        const nextCountUnit = countAmount > 0 ? requestedCountUnit : rows[0].count_unit;
        const initialWeight = rows[0].initial_weight == null ? (amount > 0 ? amount : null) : Number(rows[0].initial_weight);
        const unitChanged = nextCountUnit !== rows[0].count_unit;
        const initialCount = unitChanged || rows[0].initial_count == null ? (countAmount > 0 ? countAmount : null) : Number(rows[0].initial_count);
        const minimumStock = rows[0].initial_weight == null && initialWeight != null ? Math.max(0.001, Math.round(initialWeight * 250) / 1000) : Number(rows[0].minimum_stock || 0);
        const minimumCount = unitChanged || rows[0].initial_count == null ? (initialCount || 0) / 4 : Number(rows[0].minimum_count_quantity || 0);
        await client.query("UPDATE inventory_items SET quantity=$2,count_quantity=$3,count_unit=$4,minimum_stock=$5,minimum_count_quantity=$6,initial_weight=$7,initial_count=$8,physically_unavailable=FALSE,updated_at=NOW() WHERE id=$1", [req.params.id, after, countAfter, nextCountUnit, minimumStock, minimumCount, initialWeight, initialCount]);
        await client.query("INSERT INTO inventory_transactions(item_id,performed_by,transaction_type,quantity,count_quantity,balance_before,balance_after,count_balance_before,count_balance_after,weight_unit_snapshot,count_unit_snapshot,request_id) VALUES($1,$2,'stock_received',$3,$4,$5,$6,$7,$8,$9,$10,$11)", [req.params.id, req.user.sub, amount, countAmount, before, after, countBefore, countAfter, rows[0].unit,nextCountUnit,requestId]);
        await client.query("COMMIT"); res.json({ quantity: after, countQuantity: countAfter, minimumStock, minimumCountQuantity: minimumCount });
    } catch (error) { await client.query("ROLLBACK"); console.error(error); res.status(500).json({ message: "Could not receive stock." }); }
    finally { client.release(); }
});

app.post("/api/inventory/:id/withdraw", authenticate, allow("chef"), async (req, res) => {
    const amount = Number(req.body?.amount || 0), countAmount = Number(req.body?.countAmount || 0);
    if (!Number.isFinite(amount) || amount < 0 || !Number.isFinite(countAmount) || !Number.isInteger(countAmount) || countAmount < 0 || (amount === 0 && countAmount === 0)) return res.status(400).json({ message: "Enter a positive amount by weight or a whole count amount, or both." });
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const { rows } = await client.query("SELECT * FROM inventory_items WHERE id=$1 AND team_id=$2 FOR UPDATE", [req.params.id, req.user.teamId]);
        if (!rows[0]) { await client.query("ROLLBACK"); return res.status(404).json({ message: "Item not found." }); }
        if (!isUsageTracked(rows[0])) { await client.query("ROLLBACK"); return res.status(403).json({ message: "Usage tracking is turned off for stationery, cutlery, tissues, and cleaning materials." }); }
        if (rows[0].physically_unavailable) {await client.query("ROLLBACK");return res.status(409).json({message:"This item is physically unavailable. Ask a supervisor to reconcile stock."});}
        const before = Number(rows[0].quantity), countBefore = Number(rows[0].count_quantity);
        const duplicate = await client.query(`SELECT id FROM inventory_transactions
          WHERE item_id=$1 AND transaction_type='stock_withdrawn' AND quantity=$2 AND count_quantity=$3
            AND created_at >= NOW()-INTERVAL '10 minutes' ORDER BY created_at DESC LIMIT 1`, [req.params.id, amount, countAmount]);
        if (duplicate.rows[0]) { await client.query("ROLLBACK"); return res.status(409).json({ code: "DUPLICATE_DEDUCTION", message: "This exact deduction was already recorded in the last 10 minutes. No stock was changed." }); }
        if (amount > before || countAmount > countBefore) { await client.query("ROLLBACK"); return res.status(409).json({ message: "The amount used cannot exceed available weight or count." }); }
        const after = before - amount, countAfter = countBefore - countAmount;
        await client.query("UPDATE inventory_items SET quantity=$2,count_quantity=$3,updated_at=NOW() WHERE id=$1", [req.params.id, after, countAfter]);
        await client.query("INSERT INTO inventory_transactions(item_id,performed_by,transaction_type,quantity,count_quantity,balance_before,balance_after,count_balance_before,count_balance_after,notes,weight_unit_snapshot,count_unit_snapshot) VALUES($1,$2,'stock_withdrawn',$3,$4,$5,$6,$7,$8,'Kitchen use',$9,$10)", [req.params.id, req.user.sub, amount, countAmount, before, after, countBefore, countAfter,rows[0].unit,rows[0].count_unit]);
        await client.query("COMMIT"); res.json({ quantity: after, countQuantity: countAfter });
    } catch (error) { await client.query("ROLLBACK"); console.error(error); res.status(500).json({ message: "Could not record usage." }); }
    finally { client.release(); }
});

app.get("/api/restock", authenticate, allow("inventory_supervisor"), async (req, res) => {
    const scheduledFor = String(req.query.date || "");
    if (!isRestockDay(scheduledFor)) return res.status(400).json({ message: "Choose a scheduled Monday or Thursday." });
    try {
        const { rows } = await pool.query(`SELECT i.id,i.special_id,i.item_name,i.category,i.unit,i.quantity,i.count_unit,i.count_quantity,i.minimum_stock,i.minimum_count_quantity,i.unit_value,i.count_unit_value,
            ROUND(i.quantity*i.unit_value+i.count_quantity*i.count_unit_value,2) AS total_value,
            CASE WHEN i.physically_unavailable OR (i.quantity=0 AND i.count_quantity=0) THEN 'Out of Stock'
                 WHEN i.minimum_stock>0 AND i.quantity<=i.minimum_stock THEN 'Low on Stock'
                 WHEN i.minimum_count_quantity>0 AND i.count_quantity<=i.minimum_count_quantity THEN 'Low on Stock'
                 ELSE 'In Stock' END AS stock_status,
            r.status AS review_status,r.planned_quantity,r.notes,r.reviewed_at
          FROM inventory_items i LEFT JOIN restock_schedule_entries r
            ON r.item_id=i.id AND r.team_id=i.team_id AND r.scheduled_for=$2
          WHERE i.team_id=$1 ORDER BY CASE WHEN i.quantity=0 AND i.count_quantity=0 THEN 0 WHEN (i.minimum_stock>0 AND i.quantity<=i.minimum_stock) OR (i.minimum_count_quantity>0 AND i.count_quantity<=i.minimum_count_quantity) THEN 1 ELSE 2 END, lower(i.item_name)`, [req.user.teamId, scheduledFor]);
        res.json({ scheduledFor, items: rows });
    } catch (error) { console.error("Could not load restock schedule:", error); res.status(500).json({ message: "Could not load the restock schedule." }); }
});

app.post("/api/restock/:itemId/review", authenticate, allow("inventory_supervisor"), async (req, res) => {
    const { scheduledFor, status = "to_order", notes = "" } = req.body || {};
    const plannedQuantity = Number(req.body?.plannedQuantity ?? 0);
    if (!isRestockDay(scheduledFor)) return res.status(400).json({ message: "Choose a scheduled Monday or Thursday." });
    if (!["to_order", "ordered", "not_needed"].includes(status) || !Number.isFinite(plannedQuantity) || plannedQuantity < 0)
        return res.status(400).json({ message: "Enter a valid order status and non-negative amount." });
    try {
        const result = await pool.query(`INSERT INTO restock_schedule_entries(team_id,item_id,scheduled_for,planned_quantity,status,notes,reviewed_by)
          SELECT $1,i.id,$3,$4,$5,NULLIF($6,''),$7 FROM inventory_items i WHERE i.id=$2 AND i.team_id=$1
          ON CONFLICT(item_id,scheduled_for) DO UPDATE SET planned_quantity=EXCLUDED.planned_quantity,status=EXCLUDED.status,
            notes=EXCLUDED.notes,reviewed_by=EXCLUDED.reviewed_by,reviewed_at=NOW()
          WHERE restock_schedule_entries.team_id=EXCLUDED.team_id RETURNING id,scheduled_for,status,planned_quantity,notes,reviewed_at`,
          [req.user.teamId, req.params.itemId, scheduledFor, plannedQuantity, status, String(notes).trim(), req.user.sub]);
        if (!result.rows[0]) return res.status(404).json({ message: "Item not found in this restaurant team." });
        res.json({ review: result.rows[0] });
    } catch (error) { console.error("Could not save restock review:", error); res.status(500).json({ message: "Could not save the restock review." }); }
});

app.post("/api/staff", authenticate, allow("admin", "inventory_supervisor"), async (req, res) => {
    const { fullName, email, password, role } = req.body || {};
    if (!fullName?.trim() || !email?.trim() || typeof password !== "string" || password.length < 10 || !roles.includes(role) || (role === "admin" && req.user.role !== "admin"))
        return res.status(400).json({ message: "Provide a name, email, password (10+ characters), and valid staff role." });
    try {
        const hash = await bcrypt.hash(password, 12);
        const { rows } = await pool.query("INSERT INTO users(full_name,email,password_hash,role,team_id) VALUES($1,lower($2),$3,$4,$5) RETURNING id,full_name,email,role,team_id", [fullName.trim(), email.trim(), hash, role, req.user.teamId]);
        res.status(201).json({ user: rows[0] });
    } catch (error) { if (error.code === "23505") return res.status(409).json({ message: "That email is already registered." }); console.error(error); res.status(500).json({ message: "Could not create staff account." }); }
});

// Staff self-registration is invite-only. Raw invitation tokens are never stored in the database.
app.post("/api/staff/invitations", authenticate, allow("admin", "inventory_supervisor"), async (req, res) => {
    const role = req.body?.role;
    if (!roles.includes(role)) return res.status(400).json({ message: "Choose a valid staff role." });
    if (role === "admin" && req.user.role !== "admin") return res.status(403).json({ message: "Only an administrator can invite another administrator." });
    const token = crypto.randomBytes(32).toString("base64url");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    try {
        await pool.query("INSERT INTO staff_registration_invites(token_hash,role,team_id,created_by,expires_at) VALUES($1,$2,$3,$4,NOW()+INTERVAL '7 days')", [tokenHash, role, req.user.teamId, req.user.sub]);
        res.status(201).json({ token, role, expiresInDays: 7 });
    } catch (error) { console.error(error); res.status(500).json({ message: "Could not create invitation." }); }
});

app.get("/api/staff/invitations/:token", loginLimiter, async (req, res) => {
    const hash = crypto.createHash("sha256").update(req.params.token).digest("hex");
    try {
        const { rows } = await pool.query("SELECT role,expires_at FROM staff_registration_invites WHERE token_hash=$1 AND used_at IS NULL AND expires_at>NOW()", [hash]);
        if (!rows[0]) return res.status(404).json({ message: "This invitation is invalid, expired, or already used." });
        res.json({ role: rows[0].role, expiresAt: rows[0].expires_at });
    } catch (error) { console.error(error); res.status(500).json({ message: "Could not check invitation." }); }
});

app.post("/api/auth/register-staff", loginLimiter, async (req, res) => {
    const { token, fullName, email, password } = req.body || {};
    if (!token || !fullName?.trim() || !email?.trim() || typeof password !== "string" || password.length < 10)
        return res.status(400).json({ message: "Provide your invitation, name, email, and a password of at least 10 characters." });
    const tokenHash = crypto.createHash("sha256").update(String(token)).digest("hex");
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const invite = await client.query("SELECT id,role,team_id FROM staff_registration_invites WHERE token_hash=$1 AND used_at IS NULL AND expires_at>NOW() FOR UPDATE", [tokenHash]);
        if (!invite.rows[0]) { await client.query("ROLLBACK"); return res.status(400).json({ message: "This invitation is invalid, expired, or already used." }); }
        const hash = await bcrypt.hash(password, 12);
        const { rows } = await client.query("INSERT INTO users(full_name,email,password_hash,role,team_id) VALUES($1,lower($2),$3,$4,$5) RETURNING id,full_name,email,role,team_id", [fullName.trim(), email.trim(), hash, invite.rows[0].role, invite.rows[0].team_id]);
        await client.query("UPDATE staff_registration_invites SET used_at=NOW() WHERE id=$1", [invite.rows[0].id]);
        await client.query("COMMIT");
        res.status(201).json({ token: issueToken(rows[0]), user: rows[0] });
    } catch (error) {
        await client.query("ROLLBACK");
        if (error.code === "23505") return res.status(409).json({ message: "An account with that email already exists." });
        console.error(error); res.status(500).json({ message: "Could not create your account." });
    } finally { client.release(); }
});

// Shopify Admin webhook: orders/paid. Match line item variant_id to inventory_items.shopify_variant_id.
app.post("/api/webhooks/shopify/orders-paid", async (req, res) => {
    const secret = process.env.SHOPIFY_WEBHOOK_SECRET;
    const signature = req.get("X-Shopify-Hmac-Sha256") || "";
    if (!secret || !req.rawBody) return res.status(503).send("Webhook is not configured");
    const expected = crypto.createHmac("sha256", secret).update(req.rawBody).digest("base64");
    const a = Buffer.from(signature), b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).send("Invalid signature");
    const order = req.body, orderId = String(order?.id || "");
    if (!orderId) return res.status(400).send("Missing order id");
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const claimed = await client.query("INSERT INTO shopify_processed_orders(order_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING order_id", [orderId]);
        if (!claimed.rowCount) { await client.query("COMMIT"); return res.status(200).send("Already processed"); }
        for (const line of order.line_items || []) {
            if (!line.variant_id || !Number(line.quantity)) continue;
            const found = await client.query("SELECT id,team_id,quantity,unit,count_quantity,count_unit FROM inventory_items WHERE shopify_variant_id=$1 FOR UPDATE", [String(line.variant_id)]);
            if (!found.rows[0]) continue;
            const item = found.rows[0], used = Number(line.quantity), before = Number(item.quantity);
            if (used > before) throw new Error(`Insufficient stock for linked variant ${line.variant_id}`);
            const after = before - used;
            // Shopify quantity is measured in product units; use 1:1 deduction for the linked stock unit.
            await client.query("UPDATE inventory_items SET quantity=$2,updated_at=NOW() WHERE id=$1", [item.id, after]);
            const actor = await client.query("SELECT id FROM users WHERE team_id=$1 AND role='inventory_supervisor' AND is_active=TRUE ORDER BY created_at LIMIT 1", [item.team_id]);
            if (actor.rows[0]) await client.query(`INSERT INTO inventory_transactions(item_id,performed_by,transaction_type,quantity,balance_before,balance_after,notes,reference_id,count_balance_before,count_balance_after,weight_unit_snapshot,count_unit_snapshot)
              VALUES($1,$2,'order_deduction',$3,$4,$5,'Shopify paid order',$6,$7,$7,$8,$9)`, [item.id, actor.rows[0].id, used, before, after, orderId,item.count_quantity,item.unit,item.count_unit]);
        }
        await client.query("COMMIT"); res.status(200).send("Order inventory updated");
    } catch (error) { await client.query("ROLLBACK"); console.error("Shopify order deduction failed:", error.message); res.status(500).send("Order deduction failed"); }
    finally { client.release(); }
});


// API HOMEPAGE
app.get("/", (req, res) => {
    res.json({
        success: true,
        application: "MyStock",
        developer: "Henry",
        status: "API is running"
    });
});


// DATABASE CONNECTION TEST
app.get("/api/health", async (req, res) => {
    if (!process.env.DATABASE_URL) {
        return res.status(503).json({ success: false, database: "Not configured", message: "Set DATABASE_URL to the Neon connection string in Render." });
    }
    try {

        const result = await pool.query(`
            SELECT NOW() AS database_time
        `);

        res.json({
            success: true,
            application: "MyStock",
            database: "Connected",
            database_time: result.rows[0].database_time
        });

    } catch (error) {

        console.error("Database connection failed:", { code: error.code, message: error.message });

        res.status(503).json({
            success: false,
            database: "Disconnected",
            code: error.code || "CONNECTION_ERROR",
            message: "Database connection failed. Verify DATABASE_URL and the Neon database status."
        });

    }

});


// 404 HANDLER
app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: "API endpoint not found"
    });
});


app.listen(PORT, () => {
    console.log(`MyStock API running on port ${PORT}`);
});
