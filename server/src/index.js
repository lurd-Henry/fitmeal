import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db, pool } from './db.js';
import { categories, menuItems, orders, orderItems, staffUsers, printAttempts, customers } from './schema.js';
import { orderSchema, printSchema } from './validation.js';
import { calculateTotalCents, canCreateOrder, shouldRecordPrintAttempt } from './domain.js';
const app = express();
const origin = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
const isProduction = process.env.NODE_ENV === 'production' || Boolean(process.env.RAILWAY_ENVIRONMENT);
const jwtSecret = process.env.JWT_SECRET || process.env.JWT || (isProduction ? '' : 'local-development-jwt-secret-change-me');
if (!jwtSecret) throw new Error('JWT_SECRET (or JWT) is required in production');
const tokenCookie = 'fitmeal.token';
const tokenLifetimeMs = 8 * 60 * 60 * 1000;
const secureCookie = process.env.COOKIE_SECURE === 'true' || isProduction;
const createToken = (claims) => jwt.sign(claims, jwtSecret, { expiresIn: '8h', issuer: 'fitmeal-kitchen', algorithm: 'HS256' });
const setToken = (res, token) =>
    res.cookie(tokenCookie, token, {
        httpOnly: true,
        secure: secureCookie,
        sameSite: isProduction ? 'none' : 'lax',
        maxAge: tokenLifetimeMs,
        path: '/'
    });
const clearToken = (res) =>
    res.clearCookie(tokenCookie, {
        httpOnly: true,
        secure: secureCookie,
        sameSite: isProduction ? 'none' : 'lax',
        path: '/'
    });
