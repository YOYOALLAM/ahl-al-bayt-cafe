export function canCourierViewOrder(order, invoice, membership) {
  if (!order || !invoice?.payload || !membership) return false;
  if (membership.active !== true || membership.role !== "delivery") return false;
  const employeeKey = String(membership.employee_key || "").trim();
  const branchCode = String(membership.branch_code || "").trim();
  if (!employeeKey || !branchCode) return false;
  if (order.order_type !== "delivery" || order.status !== "sent_to_pos") return false;
  if (String(order.branch_code || "") !== branchCode) return false;
  if (String(invoice.branch_code || order.branch_code || "") !== branchCode) return false;
  const payload = invoice.payload;
  const assignedDriverId = String(payload.deliveryDriverId || "").trim();
  if (assignedDriverId) return assignedDriverId === employeeKey;
  const assignedDriverName = String(payload.deliveryRider || "").trim();
  if (!assignedDriverName) return true;
  const employeeName = String(membership.display_name || "").trim();
  return Boolean(employeeName) && assignedDriverName.localeCompare(employeeName, "ar", { sensitivity: "base" }) === 0;
}
