import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Boxes, Maximize2, Minimize2, Plus, Search, X } from 'lucide-react';
import './stock-inventory.css';

const countUnits = ['pieces', 'crate', 'bag', 'carton', 'pack', 'bottle', 'basket'];
const number = value => Number(value || 0).toLocaleString('en-NG', { maximumFractionDigits: 3 });
const naira = value => '₦' + Number(value).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const quarterWeight = value => Number(value) > 0 ? Math.max(0.001, Math.round(Number(value) * 250) / 1000) : 0;

export function InventoryView({ auth, items, loading, onAdd, onReceive, onWithdraw, onEdit, onManage, search, setSearch }) {
  const [category, setCategory] = useState('');
  const panel = useRef(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement === panel.current);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === panel.current) await document.exitFullscreen();
      else await panel.current?.requestFullscreen();
    } catch { /* The browser may not support fullscreen. */ }
  }
  const categories = useMemo(() => [...new Set(items.map(x => x.category).filter(Boolean))].sort(), [items]);
  const filtered = items.filter(x => (!category || x.category === category) && x.item_name.toLowerCase().includes(search.toLowerCase()));
  const supervisor = auth.user.role === 'inventory_supervisor';
  const chef = auth.user.role === 'chef';
  const low = items.filter(x => x.stock_status === 'Low on Stock').length;
  const out = items.filter(x => x.stock_status === 'Out of Stock').length;
  return <div className="content stock-simple">
    <div className="page-title"><div><div className="kicker">RESTAURANT INVENTORY</div><h1>Stock on hand<span>.</span></h1><p>Track current quantities and automatically identify low stock.</p></div>{supervisor && <button className="primary" onClick={onAdd}><Plus size={17}/> Add item</button>}</div>
    <div className="stats">{[['TOTAL ITEMS', items.length], ['LOW STOCK', low], ['OUT OF STOCK', out]].map(([label, value], i) => <div className={'stat stock-stat-' + i} key={label}><small>{label}</small><strong>{value}</strong></div>)}</div>
    <section className="inventory" ref={panel}>
      <div className="inventory-head"><div><h2>Inventory items</h2><p>Low stock limits are one quarter of the first amount added.</p></div><button className="fullscreen-button" onClick={toggleFullscreen}>{fullscreen ? <Minimize2 size={15}/> : <Maximize2 size={15}/>} {fullscreen ? 'Exit full screen' : 'Full screen'}</button></div>
      <div className="toolbar"><div className="search"><Search size={16}/><input placeholder="Search item name" value={search} onChange={e => setSearch(e.target.value)}/></div><label className="category-filter">Category<select value={category} onChange={e => setCategory(e.target.value)}><option value="">All categories</option>{categories.map(c => <option key={c}>{c}</option>)}</select></label></div>
      <div className="table-scroll"><table className="stock-simple-table"><thead><tr><th>ITEM NAME</th><th>CATEGORY</th><th>WEIGHT</th><th>COUNT</th><th>PRICE</th><th>LOW STOCK COUNT</th><th>LOW STOCK WEIGHT</th><th>STATUS</th><th>ACTIONS</th></tr></thead>
        <tbody>{loading ? <tr><td colSpan="9" className="empty">Loading inventory…</td></tr> : !filtered.length ? <tr><td colSpan="9" className="empty"><Boxes size={20}/> No items found.</td></tr> : filtered.map(x => <tr key={x.id}>
          <td><b>{x.item_name}</b></td><td>{x.category || 'Uncategorized'}</td>
          <td>{number(x.quantity)} {x.unit || 'kg'}</td><td>{number(x.count_quantity)} {x.count_unit || 'pieces'}</td>
          <td>{Number(x.unit_value) > 0 && <div>{naira(x.unit_value)} / {x.unit || 'kg'}</div>}{Number(x.count_unit_value) > 0 && <div>{naira(x.count_unit_value)} / {x.count_unit || 'pieces'}</div>}{!Number(x.unit_value) && !Number(x.count_unit_value) && '—'}</td>
          <td>{number(x.minimum_count_quantity)} {x.count_unit || 'pieces'}</td><td>{number(x.minimum_stock)} {x.unit || 'kg'}</td>
          <td><span className={'status ' + (x.stock_status === 'Out of Stock' ? 'out' : x.stock_status === 'Low on Stock' ? 'low' : 'ok')}><i/>{x.alert_level==='Critical'?'Critical':x.stock_status}</span>{x.physically_unavailable&&<small className="minimum">Physical discrepancy</small>}</td>
          <td><div className="row-actions">{supervisor && <><button onClick={() => onReceive(x)}><ArrowDownLeft size={14}/> Receive</button><button onClick={() => onEdit(x)}>Edit details</button><button onClick={()=>onManage(x)}>Stock settings</button><button onClick={()=>onManage(x,'mark')}>Mark unavailable</button></>}{chef && !['stationery','stationary','cutlery','cutleries','tissue','tissues','cleaningmaterial','cleaningmaterials'].includes(String(x.category || '').toLowerCase().replace(/[^a-z]/g,'')) && <button onClick={() => onWithdraw(x)}><ArrowUpRight size={14}/> Record use</button>}</div></td>
        </tr>)}</tbody></table></div>
      <div className="table-foot">Showing {filtered.length} of {items.length} items</div>
    </section>
  </div>;
}

