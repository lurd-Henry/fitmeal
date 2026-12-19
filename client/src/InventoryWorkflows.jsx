import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ClipboardList, Edit3, Search, TriangleAlert, X } from 'lucide-react';
import api from './api.js';
import { EditStockDetails } from './StockInventory.jsx';
import './inventory-workflows.css';

const n = value => Number(value || 0).toLocaleString('en-NG',{maximumFractionDigits:3});
const stockText = item => [
  Number(item.quantity)>0 ? n(item.quantity)+' '+(item.unit || 'kg') : '',
  Number(item.count_quantity)>0 ? n(item.count_quantity)+' '+(item.count_unit || 'pieces') : ''
].filter(Boolean).join(' · ') || 'No available stock';
const labels = {
  stock_received:'Stock received', chef_deduction:'Chef deduction', supervisor_deduction:'Supervisor deduction',
  item_added:'New item added', item_updated:'Item updated', out_of_stock:'Reached zero stock',
  marked_unavailable:'Marked physically unavailable', adjustment:'Stock adjustment', stock_reconciled:'Stock reconciled',
  stock_settings_updated:'Stock settings updated', order_deduction:'Shopify order deduction', order_reversal:'Shopify reversal'
};

export function ItemPicker({token, onSelect, value, onChange, autoFocus=false}) {
  const [focused,setFocused]=useState(false), [results,setResults]=useState([]), [loading,setLoading]=useState(false);
  const [error,setError]=useState(''), [active,setActive]=useState(-1);
  const input=useRef(null);
  useEffect(() => {
    const q=value.trim();
    setResults([]);setActive(-1);setError('');
    if (!focused || q.length<2) {setLoading(false);return;}
    const controller=new AbortController();
    setLoading(true);
    const timer=setTimeout(() => {
      api('/api/inventory/search?q='+encodeURIComponent(q),{token,signal:controller.signal})
        .then(data=>{if(!controller.signal.aborted)setResults(data.items || []);})
        .catch(err=>{if(!controller.signal.aborted)setError(err.message);})
        .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    },250);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[value,focused,token]);
  function choose(item) {setFocused(false);onSelect(item);}
  const show=focused && value.trim().length>=2;
  return <div className="item-picker"><label>Item name<div className="picker-input"><Search size={15}/>
    <input ref={input} autoFocus={autoFocus} role="combobox" aria-expanded={show} aria-controls="item-suggestions"
      autoComplete="off" value={value} placeholder="Search inventory or enter a new name"
      onFocus={()=>setFocused(true)} onBlur={()=>setFocused(false)}
      onChange={e=>{onChange(e.target.value);setFocused(true);}}
      onKeyDown={e=>{
        if(e.key==='Escape')setFocused(false);
        if(show && e.key==='ArrowDown'){e.preventDefault();setActive(a=>Math.min(a+1,results.length-1));}
        if(show && e.key==='ArrowUp'){e.preventDefault();setActive(a=>Math.max(0,a-1));}
        if(show && e.key==='Enter' && active>=0 && results[active]){e.preventDefault();choose(results[active]);}
      }}/></div></label>
    {show&&<div className="picker-menu" id="item-suggestions" role="listbox">
      {loading?<div className="picker-message">Searching inventory…</div>:error?<div className="picker-message">{error}</div>:!results.length?<div className="picker-message">No matching items. You can create a new item.</div>:results.map((item,i)=>
        <button type="button" role="option" aria-selected={i===active} key={item.id} className={i===active?'highlight':''}
          onMouseDown={e=>e.preventDefault()} onClick={()=>choose(item)}>
          <b>{item.item_name}</b><small>{item.category || 'Uncategorized'} · {stockText(item)}</small>
        </button>)}
    </div>}
  </div>;
}

function ModalFrame({title,onClose,children}) {
  return <div className="scrim" onMouseDown={e=>e.target===e.currentTarget&&onClose()}><section className="dialog workflow-dialog">
    <div className="dialog-top"><span className="dialog-icon"><ClipboardList size={18}/></span><button type="button" className="close" onClick={onClose}><X size={18}/></button></div>
    <h2>{title}</h2>{children}</section></div>;
}

export function SmartAdd({token,onClose,onSubmit}) {
  const [name,setName]=useState(''),[selected,setSelected]=useState(null),[editing,setEditing]=useState(false);
  const [form,setForm]=useState({category:'',unit:'kg',countUnit:'pieces',weight:'',count:'',price:'',basis:'weight'});
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[match,setMatch]=useState(null);
  const requestId=useRef(crypto.randomUUID());
  const selectSequence=useRef(0);
  const update=(key,value)=>setForm(f=>({...f,[key]:value}));
  async function select(item) {
    const seq=++selectSequence.current;
    setBusy(true);setError('');
    try {
      const data=await api('/api/inventory/'+item.id,{token});
      if(seq!==selectSequence.current)return;
      setSelected(data.item);setName(data.item.item_name);setMatch(null);
      setForm(f=>({...f,weight:'',count:'',unit:data.item.unit || 'kg',countUnit:data.item.count_unit || 'pieces'}));
      requestId.current=crypto.randomUUID();
    } catch(err){if(seq===selectSequence.current)setError(err.message);}
    finally{if(seq===selectSequence.current)setBusy(false);}
  }
  function clear() {selectSequence.current++;setSelected(null);setName('');setMatch(null);setError('');setBusy(false);setForm(f=>({...f,weight:'',count:'',category:''}));requestId.current=crypto.randomUUID();}
  async function submit(e) {
    e.preventDefault();setError('');setMatch(null);setBusy(true);
    const weight=Number(form.weight||0),count=Number(form.count||0);
    try {
      if(selected) {
        await onSubmit('/api/inventory/'+selected.id+'/receive',{amount:weight,countAmount:count,countUnit:selected.count_unit,requestId:requestId.current});
      } else {
        const basis=weight&&count?form.basis:count?'count':'weight';
        await onSubmit('/api/inventory',{itemName:name,category:form.category,unit:form.unit,countUnit:form.countUnit,
          quantity:weight,countQuantity:count,unitValue:basis==='weight'?Number(form.price||0):0,countUnitValue:basis==='count'?Number(form.price||0):0});
      }
    } catch(err){setError(err.message);if(err.code==='DUPLICATE_ITEM')setMatch(err.item);}
    finally{setBusy(false);}
  }
  return <><ModalFrame title={selected?'Receive existing stock':'Create inventory item'} onClose={onClose}>
    <form className="stack dialog-form" onSubmit={submit}>
      {selected?<div className="selected-item"><span className="selection-label"><Check size={14}/> Existing item selected</span>
        <b>{selected.item_name}</b><small>{selected.category} · {selected.special_id}</small><small>Current stock · {stockText(selected)}</small>
        <div className="workflow-actions"><button type="button" className="secondary" onClick={()=>setEditing(true)}><Edit3 size={14}/> Edit item</button>
          <button type="button" className="secondary" onClick={clear}>Cancel selection</button></div></div>:
        <><ItemPicker token={token} value={name} onChange={v=>{selectSequence.current++;setBusy(false);setName(v);setMatch(null);}} onSelect={select} autoFocus/>
          <label>Category<input required maxLength={100} value={form.category} onChange={e=>update('category',e.target.value)}/></label></>}
      {(!selected||selected.initial_weight!=null||selected.initial_count==null)&&<div className="form-row"><label>{selected?'Additional weight':'Weight'}<input type="number" min="0" step="0.001" value={form.weight} onChange={e=>update('weight',e.target.value)}/></label>
        <label>Weight unit<input disabled={!!selected} required={Number(form.weight)>0} value={form.unit} onChange={e=>update('unit',e.target.value)}/></label></div>}
      {(!selected||selected.initial_count!=null||selected.initial_weight==null)&&<div className="form-row"><label>{selected?'Additional count':'Count'}<input type="number" min="0" step="1" value={form.count} onChange={e=>update('count',e.target.value)}/></label>
        <label>Count unit<input disabled={!!selected} value={form.countUnit} onChange={e=>update('countUnit',e.target.value)}/></label></div>}
      {!selected&&<><label>Price in naira <small>Optional</small><input type="number" min="0" step="0.01" value={form.price} onChange={e=>update('price',e.target.value)}/></label>
        {Number(form.weight)>0&&Number(form.count)>0&&<label>Price per<select value={form.basis} onChange={e=>update('basis',e.target.value)}><option value="weight">Weight unit</option><option value="count">Count unit</option></select></label>}</>}
      {error&&<div className="error">{error}</div>}
      {match&&<button type="button" className="secondary" onClick={()=>select(match)}>Select {match.item_name}</button>}
      <div className="dialog-actions"><button type="button" className="secondary" onClick={onClose}>Cancel</button>
        <button className="primary" disabled={busy}>{busy?'Saving…':selected?'Add stock':'Create item'}</button></div>
    </form>
  </ModalFrame>{editing&&selected&&<EditStockDetails data={{item:selected}} onClose={()=>setEditing(false)} onSubmit={async(path,body)=>{
    await api(path,{token,method:'PATCH',body:JSON.stringify(body)});
    const fresh=await api('/api/inventory/'+selected.id,{token});
    setSelected(fresh.item);setName(fresh.item.item_name);setEditing(false);
  }}/>}</>;
}

export function SupervisorDeduction({token,onDone}) {
  const [name,setName]=useState(''),[item,setItem]=useState(null),[chefs,setChefs]=useState([]),[chef,setChef]=useState('');
  const [weight,setWeight]=useState(''),[count,setCount]=useState(''),[notes,setNotes]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const requestId=useRef(crypto.randomUUID());
  useEffect(()=>{api('/api/inventory/chefs',{token}).then(d=>setChefs(d.chefs||[])).catch(e=>setError(e.message));},[token]);
  async function select(suggestion) {
    try{const d=await api('/api/inventory/'+suggestion.id,{token});setItem(d.item);setName(d.item.item_name);setWeight('');setCount('');setError('');}
    catch(e){setError(e.message);}
  }
  async function submit(e) {
    e.preventDefault();if(!item){setError('Select an existing inventory item.');return;}
    setBusy(true);setError('');
    try{await api('/api/inventory/'+item.id+'/supervisor-deduction',{token,method:'POST',body:JSON.stringify({amount:Number(weight||0),countAmount:Number(count||0),receivedBy:chef,notes,requestId:requestId.current})});
      setItem(null);setName('');setWeight('');setCount('');setNotes('');setChef('');requestId.current=crypto.randomUUID();await onDone();
    }catch(err){setError(err.message);}finally{setBusy(false);}
  }
  return <div className="content workflow-page"><div className="page-title"><div><div className="kicker">INVENTORY OPERATIONS</div><h1>Deduct stock</h1><p>Record stock taken by a chef on their behalf.</p></div></div>
    <section className="workflow-panel"><form className="stack" onSubmit={submit}>
      {item?<div className="selected-item"><b>{item.item_name}</b><small>{item.category} · {stockText(item)}</small><button type="button" className="secondary" onClick={()=>{setItem(null);setName('');}}>Change item</button></div>:
        <ItemPicker token={token} value={name} onChange={setName} onSelect={select}/>}
      {item&&<div className="form-row">{(item.initial_weight!=null||item.initial_count==null)&&<label>Weight {item.unit && '('+item.unit+')'}<input type="number" min="0" step="0.001" max={item.quantity} value={weight} onChange={e=>setWeight(e.target.value)}/></label>}
        {(item.initial_count!=null||item.initial_weight==null)&&<label>Count {item.count_unit && '('+item.count_unit+')'}<input type="number" min="0" step="1" max={item.count_quantity} value={count} onChange={e=>setCount(e.target.value)}/></label>}</div>}
      <label>Chef receiving stock<select required value={chef} onChange={e=>setChef(e.target.value)}><option value="">Select chef</option>{chefs.map(c=><option key={c.id} value={c.id}>{c.full_name}</option>)}</select></label>
      <label>Reason or note <small>Optional</small><textarea value={notes} maxLength={1000} onChange={e=>setNotes(e.target.value)}/></label>
      {error&&<div className="error">{error}</div>}<button className="primary" disabled={busy||!item}>{busy?'Recording…':'Confirm deduction'}</button>
    </form></section></div>;
}

function dateInZone(zone='Africa/Lagos') {
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const get=k=>parts.find(p=>p.type===k)?.value;
  return get('year')+'-'+get('month')+'-'+get('day');
}
function shiftDate(date,days) {
  const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);
}
function displayDate(date) {
  return new Date(date+'T12:00:00Z').toLocaleDateString('en-GB',{timeZone:'UTC',weekday:'long',day:'numeric',month:'long',year:'numeric'});
}
function qtySummary(rows,types) {
  const grouped=new Map();
  rows.filter(r=>types.includes(r.type)).forEach(r=>grouped.set(r.unit,(grouped.get(r.unit)||0)+Number(r.quantity)));
  return [...grouped].map(([unit,value])=>n(value)+' '+(unit||'units')).join(' · ') || '0';
}

