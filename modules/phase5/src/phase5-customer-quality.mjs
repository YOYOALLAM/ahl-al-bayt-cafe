/**
 * AHL AL-BAYT CAFE — Phase 5 customer, consent, campaign and quality core.
 * Pure functions only: no network, localStorage, SMS, WhatsApp or database writes.
 */
export const BRANCHES = Object.freeze({
  KAFR_EL_ARAB: 'كفر العرب',
  EL_SHOROUK_2: 'الشروق 2',
});

export const QUALITY_STATUSES = Object.freeze([
  'open', 'investigating', 'waiting_customer', 'resolved', 'closed'
]);

export const QUALITY_TYPES = Object.freeze([
  'product_quality', 'order_accuracy', 'delivery', 'service', 'cleanliness', 'billing', 'suggestion', 'other'
]);

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const EASTERN_ARABIC_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

export function mapDigits(value) {
  return String(value ?? '').replace(/[٠-٩۰-۹]/g, ch => {
    const a = ARABIC_DIGITS.indexOf(ch);
    if (a >= 0) return String(a);
    const e = EASTERN_ARABIC_DIGITS.indexOf(ch);
    return e >= 0 ? String(e) : ch;
  });
}

/** Accept Egyptian local mobile numbers and common +20 / 0020 forms. */
export function normalizeEgyptianPhone(value) {
  let raw = mapDigits(value).trim();
  if (!raw) return '';
  raw = raw.replace(/[\s().-]/g, '');
  if (raw.startsWith('0020')) raw = '0' + raw.slice(4);
  else if (raw.startsWith('+20')) raw = '0' + raw.slice(3);
  else if (raw.startsWith('20') && raw.length === 12) raw = '0' + raw.slice(2);
  return /^01[0125]\d{8}$/.test(raw) ? raw : '';
}

function safeIso(value) {
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : '';
}

function validActor(actor) {
  return typeof actor === 'string' && actor.trim().length > 0 && actor.trim().length <= 100;
}

/**
 * Existing boolean-only marketingOptIn flags are treated as unverified legacy
 * consent until a timestamped consent event is recorded. This is fail-closed.
 */
function latestConsentEvent(customer) {
  const history = Array.isArray(customer?.marketingConsentHistory) ? customer.marketingConsentHistory : [];
  return history
    .filter((event) => event && ['granted', 'withdrawn'].includes(event.action)
      && safeIso(event.at) && validActor(event.actor)
      && typeof event.source === 'string' && event.source.trim().length > 0
      && typeof event.id === 'string' && event.id.trim().length > 0)
    .sort((a, b) => safeIso(b.at).localeCompare(safeIso(a.at)))[0] ?? null;
}

export function getConsentState(customer) {
  if (!customer) return 'not_opted_in';
  const latest = latestConsentEvent(customer);
  if (latest?.action === 'withdrawn' || customer.marketingOptOutAt) return 'withdrawn';
  if (customer.marketingOptIn !== true) return 'not_opted_in';
  // A timestamp on its own is not evidence: an auditable grant event is required.
  if (!latest || latest.action !== 'granted') return 'legacy_reconfirmation_required';
  return 'verified_opt_in';
}

export function recordMarketingConsent(customer, granted, options = {}) {
  if (!customer || typeof customer !== 'object') throw new TypeError('Customer profile is required.');
  if (typeof granted !== 'boolean') throw new TypeError('Consent action must be true or false.');
  const at = safeIso(options.at || new Date());
  if (!at || !validActor(options.actor)) throw new TypeError('Valid timestamp and explicit actor are required.');
  const source = String(options.source || '').trim();
  if (!['in_person', 'website', 'checkout', 'customer_request', 'support'].includes(source)) {
    throw new TypeError('Unsupported consent source.');
  }
  const phone = normalizeEgyptianPhone(customer.phone);
  if (!phone) throw new TypeError('A valid Egyptian mobile number is required.');
  const next = structuredClone(customer);
  const history = Array.isArray(customer.marketingConsentHistory) ? customer.marketingConsentHistory.slice() : [];
  const eventId = String(options.eventId || `CONSENT-${at}-${phone.slice(-4)}-${history.length + 1}`);
  if (history.some((existing) => existing?.id === eventId)) throw new TypeError('Consent event id already exists.');
  const event = {
    id: eventId,
    action: granted ? 'granted' : 'withdrawn',
    at,
    source,
    actor: options.actor.trim(),
  };
  const nextHistory = Array.isArray(next.marketingConsentHistory) ? next.marketingConsentHistory.slice() : [];
  nextHistory.push(event);
  next.marketingConsentHistory = nextHistory.slice(-100);
  next.marketingOptIn = granted;
  next.marketingConsentAt = granted ? at : (next.marketingConsentAt || null);
  next.marketingConsentSource = granted ? source : (next.marketingConsentSource || null);
  next.marketingOptOutAt = granted ? null : at;
  next.updatedAt = at;
  return next;
}

