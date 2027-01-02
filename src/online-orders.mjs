const MENU_ID_ALIASES = Object.freeze({ "mint-tea": "minttea", "lemon-mint": "lemonmint" });
const EXTRA_MENU_IDS = Object.freeze({
  "إضافة شوت": "shot",
  "سيرب نكهة": "syrup",
  "كريمة مخفوقة": "cream",
  "حليب شوفان / لوز": "plantmilk",
  "عسل": "honey",
  "شريحة ليمون": "lemon",
});

const PICKUP_PAYMENT_METHODS = Object.freeze({
  cash: "cash_at_pickup",
  card_at_branch: "card_at_pickup",
  wallet_at_branch: "wallet_at_pickup",
});
const DELIVERY_PAYMENT_METHODS = Object.freeze({
  cash: "cash_on_delivery",
  cash_on_delivery: "cash_on_delivery",
});

export function normalizeEgyptianPhone(value) {
  let phone = String(value ?? "").replace(/\D/g, "");
  if (phone.startsWith("0020")) phone = phone.slice(2);
  if (phone.startsWith("20")) return phone;
  if (/^01[0125]\d{8}$/.test(phone)) return "2" + phone;
  return phone;
}

function resolveMenuId(row) {
  const raw = String(row?.menuItemId || row?.productId || row?.baseId || "");
  if (raw) return MENU_ID_ALIASES[raw] || raw;
  const name = String(row?.baseName || row?.name || "").split(" + ")[0].split(" · ")[0].trim();
  const byName = {
    "قهوة تركي": "turkish", "إسبريسو": "espresso", "كابتشينو": "cappuccino",
    "موكا": "mocha", "شاي": "tea", "شاي بالنعناع": "minttea",
    "عصير برتقال فريش": "orange", "عصير مانجو": "mango",
    "ليمون بالنعناع": "lemonmint", "مياه معدنية": "water",
  };
  return byName[name] || "";
}

