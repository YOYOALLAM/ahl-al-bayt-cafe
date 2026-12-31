import { buildManagementWorkspace } from './management-suite.mjs';

const STYLE_ID = 'ahl-management-suite-preview-style';
const HOST_ID = 'ahl-management-suite-preview';

function node(doc, tag, className, text) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function number(value) {
  return (Number(value) || 0).toLocaleString('ar-EG', { maximumFractionDigits: 2 });
}

function money(value) {
  return `${number(value)} ج.م`;
}

function addStyle(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const style = node(doc, 'style');
  style.id = STYLE_ID;
  style.textContent = `
    #${HOST_ID}{margin-top:16px}
    #${HOST_ID} .suite-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
    #${HOST_ID} .suite-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:14px}
    #${HOST_ID} .suite-card{min-width:0;padding:13px;border:1px solid #b38a4b44;border-radius:13px;background:linear-gradient(145deg,#1b2636,#151b29)}
    #${HOST_ID} .suite-card span{display:block;color:#c7b99f;font-size:11px;line-height:1.6}
    #${HOST_ID} .suite-card strong{display:block;color:#f2d391;font-size:19px;overflow-wrap:anywhere;margin-top:5px}
    #${HOST_ID} .suite-card small{display:block;color:#aeb8c6;font-size:10px;line-height:1.6;margin-top:5px}
    #${HOST_ID} .suite-section{margin-top:17px;padding-top:14px;border-top:1px solid #b38a4b33}
    #${HOST_ID} .suite-branches{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
    #${HOST_ID} .suite-branch{padding:12px;border:1px solid #b38a4b33;border-radius:12px;background:#111b2a}
    #${HOST_ID} .suite-branch b{color:#f2d391}
    #${HOST_ID} .suite-muted{color:#b8c0cb;font-size:11px;line-height:1.8}
    #${HOST_ID} .suite-warning{color:#e8c78a}
    #${HOST_ID} .suite-error{color:#ffb4a9}
    #${HOST_ID} .suite-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    @media(max-width:900px){#${HOST_ID} .suite-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
    @media(max-width:560px){#${HOST_ID} .suite-grid,#${HOST_ID} .suite-branches{grid-template-columns:1fr}}
  `;
  doc.head.appendChild(style);
}

function metricCard(doc, label, value, detail = '') {
  const card = node(doc, 'div', 'suite-card');
  card.append(node(doc, 'span', '', label));
  card.append(node(doc, 'strong', '', value));
  if (detail) card.append(node(doc, 'small', '', detail));
  return card;
}

function section(doc, title, description = '') {
  const wrap = node(doc, 'div', 'suite-section');
  wrap.append(node(doc, 'h4', '', title));
  if (description) wrap.append(node(doc, 'p', 'suite-muted', description));
  return wrap;
}

