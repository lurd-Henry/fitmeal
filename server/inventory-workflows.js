import { Router } from "express";

export const normalizeName = value => String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
const validId = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const amount = value => value === "" || value == null ? 0 : Number(value);
const validAmount = n => Number.isFinite(n) && n >= 0 && n < 1e9 && Math.abs(n * 1000 - Math.round(n * 1000)) < 0.000001;

export function convertStockUnits(item, changes) {
  const result={...item};
  for (const [unitKey,factorKey,field,initial,minimum,price,whole] of [
    ["unit","weightFactor","quantity","initial_weight","minimum_stock","unit_value",false],
    ["countUnit","countFactor","count_quantity","initial_count","minimum_count_quantity","count_unit_value",true]
  ]) {
    const column=unitKey==="unit"?"unit":"count_unit";
    if (changes[unitKey]===undefined || changes[unitKey]===item[column]) continue;
    const next=String(changes[unitKey]).trim(), factor=Number(changes[factorKey]);
    if (!next || next.length>30 || !Number.isFinite(factor) || factor<=0) throw new Error("Enter a positive conversion factor for each changed unit.");
    for (const key of [field,initial,minimum]) {
      if (item[key]==null) continue;
      const value=Number(item[key])*factor, rounded=Math.round(value*1000)/1000;
      if (!validAmount(rounded) || Math.abs(value-rounded)>0.0000001 || (whole && key!==minimum && !Number.isInteger(rounded)))
        throw new Error("Converted stock must fit the available precision and count units must be whole.");
      result[key]=rounded;
    }
    const newPrice=Math.round(Number(item[price]||0)/factor*100)/100;
    if (!Number.isFinite(newPrice)||newPrice>=1e10) throw new Error("Converted price is too large.");
    result[price]=newPrice;result[column]=next;
  }
  return result;
}

export async function lockInventoryName(client, team, name, excluding = null) {
  const normalized = normalizeName(name);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [team + ":" + normalized]);
  const { rows } = await client.query(`SELECT id,special_id,item_name,category,unit,quantity,count_unit,count_quantity
    FROM inventory_items WHERE team_id=$1 AND lower(regexp_replace(trim(item_name),'[[:space:]]+',' ','g'))=$2
    AND ($3::uuid IS NULL OR id<>$3) ORDER BY created_at LIMIT 1`, [team,normalized,excluding]);
  return rows[0];
}

async function event(client, user, itemId, type, notes = null) {
  await client.query(`INSERT INTO inventory_activity_events(team_id,item_id,actor_id,event_type,notes)
    VALUES($1,$2,$3,$4,$5)`, [user.teamId,itemId,user.sub,type,notes]);
}
export { event as inventoryEvent };

