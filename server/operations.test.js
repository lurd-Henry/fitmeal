import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createOperationsRouter } from "./operations.js";
import { createStaffPermissionsRouter } from "./staff-permissions.js";

const teamId = "11111111-1111-4111-8111-111111111111";
const recordId = "22222222-2222-4222-8222-222222222222";
const roles = ["admin", "inventory_supervisor", "chef", "hostess"];
const fakePool = {
  async query(sql) {
    if (sql.includes("AS total_assets")) return { rows: [{ total_assets: "0", operational_assets: "0", faulty_assets: "0", pending_maintenance: "0", overdue_maintenance: "0", upcoming_maintenance: "0", open_incidents: "0", critical_incidents: "0" }] };
    return { rows: [], rowCount: 0 };
  },
  async connect() {
    return {
      async query(sql) {
        if (sql === "SELECT 1 FROM users WHERE id=$1 AND team_id=$2 AND is_active=TRUE") return { rows: [], rowCount: 0 };
        return { rows: [], rowCount: 0 };
      },
      release() {}
    };
  }
};
const authenticate = (req, res, next) => {
  const role = req.get("x-test-role");
  if (!roles.includes(role)) return res.status(401).json({ message: "Please sign in." });
  req.user = { sub: recordId, role, teamId, name: "Test Staff" };
  next();
};
const allow = (...allowed) => (req, res, next) => allowed.includes(req.user.role) ? next() : res.status(403).json({ message: "Forbidden" });
let server, base;

before(async () => {
  process.env.S3_BUCKET = "private-test-bucket";
  const app = express();
  app.use(express.json());
  app.use("/api/operations", createOperationsRouter({ pool: fakePool, authenticate, allow }));
  app.use("/api/staff", createStaffPermissionsRouter({ pool: fakePool, authenticate, allow }));
  server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}/api/operations`;
});
after(async () => {
  delete process.env.S3_BUCKET;
  await new Promise(resolve => server.close(resolve));
});

async function call(path, role, options = {}) {
  return fetch(`${base}${path}`, { ...options, headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(role ? { "x-test-role": role } : {}), ...options.headers } });
}

test("all operations read endpoints require authentication", async () => {
  for (const path of ["/overview", "/assets", `/assets/${recordId}`, "/maintenance", "/incidents", "/documents", "/audit"]) {
    const response = await call(path);
    assert.equal(response.status, 401, path);
  }
});

test("authorized users can load team-scoped operational lists", async () => {
  for (const [path, role] of [["/overview", "chef"], ["/assets", "hostess"], ["/maintenance", "inventory_supervisor"], ["/incidents", "chef"], ["/documents", "inventory_supervisor"], ["/audit", "admin"]]) {
    const response = await call(path, role);
    assert.equal(response.status, 200, path);
    assert.equal((await response.json()) !== null, true);
  }
});

test("asset management is administrator-only and validates identifiers", async () => {
  assert.equal((await call("/assets", "inventory_supervisor", { method: "POST", body: "{}" })).status, 403);
  assert.equal((await call(`/assets/${recordId}`, "chef", { method: "PATCH", body: "{}" })).status, 403);
  assert.equal((await call(`/assets/${recordId}/archive`, "hostess", { method: "POST", body: "{}" })).status, 403);
  assert.equal((await call("/assets/not-a-uuid", "admin")).status, 400);
  assert.equal((await call(`/assets/${recordId}`, "admin")).status, 404);
});

test("maintenance changes are administrator-only and validate input", async () => {
  assert.equal((await call("/maintenance", "chef", { method: "POST", body: "{}" })).status, 403);
  assert.equal((await call(`/maintenance/${recordId}`, "inventory_supervisor", { method: "PATCH", body: "{}" })).status, 403);
  assert.equal((await call("/maintenance", "admin", { method: "POST", body: "{}" })).status, 400);
  assert.equal((await call("/maintenance/not-a-uuid", "admin", { method: "PATCH", body: "{}" })).status, 400);
});

test("staff can report incidents while only managers can update them", async () => {
  assert.equal((await call("/incidents", "hostess", { method: "POST", body: "{}" })).status, 400);
  assert.equal((await call(`/incidents/${recordId}`, "chef", { method: "PATCH", body: "{}" })).status, 403);
  assert.equal((await call(`/incidents/${recordId}`, "inventory_supervisor", { method: "PATCH", body: "{}" })).status, 400);
  assert.equal((await call(`/incidents/not-a-uuid`, "admin", { method: "PATCH", body: "{}" })).status, 400);
});

test("documents and immutable audit history enforce manager and administrator access", async () => {
  assert.equal((await call("/documents", "chef")).status, 403);
  assert.equal((await call("/documents", "inventory_supervisor", { method: "POST", body: "{}" })).status, 400);
  assert.equal((await call(`/documents/not-a-uuid/download`, "admin")).status, 400);
  assert.equal((await call(`/documents/not-a-uuid/archive`, "inventory_supervisor", { method: "POST", body: "{}" })).status, 400);
  assert.equal((await call("/audit", "inventory_supervisor")).status, 403);
  assert.equal((await call("/audit", "chef")).status, 403);
});

test("staff list and role changes require the correct team role", async () => {
  const list = await fetch(`${base.replace("/api/operations", "/api/staff")}/`, { headers: { "x-test-role": "inventory_supervisor" } });
  assert.equal(list.status, 200);
  const deniedList = await fetch(`${base.replace("/api/operations", "/api/staff")}/`, { headers: { "x-test-role": "chef" } });
  assert.equal(deniedList.status, 403);
  const staffUrl = `${base.replace("/api/operations", "/api/staff")}/${recordId}/role`;
  assert.equal((await fetch(staffUrl, { method: "PATCH", headers: { "x-test-role": "inventory_supervisor", "Content-Type": "application/json" }, body: JSON.stringify({ role: "chef" }) })).status, 403);
  assert.equal((await fetch(staffUrl, { method: "PATCH", headers: { "x-test-role": "admin", "Content-Type": "application/json" }, body: JSON.stringify({ role: "root" }) })).status, 400);
  assert.equal((await fetch(staffUrl, { method: "PATCH", headers: { "x-test-role": "admin", "Content-Type": "application/json" }, body: JSON.stringify({ role: "chef" }) })).status, 400);
  const otherStaffUrl = `${base.replace("/api/operations", "/api/staff")}/33333333-3333-4333-8333-333333333333/role`;
  assert.equal((await fetch(otherStaffUrl, { method: "PATCH", headers: { "x-test-role": "admin", "Content-Type": "application/json" }, body: JSON.stringify({ role: "chef" }) })).status, 409);
});
