/**
 * Additive adapter for the current POS state model.
 * It deliberately does not replace legacy keys, send communications, or sync
 * new entities to Supabase. It is intended for a reviewed staging integration.
 */
import {
  normalizeEgyptianPhone, recordMarketingConsent, createQualityCase,
  transitionQualityCase, buildMarketingAudience, createCampaignDraft,
  campaignAudienceCsv, createNeutralReviewDraft,
} from './phase5-customer-quality.mjs';

export function extendPhase5State(state) {
  if (!state || typeof state !== 'object') throw new TypeError('POS state is required.');
  return {
    ...state,
    customers: Array.isArray(state.customers) ? [...state.customers] : [],
    loyaltyLedger: Array.isArray(state.loyaltyLedger) ? [...state.loyaltyLedger] : [],
    coupons: Array.isArray(state.coupons) ? [...state.coupons] : [],
    offers: Array.isArray(state.offers) ? [...state.offers] : [],
    marketingConsentEvents: Array.isArray(state.marketingConsentEvents) ? [...state.marketingConsentEvents] : [],
    customerQualityCases: Array.isArray(state.customerQualityCases) ? [...state.customerQualityCases] : [],
    marketingCampaignDrafts: Array.isArray(state.marketingCampaignDrafts) ? [...state.marketingCampaignDrafts] : [],
  };
}

export function updateCustomerConsent(stateInput, phoneInput, granted, context) {
  const state = extendPhase5State(stateInput);
  const phone = normalizeEgyptianPhone(phoneInput);
  if (!phone) throw new TypeError('Valid Egyptian phone is required.');
  const customer = state.customers.find(x => normalizeEgyptianPhone(x.phone) === phone);
  if (!customer) throw new TypeError('Customer profile was not found; do not create a marketing profile implicitly.');
  const updated = recordMarketingConsent(customer, granted, context);
  const index = state.customers.indexOf(customer);
  state.customers[index] = updated;
  state.marketingConsentEvents.push({ customerId: updated.id, phone, ...updated.marketingConsentHistory.at(-1) });
  return state;
}

export function openCustomerQualityCase(stateInput, input, context) {
  const state = extendPhase5State(stateInput);
  const ticket = createQualityCase(input, context);
  if (state.customerQualityCases.some(x => x.id === ticket.id)) throw new TypeError('Duplicate quality case id.');
  state.customerQualityCases.push(ticket);
  return { state, ticket };
}

export function updateCustomerQualityCase(stateInput, caseId, nextStatus, context) {
  const state = extendPhase5State(stateInput);
  const i = state.customerQualityCases.findIndex(x => x.id === caseId);
  if (i < 0) throw new TypeError('Quality case was not found.');
  state.customerQualityCases[i] = transitionQualityCase(state.customerQualityCases[i], nextStatus, context);
  return state;
}

export function createConsentFilteredCampaign(stateInput, { id, name, channel, segment, message, createdBy, createdAt }) {
  const state = extendPhase5State(stateInput);
  const audience = buildMarketingAudience(state.customers, state.invoices, segment || 'all', createdAt || new Date());
  const campaign = createCampaignDraft({ id, name, channel, segment, message, audience, createdBy, createdAt });
  state.marketingCampaignDrafts.push(campaign);
  return { state, campaign, csv: campaignAudienceCsv(audience) };
}

export function createCustomerReviewDraft(input) {
  return createNeutralReviewDraft(input);
}