export function mountManagementSuitePreview({ root, getPosState, getGovernance, canView }) {
  if (!root || typeof getPosState !== 'function' || typeof getGovernance !== 'function' || typeof canView !== 'function') {
    throw new TypeError('Management suite preview requires root and state providers.');
  }
  const doc = root.ownerDocument || document;
  addStyle(doc);

  let host = root.querySelector(`#${HOST_ID}`);
  if (!host) {
    host = node(doc, 'section', 'panel');
    host.id = HOST_ID;
    root.appendChild(host);
  }

  function hide() {
    host.hidden = true;
    host.replaceChildren();
  }

  function refresh() {
    if (!canView()) {
      hide();
      return null;
    }

    const report = buildManagementWorkspace(getPosState() || {}, getGovernance() || {});
    const analytics = report.analytics;
    const kpis = analytics.kpis;
    const quality = analytics.dataQuality;
    const forecast = analytics.forecast;
    const readiness = Object.values(report.enterprise.branchReadiness || {});
    const now = new Date(report.generatedAt).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' });

    host.hidden = false;
    host.replaceChildren();

    const header = node(doc, 'div', 'suite-head');
    const intro = node(doc, 'div');
    intro.append(node(doc, 'div', 'eyebrow', 'RELEASE 1.1.0 · INTEGRATION PREVIEW'));
    intro.append(node(doc, 'h3', '', 'معاينة منظومة الإدارة 1.1.0'));
    intro.append(node(doc, 'p', 'suite-muted', 'قراءة فقط من حالة الـPOS الحالية. لا تعدّل الفواتير أو المخزون أو حسابات الموظفين.'));
    header.append(intro);
    const actions = node(doc, 'div', 'suite-actions');
    actions.append(node(doc, 'span', 'pill blue', `آخر تحديث: ${now}`));
    const refreshButton = node(doc, 'button', 'btn outline', '↻ تحديث المعاينة');
    refreshButton.type = 'button';
    refreshButton.addEventListener('click', () => {
      try { refresh(); } catch (error) { showError(error); }
    });
    actions.append(refreshButton);
    header.append(actions);
    host.append(header);

    const grid = node(doc, 'div', 'suite-grid');
    grid.append(
      metricCard(doc, 'إجمالي ملفات العملاء', number(report.customers.total), 'ملخص عددي دون عرض الأسماء أو الهواتف'),
      metricCard(doc, 'موافقات موثقة', number(report.customers.verifiedOptIn), `تحتاج إعادة تأكيد: ${number(report.customers.legacyReconfirmationRequired)}`),
      metricCard(doc, 'حالات جودة مفتوحة', number(report.quality.openCases), `إجمالي الحالات: ${number(report.quality.totalCases)}`),
      metricCard(doc, 'مسودات الحملات', number(report.campaigns.drafts), 'الإرسال الآلي غير مفعّل'),
      metricCard(doc, 'فواتير صالحة للتحليل', number(kpis.invoices), `صفوف مستبعدة: ${number(quality.excludedInvoices)}`),
      metricCard(doc, 'صافي المبيعات', money(kpis.netSales), 'بعد الخصم وقبل الخدمة والضريبة'),
      metricCard(doc, 'التحصيل المعروف', money(kpis.knownCollected), `فواتير مدفوعة معروفة: ${number(kpis.knownPaidInvoices)}`),
      metricCard(doc, 'تكاليف الرواتب المسجلة', money(kpis.payrollNet), `سجلات الرواتب: ${number(quality.payrollRows)}`)
    );
    host.append(grid);

    const finance = section(doc, 'دقة الربحية وجودة البيانات');
    const financeGrid = node(doc, 'div', 'suite-grid');
    financeGrid.append(
      metricCard(doc, 'تغطية تكلفة الفواتير', quality.costCoveragePercent === null ? 'غير متاحة' : `${number(quality.costCoveragePercent)}٪`, `لقطات تكلفة مكتملة: ${number(quality.invoicesWithCompleteCosts)} / ${number(quality.validInvoices)}`),
      metricCard(doc, 'تكلفة البضاعة المباعة', kpis.costOfGoodsSold === null ? 'غير متاحة' : money(kpis.costOfGoodsSold), 'لا تُحسب عند نقص لقطات التكلفة'),
      metricCard(doc, 'مجمل الربح', kpis.grossProfit === null ? 'غير متاح' : money(kpis.grossProfit), 'لا يظهر قبل اكتمال تغطية التكلفة'),
      metricCard(doc, 'فواتير بلا تاريخ أو فرع', number(quality.invoicesWithoutDate + quality.invoicesWithoutBranch), `مخزون منخفض: ${number(quality.lowStockRows)}`)
    );
    finance.append(financeGrid);
    finance.append(node(doc, 'p', 'suite-muted suite-warning',
      forecast.eligible ? 'التوقع متاح وفق الحد الأدنى للبيانات، ويظل تقديرًا لا ضمانًا.' : `التوقع غير مفعّل: ${forecast.reason || 'البيانات التاريخية غير كافية.'}`));
    host.append(finance);

    const governanceSection = section(doc, 'حوكمة الفروع والاستعداد', 'البوابات أدناه لا تُعتبر مكتملة إلا عند وجود دليل تحقق صريح؛ لا نستنتج اجتيازها من وجود شاشة أو سجل.');
    const branchGrid = node(doc, 'div', 'suite-branches');
    for (const row of readiness) {
      const card = node(doc, 'div', 'suite-branch');
      card.append(node(doc, 'b', '', row.branchName || row.branchCode || 'فرع'));
      card.append(node(doc, 'p', 'suite-muted', `بوابات موثقة: ${number(row.passed)} من ${number(row.total)} · الجاهزية: ${number(row.score)}٪`));
      card.append(node(doc, 'p', 'suite-muted suite-warning', row.readyForActivation ? 'مستوفٍ لمتطلبات التفعيل بحسب البيانات المدخلة.' : `بوابات تحتاج إثباتًا: ${number((row.missing || []).length)}`));
      branchGrid.append(card);
    }
    governanceSection.append(branchGrid);
    governanceSection.append(node(doc, 'p', 'suite-muted', `مخاطر الحوكمة المسجلة في المعاينة: ${number((report.enterprise.risks || []).length)}. حالة النسخ الاحتياطي ومراجعة الأمان غير معتمدة تلقائيًا.`));
    host.append(governanceSection);

    host.append(node(doc, 'p', 'suite-muted',
      'النطاق: معاينة محلية للقراءة فقط. لا يوجد إرسال حملات، ولا مزامنة للكيانات الجديدة، ولا اعتماد لصلاحيات المتصفح كبديل عن RLS.'));

    return report;
  }

  return { refresh, hide };
}
