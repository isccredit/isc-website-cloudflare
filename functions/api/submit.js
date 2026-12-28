// Keep the existing lead email and analytics success redirect contract.
// Only the three published lead forms are accepted; never forward arbitrary fields.
const MAX_BODY_BYTES = 64 * 1024;
const TOKEN_FIELD = 'cf-turnstile-response';
const FIELD_LIMITS = new Map([
  ['name', 150], ['email', 254], ['phone', 80], ['company', 200],
  ['referral-source', 120], ['inquiry-type', 120], ['message', 8000],
  ['company-name', 200], ['contact-name', 150], ['lender-type', 120],
  ['monthly-volume', 120], ['los-platform', 300], ['products-needed', 500],
  ['start-date', 150], ['notes', 8000], [TOKEN_FIELD, 2048]
]);
const LEAD_PATHS = new Set(['/', '/contact/', '/lender-solutions/']);
const PAGES_HOST = /^(?:[a-z0-9-]+\.)?isc-website-cloudflare\.pages\.dev$/;
function allowedHost(host) {
  return host === 'www.isccredit.com' || host === 'isccredit.com' || PAGES_HOST.test(host);
}
function response(message, status) {
  return new Response(message, { status, headers: {
    'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'
  } });
}
function normalizePath(path) {
  return path.endsWith('/') ? path : path + '/';
}
function redirectDestination(request, data) {
  const origin = new URL(request.url).origin;
  let destination = new URL(data.has('contact-name') ? '/lender-solutions/' : '/contact/', origin);
  const ref = request.headers.get('Referer');
  if (ref) {
    try {
      const url = new URL(ref);
      const path = normalizePath(url.pathname);
      if (url.origin === origin && LEAD_PATHS.has(path)) {
        url.pathname = path;
        destination = url;
      }
    } catch { /* A missing or invalid referrer must not prevent a successful submission. */ }
  }
  destination.hash = '';
  destination.searchParams.set('success', 'true');
  return destination.toString();
}
// Receipt metadata is advisory only. Never use visitor-controlled source fields
// or referrer claims as proof of business identity or approval to write to CRM.
function intakeHeaders(request, data) {
  const url = new URL(request.url);
  let form = 'unknown';
  try {
    const ref = new URL(request.headers.get('Referer') || '');
    if (ref.origin === url.origin) {
      const path = normalizePath(ref.pathname);
      const lenderFields = ['company-name', 'contact-name', 'lender-type', 'monthly-volume',
        'los-platform', 'products-needed', 'start-date', 'notes'];
      const hasLenderFields = lenderFields.some(key => data.has(key));
      const hasStandardFields = ['name', 'company', 'inquiry-type', 'referral-source', 'message']
        .some(key => data.has(key));
      if (path === '/' && !hasLenderFields && !data.has('inquiry-type')) form = 'home';
      if (path === '/contact/' && !hasLenderFields && !data.has('referral-source')) form = 'contact';
      if (path === '/lender-solutions/' && data.has('contact-name') && !hasStandardFields) form = 'lender';
    }
  } catch { /* Missing or invalid attribution is not a mail delivery failure. */ }
  // All header values are server-generated or fixed enums. No contact details,
  // raw referrer, tracking parameters or verification tokens are copied here.
  return {
    'X-ISC-Intake-Version': '1',
    'X-ISC-Intake-Receipt': crypto.randomUUID(),
    'X-ISC-Intake-Form-Hint': form,
    'X-ISC-Intake-Environment': PAGES_HOST.test(url.hostname) ? 'preview' : 'production'
  };
}
async function boundedFormData(request) {
  const type = request.headers.get('Content-Type') || '';
  if (!/^(?:multipart\/form-data|application\/x-www-form-urlencoded)(?:;|$)/i.test(type)) {
    return { error: response('Invalid form submission', 415) };
  }
  const advertised = request.headers.get('Content-Length');
  if (advertised !== null && (!/^\d+$/.test(advertised) || Number(advertised) > MAX_BODY_BYTES)) {
    return { error: response('Form submission too large', 413) };
  }
  if (!request.body) return { error: response('Invalid form submission', 400) };
  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_BODY_BYTES);
  let count = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (count + value.byteLength > MAX_BODY_BYTES) {
        // Do not buffer malformed or oversized submissions.
        void reader.cancel().catch(() => {});
        return { error: response('Form submission too large', 413) };
      }
      bytes.set(value, count);
      count += value.byteLength;
    }
  } catch { return { error: response('Invalid form submission', 400) }; }
  finally { reader.releaseLock(); }
  try {
    const data = await new Response(bytes.subarray(0, count), {
      headers: { 'Content-Type': type }
    }).formData();
    return { data };
  } catch { return { error: response('Invalid form submission', 400) }; }
}
function validate(form) {
  const fields = new Map();
  for (const [name, raw] of form.entries()) {
    if (!FIELD_LIMITS.has(name) || fields.has(name) || typeof raw !== 'string') return null;
    if (raw.length > FIELD_LIMITS.get(name) || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(raw)) return null;
    if (name !== 'message' && name !== 'notes' && /[\r\n]/.test(raw)) return null;
    fields.set(name, raw.trim());
  }
  const lender = fields.has('contact-name');
  const name = fields.get(lender ? 'contact-name' : 'name');
  if (!name || (lender && fields.has('name')) || !/^[^\s@]+@[^\s@]+$/.test(fields.get('email') || '')) return null;
  if (lender && !['company-name', 'phone', 'lender-type'].every(key => fields.get(key))) return null;
  if (!fields.get(TOKEN_FIELD)) return null;
  return fields;
}
export async function onRequestPost({ request, env }) {
  const host = new URL(request.url).hostname;
  if (!allowedHost(host)) return response('Invalid form submission', 400);
  if (!env.TURNSTILE_SECRET_KEY || !env.RESEND_API_KEY) return response('Form temporarily unavailable', 503);
  const result = await boundedFormData(request);
  if (result.error) return result.error;
  const data = validate(result.data);
  if (!data) return response('Invalid form submission or security verification', 400);
  // Determine a same-site success location before invoking either external service.
  const destination = redirectDestination(request, data);
  try {
    const verifyResponse = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: data.get(TOKEN_FIELD) })
    });
    if (!verifyResponse.ok) return response('Form temporarily unavailable', 503);
    const verification = await verifyResponse.json();
    if (verification.success !== true || verification.hostname !== host) {
      return response('Security verification failed', 400);
    }
  } catch { return response('Form temporarily unavailable', 503); }
  let emailBody = 'You have received a new website form submission.\n\n';
  for (const [key, val] of data) {
    if (key !== TOKEN_FIELD && val) emailBody += key.replace('-', ' ').toUpperCase() + ': ' + val + '\n';
  }
  const resendPayload = {
    from: 'ISC Website Forms <noreply@isccredit.com>',
    to: 'sales@isccredit.com',
    subject: 'New Lead Notification - ' + (data.get('name') || data.get('contact-name')),
    text: emailBody
  };
  // Keep existing email recipient, subject, body and success contract unchanged.
  // Fail open on metadata generation only; do not retry a failed email dispatch.
  if (env.ISC_INTAKE_METADATA_ENABLED === 'true') {
    try { resendPayload.headers = intakeHeaders(request, data); } catch { /* Existing mail remains usable. */ }
  }
  try {
    const delivery = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(resendPayload)
    });
    // Keep failures generic and never log form values, tokens or provider response bodies.
    if (!delivery.ok) return response('Email dispatch failed. Please try again or contact ISC Credit.', 500);
  } catch { return response('Form temporarily unavailable', 503); }
  return new Response(null, { status: 303, headers: {
    'Location': destination, 'Cache-Control': 'no-store'
  } });
}
