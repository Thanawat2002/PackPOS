const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const today = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD
const TYPE_TH = { IN: 'รับเข้า', OUT: 'เบิกใช้ในร้าน', ADJUST: 'ปรับยอด', SALE: 'ขาย', VOID: 'ยกเลิกบิล' };
const PAY_TH = { CASH: 'เงินสด', TRANSFER: 'โอนเงิน' };

let products = [];
let staff = []; // รายชื่อพนักงาน

// ---------- helpers ----------
let toastTimer;
function toast(msg, isError = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), isError ? 4000 : 2500);
}

async function call(fn, ...args) {
  const res = await window.api[fn](...args);
  if (!res.ok) {
    toast(res.error, true);
    throw new Error(res.error);
  }
  return res.data;
}

/** กล่องยืนยันในธีมของแอพ (แทน window.confirm) */
function askConfirm({ title = 'ยืนยัน', message = '', okText = 'ยืนยัน', cancelText = 'ยกเลิก', danger = false } = {}) {
  return new Promise((resolve) => {
    const dlg = $('confirm-dialog');
    $('confirm-title').textContent = title;
    $('confirm-msg').textContent = message;
    $('confirm-cancel').textContent = cancelText;
    const okBtn = $('confirm-ok');
    okBtn.textContent = okText;
    okBtn.className = danger ? 'danger' : 'primary';
    const onClose = () => resolve(dlg.returnValue === 'ok');
    dlg.addEventListener('close', onClose, { once: true });
    dlg.showModal();
  });
}

const label = (p) => [p.name, p.size && `เบอร์ ${p.size}`].filter(Boolean).join(' ');
const isLow = (p) => p.min_qty > 0 && p.stock_qty <= p.min_qty;
const findProduct = (id) => products.find((p) => p.id === String(id));
const printFailMsg = (r) => (r && !r.ok ? ` แต่ปริ้นไม่สำเร็จ: ${r.error || ''}` : '');

// ลำดับเบอร์กล่องมาตรฐาน (เบอร์ที่ไม่อยู่ในรายการจะต่อท้าย เรียงแบบตัวเลข)
const SIZE_ORDER = ['00', '0', '0+4', 'AA', 'A', '2A', 'B', '2B', 'C', 'C+8', 'CD', 'D', 'D+11', 'E', 'F', 'G', 'H', 'I'];
const sizeRank = (s) => {
  const i = SIZE_ORDER.indexOf(String(s).toUpperCase().replace(/\s/g, ''));
  return i === -1 ? SIZE_ORDER.length : i;
};
const byProduct = (a, b) =>
  a.sort_order - b.sort_order ||
  a.name.localeCompare(b.name, 'th') ||
  sizeRank(a.size) - sizeRank(b.size) ||
  a.size.localeCompare(b.size, 'th', { numeric: true });

async function loadProducts() {
  products = (await call('listProducts', true)).sort(byProduct);
  const low = products.filter((p) => p.active && isLow(p)).length;
  $('low-badge').hidden = !low;
  $('low-badge').textContent = low;
}

// ---------- navigation ----------
const pages = {
  sell: renderSell, home: renderHome, move: renderMove,
  products: renderProducts, history: renderHistory, settings: renderSettings,
};

async function loadStaff() {
  staff = await call('listStaff');
}

let currentPage = 'sell';

async function go(page) {
  currentPage = page;
  document.querySelectorAll('nav button[data-page]').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
  document.querySelectorAll('.page').forEach((s) => s.classList.toggle('active', s.id === `page-${page}`));
  await Promise.all([loadProducts(), loadStaff()]);
  await pages[page]();
}
document.querySelectorAll('nav button[data-page]').forEach((b) => b.addEventListener('click', () => go(b.dataset.page)));

let vatMode = 'NONE';
async function refreshBrand() {
  const s = await call('getSettings');
  $('brand').textContent = s.shop_name || 'PackPOS';
  vatMode = s.vat_mode || 'NONE';
}

// ---------- ขาย ----------
let cart = []; // [{ product_id, qty }]
let payment = 'CASH';
let sellCat = ''; // '' = ทั้งหมด

const cartSubtotal = () => r2(cart.reduce((s, l) => s + (findProduct(l.product_id)?.price || 0) * l.qty, 0));
const cartDiscount = () => {
  const sub = cartSubtotal();
  const raw = r2(Math.max(0, Number($('cart-discount')?.value) || 0));
  return Math.min(raw, sub);
};
const cartAfterDiscount = () => r2(Math.max(0, cartSubtotal() - cartDiscount()));
const cartVat = () => (vatMode === 'EXCLUDED' ? r2(cartAfterDiscount() * 0.07) : 0);
const cartTotal = () => r2(cartAfterDiscount() + cartVat());
const cartCount = () => cart.reduce((s, l) => s + l.qty, 0);

async function renderToday() {
  const d = today();
  const sum = await call('salesSummary', { from: d, to: d });
  $('sell-today').innerHTML = `วันนี้ <b>${sum.bills || 0}</b> บิล · <b>${money(sum.total)}</b> บาท`;
}

function renderSell() {
  const active = products.filter((p) => p.active);
  const cats = [...new Set(active.map((p) => p.name))];
  if (sellCat && !cats.includes(sellCat)) sellCat = '';
  $('sell-cats').innerHTML =
    cats.length > 1
      ? [['', 'ทั้งหมด'], ...cats.map((c) => [c, c])]
          .map(([v, t]) => `<button type="button" data-cat="${esc(v)}" class="${v === sellCat ? 'active' : ''}">${esc(t)}</button>`)
          .join('')
      : '';

  const q = $('sell-search').value.trim().toLowerCase();
  const rows = active
    .filter((p) => !sellCat || p.name === sellCat)
    .filter((p) => !q || `${p.name} ${p.size}`.toLowerCase().includes(q));
  $('sell-grid').innerHTML = rows.length
    ? rows
        .map((p) => {
          const inCart = cart.find((l) => l.product_id === p.id)?.qty || 0;
          const left = p.stock_qty - inCart;
          return `<button class="prod-btn ${isLow(p) ? 'low' : ''} ${inCart ? 'picked' : ''}" data-add="${p.id}" ${left <= 0 ? 'disabled' : ''}>
            ${inCart ? `<span class="badge">${inCart}</span>` : isLow(p) ? '<span class="lowtag">ใกล้หมด</span>' : ''}
            <span class="sz ${(p.size || p.name).length > 6 ? 'long' : ''}">${esc(p.size || p.name)}</span>
            <span class="n">${p.size ? esc(p.name) : '&nbsp;'}</span>
            <span class="foot"><span class="p">฿${money(p.price)}</span><span class="s">เหลือ ${left}</span></span>
          </button>`;
        })
        .join('')
    : `<div class="empty">${products.length ? 'ไม่พบสินค้า' : 'ยังไม่มีสินค้า ไปเพิ่มที่เมนู "สินค้า"'}</div>`;
  renderCart();
  renderToday();
}

