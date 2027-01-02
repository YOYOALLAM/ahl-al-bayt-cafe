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

test("rejects unsupported branches, invalid cart quantities and incomplete delivery details", () => {
  const base = { branch: "KAFR_EL_ARAB", customerName: "Test", phone: "01012345678", idempotencyKey: UUID };
  assert.throws(() => buildOnlineOrderPayload({ ...base, branch: "UNKNOWN", cart: [{ menuItemId: "tea", qty: 1 }] }), /فرع/);
  assert.throws(() => buildOnlineOrderPayload({ ...base, cart: [] }), /السلة/);
  assert.throws(() => buildOnlineOrderPayload({ ...base, cart: [{ menuItemId: "tea", qty: 21 }] }), /كمية/);
  assert.throws(() => buildOnlineOrderPayload({ ...base, orderType: "delivery", cart: [{ menuItemId: "tea", qty: 1 }] }), /منطقة توصيل/);
  assert.throws(() => buildOnlineOrderPayload({ ...base, orderType: "delivery", deliveryZoneId: "DZ-1", deliveryAddress: "شارع", cart: [{ menuItemId: "tea", qty: 1 }] }), /عنوان توصيل/);
  assert.throws(() => buildOnlineOrderPayload({ ...base, orderType: "delivery", deliveryZoneId: "DZ-1", deliveryAddress: "شارع طويل للاختبار", deliveryLatitude: 30, cart: [{ menuItemId: "tea", qty: 1 }] }), /إحداثيي/);
});

test("normalizes the Shorouk branch alias to the canonical database code", () => {
  const payload = buildOnlineOrderPayload({
    branch: "EL_SHOUROUK_2", customerName: "Test", phone: "01012345678",
    cart: [{ menuItemId: "tea", qty: 1 }], idempotencyKey: UUID,
  });
  assert.equal(payload.branch_code, "EL_SHOROUK_2");
});