function invoicePaidAmount(invoice) {
  const status = String(invoice?.status || invoice?.state || '').toLowerCase();
  if (!invoice || ['void', 'voided', 'removed', 'cancelled', 'canceled', 'deleted'].includes(status)
    || invoice.voided || invoice.removed || invoice.deleted || invoice.mergedInto
    || invoice.splitParent || invoice.splitFrom || invoice.parentSplit || invoice.mergedFrom
    || invoice.refundStatus === 'confirmed_manual') return 0;
  const total = Math.max(0, Number(invoice.total) || 0);
  if (typeof invoice.paidAmount === 'number' && Number.isFinite(invoice.paidAmount)) {
    return Math.min(total, Math.max(0, invoice.paidAmount));
  }
  if (typeof invoice.paid === 'boolean') return invoice.paid ? total : 0;
  if (typeof invoice.paid === 'number' && Number.isFinite(invoice.paid)) {
    return Math.min(total, Math.max(0, invoice.paid));
  }
  if (['unpaid', 'cancelled_unpaid', 'partial', 'partially_paid', 'pending', 'due', 'credit', 'refunded'].includes(invoice.paymentStatus)
    || invoice.payment === 'عند الاستلام') return 0;
  return total;
}

export function customerMetrics(customer, invoices = [], now = new Date()) {
  const phone = normalizeEgyptianPhone(customer?.phone);
  if (!phone) return { phone: '', paidSpend: 0, invoiceCount: 0, lastVisitAt: '', daysSinceVisit: null };
  const rows = (Array.isArray(invoices) ? invoices : []).filter(inv =>
    !inv?.voided && !inv?.removed && !inv?.deleted && !inv?.mergedInto && !inv?.splitParent
    && !inv?.splitFrom && !inv?.parentSplit && !inv?.mergedFrom
    && inv?.refundStatus !== 'confirmed_manual'
    && normalizeEgyptianPhone(inv?.phone) === phone && invoicePaidAmount(inv) > 0
  );
  const paidSpend = Number(rows.reduce((sum, inv) => sum + invoicePaidAmount(inv), 0).toFixed(2));
  const sorted = rows.slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const lastVisitAt = safeIso(sorted[0]?.createdAt || customer?.createdAt || '');
  const ageMs = lastVisitAt ? Math.max(0, new Date(now).getTime() - new Date(lastVisitAt).getTime()) : null;
  const daysSinceVisit = ageMs === null ? null : Math.floor(ageMs / 86400000);
  return { phone, paidSpend, invoiceCount: rows.length, lastVisitAt, daysSinceVisit };
}

export function segmentCustomer(customer, metrics = {}) {
  const count = Number(metrics.invoiceCount) || 0;
  const spend = Number(metrics.paidSpend) || 0;
  const days = metrics.daysSinceVisit;
  if (count === 0) return 'prospect';
  if (days !== null && days !== undefined && days >= 90) return 'lapsed';
  if (spend >= 1000 || count >= 5) return 'vip';
  if (count >= 2) return 'returning';
  return 'new_customer';
}