function renderCart() {
  cart = cart.filter((l) => findProduct(l.product_id)?.active); // ตัดสินค้าที่ถูกปิดใช้งาน
  $('cart-lines').innerHTML = cart.length
    ? cart
        .map((l) => {
          const p = findProduct(l.product_id);
          return `<div class="cart-line">
            <div class="name">${esc(label(p))}</div>
            <div class="sub">${money(p.price * l.qty)}</div>
            <div class="qty">
              <button type="button" data-dec="${p.id}">−</button>
              <input type="number" min="1" step="1" value="${l.qty}" data-qty="${p.id}">
              <button type="button" data-inc="${p.id}">+</button>
              <span>× ${money(p.price)}</span>
            </div>
            <button type="button" class="rm" data-rm="${p.id}">ลบ</button>
          </div>`;
        })
        .join('')
    : '<div class="cart-empty">กดสินค้าทางซ้ายเพื่อเพิ่มลงตะกร้า</div>';
  $('cart-count').textContent = cartCount();
  const showVat = vatMode === 'EXCLUDED' && cart.length > 0;
  $('cart-vat-row').hidden = !showVat;
  $('cart-vat').textContent = money(cartVat());
  $('cart-total').textContent = money(cartTotal());
  renderQuickCash();
  renderPayment();
}

/** ปุ่มเงินลัด: พอดี + ยอดปัดขึ้นตามธนบัตร (10/20/50/100/500/1000) */
function renderQuickCash() {
  const total = cartTotal();
  if (!cart.length) {
    $('cash-quick').innerHTML = '';
    return;
  }
  const ups = [...new Set([10, 20, 50, 100, 500, 1000].map((d) => Math.ceil(total / d) * d))]
    .filter((v) => v > total)
    .sort((a, b) => a - b)
    .slice(0, 5);
  $('cash-quick').innerHTML =
    `<button type="button" data-cash="${total}">พอดี</button>` +
    ups.map((v) => `<button type="button" data-cash="${v}">${v.toLocaleString('th-TH')}</button>`).join('');
}

function renderPayment() {
  document.querySelectorAll('#pay-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.pay === payment));
  $('cash-box').hidden = payment !== 'CASH';
  const total = cartTotal();
  const box = $('cash-change');
  let canPay = cart.length > 0;
  if (payment === 'CASH') {
    const raw = $('cash-paid').value;
    const paid = r2(raw || 0);
    if (raw === '' || !cart.length) box.innerHTML = '';
    else if (paid < total) {
      box.className = 'change short';
      box.innerHTML = `ขาดอีก <b>${money(total - paid)}</b>`;
    } else {
      box.className = 'change';
      box.innerHTML = `เงินทอน <b>${money(paid - total)}</b>`;
    }
    canPay = canPay && raw !== '' && paid >= total;
  }
  $('cart-pay').disabled = !canPay || Boolean(licenseState.read_only);
}

function setQty(pid, qty) {
  const p = findProduct(pid);
  const line = cart.find((l) => l.product_id === p.id);
  qty = Math.floor(Number(qty) || 0);
  if (qty > p.stock_qty) {
    toast(`${label(p)} คงเหลือแค่ ${p.stock_qty} ${p.unit}`, true);
    qty = p.stock_qty;
  }
  if (qty <= 0) cart = cart.filter((l) => l.product_id !== p.id);
  else if (line) line.qty = qty;
  else cart.push({ product_id: p.id, qty });
  renderSell();
}

async function clearCart(ask = true) {
  if (ask && cart.length && !(await askConfirm({ title: 'ล้างตะกร้า', message: 'ต้องการล้างสินค้าในตะกร้าทั้งหมด?', okText: 'ล้างตะกร้า', danger: true }))) return;
  cart = [];
  payment = 'CASH';
  $('cash-paid').value = '';
  $('cart-discount').value = '';
  $('cart-note').value = '';
  renderSell();
}

$('sell-search').addEventListener('input', renderSell);
$('sell-cats').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cat]');
  if (!b) return;
  sellCat = b.dataset.cat;
  renderSell();
});
$('sell-grid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-add]');
  if (!b) return;
  const pid = b.dataset.add;
  setQty(pid, (cart.find((l) => l.product_id === pid)?.qty || 0) + 1);
});
$('cart-lines').addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  const cur = (pid) => cart.find((l) => l.product_id === String(pid))?.qty || 0;
  if (t.dataset.inc) setQty(t.dataset.inc, cur(t.dataset.inc) + 1);
  if (t.dataset.dec) setQty(t.dataset.dec, cur(t.dataset.dec) - 1);
  if (t.dataset.rm) setQty(t.dataset.rm, 0);
});
$('cart-lines').addEventListener('change', (e) => {
  if (e.target.dataset.qty) setQty(e.target.dataset.qty, e.target.value);
});
$('pay-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pay]');
  if (!b) return;
  payment = b.dataset.pay;
  renderPayment();
  if (payment === 'CASH') $('cash-paid').focus();
});
$('cash-quick').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cash]');
  if (!b) return;
  $('cash-paid').value = b.dataset.cash;
  renderPayment();
});
$('cash-paid').addEventListener('input', renderPayment);
$('cart-discount').addEventListener('input', () => {
  $('cart-vat-row').hidden = !(vatMode === 'EXCLUDED' && cart.length > 0);
  $('cart-vat').textContent = money(cartVat());
  $('cart-total').textContent = money(cartTotal());
  renderQuickCash();
  renderPayment();
});
$('cash-paid').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !$('cart-pay').disabled) $('cart-pay').click();
});
$('cart-clear').addEventListener('click', () => clearCart());

// คีย์ลัดหน้าขาย
document.addEventListener('keydown', (e) => {
  if ($('app-shell').hidden || !$('page-sell').classList.contains('active') || document.querySelector('dialog[open]')) return;
  if (e.key === 'F12') {
    e.preventDefault();
    if (!$('cart-pay').disabled) $('cart-pay').click();
    else if (cart.length && payment === 'CASH') $('cash-paid').focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    clearCart();
  }
});

