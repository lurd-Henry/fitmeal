export function canCreateOrder(source, staffAuthenticated) { return source === 'web' || staffAuthenticated; }
export function calculateTotalCents(lines) { return lines.reduce((sum, line) => sum + line.priceCents * line.quantity, 0); }
export function shouldRecordPrintAttempt(previousStatus) { return previousStatus !== 'ready'; }
