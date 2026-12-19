import { Router } from 'express';

export const supplyUnits = ['pieces','pack','crate','carton','bag','bottle','basket','box','tray','other'];

export function validSupplyDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value+'T00:00:00Z');
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0,10) === value;
}

export function parseSupply(input = {}) {
  const name = typeof input.itemName === 'string' ? input.itemName.trim() : '';
  const count = input.count == null || input.count === '' ? null : Number(input.count);
  const weight = input.weightKg == null || input.weightKg === '' ? null : Number(input.weightKg);
  const unit = count == null ? null : input.countUnit;
  if (!name || name.length > 150) return { error:'Enter an item name of up to 150 characters.' };
  if (count != null && (!Number.isInteger(count) || count < 1 || count > 2147483647 || !supplyUnits.includes(unit)))
    return { error:'Enter a positive whole count and select its unit.' };
  if (weight != null && (!Number.isFinite(weight) || weight <= 0 || weight > 999999999.999 || Math.abs(weight*1000-Math.round(weight*1000)) > 0.0001))
    return { error:'Enter a positive weight in kg with up to three decimal places.' };
  if (count == null && weight == null) return { error:'Enter a count, weight, or both.' };
  return { name, count, unit, weight };
}

export function createDailySupplyRouter({pool, authenticate}) {
  const router = Router();
  router.use(authenticate);
  router.get('/calendar', async (req,res) => {
    const month = String(req.query.month || '');
    if (!validSupplyDate(month+'-01')) return res.status(400).json({message:'Choose a valid month.'});
    try {
      const {rows} = await pool.query(`SELECT to_char(supply_date,'YYYY-MM-DD') AS date,COUNT(*)::int AS count
        FROM daily_supplies WHERE team_id=$1 AND supply_date >= $2::date AND supply_date < $2::date + INTERVAL '1 month'
        GROUP BY supply_date ORDER BY supply_date`,[req.user.teamId,month+'-01']);
      res.json({days:rows});
    } catch { res.status(500).json({message:'Could not load the supply calendar.'}); }
  });
  router.get('/', async (req,res) => {
    const date = String(req.query.date || '');
    if (!validSupplyDate(date)) return res.status(400).json({message:'Choose a valid supply date.'});
    try {
      const {rows} = await pool.query(`SELECT s.id,s.item_name,s.item_count,s.count_unit,s.weight_kg,s.supplied_at,
        to_char(s.supply_date,'YYYY-MM-DD') AS supply_date,u.full_name AS recorded_by_name
        FROM daily_supplies s JOIN users u ON u.id=s.recorded_by
        WHERE s.team_id=$1 AND s.supply_date=$2::date ORDER BY s.supplied_at DESC,s.id`,[req.user.teamId,date]);
      res.json({entries:rows});
    } catch { res.status(500).json({message:'Could not load daily supplies.'}); }
  });
  router.post('/', async (req,res) => {
    const value = parseSupply(req.body || {});
    if (value.error) return res.status(400).json({message:value.error});
    try {
      const {rows} = await pool.query(`INSERT INTO daily_supplies(team_id,item_name,item_count,count_unit,weight_kg,recorded_by)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id,item_name,item_count,count_unit,weight_kg,supplied_at,
        to_char(supply_date,'YYYY-MM-DD') AS supply_date`,[req.user.teamId,value.name,value.count,value.unit,value.weight,req.user.sub]);
      res.status(201).json({entry:rows[0]});
    } catch { res.status(500).json({message:'Could not save the supply entry.'}); }
  });
  return router;
}
