import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSupply, validSupplyDate } from './daily-supply.js';

test('accepts count, weight, or both', () => {
  assert.deepEqual(parseSupply({itemName:' Tomatoes ',count:'4',countUnit:'crate'}),{name:'Tomatoes',count:4,unit:'crate',weight:null});
  assert.deepEqual(parseSupply({itemName:'Rice',weightKg:'12.125'}),{name:'Rice',count:null,unit:null,weight:12.125});
  assert.equal(parseSupply({itemName:'Onions',count:2,countUnit:'bag',weightKg:30}).weight,30);
});

test('requires a name and at least one valid quantity', () => {
  for (const input of [
    {}, {itemName:'Rice'}, {itemName:'Rice',count:0,countUnit:'bag'},
    {itemName:'Rice',count:1.5,countUnit:'bag'}, {itemName:'Rice',count:2,countUnit:'unknown'},
    {itemName:'Rice',weightKg:-1}, {itemName:'Rice',weightKg:'0.0001'}
  ]) assert.ok(parseSupply(input).error);
});

test('validates calendar dates including leap days', () => {
  assert.equal(validSupplyDate('2028-02-29'),true);
  assert.equal(validSupplyDate('2026-02-29'),false);
  assert.equal(validSupplyDate('2026-13-01'),false);
  assert.equal(validSupplyDate('2026-12-19'),true);
});
