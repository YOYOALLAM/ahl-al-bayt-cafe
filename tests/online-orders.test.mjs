import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildOnlineOrderPayload,
  createOnlineOrdersClient,
  normalizeEgyptianPhone,
} from "../src/online-orders.mjs";

const UUID = "a1234567-b123-4abc-8def-1234567890ab";

test("normalizes Egyptian mobile numbers without changing valid international form", () => {
  assert.equal(normalizeEgyptianPhone("01012345678"), "201012345678");
  assert.equal(normalizeEgyptianPhone("+201012345678"), "201012345678");
  assert.equal(normalizeEgyptianPhone("00201012345678"), "201012345678");
});

test("builds authoritative menu lines for drinks and extras", () => {
  const payload = buildOnlineOrderPayload({
    branch: "كفر العرب", customerName: "عميل اختبار", phone: "01012345678",
    note: "بدون سكر", paymentMethod: "cash", idempotencyKey: UUID,
    cart: [
      { menuItemId: "mint-tea", qty: 2, sugar: "قليل", extras: ["إضافة شوت"] },
      { menuItemId: "lemon-mint", qty: 1, sugar: "عادي", extras: [] },
    ],
  });
  assert.equal(payload.branch_code, "KAFR_EL_ARAB");
  assert.equal(payload.order_type, "pickup");
  assert.equal(payload.phone, "201012345678");
  assert.equal(payload.payment_method, "cash_at_pickup");
  assert.deepEqual(payload.items, [
    { id: "minttea", qty: 2, sugar: "قليل" },
    { id: "shot", qty: 2, sugar: "عادي" },
    { id: "lemonmint", qty: 1, sugar: "عادي" },
  ]);
});

test("rejects unsupported branches, delivery, invalid cart quantities and empty items", () => {
  const base = { branch: "KAFR_EL_ARAB", customerName: "Test", phone: "01012345678", idempotencyKey: UUID };
  assert.throws(() => buildOnlineOrderPayload({ ...base, branch: "UNKNOWN", cart: [{ menuItemId: "tea", qty: 1 }] }), /فرع/);
  assert.throws(() => buildOnlineOrderPayload({ ...base, cart: [] }), /السلة/);
  assert.throws(() => buildOnlineOrderPayload({ ...base, cart: [{ menuItemId: "tea", qty: 21 }] }), /كمية/);
});

test("sends only the public key and reports the server-side disabled gate", async () => {
  let sent;
  const client = createOnlineOrdersClient({
    baseUrl: "https://example.supabase.co",
    publishableKey: "sb_publishable_public-example",
    fetchImpl: async (url, init) => {
      sent = { url, init };
      return { ok: true, status: 200, json: async () => ({ ok: true, enabled: false, supported_order_types: ["pickup"] }) };
    },
  });
  const status = await client.status();
  assert.equal(status.enabled, false);
  assert.equal(sent.init.headers.apikey, "sb_publishable_public-example");
  assert.equal(sent.url, "https://example.supabase.co/functions/v1/cafe-web-orders");
  assert.equal(JSON.parse(sent.init.body).action, "status");
});

test("surfaces the API 423 message and does not pretend the order succeeded", async () => {
  const client = createOnlineOrdersClient({
    baseUrl: "https://example.supabase.co",
    publishableKey: "sb_publishable_public-example",
    fetchImpl: async () => ({
      ok: false, status: 423,
      json: async () => ({ ok: false, error: "الطلبات الإلكترونية متوقفة مؤقتًا." }),
    }),
  });
  await assert.rejects(() => client.create({ action: "create" }), (error) => {
    assert.equal(error.status, 423);
    assert.match(error.message, /متوقفة/);
    return true;
  });
});

const posSource = readFileSync(new URL("../pos.html", import.meta.url), "utf8");
const websiteSource = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("POS cloud memberships include identity fields required by manager messaging", () => {
  assert.match(posSource, /select\('branch_code,role,active,employee_key,display_name'\)/);
});
test("online orders have an authenticated kitchen-side queue", () => {
  assert.match(posSource, /ahl-online-orders-kitchen-bridge/);
  assert.match(posSource, /action:'staff_list'/);
  assert.match(posSource, /action:'send_to_pos'/);
});
test("customer orders use the secure server API instead of a local demo order", () => {
  assert.match(websiteSource, /createOnlineOrdersClient/);
  assert.match(websiteSource, /await client\.create\(payload\)/);
  assert.doesNotMatch(websiteSource, /تم إنشاء طلب تجريبي وإرساله إلى مركز التشغيل/);
});

import { readFileSync } from "node:fs";
const edgeSource = readFileSync(new URL("../supabase/functions/cafe-web-orders/index.ts", import.meta.url), "utf8");
test("the online status endpoint exposes server-configured fee and tax rates", () => {
  assert.match(edgeSource, /service_rate:serviceRate/);
  assert.match(edgeSource, /tax_rate:taxRate/);
  assert.match(edgeSource, /a==="status"/);
});
test("branch manager can read and route branch orders but cannot collect them", () => {
  assert.match(edgeSource, /\["manager","cashier","kitchen"\]/);
  assert.match(edgeSource, /\["owner","manager","cashier"\]/);
  assert.match(edgeSource, /m\.role!==\"owner\"/);
});
test("the customer order confirmation has no demo-only language", () => {
  assert.doesNotMatch(websiteSource, /تأكيد الطلب التجريبي|سيظهر الطلب في الكاشير والمطبخ التجريبيين/);
  assert.match(websiteSource, /الإجمالي النهائي/);
  assert.match(websiteSource, /c4FinalPreview/);
});