const activityCTE = `WITH activity AS (
  SELECT t.id,t.item_id,i.item_name,i.category,
    CASE t.transaction_type WHEN 'stock_withdrawn' THEN 'chef_deduction'
      ELSE t.transaction_type END AS type,
    t.quantity,t.count_quantity,COALESCE(t.weight_unit_snapshot,i.unit) AS unit,
    COALESCE(t.count_unit_snapshot,i.count_unit) AS count_unit,
    t.performed_by AS recorded_by, u.full_name AS recorded_name,
    CASE WHEN t.transaction_type='stock_withdrawn' THEN t.performed_by ELSE t.received_by END AS received_by,
    CASE WHEN t.transaction_type='stock_withdrawn' THEN u.full_name ELSE r.full_name END AS received_name,
    t.created_at,t.notes,t.balance_before,t.balance_after,t.count_balance_before,t.count_balance_after,
    t.reverses_transaction_id
  FROM inventory_transactions t JOIN inventory_items i ON i.id=t.item_id
    LEFT JOIN users u ON u.id=t.performed_by LEFT JOIN users r ON r.id=t.received_by
  WHERE i.team_id=$1
  UNION ALL
  SELECT e.id,e.item_id,i.item_name,i.category,e.event_type,0::numeric,0::numeric,i.unit,i.count_unit,
    e.actor_id,u.full_name,NULL::uuid,NULL::text,e.created_at,e.notes,
    NULL::numeric,NULL::numeric,NULL::numeric,NULL::numeric,NULL::uuid
  FROM inventory_activity_events e JOIN inventory_items i ON i.id=e.item_id AND i.team_id=e.team_id
    LEFT JOIN users u ON u.id=e.actor_id WHERE e.team_id=$1
  UNION ALL
  SELECT t.id,t.item_id,i.item_name,i.category,'out_of_stock',0::numeric,0::numeric,
    COALESCE(t.weight_unit_snapshot,i.unit),COALESCE(t.count_unit_snapshot,i.count_unit),
    t.performed_by,u.full_name,NULL::uuid,NULL::text,t.created_at,'Recorded balances reached zero',
    t.balance_before,t.balance_after,t.count_balance_before,t.count_balance_after,NULL::uuid
  FROM inventory_transactions t JOIN inventory_items i ON i.id=t.item_id LEFT JOIN users u ON u.id=t.performed_by
  WHERE i.team_id=$1 AND t.balance_after=0 AND t.count_balance_after=0
    AND (t.balance_before>0 OR t.count_balance_before>0)
), filtered AS (
  SELECT * FROM activity WHERE (created_at AT TIME ZONE $2)::date=$3::date
    AND ($4='' OR type=$4) AND ($5='' OR item_id::text=$5)
    AND ($6='' OR recorded_by::text=$6 OR received_by::text=$6)
    AND ($7='' OR recorded_by::text=$7) AND ($8='' OR received_by::text=$8)
    AND ($9='' OR concat_ws(' ',item_name,recorded_name,received_name,notes) ILIKE '%'||$9||'%')
    AND ($10::boolean=FALSE OR recorded_by=$11 OR received_by=$11)
)`;