function showDone(sale, print) {
  $('done-no').textContent = `บิล ${sale.receipt_no}`;
  if (sale.payment === 'CASH') {
    $('done-label').textContent = 'เงินทอน';
    $('done-amount').textContent = money(sale.change);
    $('done-detail').textContent = `ยอด ${money(sale.total)} · รับเงินสด ${money(sale.paid)}`;
  } else {
    $('done-label').textContent = 'ยอดโอน';
    $('done-amount').textContent = money(sale.total);
    $('done-detail').textContent = 'ชำระโดยโอนเงิน · ไม่มีเงินทอน';
  }
  $('done-warn').hidden = !(print && !print.ok);
  $('done-warn').textContent = `ปริ้นใบเสร็จไม่สำเร็จ: ${print?.error || ''} (ปริ้นซ้ำได้ที่หน้าประวัติ)`;
  $('done-dialog').showModal();
}
$('done-dialog').addEventListener('close', () => $('sell-search').focus());

$('cart-pay').addEventListener('click', async () => {
  const btn = $('cart-pay');
  btn.disabled = true;
  try {
    const { sale, print } = await call(
      'createSale',
      {
        items: cart,
        payment,
        paid: $('cash-paid').value,
        discount: cartDiscount(),
        note: $('cart-note').value,
        staff: $('sell-staff').value,
      },
      $('sell-print').checked
    );
    rememberSellStaff();
    clearCart(false);
    await loadProducts();
    renderSell();
    showDone(sale, print);
  } catch {
    renderPayment();
  }
});

// ---------- สต๊อกคงเหลือ ----------
function renderHome() {
  const q = $('home-search').value.trim().toLowerCase();
  const rows = products.filter((p) => p.active).filter((p) => !q || `${p.name} ${p.size}`.toLowerCase().includes(q));
  $('home-body').innerHTML = rows.length
    ? rows
        .map(
          (p) => `<tr class="${isLow(p) ? 'low' : ''}">
            <td>${esc(p.name)}</td><td>${esc(p.size)}</td>
            <td class="r">${money(p.price)}</td>
            <td class="r qty">${p.stock_qty} ${esc(p.unit)}${p.stock_qty <= 0 ? '<span class="tag out">หมด</span>' : isLow(p) ? '<span class="tag warn">ใกล้หมด</span>' : ''}</td>
            <td class="r">${p.min_qty}</td>
            <td class="actions">
              <button class="small" data-act="IN" data-id="${p.id}">+ รับเข้า</button>
            </td></tr>`
        )
        .join('')
    : `<tr><td colspan="6" class="empty">${products.length ? 'ไม่พบสินค้า' : 'ยังไม่มีสินค้า ไปเพิ่มที่เมนู "สินค้า"'}</td></tr>`;
}
$('home-search').addEventListener('input', renderHome);
$('home-export').addEventListener('click', async () => {
  try {
    const f = await call('exportCsv', { kind: 'stock' });
    if (f) toast('ส่งออกไฟล์เรียบร้อย');
  } catch {}
});
$('home-body').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  moveType = b.dataset.act;
  moveProductId = b.dataset.id;
  await go('move');
});

// ---------- รับเข้า / เบิก / ปรับยอด ----------
let moveType = 'IN';
let moveProductId = null;

function renderMove() {
  const active = products.filter((p) => p.active);
  const sel = $('move-product');
  const keep = moveProductId ?? sel.value;
  sel.innerHTML = active.length
    ? active.map((p) => `<option value="${p.id}">${esc(label(p))}</option>`).join('')
    : '<option value="">— ยังไม่มีสินค้า —</option>';
  if (active.some((p) => p.id === keep)) sel.value = keep;
  moveProductId = null;
  setMoveType(moveType);
  $('move-qty').focus();
}

function setMoveType(type) {
  moveType = type;
  document.querySelectorAll('#move-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.type === type));
  $('move-qty-label').textContent = type === 'ADJUST' ? 'ยอดที่นับได้จริง' : 'จำนวน';
  $('move-person-label').textContent = type === 'IN' ? 'ผู้รับ' : type === 'OUT' ? 'ผู้เบิก' : 'ผู้นับ';
  $('move-submit').textContent = `บันทึก${TYPE_TH[type]}`;
  $('move-submit').disabled = Boolean(licenseState.read_only);
  updateMoveStock();
}

function updateMoveStock() {
  const p = findProduct($('move-product').value);
  $('move-stock').innerHTML = p ? `คงเหลือตอนนี้ <b>${p.stock_qty}</b> ${esc(p.unit)}` : '';
}

$('move-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-type]');
  if (b) setMoveType(b.dataset.type);
});
$('move-product').addEventListener('change', updateMoveStock);

$('move-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const productId = $('move-product').value;
  if (!productId) return toast('กรุณาเพิ่มสินค้าก่อน', true);
  const btn = $('move-submit');
  btn.disabled = true;
  try {
    const { movement, print } = await call(
      'addMovement',
      { type: moveType, product_id: productId, qty: $('move-qty').value, person: $('move-person').value, note: $('move-note').value },
      $('move-print').checked
    );
    if (print && !print.ok) toast(`บันทึก ${movement.doc_no} แล้ว${printFailMsg(print)}`, true);
    else toast(`บันทึก ${movement.doc_no} แล้ว · คงเหลือ ${movement.balance_after} ${movement.unit}`);
    rememberMovePerson();
    $('move-qty').value = '';
    $('move-note').value = '';
    await loadProducts();
    updateMoveStock();
    $('move-qty').focus();
  } catch {
  } finally {
    btn.disabled = false;
  }
});

// ---------- สินค้า ----------
const NAME_PRESETS = ['กล่องไปรษณีย์', 'ถุงไปรษณีย์', 'ถุงกันกระแทก', 'บับเบิ้ล', 'เทปกาว'];
const UNIT_PRESETS = ['ใบ', 'ชิ้น', 'มัด', 'แพ็ค', 'ม้วน', 'อัน'];

// ตัวเลือก = ค่าตั้งต้น + ค่าที่เคยใช้กับสินค้าในระบบ (ไม่ซ้ำ)
const optionsOf = (presets, field) => [...new Set([...presets, ...products.map((p) => p[field]).filter(Boolean)])];

/**
 * ช่องที่เลือกจากรายการหรือพิมพ์เองได้
 * คลิก/โฟกัส → แสดงทุกตัวเลือกเสมอ, พิมพ์ → กรองตามที่พิมพ์
 */
