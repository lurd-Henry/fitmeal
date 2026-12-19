import { Router } from "express";
import multer from "multer";
import crypto from "node:crypto";
import path from "node:path";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const allowedFiles = new Map([
    [".pdf", ["application/pdf"]],
    [".png", ["image/png"]],
    [".jpg", ["image/jpeg"]],
    [".jpeg", ["image/jpeg"]],
    [".txt", ["text/plain"]],
    [".csv", ["text/csv", "application/vnd.ms-excel"]],
    [".doc", ["application/msword"]],
    [".docx", ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"]],
    [".xls", ["application/vnd.ms-excel"]],
    [".xlsx", ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]]
]);

let s3Client;
const documentBucket = () => process.env.S3_BUCKET || "";
function getS3Client() {
    if (!s3Client) s3Client = new S3Client({
        region: process.env.S3_REGION || "auto",
        endpoint: process.env.S3_ENDPOINT || undefined,
        forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
        credentials: process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
            ? { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY }
            : undefined
    });
    return s3Client;
}

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_FILE_SIZE, files: 1, fields: 12, parts: 14 },
    fileFilter(_req, file, done) {
        const extension = path.extname(file.originalname || "").toLowerCase();
        if (!allowedFiles.get(extension)?.includes(file.mimetype)) return done(new Error("Unsupported document type. Upload PDF, Office, CSV, text, JPG, or PNG files."));
        done(null, true);
    }
});

const text = (value, max, required = false) => {
    if (typeof value !== "string") return required ? null : "";
    const clean = value.trim();
    return clean.length <= max && (!required || clean.length > 0) ? clean : null;
};
const optionalDate = value => {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? undefined : value;
};
const optionalMoney = value => {
    if (value === undefined || value === null || value === "") return null;
    const amount = Number(value);
    return Number.isFinite(amount) && amount >= 0 ? amount : undefined;
};
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const isManager = user => user.role === "admin" || user.role === "inventory_supervisor";
const isAdmin = user => user.role === "admin";

async function transaction(pool, callback) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await callback(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally { client.release(); }
}

async function audit(client, req, action, entityType, entityId, details = {}) {
    await client.query(`INSERT INTO operations_audit(team_id,actor_id,actor_name,action,entity_type,entity_id,details)
        VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`, [req.user.teamId, req.user.sub, req.user.name || "Staff member", action, entityType, entityId ? String(entityId) : null, JSON.stringify(details)]);
}

async function staffBelongsToTeam(client, staffId, teamId) {
    if (!staffId) return true;
    if (!uuid(staffId)) return false;
    const { rowCount } = await client.query("SELECT 1 FROM users WHERE id=$1 AND team_id=$2 AND is_active=TRUE", [staffId, teamId]);
    return rowCount > 0;
}

function allowedAssetDepartment(role) {
    if (role === "chef") return "(lower(COALESCE(a.assigned_department,'')) ~ '(kitchen|back.of.house|operations|all)')";
    if (role === "hostess") return "(lower(COALESCE(a.assigned_department,'')) ~ '(front.of.house|front.desk|operations|all)')";
    return "TRUE";
}

function validFileSignature(file) {
    const bytes = file.buffer;
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === ".pdf") return bytes.subarray(0, 5).toString() === "%PDF-";
    if (ext === ".png") return bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    if ([".jpg", ".jpeg"].includes(ext)) return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if ([".doc", ".xls"].includes(ext)) return bytes.subarray(0, 4).equals(Buffer.from([0xd0,0xcf,0x11,0xe0]));
    if ([".docx", ".xlsx"].includes(ext)) return bytes.subarray(0, 2).toString() === "PK";
    if ([".txt", ".csv"].includes(ext)) return !bytes.subarray(0, 8192).includes(0);
    return false;
}

function documentMetadata(row) {
    const { storage_key: _privateKey, ...safe } = row;
    return safe;
}