export function createInventoryWorkflows({ pool, authenticate, allow }) {
  const router = Router();
  router.get("/search", authenticate, allow("inventory_supervisor"), async (req,res) => {
    const q = normalizeName(req.query.q).slice(0,150);
    if (q.length < 2) return res.json({items:[]});
    try {
      const {rows} = await pool.query(`SELECT id,special_id,item_name,category,unit,quantity,count_unit,count_quantity
        FROM inventory_items WHERE team_id=$1 AND position($2 in lower(item_name))>0
        ORDER BY CASE WHEN lower(trim(item_name))=$2 THEN 0 WHEN position($2 in lower(trim(item_name)))=1 THEN 1 ELSE 2 END,
        length(item_name),lower(item_name) LIMIT 8`,[req.user.teamId,q]);
      res.json({items:rows});
    } catch { res.status(500).json({message:"Could not search inventory."}); }
  });
  router.get("/chefs", authenticate, allow("inventory_supervisor"), async (req,res) => {
    try {
      const {rows}=await pool.query("SELECT id,full_name FROM users WHERE team_id=$1 AND role='chef' AND is_active=TRUE ORDER BY full_name",[req.user.teamId]);
      res.json({chefs:rows});
    } catch { res.status(500).json({message:"Could not load chefs."}); }
  });
  router.get("/alerts", authenticate, allow("inventory_supervisor","admin"), async (req,res) => {
    try {
      const [current,history]=await Promise.all([
        pool.query(`SELECT id,item_name,category,quantity,unit,count_quantity,count_unit,minimum_stock,minimum_count_quantity,
          physically_unavailable,essential_item,inventory_alert_level(i) AS level FROM inventory_items i
          WHERE team_id=$1 AND inventory_alert_level(i)<>'resolved' ORDER BY
          CASE inventory_alert_level(i) WHEN 'out' THEN 0 WHEN 'critical' THEN 1 ELSE 2 END,lower(item_name)`,[req.user.teamId]),
        pool.query(`SELECT a.*,i.item_name FROM inventory_stock_alerts a JOIN inventory_items i ON i.id=a.item_id
          WHERE a.team_id=$1 ORDER BY a.created_at DESC LIMIT 100`,[req.user.teamId])
      ]);
      res.json({current:current.rows,history:history.rows});
    } catch {res.status(500).json({message:"Could not load stock alerts."});}
  });
  router.get("/activity", authenticate, allow("inventory_supervisor","admin","chef"), async (req,res) => {
    const date=String(req.query.date || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date)
      return res.status(400).json({message:"Choose a valid reporting date."});
    try {
      const tz=(await pool.query("SELECT inventory_timezone FROM teams WHERE id=$1",[req.user.teamId])).rows[0]?.inventory_timezone || "Africa/Lagos";
      const args=[req.user.teamId,tz,date,...["type","item","staff","recordedBy","receivedBy","search"].map(k=>String(req.query[k] || "").slice(0,150)),req.user.role==="chef",req.user.sub];
      const [entries,summary,totals,stock]=await Promise.all([
        pool.query(activityCTE+" SELECT * FROM filtered ORDER BY created_at DESC,id DESC LIMIT 500",args),
        pool.query(activityCTE+" SELECT type,COUNT(*)::int AS count FROM filtered GROUP BY type",args),
        pool.query(activityCTE+` SELECT type,unit,SUM(quantity) AS quantity FROM filtered WHERE quantity>0 GROUP BY type,unit
          UNION ALL SELECT type,count_unit AS unit,SUM(count_quantity) AS quantity FROM filtered WHERE count_quantity>0 GROUP BY type,count_unit`,args),
        pool.query(`SELECT COUNT(*) FILTER (WHERE NOT physically_unavailable AND NOT(quantity=0 AND count_quantity=0)
          AND ((minimum_stock>0 AND quantity<=minimum_stock) OR (minimum_count_quantity>0 AND count_quantity<=minimum_count_quantity)))::int AS low,
          COUNT(*) FILTER (WHERE physically_unavailable OR (quantity=0 AND count_quantity=0))::int AS out
          FROM inventory_items WHERE team_id=$1`,[req.user.teamId])
      ]);
      res.json({date,timezone:tz,activities:entries.rows,counts:summary.rows,quantities:totals.rows,stock:stock.rows[0],limit:500});
    } catch { res.status(500).json({message:"Could not load daily activity."}); }
  });
  router.get("/:id", authenticate, allow("inventory_supervisor"), async (req,res) => {
    if (!validId(req.params.id)) return res.status(400).json({message:"Invalid item."});
    try {
      const {rows}=await pool.query("SELECT * FROM inventory_items WHERE id=$1 AND team_id=$2",[req.params.id,req.user.teamId]);
      if (!rows[0]) return res.status(404).json({message:"Item not found."});
      res.json({item:rows[0]});
    } catch {res.status(500).json({message:"Could not load item."});}
  });
  router.post("/:id/supervisor-deduction", authenticate, allow("inventory_supervisor"), async (req,res) => {
    const {receivedBy,requestId}=req.body || {}, qty=amount(req.body?.amount), count=amount(req.body?.countAmount);
    const notes=String(req.body?.notes || "").trim().slice(0,1000);
    if (!validId(req.params.id)||!validId(receivedBy)||!validId(requestId)||!validAmount(qty)||!validAmount(count)||!Number.isInteger(count)||(!qty&&!count))
      return res.status(400).json({message:"Choose a chef and enter a valid quantity."});
    const client=await pool.connect();
    try {
      await client.query("BEGIN");
      const item=(await client.query("SELECT * FROM inventory_items WHERE id=$1 AND team_id=$2 FOR UPDATE",[req.params.id,req.user.teamId])).rows[0];
      if (!item) {await client.query("ROLLBACK");return res.status(404).json({message:"Item not found."});}
      const prior=(await client.query("SELECT id FROM inventory_transactions WHERE request_id=$1 AND item_id=$2",[requestId,item.id])).rows[0];
      if (prior) {await client.query("COMMIT");return res.json({transactionId:prior.id,quantity:item.quantity,countQuantity:item.count_quantity});}
      const chef=(await client.query("SELECT id FROM users WHERE id=$1 AND team_id=$2 AND role='chef' AND is_active=TRUE",[receivedBy,req.user.teamId])).rows[0];
      const before=Number(item.quantity), cb=Number(item.count_quantity);
      if (!chef || item.physically_unavailable || qty>before || count>cb || (qty>0&&!item.unit)) {await client.query("ROLLBACK");return res.status(409).json({message:"Choose an active chef and available stock. Reconcile physically unavailable items first."});}
      const after=Math.round((before-qty)*1000)/1000, ca=cb-count;
      await client.query("UPDATE inventory_items SET quantity=$2,count_quantity=$3,updated_at=NOW() WHERE id=$1",[item.id,after,ca]);
      const tx=(await client.query(`INSERT INTO inventory_transactions(item_id,performed_by,received_by,transaction_type,quantity,count_quantity,
        balance_before,balance_after,count_balance_before,count_balance_after,notes,weight_unit_snapshot,count_unit_snapshot,request_id)
        VALUES($1,$2,$3,'supervisor_deduction',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [item.id,req.user.sub,receivedBy,qty,count,before,after,cb,ca,notes,item.unit,item.count_unit,requestId])).rows[0];
      await client.query("COMMIT");res.status(201).json({transactionId:tx.id,quantity:after,countQuantity:ca});
    } catch {await client.query("ROLLBACK");res.status(500).json({message:"Could not deduct stock."});}
    finally {client.release();}
  });
  router.patch("/:id/stock-settings", authenticate, allow("inventory_supervisor"), async (req,res) => {
    const weight=amount(req.body?.minimumWeight), count=amount(req.body?.minimumCount), essential=req.body?.essential===true;
    if (!validId(req.params.id)||!validAmount(weight)||!validAmount(count)) return res.status(400).json({message:"Enter valid minimum quantities."});
    const client=await pool.connect();
    try {
      await client.query("BEGIN");
      const item=(await client.query(`UPDATE inventory_items SET minimum_stock=$3,minimum_count_quantity=$4,essential_item=$5,updated_at=NOW()
        WHERE id=$1 AND team_id=$2 RETURNING id`,[req.params.id,req.user.teamId,weight,count,essential])).rows[0];
      if (!item) {await client.query("ROLLBACK");return res.status(404).json({message:"Item not found."});}
      await event(client,req.user,item.id,"stock_settings_updated","Minimum weight: "+weight+", minimum count: "+count+", essential: "+essential);
      await client.query("COMMIT");res.json({ok:true});
    } catch {await client.query("ROLLBACK");res.status(500).json({message:"Could not save stock settings."});}
    finally {client.release();}
  });
  router.post("/:id/mark-unavailable", authenticate, allow("inventory_supervisor"), async (req,res) => {
    if (!validId(req.params.id)||req.body?.confirmed!==true) return res.status(400).json({message:"Confirm physical unavailability first."});
    const client=await pool.connect();
    try {
      await client.query("BEGIN");
      const item=(await client.query("UPDATE inventory_items SET physically_unavailable=TRUE,updated_at=NOW() WHERE id=$1 AND team_id=$2 AND NOT physically_unavailable RETURNING id,quantity,count_quantity",[req.params.id,req.user.teamId])).rows[0];
      if (!item) {await client.query("ROLLBACK");return res.status(409).json({message:"Item not found or already marked unavailable."});}
      const note=String(req.body?.notes || "").trim().slice(0,1000);
      await event(client,req.user,item.id,"marked_unavailable",note || "Physical availability confirmed");
      await client.query("COMMIT");res.json({ok:true,discrepancy:Number(item.quantity)>0||Number(item.count_quantity)>0});
    } catch {await client.query("ROLLBACK");res.status(500).json({message:"Could not mark item unavailable."});}
    finally {client.release();}
  });
  router.post("/:id/reverse/:transactionId", authenticate, allow("inventory_supervisor"), async (req,res) => {
    const reason=String(req.body?.reason || "").trim();
    if (!validId(req.params.id)||!validId(req.params.transactionId)||!reason||reason.length>1000)
      return res.status(400).json({message:"Provide a transaction and a correction reason."});
    const client=await pool.connect();
    try {
      await client.query("BEGIN");
      const item=(await client.query("SELECT * FROM inventory_items WHERE id=$1 AND team_id=$2 FOR UPDATE",[req.params.id,req.user.teamId])).rows[0];
      const tx=item && (await client.query("SELECT * FROM inventory_transactions WHERE id=$1 AND item_id=$2",[req.params.transactionId,item.id])).rows[0];
      if (!tx || !["stock_received","stock_withdrawn","supervisor_deduction"].includes(tx.transaction_type)) {
        await client.query("ROLLBACK");return res.status(409).json({message:"Only stock receipts and deductions can be reversed here."});
      }
      const prior=(await client.query("SELECT id FROM inventory_transactions WHERE reverses_transaction_id=$1",[tx.id])).rows[0];
      if (prior || (Number(tx.quantity)>0 && tx.weight_unit_snapshot && tx.weight_unit_snapshot!==item.unit) ||
          (Number(tx.count_quantity)>0 && tx.count_unit_snapshot && tx.count_unit_snapshot!==item.count_unit)) {
        await client.query("ROLLBACK");return res.status(409).json({message:"This transaction was already reversed or its units have changed."});
      }
      const before=Number(item.quantity), cb=Number(item.count_quantity), qty=Number(tx.quantity), count=Number(tx.count_quantity);
      const sign=tx.transaction_type==="stock_received" ? -1 : 1;
      const after=Math.round((before+sign*qty)*1000)/1000, ca=cb+sign*count;
      if (after<0||ca<0) {await client.query("ROLLBACK");return res.status(409).json({message:"Current stock cannot cover this reversal."});}
      await client.query("UPDATE inventory_items SET quantity=$2,count_quantity=$3,updated_at=NOW() WHERE id=$1",[item.id,after,ca]);
      const result=(await client.query(`INSERT INTO inventory_transactions(item_id,performed_by,transaction_type,quantity,count_quantity,
        balance_before,balance_after,count_balance_before,count_balance_after,notes,weight_unit_snapshot,count_unit_snapshot,reverses_transaction_id)
        VALUES($1,$2,'adjustment',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [item.id,req.user.sub,qty,count,before,after,cb,ca,reason,item.unit,item.count_unit,tx.id])).rows[0];
      await client.query("COMMIT");res.status(201).json({transactionId:result.id,quantity:after,countQuantity:ca});
    } catch {await client.query("ROLLBACK");res.status(500).json({message:"Could not reverse the transaction."});}
    finally {client.release();}
  });
  router.post("/:id/reconcile", authenticate, allow("inventory_supervisor"), async (req,res) => {
    const qty=amount(req.body?.weight), count=amount(req.body?.count), reason=String(req.body?.reason || "").trim();
    if (!validId(req.params.id)||!validAmount(qty)||!validAmount(count)||!Number.isInteger(count)||!reason||reason.length>1000)
      return res.status(400).json({message:"Enter physical quantities and a reconciliation reason."});
    const client=await pool.connect();
    try {
      await client.query("BEGIN");
      const item=(await client.query("SELECT * FROM inventory_items WHERE id=$1 AND team_id=$2 FOR UPDATE",[req.params.id,req.user.teamId])).rows[0];
      if (!item || (qty>0&&!item.unit)) {await client.query("ROLLBACK");return res.status(409).json({message:"Item or weight unit unavailable."});}
      const before=Number(item.quantity), cb=Number(item.count_quantity);
      await client.query("UPDATE inventory_items SET quantity=$2,count_quantity=$3,physically_unavailable=$4,updated_at=NOW() WHERE id=$1",[item.id,qty,count,qty===0&&count===0]);
      if (qty!==before||count!==cb) {
        await client.query(`INSERT INTO inventory_transactions(item_id,performed_by,transaction_type,quantity,count_quantity,
          balance_before,balance_after,count_balance_before,count_balance_after,notes,weight_unit_snapshot,count_unit_snapshot)
          VALUES($1,$2,'adjustment',$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [item.id,req.user.sub,Math.abs(Math.round((qty-before)*1000)/1000),Math.abs(count-cb),before,qty,cb,count,reason,item.unit,item.count_unit]);
      } else await event(client,req.user,item.id,"stock_reconciled",reason);
      await client.query("COMMIT");res.json({quantity:qty,countQuantity:count});
    } catch {await client.query("ROLLBACK");res.status(500).json({message:"Could not reconcile stock."});}
    finally {client.release();}
  });
  return router;
}
