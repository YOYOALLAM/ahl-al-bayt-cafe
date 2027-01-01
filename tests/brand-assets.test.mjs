import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath) => readFile(path.join(root, relativePath), 'utf8');

const [indexHtml, posHtml, printableMenu, manifestText, ordersFunction] = await Promise.all([
  read('index.html'),
  read('pos.html'),
  read('public-menu.html'),
  read('manifest.webmanifest'),
  read('supabase/functions/cafe-web-orders/index.ts')
]);

test('all ten approved menu products use existing local photographs', async () => {
  const start = indexHtml.indexOf('const menuData={');
  const end = indexHtml.indexOf('const extras=', start);
  assert.notEqual(start, -1, 'menuData must exist');
  assert.ok(end > start, 'menu extras boundary must exist');
  const menuData = indexHtml.slice(start, end);
  const assets = [
    'assets/turkish.webp',
    'assets/espresso.webp',
    'assets/cappuccino.webp',
    'assets/mocha.webp',
    'assets/tea.webp',
    'assets/minttea.webp',
    'assets/orange.webp',
    'assets/mango.webp',
    'assets/lemonmint.webp',
    'assets/water.webp'
  ];
  for (const asset of assets) {
    assert.ok(menuData.includes(`image:'${asset}'`), `missing menu image mapping: ${asset}`);
    await access(path.join(root, asset));
  }
  assert.match(indexHtml, /<img class="c6-menu-photo" src="\$\{x\.image\}"/);
  assert.match(indexHtml, /id="c6ProductPhoto"/);
});

test('approved royal petrol, gold and silver palette is applied across all primary screens', () => {
  assert.match(indexHtml, /--bg:#102D3B/);
  assert.match(indexHtml, /--accent:#D0B36E/);
  assert.match(indexHtml, /id="ahl-brand-system"/);
  assert.ok(indexHtml.indexOf('</style>', indexHtml.indexOf('id="ahl-brand-system"')) > indexHtml.lastIndexOf(':root{'));
  assert.ok(indexHtml.indexOf('id="ahl-brand-system"') > indexHtml.lastIndexOf('</script>'));
  assert.match(posHtml, /id="ahl-pos-brand-system"/);
  assert.match(posHtml, /--gold:#D0B36E/);
  assert.ok(posHtml.indexOf('</style>', posHtml.indexOf('id="ahl-pos-brand-system"')) > posHtml.lastIndexOf(':root{'));
  assert.ok(posHtml.indexOf('id="ahl-pos-brand-system"') > posHtml.lastIndexOf('</script>'));
  assert.match(printableMenu, /id="ahl-print-menu-brand-system"/);
  assert.match(printableMenu, /--bg:#244D63/);
  assert.match(indexHtml, /<meta name="theme-color" content="#244D63">/);
  assert.match(printableMenu, /<meta name="theme-color" content="#244D63">/);
  assert.match(posHtml, /id="ahl-generated-menu-brand"/);
  assert.match(posHtml, /<meta name="theme-color" content="#244D63">/);
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.theme_color, '#244D63');
});

test('cashier can access online-order approval and kitchen keeps the order queue', () => {
  assert.match(posHtml, /targetId=currentPage==='cashier'\?'cashier':'kitchen'/);
  assert.match(posHtml, /\['kitchen','cashier'\]\.includes\(currentPage\)/);
  assert.match(posHtml, /data-online-send/);
  assert.match(posHtml, /renderHeldOrders\(\)/);
});

test('online orders remain safely disabled pending legal operating approval', () => {
  assert.match(indexHtml, /الطلبات الأونلاين متوقفة مؤقتًا حتى اعتماد إعدادات التشغيل/);
  assert.match(indexHtml, /Online ordering is temporarily paused pending approval of operating settings/);
  assert.match(ordersFunction, /settings\.webOrdersEnabled===true/);
  assert.ok(ordersFunction.includes('branch==="EL_SHOUROUK_2"'));
  assert.ok(ordersFunction.includes('branchCode=branch==="EL_SHOUROUK_2"?"EL_SHOROUK_2":branch'));
});
