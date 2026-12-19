const API = import.meta.env.VITE_API_URL || 'http://localhost:5000';

export default async function api(path, options = {}) {
  const { token, ...rest } = options;
  const isFormData = typeof FormData !== 'undefined' && rest.body instanceof FormData;
  const headers = {
    ...(!isFormData ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...rest.headers
  };
  const res = await fetch(`${API}${path}`, { ...rest, headers });
  if (res.status === 204) return null;
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : {};
  if (!res.ok) {
    const error = Error(data.message || 'Something went wrong.');
    error.code = data.code;
    error.item = data.item;
    throw error;
  }
  return data;
}
