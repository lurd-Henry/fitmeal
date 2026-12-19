import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { convertStockUnits, createInventoryWorkflows, normalizeName } from "./inventory-workflows.js";

test("item names normalize case and whitespace",()=>{
  assert.equal(normalizeName("  Fresh   PRAWNS "), "fresh prawns");
});
test("unit conversion scales balances, limits and prices together",()=>{
  const item={unit:"kg",quantity:2,initial_weight:4,minimum_stock:1,unit_value:800,
    count_unit:"crate",count_quantity:2,initial_count:4,minimum_count_quantity:1,count_unit_value:1200};
  const next=convertStockUnits(item,{unit:"g",weightFactor:1000,countUnit:"pieces",countFactor:12});
  assert.equal(next.quantity,2000);assert.equal(next.minimum_stock,1000);
  assert.equal(next.initial_weight,4000);assert.equal(next.count_quantity,24);
  assert.equal(next.minimum_count_quantity,12);assert.equal(next.count_unit_value,100);
  assert.equal(item.quantity,2);
});
test("unit changes require a factor and whole count balances",()=>{
  const item={count_unit:"crate",count_quantity:1,initial_count:1,minimum_count_quantity:.25,count_unit_value:0};
  assert.throws(()=>convertStockUnits(item,{countUnit:"pieces"}));
  assert.throws(()=>convertStockUnits(item,{countUnit:"pieces",countFactor:.5}));
});

test("supervisor deduction records recipient separately and repeats safely",async()=>{
  const itemId="11111111-1111-4111-8111-111111111111";
  const chefId="22222222-2222-4222-8222-222222222222";
  const actorId="33333333-3333-4333-8333-333333333333";
  const requestId="44444444-4444-4444-8444-444444444444";
  const item={id:itemId,quantity:25,count_quantity:0,unit:"kg",count_unit:"pieces"};
  let movement=null;
  const client={release(){},async query(sql,values=[]){
    if(sql.startsWith("SELECT * FROM inventory_items"))return {rows:[{...item}]};
    if(sql.startsWith("SELECT id FROM inventory_transactions WHERE request_id"))return {rows:movement?[{id:"tx"}]:[]};
    if(sql.startsWith("SELECT id FROM users"))return {rows:[{id:chefId}]};
    if(sql.startsWith("UPDATE inventory_items")){item.quantity=values[1];item.count_quantity=values[2];}
    if(sql.includes("INSERT INTO inventory_transactions")){movement=values;return {rows:[{id:"tx"}]};}
    return {rows:[]};
  }};
  const app=express();app.use(express.json());
  app.use("/api/inventory",createInventoryWorkflows({pool:{connect:async()=>client},
    authenticate:(req,_res,next)=>{req.user={sub:actorId,teamId:"team",role:"inventory_supervisor"};next();},
    allow:()=> (_req,_res,next)=>next()}));
  const server=app.listen(0);await once(server,"listening");
  try{
    const send=()=>fetch("http://127.0.0.1:"+server.address().port+"/api/inventory/"+itemId+"/supervisor-deduction",
      {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({amount:5,countAmount:0,receivedBy:chefId,requestId})});
    assert.equal((await send()).status,201);assert.equal(item.quantity,20);
    assert.equal(movement[1],actorId);assert.equal(movement[2],chefId);
    assert.equal((await send()).status,200);assert.equal(item.quantity,20);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