export function StockDialog({ data, onClose, onSubmit }) {
  const type = data.type, item = data.item;
  const [form, setForm] = useState({ itemName: '', category: '', quantity: '', countQuantity: '', unit: item?.unit || 'kg', countUnit: item?.count_unit || 'pieces', price: '', priceBasis: 'weight', amount: '', countAmount: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const update = (key, value) => setForm(f => ({ ...f, [key]: value }));
  const weight = Number((type === 'add' ? form.quantity : form.amount) || 0);
  const count = Number((type === 'add' ? form.countQuantity : form.countAmount) || 0);
  async function submit(e) {
    e.preventDefault();
    if (!Number.isFinite(weight) || !Number.isFinite(count) || weight < 0 || count < 0 || !Number.isInteger(count) || (type !== 'add' && !weight && !count)) {
      setError('Enter a valid weight or whole count for the stock movement.'); return;
    }
    if (type === 'add' && form.price && Number(form.price) < 0) { setError('Price must be zero or greater.'); return; }
    setBusy(true); setError('');
    try {
      if (type === 'add') {
        const basis = weight && count ? form.priceBasis : count ? 'count' : 'weight';
        await onSubmit('/api/inventory', { itemName: form.itemName, category: form.category, unit: form.unit, countUnit: form.countUnit, quantity: weight, countQuantity: count, unitValue: basis === 'weight' ? Number(form.price || 0) : 0, countUnitValue: basis === 'count' ? Number(form.price || 0) : 0 });
      } else {
        await onSubmit('/api/inventory/' + item.id + '/' + type, { amount: weight, countAmount: count, countUnit: form.countUnit });
      }
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return <div className="scrim" onMouseDown={e => e.target === e.currentTarget && onClose()}><section className="dialog">
    <div className="dialog-top"><span className="dialog-icon"><Boxes size={18}/></span><button type="button" className="close" onClick={onClose}><X size={18}/></button></div>
    <h2>{type === 'add' ? 'Add inventory item' : type === 'receive' ? 'Receive stock' : 'Record stock use'}</h2>
    <p>{type === 'add' ? 'Enter weight, count, or both.' : item.item_name}</p>
    <form className="stack dialog-form" onSubmit={submit}>
      {type === 'add' && <><label>Item name<input required maxLength={150} value={form.itemName} onChange={e => update('itemName', e.target.value)}/></label><label>Category<input required maxLength={100} value={form.category} onChange={e => update('category', e.target.value)}/></label></>}
      <div className="form-row"><label>Weight<input type="number" min="0" step="0.001" value={type === 'add' ? form.quantity : form.amount} onChange={e => update(type === 'add' ? 'quantity' : 'amount', e.target.value)}/></label>
        <label>Weight unit<input value={form.unit} disabled={type !== 'add'} required={weight > 0} onChange={e => update('unit', e.target.value)}/></label></div>
      <div className="form-row"><label>Count<input type="number" min="0" step="1" value={type === 'add' ? form.countQuantity : form.countAmount} onChange={e => update(type === 'add' ? 'countQuantity' : 'countAmount', e.target.value)}/></label>
        <label>Count unit<input list="stock-count-units" maxLength={30} disabled={type === 'withdraw' || (type === 'receive' && Number(item.count_quantity) > 0)} required={count > 0} value={form.countUnit} onChange={e => update('countUnit', e.target.value)}/><datalist id="stock-count-units">{countUnits.map(u => <option key={u} value={u}/>)}</datalist></label></div>
      {type === 'add' && <><label>Price in naira <small>Optional</small><input type="number" min="0" step="0.01" value={form.price} onChange={e => update('price', e.target.value)}/></label>
        {weight > 0 && count > 0 && <label>Price per<select value={form.priceBasis} onChange={e => update('priceBasis', e.target.value)}><option value="weight">Weight unit</option><option value="count">Count unit</option></select></label>}
        <p className="form-hint">Automatic low stock count {number(count / 4)} · low stock weight {number(quarterWeight(weight))} {form.unit}</p></>}
      {type !== 'add' && <p className="form-hint">Available {number(item.quantity)} {item.unit || 'kg'} and {number(item.count_quantity)} {item.count_unit || 'pieces'}.</p>}
      {error && <div className="error">{error}</div>}
      <div className="dialog-actions"><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></div>
    </form>
  </section></div>;
}

export function EditStockDetails({ data, onClose, onSubmit }) {
  const item = data.item;
  const [name, setName] = useState(item.item_name);
  const [category, setCategory] = useState(item.category || '');
  const [basis, setBasis] = useState(Number(item.count_unit_value) && !Number(item.unit_value) ? 'count' : 'weight');
  const [price, setPrice] = useState(Number(item.unit_value) || Number(item.count_unit_value) ? String(Number(item.unit_value) || Number(item.count_unit_value)) : '');
  const [unit,setUnit]=useState(item.unit||''),[countUnit,setCountUnit]=useState(item.count_unit||'pieces');
  const [weightFactor,setWeightFactor]=useState(''),[countFactor,setCountFactor]=useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  function changeBasis(value) {
    setBasis(value);
    const original=Number(value === 'weight' ? item.unit_value : item.count_unit_value);
    const factor=Number(value==='weight'?weightFactor:countFactor)||1;
    setPrice(String(original ? Math.round(original/factor*100)/100 : ''));
  }
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError('');
    try { await onSubmit('/api/inventory/' + item.id + '/details', { itemName: name, category, price, priceBasis: basis,
      ...(unit!==(item.unit||'')?{unit,weightFactor}:{}),...(countUnit!==(item.count_unit||'pieces')?{countUnit,countFactor}:{}) }); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return <div className="scrim" onMouseDown={e => e.target === e.currentTarget && onClose()}><section className="dialog">
    <div className="dialog-top"><span className="dialog-icon"><Boxes size={18}/></span><button className="close" onClick={onClose}><X size={18}/></button></div>
    <h2>Edit item details</h2><form className="stack dialog-form" onSubmit={submit}>
      <label>Item name<input required maxLength={150} value={name} onChange={e => setName(e.target.value)}/></label>
      <label>Category<input required maxLength={100} value={category} onChange={e => setCategory(e.target.value)}/></label>
      <label>Weight unit<input maxLength={30} value={unit} onChange={e=>setUnit(e.target.value)}/></label>
      {unit!==(item.unit||'')&&<label>New weight units per old unit<input required type="number" min="0.000001" step="any" value={weightFactor} onChange={e=>{setWeightFactor(e.target.value);if(basis==='weight'&&Number(e.target.value)>0)setPrice(String(Math.round(Number(item.unit_value||0)/Number(e.target.value)*100)/100));}}/><small>Balances and thresholds will be converted.</small></label>}
      <label>Count unit<input maxLength={30} value={countUnit} onChange={e=>setCountUnit(e.target.value)}/></label>
      {countUnit!==(item.count_unit||'pieces')&&<label>New count units per old unit<input required type="number" min="0.000001" step="any" value={countFactor} onChange={e=>{setCountFactor(e.target.value);if(basis==='count'&&Number(e.target.value)>0)setPrice(String(Math.round(Number(item.count_unit_value||0)/Number(e.target.value)*100)/100));}}/></label>}
      <label>Price per<select value={basis} onChange={e => changeBasis(e.target.value)}><option value="weight">{item.unit || 'kg'}</option><option value="count">{item.count_unit || 'pieces'}</option></select></label>
      <label>Price in naira <small>Optional</small><input type="number" min="0" step="0.01" value={price} onChange={e => setPrice(e.target.value)}/></label>
      {error && <div className="error">{error}</div>}
      <div className="dialog-actions"><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Save details</button></div>
    </form>
  </section></div>;
}