function combo(input, getOptions) {
  const list = input.nextElementSibling;
  let hi = -1;
  const items = () => [...list.querySelectorAll('.combo-opt')];
  const highlight = (i) => {
    const els = items();
    hi = Math.max(-1, Math.min(i, els.length - 1));
    els.forEach((el, k) => el.classList.toggle('hi', k === hi));
    els[hi]?.scrollIntoView({ block: 'nearest' });
  };
  const render = (filter) => {
    const q = filter ? input.value.trim().toLowerCase() : '';
    const opts = getOptions().filter((o) => !q || o.toLowerCase().includes(q));
    list.innerHTML = opts
      .map((o) => `<div class="combo-opt ${o === input.value ? 'sel' : ''}" data-v="${esc(o)}">${esc(o)}</div>`)
      .join('');
    list.hidden = !opts.length;
    hi = -1;
  };
  const close = () => (list.hidden = true);
  const pick = (v) => {
    input.value = v;
    close();
  };

  input.addEventListener('focus', () => render(false));
  input.addEventListener('mousedown', () => {
    if (document.activeElement === input) list.hidden ? render(false) : close();
  });
  input.addEventListener('input', () => render(true));
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (list.hidden) render(false);
      highlight(hi + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      highlight(hi - 1);
    } else if (e.key === 'Enter' && !list.hidden && hi >= 0) {
      e.preventDefault(); // เลือกตัวเลือก ไม่ submit ฟอร์ม
      pick(items()[hi].dataset.v);
    } else if (e.key === 'Escape' && !list.hidden) {
      e.stopPropagation(); // ไม่ให้ไปล้างตะกร้าในหน้าขาย
      close();
    }
  });
  // mousedown + preventDefault → input ไม่ blur ก่อนเลือก
  list.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const o = e.target.closest('[data-v]');
    if (o) pick(o.dataset.v);
  });
}
combo($('prod-name'), () => optionsOf(NAME_PRESETS, 'name'));
combo($('prod-unit'), () => optionsOf(UNIT_PRESETS, 'unit'));
combo($('move-person'), () => staff);
combo($('sell-staff'), () => staff);

// จำชื่อพนักงานล่าสุดไว้ (แม้ปิดโปรแกรม)
const remember = (id, key) => {
  $(id).value = localStorage.getItem(key) || '';
  $(id).addEventListener('change', () => localStorage.setItem(key, $(id).value.trim()));
  return () => localStorage.setItem(key, $(id).value.trim());
};
const rememberSellStaff = remember('sell-staff', 'sell_staff');
const rememberMovePerson = remember('move-person', 'move_person');

function renderProducts() {
  const showInactive = $('prod-show-inactive').checked;
  const rows = products.filter((p) => showInactive || p.active);
  $('prod-body').innerHTML = rows.length
    ? rows
        .map(
          (p) => `<tr class="${p.active ? '' : 'inactive'}">
            <td>${esc(p.name)}</td><td>${esc(p.size)}</td><td>${esc(p.unit)}</td>
            <td class="r">${money(p.price)}</td>
            <td class="r">${p.stock_qty}</td><td class="r">${p.min_qty}</td>
            <td class="actions">
              <button class="small" data-edit="${p.id}">แก้ไข</button>
              <button class="small" data-toggle="${p.id}">${p.active ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}</button>
            </td></tr>`
        )
        .join('')
    : '<tr><td colspan="7" class="empty">ยังไม่มีสินค้า</td></tr>';
}

function resetProductForm() {
  $('prod-form').reset();
  $('prod-id').value = '';
  $('prod-unit').value = 'ใบ';
  $('prod-price').value = '0';
  $('prod-min').value = '0';
  $('prod-sort').value = '0';
  $('prod-submit').textContent = 'เพิ่มสินค้า';
  $('prod-cancel').hidden = true;
}

$('prod-show-inactive').addEventListener('change', renderProducts);
$('prod-cancel').addEventListener('click', resetProductForm);

$('prod-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const id = $('prod-id').value;
    await call('saveProduct', {
      id: id || undefined,
      name: $('prod-name').value,
      size: $('prod-size').value,
      unit: $('prod-unit').value,
      price: $('prod-price').value,
      min_qty: $('prod-min').value,
      sort_order: $('prod-sort').value,
    });
    toast(id ? 'แก้ไขสินค้าแล้ว' : 'เพิ่มสินค้าแล้ว');
    resetProductForm();
    await loadProducts();
    renderProducts();
    $('prod-name').focus();
  } catch {}
});

$('prod-body').addEventListener('click', async (e) => {
  const edit = e.target.closest('[data-edit]');
  const toggle = e.target.closest('[data-toggle]');
  if (edit) {
    const p = findProduct(edit.dataset.edit);
    $('prod-id').value = p.id;
    $('prod-name').value = p.name;
    $('prod-size').value = p.size;
    $('prod-unit').value = p.unit;
    $('prod-price').value = p.price;
    $('prod-min').value = p.min_qty;
    $('prod-sort').value = p.sort_order;
    $('prod-submit').textContent = 'บันทึกการแก้ไข';
    $('prod-cancel').hidden = false;
    $('prod-name').focus();
  } else if (toggle) {
    const p = findProduct(toggle.dataset.toggle);
    await call('setProductActive', p.id, !p.active);
    await loadProducts();
    renderProducts();
  }
});

// ---------- ประวัติ ----------
let hisTab = 'sales';
$('his-from').value = today();
$('his-to').value = today();