export function buildOnlineOrderPayload({
  branch, customerName, phone, note = "", cart, paymentMethod = "cash",
  idempotencyKey, orderType = "pickup", deliveryZoneId = "", deliveryAddress = "",
  deliveryLatitude = null, deliveryLongitude = null,
}) {
  const branchCode = branch === "كفر العرب" ? "KAFR_EL_ARAB" : ["الشروق 2","EL_SHOUROUK_2","EL_SHOROUK_2"].includes(branch) ? "EL_SHOROUK_2" : branch;
  if (!["KAFR_EL_ARAB", "EL_SHOROUK_2"].includes(branchCode)) throw new TypeError("فرع الطلب غير صحيح.");
  const name = String(customerName ?? "").trim();
  if (name.length < 2 || name.length > 80) throw new TypeError("راجع اسم العميل.");
  const normalizedPhone = normalizeEgyptianPhone(phone);
  if (!/^201[0125]\d{8}$/.test(normalizedPhone)) throw new TypeError("أدخل رقم موبايل مصري صحيحًا.");
  if (!Array.isArray(cart) || cart.length < 1) throw new TypeError("السلة فارغة.");
  if (typeof idempotencyKey !== "string" || !/^[a-f0-9-]{32,36}$/i.test(idempotencyKey)) {
    throw new TypeError("مفتاح تأكيد الطلب غير صالح.");
  }
  if (!["pickup", "delivery"].includes(orderType)) throw new TypeError("نوع الطلب غير متاح.");

  let method, zoneId = null, address = null, latitude = null, longitude = null;
  if (orderType === "delivery") {
    method = DELIVERY_PAYMENT_METHODS[paymentMethod];
    zoneId = String(deliveryZoneId ?? "").trim();
    address = String(deliveryAddress ?? "").trim();
    if (!method) throw new TypeError("التوصيل متاح حاليًا بالدفع النقدي عند الاستلام فقط.");
    if (zoneId.length < 2 || zoneId.length > 80) throw new TypeError("اختر منطقة توصيل معتمدة.");
    if (address.length < 8 || address.length > 400) throw new TypeError("أدخل عنوان توصيل واضحًا من 8 إلى 400 حرف.");
    const hasLatitude = deliveryLatitude !== null && deliveryLatitude !== undefined && deliveryLatitude !== "";
    const hasLongitude = deliveryLongitude !== null && deliveryLongitude !== undefined && deliveryLongitude !== "";
    if (hasLatitude !== hasLongitude) throw new TypeError("أرسل إحداثيي الموقع معًا أو اتركهما فارغين.");
    if (hasLatitude) {
      latitude = Number(deliveryLatitude);
      longitude = Number(deliveryLongitude);
      if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
          || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        throw new TypeError("إحداثيات موقع التوصيل غير صحيحة.");
      }
    }
  } else {
    method = PICKUP_PAYMENT_METHODS[paymentMethod];
    if (!method) throw new TypeError("طريقة الدفع غير متاحة للاستلام من الفرع.");
    if (String(deliveryZoneId ?? "").trim() || String(deliveryAddress ?? "").trim()
        || deliveryLatitude !== null && deliveryLatitude !== undefined && deliveryLatitude !== ""
        || deliveryLongitude !== null && deliveryLongitude !== undefined && deliveryLongitude !== "") {
      throw new TypeError("لا ترسل بيانات توصيل مع طلب الاستلام من الفرع.");
    }
  }

  const items = [];
  for (const row of cart) {
    const qty = Number(row?.qty);
    const menuId = resolveMenuId(row);
    if (!menuId || !Number.isInteger(qty) || qty < 1 || qty > 20) throw new TypeError("راجع صنفًا أو كمية في السلة.");
    const sugar = ["عادي", "قليل", "بدون سكر"].includes(row?.sugar) ? row.sugar : "عادي";
    items.push({ id: menuId, qty, sugar });
    const extras = Array.isArray(row?.extraItemIds) && row.extraItemIds.length
      ? row.extraItemIds
      : (Array.isArray(row?.extras) ? row.extras.map((label) => EXTRA_MENU_IDS[label]).filter(Boolean) : []);
    for (const extraId of extras) items.push({ id: String(extraId), qty, sugar: "عادي" });
  }
  if (items.length > 40) throw new TypeError("عدد أصناف الطلب أكبر من المسموح.");
  return {
    action: "create",
    branch_code: branchCode,
    order_type: orderType,
    delivery_zone_id: zoneId,
    delivery_address: address,
    delivery_latitude: latitude,
    delivery_longitude: longitude,
    customer_name: name,
    phone: normalizedPhone,
    note: String(note ?? "").trim().slice(0, 500),
    items,
    payment_method: method,
    idempotency_key: idempotencyKey,
  };
}

export function createOnlineOrdersClient({ baseUrl, publishableKey, fetchImpl = globalThis.fetch }) {
  if (!/^https:\/\//.test(String(baseUrl || "")) || !String(publishableKey || "").startsWith("sb_publishable_")) {
    throw new TypeError("إعداد الاتصال العام غير صالح.");
  }
  if (typeof fetchImpl !== "function") throw new TypeError("Fetch implementation is unavailable.");
  const endpoint = String(baseUrl).replace(/\/$/, "") + "/functions/v1/cafe-web-orders";

  async function request(body) {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { apikey: publishableKey, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    let result;
    try { result = await response.json(); } catch { result = null; }
    if (!response.ok || result?.ok !== true) {
      const error = new Error(String(result?.error || "تعذر الاتصال بخدمة الطلبات."));
      error.status = response.status;
      error.payload = result;
      throw error;
    }
    return result;
  }

  return Object.freeze({
    status: (branchCode) => request({ action: "status", ...(branchCode ? { branch_code: branchCode } : {}) }),
    create: (payload) => request(payload),
    track: (orderNo, trackingToken) => request({ action: "track", order_no: orderNo, tracking_token: trackingToken }),
  });
}