export function createOperationsRouter({ pool, authenticate, allow }) {
    const router = Router();
    const docsReady = (_req, res, next) => documentBucket() ? next() : res.status(503).json({ message: "Private document storage is not configured. Set the S3-compatible storage environment variables on the API service." });

    router.get("/overview", authenticate, async (req, res) => {
        try {
            const { rows } = await pool.query(`SELECT
              (SELECT COUNT(*) FROM operations_assets WHERE team_id=$1 AND is_archived=FALSE) AS total_assets,
              (SELECT COUNT(*) FROM operations_assets WHERE team_id=$1 AND is_archived=FALSE AND current_condition='operational') AS operational_assets,
              (SELECT COUNT(*) FROM operations_assets WHERE team_id=$1 AND is_archived=FALSE AND current_condition IN ('needs_repair','out_of_service')) AS faulty_assets,
              (SELECT COUNT(*) FROM operations_maintenance WHERE team_id=$1 AND status IN ('scheduled','pending','in_progress')) AS pending_maintenance,
              (SELECT COUNT(*) FROM operations_maintenance WHERE team_id=$1 AND status NOT IN ('completed') AND COALESCE(next_service,scheduled_for)<CURRENT_DATE) AS overdue_maintenance,
              (SELECT COUNT(*) FROM operations_maintenance WHERE team_id=$1 AND status NOT IN ('completed') AND COALESCE(next_service,scheduled_for)>=CURRENT_DATE AND COALESCE(next_service,scheduled_for)<CURRENT_DATE+30) AS upcoming_maintenance,
              (SELECT COUNT(*) FROM operations_incidents WHERE team_id=$1 AND status IN ('open','in_progress')) AS open_incidents,
              (SELECT COUNT(*) FROM operations_incidents WHERE team_id=$1 AND status IN ('open','in_progress') AND priority='critical') AS critical_incidents`, [req.user.teamId]);
            const incidents = await pool.query(`SELECT i.id,i.title,i.priority,i.status,i.reported_at,i.category,a.asset_name
              FROM operations_incidents i LEFT JOIN operations_assets a ON a.id=i.asset_id
              WHERE i.team_id=$1 AND i.status IN ('open','in_progress') ORDER BY CASE i.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,i.reported_at DESC LIMIT 6`, [req.user.teamId]);
            const maintenance = await pool.query(`SELECT m.id,m.title,m.status,COALESCE(m.next_service,m.scheduled_for) AS due_date,a.asset_name,a.asset_tag
              FROM operations_maintenance m JOIN operations_assets a ON a.id=m.asset_id
              WHERE m.team_id=$1 AND m.status<>'completed' AND COALESCE(m.next_service,m.scheduled_for)<CURRENT_DATE+30
              ORDER BY COALESCE(m.next_service,m.scheduled_for) NULLS LAST LIMIT 6`, [req.user.teamId]);
            let documents = { rows: [] };
            if (isManager(req.user)) documents = await pool.query(`SELECT id,title,category,uploaded_at,uploaded_by_name FROM operations_documents WHERE team_id=$1 AND is_archived=FALSE ORDER BY uploaded_at DESC LIMIT 5`, [req.user.teamId]);
            res.json({ metrics: rows[0], incidents: incidents.rows, maintenance: maintenance.rows, documents: documents.rows });
        } catch (error) { console.error("Operations overview failed:", error.code); res.status(500).json({ message: "Could not load operations overview." }); }
    });

    router.get("/assets", authenticate, async (req, res) => {
        const search = text(String(req.query.search || ""), 100) ?? "";
        const category = text(String(req.query.category || ""), 80) ?? "";
        const itOnly = req.query.it === "true";
        try {
            const financial = isManager(req.user) ? "a.purchase_cost" : "NULL::numeric AS purchase_cost";
            const query = `SELECT a.id,a.asset_name,a.asset_category,a.asset_tag,a.brand,a.model,a.serial_number,a.location,a.purchase_date,${financial},a.warranty_expires,a.current_condition,a.assigned_department,a.responsible_staff,u.full_name AS responsible_staff_name,a.network_role,a.isp_provider,a.installation_date,a.notes,a.registered_at,a.is_archived
              FROM operations_assets a LEFT JOIN users u ON u.id=a.responsible_staff AND u.team_id=a.team_id
              WHERE a.team_id=$1 AND a.is_archived=FALSE AND ($2='' OR a.asset_category ILIKE '%'||$2||'%')
                AND ($3='' OR a.asset_name ILIKE '%'||$3||'%' OR a.asset_tag ILIKE '%'||$3||'%' OR COALESCE(a.brand,'') ILIKE '%'||$3||'%' OR COALESCE(a.model,'') ILIKE '%'||$3||'%')
                AND ($4=FALSE OR a.asset_category ILIKE '%IT%' OR a.asset_category ILIKE '%computer%' OR a.asset_category ILIKE '%network%' OR a.asset_category ILIKE '%POS%' OR a.asset_category ILIKE '%printer%' OR a.asset_category ILIKE '%CCTV%')
                AND (${allowedAssetDepartment(req.user.role)}) ORDER BY lower(a.asset_category),lower(a.asset_name)`;
            const { rows } = await pool.query(query, [req.user.teamId, category, search, itOnly]);
            res.json({ assets: rows });
        } catch (error) { console.error("Operations assets query failed:", error.code); res.status(500).json({ message: "Could not load assets." }); }
    });

    router.get("/assets/:id", authenticate, async (req, res) => {
        if (!uuid(req.params.id)) return res.status(400).json({ message: "Invalid asset id." });
        try {
            const financial = isManager(req.user) ? "a.purchase_cost" : "NULL::numeric AS purchase_cost";
            const { rows } = await pool.query(`SELECT a.id,a.asset_name,a.asset_category,a.asset_tag,a.brand,a.model,a.serial_number,a.location,a.purchase_date,${financial},a.warranty_expires,a.current_condition,a.assigned_department,a.responsible_staff,a.network_role,a.isp_provider,a.installation_date,a.notes,a.registered_at,a.is_archived
              FROM operations_assets a WHERE a.id=$1 AND a.team_id=$2 AND a.is_archived=FALSE AND ${allowedAssetDepartment(req.user.role)}`, [req.params.id, req.user.teamId]);
            if (!rows[0]) return res.status(404).json({ message: "Asset not found." });
            res.json({ asset: rows[0] });
        } catch (error) { console.error("Asset detail query failed:", error.code); res.status(500).json({ message: "Could not load the asset." }); }
    });

    router.post("/assets", authenticate, allow("admin"), async (req, res) => {
        const body = req.body || {};
        const assetName = text(body.assetName, 180, true), category = text(body.category, 80, true);
        const tag = text(body.assetTag || `AST-${crypto.randomBytes(5).toString("hex").toUpperCase()}`, 80, true);
        const purchaseDate = optionalDate(body.purchaseDate), warranty = optionalDate(body.warrantyExpires), installDate = optionalDate(body.installationDate), cost = optionalMoney(body.purchaseCost);
        const condition = body.condition || "operational";
        if (!assetName || !category || !tag || purchaseDate === undefined || warranty === undefined || installDate === undefined || cost === undefined || !["operational","fair","needs_repair","out_of_service","retired"].includes(condition)) return res.status(400).json({ message: "Check the asset name, category, dates, cost, and condition." });
        const client = await pool.connect();
        try {
            if (!await staffBelongsToTeam(client, body.responsibleStaff, req.user.teamId)) return res.status(400).json({ message: "Choose an active staff member from this restaurant." });
            await client.query("BEGIN");
            const { rows } = await client.query(`INSERT INTO operations_assets(team_id,asset_name,asset_category,asset_tag,brand,model,serial_number,location,purchase_date,purchase_cost,warranty_expires,current_condition,assigned_department,responsible_staff,network_role,isp_provider,installation_date,notes,created_by)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`, [req.user.teamId, assetName, category, tag, text(body.brand,120), text(body.model,120), text(body.serialNumber,150), text(body.location,180), purchaseDate, cost, warranty, condition, text(body.assignedDepartment,120), body.responsibleStaff || null, text(body.networkRole,120), text(body.ispProvider,160), installDate, text(body.notes,4000), req.user.sub]);
            await audit(client, req, "asset.registered", "asset", rows[0].id, { assetTag: tag });
            await client.query("COMMIT");
            res.status(201).json({ asset: rows[0] });
        } catch (error) { await client.query("ROLLBACK"); if (error.code === "23505") return res.status(409).json({ message: "That asset identification number is already in use." }); console.error("Asset create failed:", error.code); res.status(500).json({ message: "Could not register the asset." }); }
        finally { client.release(); }
    });

    router.patch("/assets/:id", authenticate, allow("admin"), async (req, res) => {
        if (!uuid(req.params.id)) return res.status(400).json({ message: "Invalid asset id." });
        const body = req.body || {};
        const name = text(body.assetName,180,true), category=text(body.category,80,true), tag=text(body.assetTag,80,true), date=optionalDate(body.purchaseDate), warranty=optionalDate(body.warrantyExpires), install=optionalDate(body.installationDate), cost=optionalMoney(body.purchaseCost), condition=body.condition;
        if (!name||!category||!tag||date===undefined||warranty===undefined||install===undefined||cost===undefined||!["operational","fair","needs_repair","out_of_service","retired"].includes(condition)) return res.status(400).json({ message: "Check the asset name, category, dates, cost, and condition." });
        const client=await pool.connect();
        try {
            if (!await staffBelongsToTeam(client,body.responsibleStaff,req.user.teamId)) return res.status(400).json({message:"Choose an active staff member from this restaurant."});
            await client.query("BEGIN");
            const {rows}=await client.query(`UPDATE operations_assets SET asset_name=$1,asset_category=$2,asset_tag=$3,brand=$4,model=$5,serial_number=$6,location=$7,purchase_date=$8,purchase_cost=$9,warranty_expires=$10,current_condition=$11,assigned_department=$12,responsible_staff=$13,network_role=$14,isp_provider=$15,installation_date=$16,notes=$17,updated_at=NOW() WHERE id=$18 AND team_id=$19 AND is_archived=FALSE RETURNING *`, [name,category,tag,text(body.brand,120),text(body.model,120),text(body.serialNumber,150),text(body.location,180),date,cost,warranty,condition,text(body.assignedDepartment,120),body.responsibleStaff||null,text(body.networkRole,120),text(body.ispProvider,160),install,text(body.notes,4000),req.params.id,req.user.teamId]);
            if(!rows[0]){await client.query("ROLLBACK");return res.status(404).json({message:"Asset not found."})}
            await audit(client,req,"asset.updated","asset",req.params.id,{assetTag:tag});await client.query("COMMIT");res.json({asset:rows[0]});
        } catch(error){await client.query("ROLLBACK");if(error.code==="23505")return res.status(409).json({message:"That asset identification number is already in use."});console.error("Asset update failed:",error.code);res.status(500).json({message:"Could not update the asset."})}finally{client.release()}
    });

    router.post("/assets/:id/archive", authenticate, allow("admin"), async (req,res)=>{
        if(!uuid(req.params.id))return res.status(400).json({message:"Invalid asset id."});
        try{const result=await transaction(pool,async client=>{const {rows}=await client.query("UPDATE operations_assets SET is_archived=TRUE,updated_at=NOW() WHERE id=$1 AND team_id=$2 AND is_archived=FALSE RETURNING id,asset_tag",[req.params.id,req.user.teamId]);if(!rows[0])return null;await audit(client,req,"asset.archived","asset",req.params.id,{assetTag:rows[0].asset_tag});return rows[0]});if(!result)return res.status(404).json({message:"Asset not found."});res.json({asset:result})}catch(error){console.error("Asset archive failed:",error.code);res.status(500).json({message:"Could not archive the asset."})}
    });

    router.get("/maintenance", authenticate, async (req,res)=>{
        try{const {rows}=await pool.query(`SELECT m.id,m.asset_id,m.title,m.details,CASE WHEN m.status<>'completed' AND COALESCE(m.next_service,m.scheduled_for)<CURRENT_DATE THEN 'overdue' ELSE m.status END AS status,m.scheduled_for,m.last_serviced,m.next_service,m.assigned_to,u.full_name AS assigned_to_name,m.cost,m.resolution_notes,m.completed_at,m.created_at,a.asset_name,a.asset_tag,a.location
          FROM operations_maintenance m JOIN operations_assets a ON a.id=m.asset_id LEFT JOIN users u ON u.id=m.assigned_to AND u.team_id=m.team_id
          WHERE m.team_id=$1 AND (${allowedAssetDepartment(req.user.role)}) ORDER BY CASE WHEN m.status<>'completed' AND COALESCE(m.next_service,m.scheduled_for)<CURRENT_DATE THEN 0 ELSE 1 END,COALESCE(m.next_service,m.scheduled_for) NULLS LAST,m.created_at DESC`,[req.user.teamId]);res.json({maintenance:rows})}catch(error){console.error("Maintenance query failed:",error.code);res.status(500).json({message:"Could not load maintenance."})}
    });

    router.post("/maintenance", authenticate, allow("admin"), async (req,res)=>{
        const body=req.body||{},title=text(body.title,180,true),details=text(body.details,4000),scheduled=optionalDate(body.scheduledFor),last=optionalDate(body.lastServiced),next=optionalDate(body.nextService),cost=optionalMoney(body.cost),status=body.status||"scheduled";
        if(!uuid(body.assetId)||!title||scheduled===undefined||last===undefined||next===undefined||cost===undefined||!["scheduled","pending","in_progress","completed"].includes(status))return res.status(400).json({message:"Provide a valid asset, title, status, dates, and cost."});
        try{const result=await transaction(pool,async client=>{if(!await staffBelongsToTeam(client,body.assignedTo,req.user.teamId))throw Object.assign(new Error("Choose an active staff member from this restaurant."),{status:400});const asset=await client.query("SELECT id FROM operations_assets WHERE id=$1 AND team_id=$2 AND is_archived=FALSE",[body.assetId,req.user.teamId]);if(!asset.rows[0])throw Object.assign(new Error("Choose an active asset from this restaurant."),{status:400});const {rows}=await client.query(`INSERT INTO operations_maintenance(team_id,asset_id,title,details,status,scheduled_for,last_serviced,next_service,assigned_to,cost,created_by,completed_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,CASE WHEN $5='completed' THEN NOW() ELSE NULL END) RETURNING *`,[req.user.teamId,body.assetId,title,details,status,scheduled,last,next,body.assignedTo||null,cost,req.user.sub]);await audit(client,req,"maintenance.scheduled","maintenance",rows[0].id,{assetId:body.assetId,title});return rows[0]});res.status(201).json({maintenance:result})}catch(error){if(error.status)return res.status(error.status).json({message:error.message});console.error("Maintenance create failed:",error.code);res.status(500).json({message:"Could not schedule maintenance."})}
    });

    router.patch("/maintenance/:id", authenticate, allow("admin"), async (req,res)=>{
        if(!uuid(req.params.id))return res.status(400).json({message:"Invalid maintenance id."});const body=req.body||{};const status=body.status,scheduled=optionalDate(body.scheduledFor),last=optionalDate(body.lastServiced),next=optionalDate(body.nextService),cost=optionalMoney(body.cost);
        if(!["scheduled","pending","in_progress","completed"].includes(status)||scheduled===undefined||last===undefined||next===undefined||cost===undefined)return res.status(400).json({message:"Check maintenance status, dates, and cost."});
        try{const result=await transaction(pool,async client=>{if(!await staffBelongsToTeam(client,body.assignedTo,req.user.teamId))throw Object.assign(new Error("Choose an active staff member from this restaurant."),{status:400});const {rows}=await client.query(`UPDATE operations_maintenance SET status=$1,scheduled_for=$2,last_serviced=$3,next_service=$4,assigned_to=$5,cost=$6,resolution_notes=$7,completed_at=CASE WHEN $1='completed' THEN COALESCE(completed_at,NOW()) ELSE NULL END,updated_at=NOW() WHERE id=$8 AND team_id=$9 RETURNING *`,[status,scheduled,last,next,body.assignedTo||null,cost,text(body.resolutionNotes,4000),req.params.id,req.user.teamId]);if(!rows[0])return null;await audit(client,req,"maintenance.updated","maintenance",req.params.id,{status});return rows[0]});if(!result)return res.status(404).json({message:"Maintenance record not found."});res.json({maintenance:result})}catch(error){if(error.status)return res.status(error.status).json({message:error.message});console.error("Maintenance update failed:",error.code);res.status(500).json({message:"Could not update maintenance."})}
    });

    router.get("/incidents", authenticate, async (req,res)=>{
        const search=text(String(req.query.search||""),100)??"",status=text(String(req.query.status||""),20)??"",priority=text(String(req.query.priority||""),16)??"",category=text(String(req.query.category||""),80)??"";
        try{const {rows}=await pool.query(`SELECT i.id,i.asset_id,i.title,i.description,i.category,i.priority,i.reported_by,i.reported_by_name,i.reported_at,i.assigned_to,u.full_name AS assigned_to_name,i.status,i.resolution_notes,i.completed_at,a.asset_name,a.asset_tag
          FROM operations_incidents i LEFT JOIN operations_assets a ON a.id=i.asset_id LEFT JOIN users u ON u.id=i.assigned_to AND u.team_id=i.team_id
          WHERE i.team_id=$1 AND ($2='' OR i.status=$2) AND ($3='' OR i.priority=$3) AND ($4='' OR i.category ILIKE '%'||$4||'%')
            AND ($5='' OR i.title ILIKE '%'||$5||'%' OR i.description ILIKE '%'||$5||'%' OR i.reported_by_name ILIKE '%'||$5||'%')
          ORDER BY CASE i.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,i.reported_at DESC`,[req.user.teamId,status,priority,category,search]);res.json({incidents:rows})}catch(error){console.error("Incident query failed:",error.code);res.status(500).json({message:"Could not load incidents."})}
    });

    router.post("/incidents", authenticate, async (req,res)=>{
        const body=req.body||{},title=text(body.title,180,true),description=text(body.description,5000,true),category=text(body.category,80,true),priority=body.priority||"medium";
        if(!title||!description||!category||!["low","medium","high","critical"].includes(priority)||(body.assetId&&!uuid(body.assetId)))return res.status(400).json({message:"Enter an incident title, description, category, and valid priority."});
        try{const result=await transaction(pool,async client=>{if(body.assetId){const asset=await client.query("SELECT id FROM operations_assets WHERE id=$1 AND team_id=$2 AND is_archived=FALSE",[body.assetId,req.user.teamId]);if(!asset.rows[0])throw Object.assign(new Error("Choose an active asset from this restaurant."),{status:400})}const {rows}=await client.query(`INSERT INTO operations_incidents(team_id,asset_id,title,description,category,priority,reported_by,reported_by_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[req.user.teamId,body.assetId||null,title,description,category,priority,req.user.sub,req.user.name||"Staff member"]);await audit(client,req,"incident.reported","incident",rows[0].id,{priority,category});return rows[0]});res.status(201).json({incident:result})}catch(error){if(error.status)return res.status(error.status).json({message:error.message});console.error("Incident create failed:",error.code);res.status(500).json({message:"Could not report the incident."})}
    });

    router.patch("/incidents/:id", authenticate, allow("admin","inventory_supervisor"), async (req,res)=>{
        if(!uuid(req.params.id))return res.status(400).json({message:"Invalid incident id."});const body=req.body||{},status=body.status,priority=body.priority;
        if(!["open","in_progress","resolved","closed"].includes(status)||!["low","medium","high","critical"].includes(priority))return res.status(400).json({message:"Choose a valid incident status and priority."});
        try{const result=await transaction(pool,async client=>{if(!await staffBelongsToTeam(client,body.assignedTo,req.user.teamId))throw Object.assign(new Error("Choose an active staff member from this restaurant."),{status:400});const {rows}=await client.query(`UPDATE operations_incidents SET status=$1,priority=$2,assigned_to=$3,resolution_notes=$4,completed_at=CASE WHEN $1 IN ('resolved','closed') THEN COALESCE(completed_at,NOW()) ELSE NULL END,updated_at=NOW() WHERE id=$5 AND team_id=$6 RETURNING *`,[status,priority,body.assignedTo||null,text(body.resolutionNotes,4000),req.params.id,req.user.teamId]);if(!rows[0])return null;await audit(client,req,status==='resolved'||status==='closed'?'incident.resolved':'incident.updated','incident',req.params.id,{status,priority});return rows[0]});if(!result)return res.status(404).json({message:"Incident not found."});res.json({incident:result})}catch(error){if(error.status)return res.status(error.status).json({message:error.message});console.error("Incident update failed:",error.code);res.status(500).json({message:"Could not update the incident."})}
    });

    router.get("/documents", authenticate, allow("admin","inventory_supervisor"), async (req,res)=>{
        const search=text(String(req.query.search||""),100)??"",category=text(String(req.query.category||""),80)??"";
        try{const {rows}=await pool.query(`SELECT id,title,category,description,original_filename,content_type,file_size,supplier_name,asset_id,maintenance_id,expires_at,uploaded_by,uploaded_by_name,uploaded_at,is_archived,archived_at FROM operations_documents WHERE team_id=$1 AND is_archived=FALSE AND ($2='' OR category ILIKE '%'||$2||'%') AND ($3='' OR title ILIKE '%'||$3||'%' OR original_filename ILIKE '%'||$3||'%' OR COALESCE(supplier_name,'') ILIKE '%'||$3||'%') ORDER BY uploaded_at DESC`,[req.user.teamId,category,search]);res.json({documents:rows})}catch(error){console.error("Document query failed:",error.code);res.status(500).json({message:"Could not load documents."})}
    });

    router.post("/documents", authenticate, allow("admin","inventory_supervisor"), docsReady, upload.single("file"), async (req,res)=>{
        const file=req.file,body=req.body||{},title=text(body.title,180,true),category=text(body.category,80,true),description=text(body.description,3000),supplier=text(body.supplierName,180),expires=optionalDate(body.expiresAt),assetId=body.assetId||null,maintenanceId=body.maintenanceId||null;
        if(!file)return res.status(400).json({message:"Choose a document file to upload."});
        if(!validFileSignature(file))return res.status(400).json({message:"The file content does not match its selected document type."});
        if(!title||!category||expires===undefined||(assetId&&!uuid(assetId))||(maintenanceId&&!uuid(maintenanceId)))return res.status(400).json({message:"Enter a title and category and check the related record and expiration date."});
        const originalFilename=path.basename(file.originalname).replace(/[\r\n\u0000-\u001f]/g,"").slice(0,255)||"document";
        const key=`${req.user.teamId}/operations/${crypto.randomUUID()}`;
        try{
            if(assetId){const found=await pool.query("SELECT 1 FROM operations_assets WHERE id=$1 AND team_id=$2",[assetId,req.user.teamId]);if(!found.rowCount)return res.status(400).json({message:"The related asset was not found in this restaurant."})}
            if(maintenanceId){const found=await pool.query("SELECT 1 FROM operations_maintenance WHERE id=$1 AND team_id=$2",[maintenanceId,req.user.teamId]);if(!found.rowCount)return res.status(400).json({message:"The related maintenance record was not found in this restaurant."})}
            await getS3Client().send(new PutObjectCommand({Bucket:documentBucket(),Key:key,Body:file.buffer,ContentLength:file.size,ContentType:file.mimetype,ServerSideEncryption:process.env.S3_SERVER_SIDE_ENCRYPTION||undefined}));
            try{const document=await transaction(pool,async client=>{const {rows}=await client.query(`INSERT INTO operations_documents(team_id,title,category,description,original_filename,storage_key,content_type,file_size,supplier_name,asset_id,maintenance_id,expires_at,uploaded_by,uploaded_by_name)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id,title,category,description,original_filename,content_type,file_size,supplier_name,asset_id,maintenance_id,expires_at,uploaded_by,uploaded_by_name,uploaded_at,is_archived`,[req.user.teamId,title,category,description,originalFilename,key,file.mimetype,file.size,supplier,assetId,maintenanceId,expires,req.user.sub,req.user.name||"Staff member"]);await audit(client,req,"document.uploaded","document",rows[0].id,{title,category});return rows[0]});res.status(201).json({document})
            }catch(dbError){await getS3Client().send(new DeleteObjectCommand({Bucket:documentBucket(),Key:key}));throw dbError}
        }catch(error){console.error("Document upload failed:",error.code||error.name);res.status(500).json({message:"Could not securely store the document."})}
    });

    router.get("/documents/:id/download", authenticate, allow("admin","inventory_supervisor"), docsReady, async(req,res)=>{
        if(!uuid(req.params.id))return res.status(400).json({message:"Invalid document id."});
        try{const {rows}=await pool.query("SELECT storage_key,original_filename,content_type,file_size,is_archived FROM operations_documents WHERE id=$1 AND team_id=$2",[req.params.id,req.user.teamId]);const document=rows[0];if(!document||document.is_archived)return res.status(404).json({message:"Document not found."});const object=await getS3Client().send(new GetObjectCommand({Bucket:documentBucket(),Key:document.storage_key}));const disposition=req.query.view==="true"&&["application/pdf","image/png","image/jpeg"].includes(document.content_type)?"inline":"attachment";res.setHeader("Content-Type",document.content_type);res.setHeader("Content-Length",String(document.file_size));res.setHeader("Content-Disposition",`${disposition}; filename*=UTF-8''${encodeURIComponent(document.original_filename)}`);res.setHeader("Cache-Control","private, no-store");res.setHeader("X-Content-Type-Options","nosniff");object.Body.pipe(res)}catch(error){console.error("Document download failed:",error.code||error.name);if(!res.headersSent)res.status(404).json({message:"Document not found."})}
    });

    router.post("/documents/:id/archive", authenticate, allow("admin","inventory_supervisor"), async(req,res)=>{
        if(!uuid(req.params.id))return res.status(400).json({message:"Invalid document id."});
        try{const result=await transaction(pool,async client=>{const {rows}=await client.query("UPDATE operations_documents SET is_archived=TRUE,archived_at=NOW(),archived_by=$1 WHERE id=$2 AND team_id=$3 AND is_archived=FALSE RETURNING id,title",[req.user.sub,req.params.id,req.user.teamId]);if(!rows[0])return null;await audit(client,req,"document.archived","document",req.params.id,{title:rows[0].title});return rows[0]});if(!result)return res.status(404).json({message:"Document not found."});res.json({document:result})}catch(error){console.error("Document archive failed:",error.code);res.status(500).json({message:"Could not archive the document."})}
    });

    router.get("/audit", authenticate, allow("admin"), async(req,res)=>{
        const limit=Math.min(Math.max(Number(req.query.limit)||100,1),250);
        try{const {rows}=await pool.query("SELECT id,actor_id,actor_name,action,entity_type,entity_id,details,occurred_at FROM operations_audit WHERE team_id=$1 ORDER BY occurred_at DESC LIMIT $2",[req.user.teamId,limit]);res.json({events:rows})}catch(error){console.error("Operations audit query failed:",error.code);res.status(500).json({message:"Could not load audit history."})}
    });

    router.use((error,_req,res,_next)=>{
        if(error instanceof multer.MulterError){const status=error.code==="LIMIT_FILE_SIZE"?413:400;return res.status(status).json({message:error.code==="LIMIT_FILE_SIZE"?"Documents must be 10 MB or smaller.":"Invalid upload request."})}
        if(error.message?.startsWith("Unsupported document type"))return res.status(400).json({message:error.message});
        console.error("Operations API error:",error.code||error.name);res.status(500).json({message:"Operations request failed."});
    });
    return router;
}