export function buildMarketingAudience(customers, invoices, segment = 'all', now = new Date()) {
  const byPhone = new Map();
  for (const customer of Array.isArray(customers) ? customers : []) {
    const metrics = customerMetrics(customer, invoices, now);
    const phone = metrics.phone;
    if (!phone || getConsentState(customer) !== 'verified_opt_in') continue;
    const customerSegment = segmentCustomer(customer, metrics);
    if (segment !== 'all' && customerSegment !== segment) continue;
    const previous = byPhone.get(phone);
    const updatedAt = safeIso(customer.updatedAt || customer.createdAt || '');
    if (!previous || updatedAt >= previous.updatedAt) {
      byPhone.set(phone, {
        id: String(customer.id || `CUS-${phone}`),
        name: String(customer.name || 'عميل').slice(0, 80),
        phone,
        branch: Object.hasOwn(BRANCHES, customer.branch) ? customer.branch : '',
        preferredContact: ['WhatsApp', 'اتصال', 'لا تواصل'].includes(customer.preferredContact) ? customer.preferredContact : 'WhatsApp',
        consentAt: safeIso(customer.marketingConsentAt || latestConsentEvent(customer)?.at),
        consentVerified: true,
        segment: customerSegment,
        invoiceCount: metrics.invoiceCount,
        paidSpend: metrics.paidSpend,
        lastVisitAt: metrics.lastVisitAt,
        updatedAt,
      });
    }
  }
  return [...byPhone.values()].filter(x => x.preferredContact !== 'لا تواصل').sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

export function createCampaignDraft({ id, name, channel, segment = 'all', message, audience = [], createdBy, createdAt = new Date() }) {
  const at = safeIso(createdAt);
  if (!id || !/^[A-Za-z0-9_-]{4,100}$/.test(String(id))) throw new TypeError('Campaign id is invalid.');
  if (!String(name || '').trim() || String(name).trim().length > 100) throw new TypeError('Campaign name is required (max 100 chars).');
  if (!['WhatsApp', 'اتصال', 'manual'].includes(channel)) throw new TypeError('Unsupported campaign channel.');
  if (!String(message || '').trim() || String(message).length > 1200) throw new TypeError('Campaign message is required (max 1200 chars).');
  if (!validActor(createdBy) || !at) throw new TypeError('Campaign creator and timestamp are required.');
  const safeAudience = (Array.isArray(audience) ? audience : []).filter(x =>
    x && x.consentVerified === true && normalizeEgyptianPhone(x.phone) && safeIso(x.consentAt) &&
    x.preferredContact !== 'لا تواصل' &&
    (channel === 'manual' || (channel === 'WhatsApp' && x.preferredContact === 'WhatsApp') || (channel === 'اتصال' && x.preferredContact === 'اتصال'))
  ).map(x => ({ name: String(x.name || 'عميل').slice(0, 80), phone: normalizeEgyptianPhone(x.phone), consentAt: safeIso(x.consentAt), consentVerified: true, segment: String(x.segment || 'new_customer') }));
  return {
    id: String(id), name: String(name).trim(), channel, segment,
    message: String(message).trim(), recipients: safeAudience,
    recipientCount: safeAudience.length, status: 'draft_only',
    createdBy: createdBy.trim(), createdAt: at,
    sentAt: null,
    note: 'مسودة فقط؛ لا يوجد إرسال آلي أو اتصال بمزود رسائل.',
  };
}

export function validateQualityCase(input) {
  const errors = [];
  if (!input || typeof input !== 'object') return ['بيانات الحالة غير صالحة.'];
  if (!Object.hasOwn(BRANCHES, input.branch)) errors.push('الفرع غير صحيح.');
  if (!QUALITY_TYPES.includes(input.type)) errors.push('نوع الحالة غير مدعوم.');
  if (!Number.isInteger(Number(input.rating)) || Number(input.rating) < 1 || Number(input.rating) > 5) errors.push('التقييم يجب أن يكون رقمًا من 1 إلى 5.');
  if (String(input.message || '').trim().length < 8 || String(input.message).length > 1500) errors.push('التفاصيل مطلوبة (8 إلى 1500 حرف).');
  if (!['customer', 'staff', 'manager'].includes(input.source || 'customer')) errors.push('مصدر الحالة غير صحيح.');
  if (input.phone && !normalizeEgyptianPhone(input.phone)) errors.push('رقم الهاتف غير صحيح.');
  if (input.orderId && String(input.orderId).length > 80) errors.push('رقم الطلب أطول من الحد المسموح.');
  if (/(?:\d[\s-]*){13,19}/.test(String(input.message || ''))) errors.push('لا ترسل أرقام بطاقات أو بيانات دفع في وصف الشكوى.');
  return errors;
}

export function createQualityCase(input, { id, actor, at = new Date() } = {}) {
  const errors = validateQualityCase(input);
  if (errors.length) throw new TypeError(errors.join(' '));
  const createdAt = safeIso(at);
  if (!id || !/^[A-Za-z0-9_-]{4,100}$/.test(String(id)) || !validActor(actor) || !createdAt) throw new TypeError('Case id, actor and timestamp are required.');
  const rating = Number(input.rating);
  const priority = rating <= 2 || input.type === 'cleanliness' ? 'high' : rating === 3 ? 'normal' : 'normal';
  return {
    id: String(id), branch: input.branch, type: input.type, rating,
    message: String(input.message).trim(), phone: input.phone ? normalizeEgyptianPhone(input.phone) : '',
    customerName: String(input.customerName || '').trim().slice(0, 80),
    orderId: String(input.orderId || '').trim(), source: input.source || 'customer',
    status: 'open', priority, createdAt, createdBy: actor.trim(),
    updatedAt: createdAt, resolvedAt: null,
    events: [{ status: 'open', at: createdAt, actor: actor.trim(), note: 'تم تسجيل الحالة.' }],
  };
}

export function transitionQualityCase(current, nextStatus, { actor, note = '', at = new Date() } = {}) {
  if (!current || !QUALITY_STATUSES.includes(current.status)) throw new TypeError('Current case is invalid.');
  if (!QUALITY_STATUSES.includes(nextStatus)) throw new TypeError('Unsupported target status.');
  if (!validActor(actor)) throw new TypeError('Actor is required.');
  if (String(note).trim().length > 500) throw new TypeError('Case note exceeds 500 characters.');
  const allowed = {
    open: ['investigating', 'closed'],
    investigating: ['waiting_customer', 'resolved', 'closed'],
    waiting_customer: ['investigating', 'resolved', 'closed'],
    resolved: ['closed', 'investigating'],
    closed: [],
  };
  if (nextStatus !== current.status && !allowed[current.status].includes(nextStatus)) throw new TypeError(`Transition ${current.status} → ${nextStatus} is not allowed.`);
  if (['resolved', 'closed'].includes(nextStatus) && String(note).trim().length < 4) throw new TypeError('A reason is required when resolving or closing a case.');
  const updatedAt = safeIso(at);
  if (!updatedAt) throw new TypeError('Timestamp is invalid.');
  const next = structuredClone(current);
  next.status = nextStatus;
  next.updatedAt = updatedAt;
  if (nextStatus === 'resolved') next.resolvedAt = updatedAt;
  if (nextStatus === 'investigating' && current.status === 'resolved') next.resolvedAt = null;
  next.events = [...(Array.isArray(next.events) ? next.events : []), { status: nextStatus, at: updatedAt, actor: actor.trim(), note: String(note).trim() }].slice(-100);
  return next;
}

/** Neutral review invitation: no rating filter, reward, discount or positive-only gate. */
export function createNeutralReviewDraft({ branch, customerName = 'عميل', reviewUrl, caseId = '', createdAt = new Date() }) {
  if (!Object.hasOwn(BRANCHES, branch)) throw new TypeError('Branch is invalid.');
  let url;
  try { url = new URL(reviewUrl); } catch { throw new TypeError('Review URL is invalid.'); }
  if (url.protocol !== 'https:' || !['g.page', 'google.com', 'www.google.com', 'search.google.com', 'maps.app.goo.gl'].includes(url.hostname)) {
    throw new TypeError('Use a verified HTTPS Google review URL.');
  }
  const at = safeIso(createdAt);
  if (!at) throw new TypeError('Timestamp is invalid.');
  return {
    branch, customerName: String(customerName || 'عميل').slice(0, 80),
    caseId: String(caseId || ''), reviewUrl: url.toString(), createdAt: at,
    status: 'draft_only',
    message: `شكرًا لزيارتك ${BRANCHES[branch]}. يسعدنا سماع رأيك الصادق عن تجربتك، سواء كانت إيجابية أو تحتاج إلى تحسين. يمكنك مشاركة تقييمك هنا: ${url.toString()}`,
    note: 'لا مكافآت أو خصومات مقابل التقييم؛ تُستخدم الدعوة المحايدة مع جميع العملاء المؤهلين دون تصفية حسب التقييم.',
  };
}

export function csvCell(value) {
  let text = String(value ?? '');
  // Neutralize spreadsheet formulas in untrusted customer-controlled cells.
  if (/^[\s\u0000-\u001f]*[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function campaignAudienceCsv(audience) {
  const rows = [['name', 'phone', 'branch', 'preferred_contact', 'consent_at', 'segment', 'invoice_count', 'paid_spend', 'last_visit_at']];
  for (const x of audience || []) rows.push([x.name, x.phone, BRANCHES[x.branch] || x.branch, x.preferredContact, x.consentAt, x.segment, x.invoiceCount, x.paidSpend, x.lastVisitAt]);
  return '\ufeff' + rows.map(row => row.map(csvCell).join(',')).join('\r\n');
}
