import { describe, expect, it } from 'vitest';
import { normalizeApiBase, readApiJson } from './api.js';

describe('API client configuration', () => {
    it('adds /api when the environment value is only an origin', () => {
        expect(normalizeApiBase('https://fitmeal-production.up.railway.app/'))
            .toBe('https://fitmeal-production.up.railway.app/api');
    });

    it('keeps an existing /api prefix and removes a trailing slash', () => {
        expect(normalizeApiBase('https://fitmeal-production.up.railway.app/api/'))
            .toBe('https://fitmeal-production.up.railway.app/api');
    });

    it('turns an HTML 404 response into a useful API error', async () => {
        const response = new Response('<!DOCTYPE html>', {
            status: 404,
            headers: { 'content-type': 'text/html' },
        });
        await expect(readApiJson(response)).resolves.toEqual({
            error: 'API route not found. Check that VITE_API_URL points to the Railway API and includes /api.',
        });
    });
});