async function renderHistory() {
  document.querySelectorAll('#his-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === hisTab));
  document.querySelectorAll('.sales-only').forEach((el) => (el.hidden = hisTab !== 'sales'));
  document.querySelectorAll('.moves-only').forEach((el) => (el.hidden = hisTab !== 'moves'));
  $('his-sales').hidden = hisTab !== 'sales';
  $('his-moves').hidden = hisTab !== 'moves';
  const range = { from: $('his-from').value, to: $('his-to').value };
  return hisTab === 'sales' ? renderSalesHistory(range) : renderMovesHistory(range);
}

async function renderSalesHistory(range) {
  const filter = { ...range, status: $('his-status').value, q: $('his-search').value };
  const [rows, sum] = await Promise.all([call('listSales', filter), call('salesSummary', filter)]);
  $('sales-summary').innerHTML = `
    <div><span>จำนวนบิล</span><b>${sum.bills || 0}</b></div>
    <div><span>ยอดขายรวม</span><b>${money(sum.total)}</b></div>
    <div><span>เงินสด</span><b>${money(sum.cash)}</b></div>
    <div><span>โอนเงิน</span><b>${money(sum.transfer)}</b></div>
    <div><span>บิลยกเลิก</span><b>${sum.voided || 0}</b></div>`;
  $('sales-body').innerHTML = rows.length
    ? rows
        .map(
          (s) => `<tr class="${s.status === 'VOID' ? 'void' : ''}">
            <td>${esc(s.receipt_no)}</td><td>${esc(s.created_at.slice(0, 16))}</td>
            <td>${esc(s.items_text)}${Number(s.discount) > 0 ? `<span class="sale-meta">ส่วนลด -${money(s.discount)}</span>` : ''}${s.note ? `<span class="sale-meta">หมายเหตุ: ${esc(s.note)}</span>` : ''}</td>
            <td class="r">${money(s.total)}</td>
            <td>${PAY_TH[s.payment]}</td>
            <td>${esc(s.staff)}</td>
            <td class="status"><span class="tag st-${s.status}">${s.status === 'VOID' ? 'ยกเลิก' : 'ชำระแล้ว'}</span></td>
            <td class="actions">
              <button class="small" data-preview="${s.id}">ดูใบ</button>
              <button class="small" data-print="${s.id}">ปริ้นซ้ำ</button>
              ${s.status === 'PAID' ? `<button class="small danger" data-void="${s.id}" data-no="${esc(s.receipt_no)}">ยกเลิก</button>` : ''}
            </td></tr>`
        )
        .join('')
    : '<tr><td colspan="8" class="empty">ไม่มีบิล</td></tr>';
}

async function renderMovesHistory(range) {
  const sel = $('his-product');
  const keep = sel.value;
  sel.innerHTML = '<option value="">ทั้งหมด</option>' + products.map((p) => `<option value="${p.id}">${esc(label(p))}</option>`).join('');
  sel.value = keep;
  const rows = await call('listMovements', {
    ...range,
    product_id: sel.value || undefined,
    type: $('his-type').value,
  });
  $('his-body').innerHTML = rows.length
    ? rows
        .map((m) => {
          // รายการจากบิลขาย → เปิดใบเสร็จของบิลนั้น
          const attr = m.sale_id ? `data-sale="${m.sale_id}"` : `data-mv="${m.id}"`;
          return `<tr>
            <td>${esc(m.doc_no)}</td><td>${esc(m.created_at.slice(0, 16))}</td>
            <td><span class="tag ${m.type}">${TYPE_TH[m.type]}</span></td>
            <td>${esc(label(m))}</td>
            <td class="r ${m.qty > 0 ? 'plus' : 'minus'}">${m.qty > 0 ? '+' : ''}${m.qty}</td>
            <td class="r">${m.balance_after}</td>
            <td>${esc(m.person)}</td><td>${esc(m.note)}</td>
            <td class="actions">
              <button class="small" ${attr} data-mode="preview">ดูใบ</button>
              <button class="small" ${attr} data-mode="print">ปริ้นซ้ำ</button>
            </td></tr>`;
        })
        .join('')
    : '<tr><td colspan="9" class="empty">ไม่มีรายการ</td></tr>';
}

$('his-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  hisTab = b.dataset.tab;
  renderHistory();
});
['his-from', 'his-to', 'his-status', 'his-product', 'his-type'].forEach((id) => $(id).addEventListener('change', renderHistory));
$('his-search').addEventListener('input', renderHistory);
$('his-print-summary').addEventListener('click', async () => {
  try {
    const r = await call('printDailySummary', { from: $('his-from').value, to: $('his-to').value });
    r.ok ? toast('ส่งปริ้นใบสรุปยอดแล้ว') : toast(`ปริ้นไม่สำเร็จ: ${r.error || ''}`, true);
  } catch {}
});
$('his-export').addEventListener('click', async () => {
  try {
    const range = { from: $('his-from').value, to: $('his-to').value };
    const filter = hisTab === 'sales'
      ? { ...range, status: $('his-status').value, q: $('his-search').value }
      : { ...range, product_id: $('his-product').value || undefined, type: $('his-type').value };
    const f = await call('exportCsv', { kind: hisTab, filter });
    if (f) toast('ส่งออกไฟล์เรียบร้อย');
  } catch {}
});

async function printDoc(kind, id, preview) {
  const r = await call(kind === 'sale' ? 'printSale' : 'printMovement', id, preview);
  if (!preview) r.ok ? toast('ส่งปริ้นแล้ว') : toast(`ปริ้นไม่สำเร็จ: ${r.error || ''}`, true);
}

$('sales-body').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.dataset.preview) await printDoc('sale', b.dataset.preview, true);
    if (b.dataset.print) await printDoc('sale', b.dataset.print, false);
    if (b.dataset.void) openVoid(b.dataset.void, b.dataset.no);
  } catch {}
});
$('his-body').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-mode]');
  if (!b) return;
  try {
    const preview = b.dataset.mode === 'preview';
    if (b.dataset.sale) await printDoc('sale', b.dataset.sale, preview);
    else await printDoc('mv', b.dataset.mv, preview);
  } catch {}
});

let voidId = null;
function openVoid(id, no) {
  voidId = id;
  $('void-no').textContent = no;
  $('void-reason').value = '';
  $('void-dialog').showModal();
  $('void-reason').focus();
}
$('void-dialog').addEventListener('close', async () => {
  if ($('void-dialog').returnValue !== 'ok' || !voidId) return;
  try {
    const sale = await call('voidSale', voidId, $('void-reason').value);
    toast(`ยกเลิกบิล ${sale.receipt_no} แล้ว คืนสต๊อกเรียบร้อย`);
    await loadProducts();
    renderHistory();
  } catch {}
  voidId = null;
});

// ---------- ตั้งค่า ----------
function renderStaff() {
  $('staff-list').innerHTML = staff.length
    ? staff.map((n, i) => `<span class="chip">${esc(n)}<button type="button" data-del="${i}" title="ลบ">×</button></span>`).join('')
    : '<span class="hint">ยังไม่มีพนักงาน</span>';
}