test("builds delivery orders with zone and address but never accepts a client delivery fee", () => {
  const payload = buildOnlineOrderPayload({
    branch: "EL_SHOUROUK_2", customerName: "عميل اختبار", phone: "01012345678",
    cart: [{ menuItemId: "tea", qty: 1, sugar: "عادي" }],
    orderType: "delivery", deliveryZoneId: "DZ-TEST-1",
    deliveryAddress: "شارع الاختبار، عمارة 10، الشروق 2",
    deliveryLatitude: 30.15, deliveryLongitude: 31.62,
    paymentMethod: "cash", idempotencyKey: UUID,
  });
  assert.equal(payload.order_type, "delivery");
  assert.equal(payload.branch_code, "EL_SHOROUK_2");
  assert.equal(payload.delivery_zone_id, "DZ-TEST-1");
  assert.equal(payload.delivery_address, "شارع الاختبار، عمارة 10، الشروق 2");
  assert.equal(payload.delivery_fee, undefined, "the server must derive delivery fees from the active zone");
  assert.equal(payload.payment_method, "cash_on_delivery");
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
  const status = await client.status("KAFR_EL_ARAB");
  assert.equal(status.enabled, false);
  assert.equal(sent.init.headers.apikey, "sb_publishable_public-example");
  assert.equal(sent.url, "https://example.supabase.co/functions/v1/cafe-web-orders");
  assert.deepEqual(JSON.parse(sent.init.body), { action: "status", branch_code: "KAFR_EL_ARAB" });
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


const edgeSource = readFileSync(new URL("../supabase/functions/cafe-web-orders/index.ts", import.meta.url), "utf8");
test("the online status endpoint exposes server-configured delivery zones and activation gates", () => {
  assert.match(edgeSource, /service_rate:serviceRate/);
  assert.match(edgeSource, /tax_rate:taxRate/);
  assert.match(edgeSource, /delivery_zones/);
  assert.match(edgeSource, /delivery_enabled/);
  assert.match(edgeSource, /taxSettingsConfirmed/);
  assert.match(edgeSource, /a==="status"/);
});
test("online delivery is validated server-side and staged with delivery metadata", () => {
  assert.match(edgeSource, /cash_on_delivery/);
  assert.match(edgeSource, /p_delivery_zone_id/);
  assert.match(edgeSource, /deliveryAddress:/);
  assert.match(edgeSource, /deliveryFee:/);
  assert.match(edgeSource, /deliveryStatus/);
});
test("branch manager can read and route branch orders but cannot collect them", () => {
  assert.match(edgeSource, /\["manager","cashier","kitchen"\]/);
  assert.match(edgeSource, /\["owner","manager","cashier"\]/);
  assert.match(edgeSource, /m\.role!==\"owner\"/);
});
test("customer checkout requests branch-specific capabilities and submits delivery metadata", () => {
  assert.match(websiteSource, /api\.status\(branchCode\)/);
  assert.match(websiteSource, /orderType:type/);
  assert.match(websiteSource, /deliveryZoneId:type==='delivery'/);
  assert.match(websiteSource, /deliveryAddress:type==='delivery'/);
  assert.doesNotMatch(websiteSource, /if\(type!=='pickup'\)/);
});
test("online delivery remains disabled by default until owner confirmation", () => {
  assert.match(posSource, /taxSettingsConfirmed:false/);
  assert.match(posSource, /webOrdersEnabled:false/);
  assert.match(posSource, /deliveryEnabled:false/);
  assert.match(posSource, /لا يمكن تفعيل طلبات الموقع قبل تأكيد مراجعة الخدمة والضريبة/);
});
test("edge function normalizes legacy Shorouk branch spelling before database access", () => {
  assert.match(edgeSource, /requestedBranch==="EL_SHOUROUK_2"\?"EL_SHOROUK_2":requestedBranch/);
  assert.match(edgeSource, /const branchCode=branch==="EL_SHOUROUK_2"\?"EL_SHOROUK_2":branch/);
});
test("the customer order confirmation has no demo-only language", () => {
  assert.doesNotMatch(websiteSource, /تأكيد الطلب التجريبي|سيظهر الطلب في الكاشير والمطبخ التجريبيين/);
  assert.match(websiteSource, /الإجمالي النهائي/);
  assert.match(websiteSource, /c4FinalPreview/);
});

import { canCourierViewOrder } from "../supabase/functions/cafe-web-orders/courier-access.mjs";

test("courier sees only sent-to-POS delivery orders assigned to them or unassigned in their branch", () => {
  const member = { active: true, role: "delivery", branch_code: "EL_SHOROUK_2", employee_key: "EMP-22", display_name: "مندوب الشروق" };
  const order = { order_type: "delivery", status: "sent_to_pos", branch_code: "EL_SHOROUK_2" };
  const invoice = { branch_code: "EL_SHOROUK_2", payload: { deliveryDriverId: "EMP-22", deliveryRider: "مندوب الشروق" } };
  assert.equal(canCourierViewOrder(order, invoice, member), true);
  assert.equal(canCourierViewOrder(order, { ...invoice, payload: { deliveryDriverId: "EMP-99" } }, member), false);
  assert.equal(canCourierViewOrder(order, { ...invoice, payload: {} }, member), true, "unassigned jobs may be claimed by a branch courier");
  assert.equal(canCourierViewOrder({ ...order, branch_code: "KAFR_EL_ARAB" }, invoice, member), false);
  assert.equal(canCourierViewOrder({ ...order, order_type: "pickup" }, invoice, member), false);
  assert.equal(canCourierViewOrder({ ...order, status: "pending" }, invoice, member), false);
  assert.equal(canCourierViewOrder(order, invoice, { ...member, employee_key: "" }), false);
});

test("legacy text assignment is visible only to the matching courier name", () => {
  const order = { order_type: "delivery", status: "sent_to_pos", branch_code: "KAFR_EL_ARAB" };
  const invoice = { branch_code: "KAFR_EL_ARAB", payload: { deliveryRider: "مندوب كفر العرب" } };
  const member = { active: true, role: "delivery", branch_code: "KAFR_EL_ARAB", employee_key: "EMP-1", display_name: "مندوب كفر العرب" };
  assert.equal(canCourierViewOrder(order, invoice, member), true);
  assert.equal(canCourierViewOrder(order, invoice, { ...member, display_name: "مندوب آخر" }), false);
  assert.equal(canCourierViewOrder(order, invoice, { ...member, active: false }), false);
});

test("online order staff queue includes delivery membership but filters courier data server-side", () => {
  const edge = readFileSync(new URL("../supabase/functions/cafe-web-orders/index.ts", import.meta.url), "utf8");
  assert.match(edge, /\["manager","cashier","kitchen","delivery"\]/);
  assert.match(edge, /m\.role==="delivery"/);
  assert.match(edge, /canCourierViewOrder\(o,invoice,m\)/);
  assert.match(edge, /o\.order_type==="delivery"&&o\.status==="sent_to_pos"/);
  assert.match(edge, /m\.role==="delivery"&&\(!m\.employee_key/);
});