export function DailyActivity({token,role,items,onChanged}) {
  const [zone,setZone]=useState('Africa/Lagos'),[date,setDate]=useState(()=>dateInZone());
  const [filters,setFilters]=useState({type:'',item:'',staff:'',recordedBy:'',receivedBy:'',search:''});
  const dateChosen=useRef(false);
  const changeDate=value=>{dateChosen.current=true;setDate(value);};
  const [data,setData]=useState(null),[staff,setStaff]=useState({}),[selected,setSelected]=useState(null);
  const [error,setError]=useState(''),[busy,setBusy]=useState(true),[revision,setRevision]=useState(0);
  const [reason,setReason]=useState(''),[saving,setSaving]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    setBusy(true);setError('');
    const timer=setTimeout(()=>{
      const params=new URLSearchParams({date,...filters});
      api('/api/inventory/activity?'+params,{token,signal:controller.signal}).then(d=>{
        if(controller.signal.aborted)return;
        setData(d);setZone(d.timezone);
        if(!dateChosen.current)setDate(dateInZone(d.timezone));
        setStaff(old=>{
          const next={...old};
          d.activities.forEach(a=>{if(a.recorded_by)next[a.recorded_by]=a.recorded_name;if(a.received_by)next[a.received_by]=a.received_name;});
          return next;
        });
      }).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setBusy(false);});
    },200);
    return()=>{clearTimeout(timer);controller.abort();};
  },[date,filters,token,revision]);
  const update=(key,value)=>setFilters(f=>({...f,[key]:value}));
  const count=type=>Number(data?.counts.find(c=>c.type===type)?.count||0);
  const today=dateInZone(zone);
  const cards=[
    ['Stock received',qtySummary(data?.quantities||[],['stock_received'])],
    ['Stock deducted',qtySummary(data?.quantities||[],['chef_deduction','supervisor_deduction','order_deduction'])],
    ['Chef deductions',count('chef_deduction')],['Supervisor deductions',count('supervisor_deduction')],
    ['New items',count('item_added')],['Adjustments',count('adjustment')],
    ['Low stock now',data?.stock?.low??0],['Out of stock now',data?.stock?.out??0]
  ];
  async function reverse(e) {
    e.preventDefault();setSaving(true);setError('');
    try{await api('/api/inventory/'+selected.item_id+'/reverse/'+selected.id,{token,method:'POST',body:JSON.stringify({reason})});
      setSelected(null);setReason('');setRevision(v=>v+1);await onChanged();
    }catch(err){setError(err.message);}finally{setSaving(false);}
  }
  const time=value=>new Date(value).toLocaleTimeString('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit',second:'2-digit'});
  return <div className="content workflow-page"><div className="page-title"><div><div className="kicker">INVENTORY MONITORING</div><h1>Daily Activity Log</h1><p>{displayDate(today)} · {zone}</p></div></div>
    <section className="workflow-panel"><div className="workflow-date"><button className="secondary" onClick={()=>changeDate(shiftDate(date,-1))}><ArrowLeft size={15}/> Previous</button>
      <input type="date" aria-label="Reporting date" value={date} onChange={e=>e.target.value&&changeDate(e.target.value)}/>
      <button className="secondary" onClick={()=>changeDate(shiftDate(date,1))}>Next <ArrowRight size={15}/></button>
      <button className="secondary" onClick={()=>changeDate(shiftDate(today,-1))}>Yesterday</button><button className="secondary" onClick={()=>changeDate(today)}>Today</button></div>
      <h2>{displayDate(date)}</h2>
      <p className="workflow-muted">Movement totals for the selected date. Stock status cards reflect current inventory. Filters apply to activity totals.</p>
      <div className="activity-stats">{cards.map(([label,value])=><article key={label}><small>{label}</small><b>{busy?'…':value}</b></article>)}</div>
    </section>
    <section className="workflow-panel"><div className="panel-heading"><div><h2>Activity timeline</h2><p>Newest activity first</p></div></div>
      <div className="activity-filters"><label>Type<select value={filters.type} onChange={e=>update('type',e.target.value)}><option value="">All types</option>{Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
        <label>Item<select value={filters.item} onChange={e=>update('item',e.target.value)}><option value="">All items</option>{items.map(i=><option key={i.id} value={i.id}>{i.item_name}</option>)}</select></label>
        {['staff','recordedBy','receivedBy'].map(key=><label key={key}>{key==='staff'?'Staff member':key==='recordedBy'?'Recorded by':'Received by'}<select value={filters[key]} onChange={e=>update(key,e.target.value)}><option value="">Anyone</option>{Object.entries(staff).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>)}
        <label>Search<input placeholder="Item, staff or notes" value={filters.search} onChange={e=>update('search',e.target.value)}/></label></div>
      {error&&<div className="error">{error}</div>}
      {busy?<p>Loading activity…</p>:!data?.activities.length?<p className="workflow-muted">No activity matches this date and filters.</p>:<div className="activity-list">
        {data.activities.map(a=><button key={a.type+'-'+a.id} onClick={()=>{setSelected(a);setReason('');setError('');}}>
          <span className="activity-time">{time(a.created_at)}</span><span><b>{labels[a.type]||a.type} · {a.item_name}</b>
            <small>{Number(a.quantity)>0?n(a.quantity)+' '+(a.unit||'units'):''} {Number(a.count_quantity)>0?n(a.count_quantity)+' '+(a.count_unit||'pieces'):''} · Recorded by {a.recorded_name||'Unknown'}{a.received_name?' · Received by '+a.received_name:''}</small></span><ArrowRight size={15}/></button>)}
      </div>}
      {data?.activities.length===500&&<p className="workflow-muted">Showing the latest 500 entries. Narrow the filters to see older entries.</p>}
    </section>
    {selected&&<ModalFrame title={labels[selected.type]||selected.type} onClose={()=>setSelected(null)}>
      <div className="selected-item"><b>{selected.item_name}</b><small>{displayDate(date)} · {time(selected.created_at)}</small>
        <small>Recorded by {selected.recorded_name||'Unknown'}</small><small>Received by {selected.received_name||'Not applicable'}</small>
        <small>Quantity {n(selected.quantity)} {selected.unit||''} · {n(selected.count_quantity)} {selected.count_unit||''}</small>
        <small>Notes {selected.notes||'None'}</small><small>Record {selected.id}</small>
        {selected.balance_before!=null&&<small>Weight balance {n(selected.balance_before)} → {n(selected.balance_after)} · Count {n(selected.count_balance_before)} → {n(selected.count_balance_after)}</small>}
      </div>
      {role==='inventory_supervisor'&&['stock_received','chef_deduction','supervisor_deduction'].includes(selected.type)&&!selected.reverses_transaction_id&&
        <form className="stack" onSubmit={reverse}><label>Reason for reversal<input required maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
          <button className="primary" disabled={saving}>{saving?'Reversing…':'Record reversal'}</button></form>}
      {error&&<div className="error">{error}</div>}
    </ModalFrame>}
  </div>;
}

export function StockManagement({item,token,onClose,onChanged,initialMode='settings'}) {
  const [weight,setWeight]=useState(String(item.minimum_stock||0)),[count,setCount]=useState(String(item.minimum_count_quantity||0));
  const [essential,setEssential]=useState(!!item.essential_item),[mode,setMode]=useState(initialMode);
  const [note,setNote]=useState(''),[actualWeight,setActualWeight]=useState(String(item.quantity||0)),[actualCount,setActualCount]=useState(String(item.count_quantity||0));
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function submit(e) {
    e.preventDefault();setBusy(true);setError('');
    const base='/api/inventory/'+item.id;
    try {
      if(mode==='settings')await api(base+'/stock-settings',{token,method:'PATCH',body:JSON.stringify({minimumWeight:Number(weight),minimumCount:Number(count),essential})});
      else if(mode==='mark')await api(base+'/mark-unavailable',{token,method:'POST',body:JSON.stringify({confirmed:true,notes:note})});
      else await api(base+'/reconcile',{token,method:'POST',body:JSON.stringify({weight:Number(actualWeight),count:Number(actualCount),reason:note})});
      await onChanged();onClose();
    }catch(err){setError(err.message);}finally{setBusy(false);}
  }
  return <ModalFrame title={'Stock settings · '+item.item_name} onClose={onClose}><div className="workflow-actions">
    {['settings','mark','reconcile'].map(m=><button key={m} type="button" className="secondary" onClick={()=>{setMode(m);setError('');}}>{m==='settings'?'Thresholds':m==='mark'?'Mark unavailable':'Reconcile count'}</button>)}</div>
    <form className="stack" onSubmit={submit}>
      {mode==='settings'?<><label>Minimum weight ({item.unit||'kg'})<input type="number" min="0" step="0.001" value={weight} onChange={e=>setWeight(e.target.value)}/></label>
        <label>Minimum count ({item.count_unit||'pieces'})<input type="number" min="0" step="0.001" value={count} onChange={e=>setCount(e.target.value)}/></label>
        <label><input type="checkbox" checked={essential} onChange={e=>setEssential(e.target.checked)}/> Essential item for critical alerts</label></>:
        mode==='mark'?<><p><TriangleAlert size={16}/> Confirm the item is physically unavailable. Recorded quantities will remain unchanged until reconciliation.</p>
          <label>Explanation <small>Optional</small><input value={note} onChange={e=>setNote(e.target.value)} maxLength={1000}/></label></>:
        <><p>Enter the quantities physically counted. This records an adjustment when balances differ.</p>
          <label>Actual weight ({item.unit||'kg'})<input type="number" min="0" step="0.001" required value={actualWeight} onChange={e=>setActualWeight(e.target.value)}/></label>
          <label>Actual count ({item.count_unit||'pieces'})<input type="number" min="0" step="1" required value={actualCount} onChange={e=>setActualCount(e.target.value)}/></label>
          <label>Reason<input required maxLength={1000} value={note} onChange={e=>setNote(e.target.value)}/></label></>}
      {error&&<div className="error">{error}</div>}
      <button className="primary" disabled={busy}>{busy?'Saving…':mode==='mark'?'Confirm physically unavailable':'Save changes'}</button>
    </form></ModalFrame>;
}

export function StockAlerts({token,onManage}) {
  const [data,setData]=useState(null),[error,setError]=useState(''),[revision,setRevision]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    api('/api/inventory/alerts',{token,signal:controller.signal}).then(setData).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return()=>controller.abort();
  },[token,revision]);
  const levelText={low:'Low stock',critical:'Critical stock',out:'Out of stock',resolved:'Resolved'};
  return <div className="content workflow-page"><div className="page-title"><div><div className="kicker">INVENTORY MONITORING</div><h1>Stock alerts</h1><p>Review current stock warnings and changes in alert status.</p></div></div>
    {error&&<div className="error">{error}</div>}
    <section className="workflow-panel"><h2>Current alerts</h2>{!data?<p>Loading alerts…</p>:!data.current.length?<p>No active stock alerts.</p>:
      <div className="activity-list">{data.current.map(i=><button key={i.id} disabled={!onManage} onClick={()=>onManage?.(i,()=>setRevision(v=>v+1))}>
        <TriangleAlert size={17}/><span><b>{i.item_name}</b><small>{stockText(i)} · Minimum {n(i.minimum_stock)} {i.unit||''} / {n(i.minimum_count_quantity)} {i.count_unit||''}{i.physically_unavailable?' · Physically unavailable':''}</small></span>
        <em className={'alert-level '+i.level}>{levelText[i.level]}</em></button>)}</div>}</section>
    <section className="workflow-panel"><h2>Alert history</h2>{data&&(!data.history.length?<p>No alert changes recorded.</p>:<div className="activity-list">{data.history.map(a=>
      <div className="alert-history-row" key={a.id}><span><b>{a.item_name}</b><small>{new Date(a.created_at).toLocaleString()}</small></span><em className={'alert-level '+a.level}>{levelText[a.level]}</em></div>)}</div>)}</section>
  </div>;
}