$('staff-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('staff-name').value.trim();
  if (!name) return;
  if (staff.includes(name)) return toast('มีชื่อนี้แล้ว', true);
  try {
    staff = await call('saveStaff', [...staff, name]);
    $('staff-name').value = '';
    renderStaff();
    $('staff-name').focus();
  } catch {}
});
$('staff-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-del]');
  if (!b) return;
  const name = staff[Number(b.dataset.del)];
  if (!(await askConfirm({ title: 'ลบรายชื่อพนักงาน', message: `ต้องการลบ "${name}" ออกจากรายชื่อพนักงาน?`, okText: 'ลบ', danger: true }))) return;
  try {
    staff = await call('saveStaff', staff.filter((n) => n !== name));
    renderStaff();
  } catch {}
});

let settingsLogo = '';
let settingsQr = '';

function renderLogoPreview() {
  const has = Boolean(settingsLogo);
  $('set-logo-img').hidden = !has;
  $('set-logo-img').src = has ? settingsLogo : '';
  $('set-logo-empty').hidden = has;
  $('set-logo-clear').hidden = !has;
}

function renderQrPreview() {
  const has = Boolean(settingsQr);
  $('set-qr-img').hidden = !has;
  $('set-qr-img').src = has ? settingsQr : '';
  $('set-qr-empty').hidden = has;
  $('set-qr-clear').hidden = !has;
}

/** ย่อรูปและแปลงเป็นขาว-ดำคมชัดสำหรับเครื่องพิมพ์ความร้อน (isQr = ขาวดำตัดขาดให้สแกนง่าย) */
function processThermalImage(file, { maxW = 280, maxH = 140, isQr = false } = {}) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('อ่านไฟล์รูปไม่ได้'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('ไฟล์รูปไม่ถูกต้อง'));
      img.onload = () => {
        const scale = Math.min(1, maxW / img.width, maxH / img.height);
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h);
        const d = data.data;
        for (let i = 0; i < d.length; i += 4) {
          let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          g = isQr ? (g < 160 ? 0 : 255) : Math.max(0, Math.min(255, (g - 128) * 1.45 + 128));
          d[i] = d[i + 1] = d[i + 2] = g;
        }
        ctx.putImageData(data, 0, 0);
        resolve(canvas.toDataURL('image/png'));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

$('set-logo-pick').addEventListener('click', () => $('set-logo-file').click());
$('set-logo-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    settingsLogo = await processThermalImage(file, { maxW: 280, maxH: 140 });
    renderLogoPreview();
  } catch (err) {
    toast(err.message, true);
  }
});
$('set-logo-clear').addEventListener('click', () => {
  settingsLogo = '';
  renderLogoPreview();
});

$('set-qr-pick').addEventListener('click', () => $('set-qr-file').click());
$('set-qr-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    settingsQr = await processThermalImage(file, { maxW: 240, maxH: 240, isQr: true });
    renderQrPreview();
  } catch (err) {
    toast(err.message, true);
  }
});
$('set-qr-clear').addEventListener('click', () => {
  settingsQr = '';
  renderQrPreview();
});

async function renderSettings() {
  renderStaff();
  renderSyncSettings();
  const [s, printers] = await Promise.all([call('getSettings'), call('listPrinters')]);
  $('set-shop').value = s.shop_name;
  $('set-address').value = s.address;
  $('set-phone').value = s.phone;
  $('set-tax-id').value = s.tax_id || '';
  $('set-vat').value = ['NONE', 'INCLUDED', 'EXCLUDED'].includes(s.vat_mode) ? s.vat_mode : 'NONE';
  $('set-footer').value = s.footer;
  settingsLogo = s.logo || '';
  renderLogoPreview();
  settingsQr = s.qr_image || '';
  $('set-qr-label').value = s.qr_label || '';
  renderQrPreview();
  const names = printers.includes(s.printer) || !s.printer ? printers : [s.printer, ...printers];
  $('set-printer').innerHTML = '<option value="">— ถามทุกครั้ง —</option>' + names.map((n) => `<option>${esc(n)}</option>`).join('');
  $('set-printer').value = s.printer;
  $('set-paper').value = s.paper_width === '80' ? '80' : '58';
}

const saveSettingsForm = () =>
  call('saveSettings', {
    shop_name: $('set-shop').value,
    address: $('set-address').value,
    phone: $('set-phone').value,
    tax_id: $('set-tax-id').value.trim(),
    vat_mode: $('set-vat').value,
    footer: $('set-footer').value,
    logo: settingsLogo,
    qr_image: settingsQr,
    qr_label: $('set-qr-label').value.trim(),
    printer: $('set-printer').value,
    paper_width: $('set-paper').value,
  }).then(refreshBrand);

$('set-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await saveSettingsForm();
    toast('บันทึกตั้งค่าแล้ว');
  } catch {}
});
$('set-preview').addEventListener('click', async () => {
  try {
    await saveSettingsForm();
    await call('testPrint', true);
  } catch {}
});
$('set-test').addEventListener('click', async () => {
  try {
    await saveSettingsForm();
    const r = await call('testPrint', false);
    r.ok ? toast('ส่งปริ้นทดสอบแล้ว') : toast(`ปริ้นไม่สำเร็จ: ${r.error || ''}`, true);
  } catch {}
});
$('set-backup').addEventListener('click', async () => {
  try {
    const f = await call('backup');
    if (f) toast('สำรองข้อมูลเรียบร้อย');
  } catch {}
});
$('set-restore').addEventListener('click', async () => {
  try {
    const f = await call('restore');
    if (f) {
      toast('กู้คืนข้อมูลแล้ว');
      cart = [];
      const cfg = await call('syncConfig');
      if (!cfg.connected) return showLogin();
      await refreshBrand();
      await loadProducts();
      renderSettings();
    }
  } catch {}
});

// ---------- ไอคอน (Lucide, ISC license) ----------
const ICON = {
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  cloudOff: '<path d="m2 2 20 20"/><path d="M5.782 5.782A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.307-.193"/><path d="M21.532 16.5A4.5 4.5 0 0 0 17.5 10h-1.79A7.008 7.008 0 0 0 10 5.07"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
};
const icon = (k) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;

// ---------- sync ----------
const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '');