const readToken = (req) => req.cookies?.[tokenCookie] || (req.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]);
const requireRole = (role, message) => (req, res, next) => {
    const token = readToken(req);
    if (!token) return res.status(401).json({ error: message });
    try {
        const claims = jwt.verify(token, jwtSecret, { issuer: 'fitmeal-kitchen', algorithms: ['HS256'] });
        if (!claims || typeof claims !== 'object' || claims.role !== role || !claims.sub) return res.status(401).json({ error: message });
        req.auth = claims;
        next();
    }
    catch {
        clearToken(res);
        return res.status(401).json({ error: 'Your sign-in expired. Please sign in again.' });
    }
};
const staffAuth = requireRole('staff', 'Staff sign-in required');
const customerAuth = requireRole('customer', 'Sign in required');
const optionalAuth = (req, _res, next) => {
    const token = readToken(req);
    if (token) {
        try {
            const claims = jwt.verify(token, jwtSecret, { issuer: 'fitmeal-kitchen', algorithms: ['HS256'] });
            if (claims && typeof claims === 'object') req.auth = claims;
        }
        catch { /* Guest checkout can proceed when an optional customer token has expired. */ }
    }
    next();
};
app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(compression());
app.use(cors({ origin, credentials: true }));
app.use(express.json({ limit: '32kb' }));
app.use(cookieParser());
const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const orderLimit = rateLimit({ windowMs: 60 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const money = (cents) => ({ amount: (cents / 100).toFixed(2), currency: 'NGN' });
const publicOrder = (o, items) => ({ orderNumber: o.orderNumber, createdAt: o.createdAt, total: money(o.totalCents), paymentMethod: 'Pay at kitchen', items: items.map(i => ({ name: i.name, quantity: i.quantity, unitPrice: money(i.unitPriceCents) })) });
app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'fitmeal-api' }));
app.get('/api/health/db', async (_req, res) => {
    try {
        await pool.query('SELECT 1');
        res.json({ ok: true, database: 'connected' });
    }
    catch {
        res.status(503).json({ ok: false, database: 'unavailable' });
    }
});
app.get('/api/menu', async (_req, res, next) => { try {
    const cats = await db.select().from(categories);
    const items = await db.select().from(menuItems);
    res.json({ categories: cats, items: items.map(i => ({ ...i, price: money(i.priceCents) })) });
}
catch (e) {
    next(e);
} });
app.post('/api/staff/login', authLimit, async (req, res, next) => { try {
    const v = z.object({ email: z.string().email(), password: z.string().min(1) }).safeParse(req.body);
    if (!v.success)
        return res.status(400).json({ error: 'Enter a valid email and password' });
    const [u] = await db.select().from(staffUsers).where(eq(staffUsers.email, v.data.email.toLowerCase())).limit(1);
    if (!u || !u.active || !(await bcrypt.compare(v.data.password, u.passwordHash)))
        return res.status(401).json({ error: 'Email or password is incorrect' });
    const token = createToken({ sub: String(u.id), email: u.email, role: 'staff' });
    setToken(res, token);
    res.json({ staff: { email: u.email, role: u.role }, token });
}
catch (e) {
    next(e);
} });
app.post('/api/staff/logout', staffAuth, (_req, res) => { clearToken(res); res.json({ ok: true }); });
app.get('/api/staff/me', staffAuth, (req, res) => res.json({ staff: { id: Number(req.auth.sub), email: req.auth.email, role: req.auth.role } }));
app.post('/api/customers/register', authLimit, async (req, res, next) => { try {
    const v = z.object({ name: z.string().min(1).max(120), email: z.string().email().max(255), password: z.string().min(8).max(100) }).safeParse(req.body);
    if (!v.success)
        return res.status(400).json({ error: 'Use a name, valid email, and password with at least 8 characters' });
    const email = v.data.email.toLowerCase();
    const [existing] = await db.select().from(customers).where(eq(customers.email, email)).limit(1);
    if (existing)
        return res.status(409).json({ error: 'An account with this email already exists' });
    const passwordHash = await bcrypt.hash(v.data.password, 12);
    const [customer] = await db.insert(customers).values({ name: v.data.name, email, passwordHash }).returning();
    const account = { id: customer.id, email: customer.email, name: customer.name };
    const token = createToken({ sub: String(customer.id), email: customer.email, name: customer.name, role: 'customer' });
    setToken(res, token);
    res.json({ customer: account, token });
}
catch (e) {
    next(e);
} });
app.post('/api/customers/login', authLimit, async (req, res, next) => { try {
    const v = z.object({ email: z.string().email(), password: z.string().min(1) }).safeParse(req.body);
    if (!v.success)
        return res.status(400).json({ error: 'Enter a valid email and password' });
    const [customer] = await db.select().from(customers).where(eq(customers.email, v.data.email.toLowerCase())).limit(1);
    if (!customer?.passwordHash || !(await bcrypt.compare(v.data.password, customer.passwordHash)))
        return res.status(401).json({ error: 'Email or password is incorrect' });
    const account = { id: customer.id, email: customer.email, name: customer.name };
    const token = createToken({ sub: String(customer.id), email: customer.email, name: customer.name, role: 'customer' });
    setToken(res, token);
    res.json({ customer: account, token });
}
catch (e) {
    next(e);
} });
app.get('/api/customers/me', customerAuth, (req, res) => res.json({ customer: { id: Number(req.auth.sub), email: req.auth.email, name: req.auth.name } }));
app.post('/api/customers/logout', customerAuth, (_req, res) => { clearToken(res); res.json({ ok: true }); });
app.post('/api/orders', orderLimit, optionalAuth, async (req, res, next) => {
    try {
        const parsed = orderSchema.safeParse(req.body);
        if (!parsed.success)
            return res.status(400).json({ error: 'Check your order details', details: parsed.error.flatten() });
        const input = parsed.data;
        if (!canCreateOrder(input.source, req.auth?.role === 'staff'))
            return res.status(401).json({ error: 'Staff sign-in required' });
        const existing = await db.select().from(orders).where(eq(orders.idempotencyKey, input.idempotencyKey)).limit(1);
        if (existing.length) {
            const its = await db.select().from(orderItems).where(eq(orderItems.orderId, existing[0].id));
            return res.json({ order: publicOrder(existing[0], its), duplicate: true });
        }
        const ids = [...new Set(input.items.map(x => x.menuItemId))];
        const records = await db.select().from(menuItems).where(and(inArray(menuItems.id, ids), eq(menuItems.available, true)));
        if (records.length !== ids.length)
            return res.status(400).json({ error: 'One or more selected meals are unavailable' });
        const byId = new Map(records.map(x => [x.id, x]));
        const normalized = input.items.map(x => ({ item: byId.get(x.menuItemId), quantity: x.quantity }));
        const total = calculateTotalCents(normalized.map(x => ({ priceCents: x.item.priceCents, quantity: x.quantity })));
        const orderNo = `FM-${new Date().toISOString().slice(2, 10).replaceAll('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;
        const created = await db.transaction(async (tx) => { const [o] = await tx.insert(orders).values({ orderNumber: orderNo, customerId: input.source === 'web' && req.auth?.role === 'customer' ? Number(req.auth.sub) : undefined, customerName: input.customer?.name || req.auth?.name, customerEmail: input.customer?.email || req.auth?.email, subtotalCents: total, totalCents: total, source: input.source, idempotencyKey: input.idempotencyKey, notes: input.notes }).onConflictDoNothing({ target: orders.idempotencyKey }).returning(); if (!o)
            return null; const its = await tx.insert(orderItems).values(normalized.map(x => ({ orderId: o.id, menuItemId: x.item.id, name: x.item.name, quantity: x.quantity, unitPriceCents: x.item.priceCents }))).returning(); return { o, its }; });
        if (!created) {
            const [winner] = await db.select().from(orders).where(eq(orders.idempotencyKey, input.idempotencyKey)).limit(1);
            if (!winner)
                throw new Error('Idempotent order was not visible after conflict');
            const its = await db.select().from(orderItems).where(eq(orderItems.orderId, winner.id));
            return res.json({ order: publicOrder(winner, its), duplicate: true });
        }
        res.status(201).json({ order: publicOrder(created.o, created.its) });
    }
    catch (e) {
        next(e);
    }
});
app.get('/api/orders/:number', async (req, res, next) => { try {
    const [o] = await db.select().from(orders).where(eq(orders.orderNumber, String(req.params.number))).limit(1);
    if (!o)
        return res.status(404).json({ error: 'Order not found' });
    const its = await db.select().from(orderItems).where(eq(orderItems.orderId, o.id));
    res.json({ order: publicOrder(o, its) });
}
catch (e) {
    next(e);
} });
app.get('/api/staff/orders', staffAuth, async (_req, res, next) => { try {
    const recent = await db.select().from(orders).orderBy(desc(orders.createdAt)).limit(50);
    const list = await Promise.all(recent.map(async (o) => { const its = await db.select().from(orderItems).where(eq(orderItems.orderId, o.id)); const attempts = await db.select().from(printAttempts).where(eq(printAttempts.orderId, o.id)).orderBy(desc(printAttempts.createdAt)).limit(1); return { ...publicOrder(o, its), printStatus: attempts[0]?.status || 'not_requested', source: o.source }; }));
    res.json({ orders: list });
}
catch (e) {
    next(e);
} });
app.post('/api/staff/orders/:number/print', staffAuth, async (req, res, next) => { try {
    const v = printSchema.safeParse(req.body);
    if (!v.success)
        return res.status(400).json({ error: 'Table and seat number are required' });
    const [o] = await db.select().from(orders).where(eq(orders.orderNumber, String(req.params.number))).limit(1);
    if (!o)
        return res.status(404).json({ error: 'Order not found' });
    const [previous] = await db.select().from(printAttempts).where(eq(printAttempts.orderId, o.id)).orderBy(desc(printAttempts.createdAt)).limit(1);
    if (shouldRecordPrintAttempt(previous?.status))
        await db.insert(printAttempts).values({ orderId: o.id, status: 'ready' });
    const its = await db.select().from(orderItems).where(eq(orderItems.orderId, o.id));
    res.json({ status: 'ready', duplicate: !shouldRecordPrintAttempt(previous?.status), slip: { ...publicOrder(o, its), tableNumber: v.data.tableNumber, seatNumber: v.data.seatNumber, location: process.env.RESTAURANT_LOCATION || 'Fitmeal Kitchen', contact: process.env.RESTAURANT_CONTACT || '', notes: o.notes } });
}
catch (e) {
    next(e);
} });
// Menu maintenance is restricted to staff/admin sessions; input is validated and prices remain integer minor units.
app.put('/api/staff/menu/:id', staffAuth, async (req, res, next) => { try {
    const v = z.object({ name: z.string().min(1).max(120), description: z.string().max(2000), priceCents: z.number().int().nonnegative(), categoryId: z.number().int().nullable(), imageUrl: z.string().url(), available: z.boolean(), labels: z.array(z.string().max(40)).max(20) }).safeParse(req.body);
    if (!v.success)
        return res.status(400).json({ error: 'Invalid menu item', details: v.error.flatten() });
    const [item] = await db.update(menuItems).set(v.data).where(eq(menuItems.id, String(req.params.id))).returning();
    if (!item)
        return res.status(404).json({ error: 'Menu item not found' });
    res.json({ item });
}
catch (e) {
    next(e);
} });
app.use((err, _req, res, _next) => { console.error('API error', err instanceof Error ? err.message : 'unknown'); res.status(500).json({ error: 'Something went wrong. Please try again.' }); });
const port = Number(process.env.PORT || 4000);
app.listen(port, () => console.log(`Fitmeal API listening on ${port}`));
process.on('SIGTERM', async () => { await pool.end(); process.exit(0); });
