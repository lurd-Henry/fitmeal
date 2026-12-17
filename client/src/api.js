const DEFAULT_API_URL = 'https://fitmeal-production.up.railway.app/api';

export function normalizeApiBase(value, fallback = DEFAULT_API_URL) {
    const base = String(value || fallback).trim().replace(/\/+$/, '');
    return /\/api$/i.test(base) ? base : `${base}/api`;
}

export const API = normalizeApiBase(import.meta.env.VITE_API_URL);

export async function readApiJson(response) {
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
        await response.text().catch(() => '');
        return {
            error: response.status === 404
                ? 'API route not found. Check that VITE_API_URL points to the Railway API and includes /api.'
                : `The API returned an unexpected response (${response.status}). Please try again.`,
        };
    }

    try {
        return await response.json();
    } catch {
        return { error: 'The API returned invalid JSON. Please try again.' };
    }
}