function renderSyncStatus(st) {
  const el = $('sync-status');
  let text, ico, cls = st.state;
  if (st.state === 'off') [ico, text] = ['cloudOff', 'ยังไม่เชื่อมต่อ'];
  else if (st.state === 'syncing') [ico, text] = ['refresh', 'กำลังอัปเดต…'];
  else if (st.state === 'offline') [ico, text] = ['cloudOff', st.pending ? `ออฟไลน์ · รอส่ง ${st.pending}` : 'ออฟไลน์'];
  else if (st.state === 'error') [ico, text] = ['alert', 'เชื่อมต่อมีปัญหา'];
  else if (st.pending) [ico, text, cls] = ['cloud', `รออัปเดต ${st.pending}`, 'pending'];
  else [ico, text] = ['cloud', `อัปเดตแล้ว ${hhmm(st.last_sync)}`];
  el.innerHTML = `${icon(ico)}<span>${esc(text)}</span>`;
  el.title = [text, st.shop ? `สาขา ${st.shop.name}` : '', st.error].filter(Boolean).join('\n');
  el.className = `sync-status ${cls}`;
  const detail = $('sync-detail');
  if (detail) {
    detail.textContent = [
      st.last_sync ? `อัปเดตล่าสุด ${new Date(st.last_sync).toLocaleString('th-TH')}` : 'ยังไม่ได้อัปเดตข้อมูล',
      st.pending ? `รออัปเดต ${st.pending} รายการ` : '',
      st.error || '',
    ].filter(Boolean).join(' · ');
  }
}

window.api.onSyncStatus(async (st) => {
  renderSyncStatus(st);
  if (st.license) renderLicense(st.license);
  // มีข้อมูลใหม่จากเครื่องอื่น → โหลดหน้าที่ดูอยู่ใหม่ (ยกเว้นหน้าที่กำลังกรอกฟอร์ม หรือยังอยู่หน้า login)
  if (!$('app-shell').hidden && st.changed && ['sell', 'home', 'history', 'products'].includes(currentPage)) {
    await Promise.all([loadProducts(), loadStaff()]);
    await pages[currentPage]();
    refreshBrand();
  }
});

// ---------- สิทธิ์การใช้งาน (License) ----------
const PLAN_TH = { TRIAL: 'ทดลองใช้', MONTHLY: 'รายเดือน', YEARLY: 'รายปี', LIFETIME: 'ถาวร', SUSPENDED: 'ถูกระงับ' };
let licenseState = { state: 'active', plan: 'LIFETIME', read_only: false };

function fmtThaiDay(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' });
}

function renderLicense(lic) {
  if (!lic) return;
  licenseState = lic;
  const banner = $('license-banner');
  const txt = $('license-banner-text');
  const showBanner = lic.state !== 'active';
  banner.hidden = !showBanner;
  if (showBanner) {
    banner.className = 'license-banner ' + (lic.state === 'expiring' ? 'warn' : 'danger');
    if (lic.state === 'expiring') txt.textContent = `สิทธิ์การใช้งานจะหมดอายุใน ${lic.days_left} วัน (ถึง ${fmtThaiDay(lic.expires_at)})`;
    else if (lic.state === 'grace') txt.textContent = `สิทธิ์การใช้งานหมดอายุแล้ว (ช่วงผ่อนผันเหลือ ${lic.grace_left} วัน) กรุณาต่ออายุ`;
    else if (lic.state === 'suspended') txt.textContent = 'สิทธิ์การใช้งานสาขานี้ถูกระงับชั่วคราว — ใช้งานได้เฉพาะดูข้อมูลและส่งออกรายงาน';
    else if (lic.state === 'clock_tampered') txt.textContent = 'เวลาในเครื่องไม่ถูกต้อง กรุณาปรับเวลาให้ตรงและกด "ตรวจสอบสิทธิ์"';
    else txt.textContent = 'สิทธิ์การใช้งานหมดอายุแล้ว — ใช้งานได้เฉพาะดูข้อมูลและส่งออกรายงาน';
  }
  const info = $('license-info');
  if (info) {
    const planLabel = PLAN_TH[lic.plan] || lic.plan;
    const expLabel = lic.plan === 'LIFETIME' ? 'ไม่จำกัดเวลา' : lic.expires_at ? `ใช้ได้ถึง ${fmtThaiDay(lic.expires_at)}` : '';
    info.innerHTML = `แพ็กเกจ: <b>${esc(planLabel)}</b>${expLabel ? ` · ${esc(expLabel)}` : ''}`;
  }
  if ($('cart-pay')) renderPayment();
  if ($('move-submit')) $('move-submit').disabled = Boolean(lic.read_only);
}

function openLicenseDialog() {
  $('license-code').value = '';
  $('license-err').textContent = '';
  $('license-dialog').showModal();
  $('license-code').focus();
}
$('license-open').addEventListener('click', openLicenseDialog);
$('license-banner-redeem').addEventListener('click', openLicenseDialog);
$('license-cancel').addEventListener('click', () => $('license-dialog').close());
$('license-banner-check').addEventListener('click', async () => {
  try {
    const lic = await call('licenseCheck');
    renderLicense(lic);
    toast(lic.read_only ? 'สิทธิ์การใช้งานยังไม่เปิดใช้งาน' : 'ตรวจสอบสิทธิ์เรียบร้อย');
  } catch {}
});
$('license-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('license-submit');
  const code = $('license-code').value.trim();
  $('license-err').textContent = '';
  if (!code) return ($('license-err').textContent = 'กรุณากรอกรหัสต่ออายุ');
  btn.disabled = true;
  btn.textContent = 'กำลังเปิดใช้งาน…';
  try {
    const lic = await syncCall('licenseRedeem', code);
    renderLicense(lic);
    $('license-dialog').close();
    toast('ต่ออายุสิทธิ์การใช้งานเรียบร้อยแล้ว');
  } catch (err) {
    $('license-err').textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'เปิดใช้งาน';
  }
});

async function renderSyncSettings() {
  const cfg = await call('syncConfig');
  $('sync-connected').hidden = !cfg.connected;
  $('sync-shop').innerHTML = cfg.connected
    ? `สาขา <b>${esc(cfg.shop_label)}</b> (${esc(cfg.shop_code)}) · เครื่องที่ ${esc(cfg.device_no)}`
    : '';
  renderSyncStatus(await call('syncStatus'));
}

// ขั้น 1: username/password → รายชื่อสาขา · ขั้น 2: เลือกสาขา → เชื่อมต่อ
function resetSyncLogin() {
  $('sync-pass').value = '';
  $('sync-err').textContent = '';
  $('sync-shop-row').hidden = true;
  $('sync-back').hidden = true;
  $('sync-user').disabled = $('sync-pass').disabled = false;
  $('sync-connect').textContent = 'เข้าสู่ระบบ';
}
$('sync-back').addEventListener('click', resetSyncLogin);

function showLogin() {
  $('app-shell').hidden = true;
  $('login-screen').hidden = false;
  resetSyncLogin();
  $('sync-user').focus();
}

async function enterApp() {
  $('login-screen').hidden = true;
  $('app-shell').hidden = false;
  await refreshBrand();
  const [st, lic] = await Promise.all([call('syncStatus'), call('licenseStatus')]);
  renderSyncStatus(st);
  renderLicense(lic);
  await go('sell');
  $('sell-search').focus();
}

// ใช้ window.api ตรงๆ เพื่อแสดง error ใต้ฟอร์ม แทน toast
async function syncCall(fn, ...args) {
  const res = await window.api[fn](...args);
  if (!res.ok) throw new Error(res.error);
  return res.data;
}

async function connectShop(cred, shopCode, btn) {
  btn.textContent = 'กำลังเข้าใช้งาน…';
  const shop = await syncCall('syncConnect', { ...cred, shop_code: shopCode });
  toast(`เข้าใช้งานสาขา ${shop.name} แล้ว`);
  $('sync-pass').value = '';
  await enterApp();
}

$('sync-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('sync-connect');
  const cred = { username: $('sync-user').value.trim(), password: $('sync-pass').value };
  $('sync-err').textContent = '';
  if (!cred.username || !cred.password) return ($('sync-err').textContent = 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน');
  btn.disabled = true;
  try {
    let shopCode = $('sync-shop-select').value;
    if ($('sync-shop-row').hidden) {
      btn.textContent = 'กำลังเข้าสู่ระบบ…';
      const shops = await syncCall('syncShops', cred);
      if (!shops.length) throw new Error('ยังไม่มีสาขาในระบบ');
      // บัญชีสาขาเห็นสาขาเดียว → เชื่อมต่อทันที ไม่ต้องเลือก
      if (shops.length === 1) return await connectShop(cred, shops[0].code, btn);
      $('sync-shop-select').innerHTML = shops.map((s) => `<option value="${esc(s.code)}">${esc(s.name)} (${esc(s.code)})</option>`).join('');
      $('sync-shop-row').hidden = false;
      $('sync-back').hidden = false;
      $('sync-user').disabled = $('sync-pass').disabled = true;
      btn.textContent = 'เข้าใช้งานสาขานี้';
      $('sync-shop-select').focus();
    } else {
      await connectShop(cred, shopCode, btn);
    }
  } catch (err) {
    $('sync-err').textContent = err.message;
    btn.textContent = $('sync-shop-row').hidden ? 'เข้าสู่ระบบ' : 'เข้าใช้งานสาขานี้';
  } finally {
    btn.disabled = false;
  }
});
$('sync-now').addEventListener('click', () => call('syncNow').catch(() => {}));
$('sync-logout').addEventListener('click', async () => {
  const btn = $('sync-logout');
  btn.disabled = true;
  try {
    const [cfg, st] = await Promise.all([call('syncConfig'), call('syncStatus')]);
    const lines = [
      `ต้องการออกจากระบบสาขา ${cfg.shop_label || ''}?`,
      '',
      'ข้อมูลในเครื่องนี้จะถูกล้างเพื่อเปลี่ยนไปใช้งานสาขาอื่นได้',
    ];
    if (st.pending > 0) {
      lines.unshift(`⚠️ ยังมีข้อมูล ${st.pending} รายการที่ยังไม่ได้อัปเดตขึ้นระบบ แนะนำให้รอเชื่อมต่อเน็ตก่อนออกจากระบบ\n`);
    }
    if (!(await askConfirm({ title: 'ออกจากระบบ', message: lines.join('\n'), okText: 'ออกจากระบบ', danger: true }))) return;
    await call('syncLogout');
    cart = [];
    products = [];
    staff = [];
    localStorage.removeItem('sell_staff');
    localStorage.removeItem('move_person');
    $('sell-staff').value = '';
    $('move-person').value = '';
    $('sync-user').value = '';
    showLogin();
    toast('ออกจากระบบแล้ว');
  } catch {
  } finally {
    btn.disabled = false;
  }
});
call('syncStatus').then(renderSyncStatus);

// ---------- อัปเดตโปรแกรม ----------
let appVersion = '';
function renderUpdate(st) {
  const ready = st.state === 'ready';
  const btn = $('update-btn');
  btn.hidden = !ready;
  btn.innerHTML = ready ? `${icon('download')}<span>อัปเดต v${esc(st.version)}<br>กดเพื่อรีสตาร์ท</span>` : '';
  $('update-install').hidden = !ready;
  const text = {
    dev: 'พร้อมใช้งาน',
    idle: 'ยังไม่ได้ตรวจสอบ',
    checking: 'กำลังตรวจสอบ…',
    latest: 'เป็นเวอร์ชันล่าสุดแล้ว',
    downloading: `กำลังดาวน์โหลด v${st.version} · ${st.percent || 0}%`,
    ready: `พร้อมอัปเดตเป็น v${st.version}`,
    error: 'ตรวจสอบอัปเดตไม่สำเร็จ',
  }[st.state] || '';
  const checked = st.checked_at ? ` · ตรวจสอบล่าสุด ${new Date(st.checked_at).toLocaleString('th-TH')}` : '';
  $('update-detail').innerHTML = `เวอร์ชันปัจจุบัน <b>v${esc(appVersion)}</b> · ${esc(text)}${esc(checked)}`;
  $('update-check').disabled = st.state === 'dev' || st.state === 'checking' || st.state === 'downloading';
}

async function installUpdate() {
  const st = await call('updateStatus');
  if (st.state !== 'ready') return;
  if (!(await askConfirm({ title: `อัปเดตเป็น v${st.version}`, message: 'โปรแกรมจะรีสตาร์ทอัตโนมัติและข้อมูลเดิมจะไม่หาย', okText: 'อัปเดตเลย' }))) return;
  await call('updateInstall');
}
$('update-btn').addEventListener('click', () => installUpdate().catch(() => {}));
$('update-install').addEventListener('click', () => installUpdate().catch(() => {}));
$('update-check').addEventListener('click', () => call('updateCheck').then(renderUpdate).catch(() => {}));
window.api.onUpdateStatus(renderUpdate);

call('getVersion').then((v) => {
  appVersion = v;
  $('app-version').textContent = `v${v}`;
  $('login-version').textContent = `PackPOS v${v}`;
  return call('updateStatus').then(renderUpdate);
});
call('syncConfig').then((cfg) => (cfg.connected ? enterApp() : showLogin()));
