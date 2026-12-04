// Pruebas de la conexión con Mercado Libre sin red ni Firebase real: Mercado Libre simulado (refresh token de un solo
// uso) y una base en memoria que, como Firestore, rechaza undefined. Correr con: node --test mcp/ml.test.js
process.env.TZ = 'America/Mexico_City';
process.env.ML_SECRET_KEY = 'secreto-de-prueba';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { usar } = require('./firebase');
const ml = require('./mltoken');
const importador = require('./mercadolibre');
const handler = require('../api/ml');
const publicaciones = require('./mlpublicaciones');

Object.assign(ml.ritmo, { paso: 5, espera: 600, reintento: 2, guardado: [0, 2, 4, 6] });
console.log = () => {};
console.error = () => {};

const APP = '6541042886481524';
const dormir = n => new Promise(r => setTimeout(r, n));

function revisar(v, ruta) {
  if (v === undefined) throw new Error('Cannot use "undefined" as a Firestore value (found in field "' + ruta + '")');
  if (v && typeof v === 'object' && !(v instanceof Date)) Object.entries(v).forEach(([k, x]) => revisar(x, ruta ? ruta + '.' + k : k));
}

function base() {
  const cols = {};
  const col = c => (cols[c] = cols[c] || new Map());
  const copia = d => structuredClone(d);
  let n = 0;
  const b = {
    cols, col,
    fallaEscritura: null, // (coleccion, id) => true para simular que no se puede guardar
    revisaFalla(c, id) { if (this.fallaEscritura && this.fallaEscritura(c, id)) throw new Error('UNAVAILABLE: simulado'); },
    async leerColeccion(c) { return [...col(c)].map(([id, d]) => Object.assign({ id }, copia(d))); },
    async buscarIgual(c, k, v) { return [...col(c)].map(([id, d]) => Object.assign({ id }, copia(d))).filter(d => k.split('.').reduce((o, x) => (o == null ? undefined : o[x]), d) === v); },
    async obtener(c, id) { await dormir(1); const d = col(c).get(String(id)); return d ? copia(d) : null; },
    async guardar(c, id, d) { revisar(d, ''); this.revisaFalla(c, id); col(c).set(id, copia(d)); },
    async agregar(c, d) { revisar(d, ''); const id = 'n' + (++n); col(c).set(id, copia(d)); return id; },
    async actualizar(c, id, k) { revisar(k, ''); this.revisaFalla(c, id); if (!col(c).has(id)) throw new Error('NOT_FOUND'); Object.assign(col(c).get(id), copia(k)); },
    async borrar(c, id) { col(c).delete(id); },
    async crear(c, id, d) { revisar(d, ''); if (col(c).has(id)) return false; col(c).set(id, copia(d)); return true; },
    async modificar(c, id, fn) {
      await dormir(1);
      const d = col(c).get(id);
      const k = d ? fn(copia(d)) : null;
      if (k) { revisar(k, ''); this.revisaFalla(c, id); Object.assign(d, copia(k)); }
      return k || null;
    },
    async tomar(c, id) { const d = col(c).get(id); col(c).delete(id); return d || null; },
    async reservar() { return true; },
    async anteriores(c, k, v) { return (await this.leerColeccion(c)).filter(d => d[k] < v); },
    marcaTiempo() { return new Date(); },
    sesiones: { dir: 'u-dir', alm: 'u-alm', ven: 'u-ven', dir2: 'u-dir2' },
    async verificarIdToken(t) { if (!this.sesiones[t]) throw new Error('mala'); return { uid: this.sesiones[t], email: t + '@maya' }; },
    async perfil(uid) { return { 'u-dir': { rol: 'admin' }, 'u-dir2': { rol: 'admin' }, 'u-alm': { rol: 'almacen' }, 'u-ven': { rol: 'vendedor' } }[uid] || null; },
    async cuentaCreada() { return 0; },
    async ultimo() { return null; }
  };
  return b;
}

// Mercado Libre simulado
function mercado() {
  const m = {
    cuentas: new Map(), codigos: new Map(), llamadas: [], gen: 0,
    reglas: [], // (url, op) => respuesta | undefined
    demoraToken: 5,
    cuenta(id, { items = [], ordenes = [] } = {}) {
      const c = { id, refresh: 'R-' + id + '-0', accesos: new Set(['A-' + id + '-0']), items, ordenes };
      m.cuentas.set(id, c);
      return c;
    },
    emitir(c) {
      m.gen++;
      c.refresh = 'R-' + c.id + '-' + m.gen;
      const a = 'A-' + c.id + '-' + m.gen;
      c.accesos.add(a);
      return { access_token: a, refresh_token: c.refresh, expires_in: 21600, user_id: Number(c.id) };
    },
    renovaciones: () => m.llamadas.filter(l => l.cuerpo && l.cuerpo.grant_type === 'refresh_token').length
  };
  const r = (status, j) => ({ ok: status < 300, status, json: async () => structuredClone(j), text: async () => JSON.stringify(j) });
  m.r = r;
  m.fetch = async (url, op = {}) => {
    const u = new URL(url);
    const cuerpo = u.pathname === '/oauth/token' ? Object.fromEntries(new URLSearchParams(op.body)) : null;
    m.llamadas.push({ url: u.pathname + u.search, cuerpo, op });
    for (const regla of m.reglas) { const x = await regla(u, op, cuerpo); if (x) return x; }
    if (cuerpo) {
      await dormir(m.demoraToken);
      if (cuerpo.grant_type === 'refresh_token') {
        const c = [...m.cuentas.values()].find(x => x.refresh === cuerpo.refresh_token);
        return c ? r(200, m.emitir(c)) : r(400, { error: 'invalid_grant', status: 400 });
      }
      const id = m.codigos.get(cuerpo.code);
      m.codigos.delete(cuerpo.code);
      return id ? r(200, m.emitir(m.cuentas.get(id))) : r(400, { error: 'invalid_grant', status: 400 });
    }
    const t = String(op.headers.Authorization).slice(7);
    const c = [...m.cuentas.values()].find(x => x.accesos.has(t));
    if (!c) return r(401, { message: 'invalid access token' });
    if (u.pathname === '/users/me') return r(200, { id: Number(c.id), nickname: 'TIENDA' + c.id });
    if (/^\/users\/\d+\/items\/search$/.test(u.pathname)) {
      assert.equal(u.pathname.split('/')[2], c.id, 'se piden las publicaciones del dueño del token');
      const st = u.searchParams.get('status');
      const todos = c.items.filter(i => i.status === st).map(i => i.id);
      if (u.searchParams.get('search_type') === 'scan') {
        assert.equal(u.searchParams.get('offset'), null, 'scan va sin offset');
        const desde = Number(u.searchParams.get('scroll_id') || 0);
        const lote = todos.slice(desde, desde + 100);
        return r(200, { results: lote, scroll_id: lote.length ? String(desde + 100) : null, paging: { total: todos.length } });
      }
      const o = Number(u.searchParams.get('offset') || 0);
      if (o >= 1000) return r(400, { message: 'offset' });
      return r(200, { results: todos.slice(o, o + 100), paging: { total: todos.length } });
    }
    if (u.pathname === '/items/bulk' || u.pathname === '/items') {
      const ids = u.searchParams.get('ids').split(',');
      assert.ok(ids.length <= 20);
      return r(200, ids.map(id => {
        const item = c.items.find(i => i.id === id);
        return u.pathname === '/items' ? { code: item ? 200 : 404, body: item } : item ? { id, status_code: 200, body: item } : { id, status_code: 404, error: 'not_found' };
      }));
    }
    if (u.pathname === '/orders/search') return r(200, { results: c.ordenes.filter(o => !u.searchParams.get('order.date_created.from') || Date.parse(o.date_created) >= Date.parse(u.searchParams.get('order.date_created.from'))), paging: { total: c.ordenes.length } });
    const o = /^\/orders\/(\d+)$/.exec(u.pathname);
    if (o) { const x = c.ordenes.find(q => String(q.id) === o[1]); return x ? r(200, x) : r(404, {}); }
    if (op.method === 'PUT') return r(200, JSON.parse(op.body));
    return r(404, {});
  };
  return m;
}

const publicas = (n, st = 'active', pre = 'MLM') => Array.from({ length: n }, (_, i) => ({ id: pre + (1000 + i), title: 'Pieza ' + i, price: 100, available_quantity: 1, status: st, permalink: 'https://x/' + i, thumbnail: '' }));
const orden = (id, cuando, extra) => Object.assign({ id, status: 'paid', date_created: new Date(cuando).toISOString(), total_amount: 116, buyer: { nickname: 'C' }, order_items: [{ item: { id: 'MLM1', title: 'Faro' }, quantity: 1, unit_price: 116 }], shipping: null }, extra);

let db, m, original;
beforeEach(() => {
  db = base(); usar(db); m = mercado(); ml.reiniciar();
  original = global.fetch; global.fetch = m.fetch;
});
afterEach(() => { global.fetch = original; });

const HORA = 3600000;
// Como queda guardado hoy: un token en ml_tokens y (casi siempre) config/ml_global
function conectada(id, { vence = HORA, global = true, extra, datos } = {}) {
  const c = m.cuentas.get(id) || m.cuenta(id, datos);
  db.col('ml_tokens').set(id, Object.assign({ access_token: 'A-' + id + '-0', refresh_token: c.refresh, expires_at: new Date(Date.now() + vence), created_at: new Date(1000), updated_at: new Date(1000) }, extra));
  if (global) db.col('config').set('ml_global', { mlUserId: id, activo: true, conectadoEn: new Date(1) });
  return c;
}

async function llamar(params, { sesion = 'dir', post = false } = {}) {
  const res = { codigo: 0, cuerpo: null, status(c) { this.codigo = c; return this; }, json(j) { this.cuerpo = j; return this; } };
  await handler({ method: post ? 'POST' : 'GET', query: post ? {} : params, body: post ? params : undefined, headers: sesion ? { authorization: 'Bearer ' + sesion } : {} }, res);
  return res;
}

// ── A) Renovación ──
test('el importador renueva un token vencido, lo guarda y conserva los demás campos', async () => {
  conectada('111', { vence: -1000, extra: { nickname: 'VIEJA', otro: 7 } });
  const r = await importador.tokenValido();
  const d = db.col('ml_tokens').get('111');
  assert.equal(r.mlUserId, '111');
  assert.equal(d.access_token, r.token);
  assert.equal(d.refresh_token, m.cuentas.get('111').refresh);
  assert.equal(d.otro, 7);
  assert.equal(d.nickname, 'VIEJA');
  assert.ok(!('id' in d));
  assert.ok(d.expires_at.getTime() > Date.now() + 5 * HORA);
  assert.equal(d.renovando, null);
});

test('renueva con margen antes de vencer', async () => {
  conectada('111', { vence: 2 * 60000 });
  await ml.tokenDe('111');
  assert.equal(m.renovaciones(), 1);
});

test('muchas peticiones a la vez en dos instancias: una sola renovación y todas reciben el mismo token', async () => {
  conectada('111', { vence: -1000 });
  m.demoraToken = 40;
  delete require.cache[require.resolve('./mltoken')];
  const otra = require('./mltoken');
  assert.notEqual(otra, ml);
  Object.assign(otra.ritmo, ml.ritmo);
  require.cache[require.resolve('./mltoken')].exports = ml;
  const tokens = await Promise.all([...Array(5)].flatMap(() => [ml.tokenDe('111'), otra.tokenDe('111')]));
  assert.equal(m.renovaciones(), 1);
  assert.equal(new Set(tokens).size, 1);
});

test('si guardar falla un momento, reintenta', async () => {
  conectada('111', { vence: -1000 });
  let n = 0;
  db.fallaEscritura = c => c === 'ml_tokens' && ++n > 1 && n < 4; // la 1a escritura es el candado
  await ml.tokenDe('111');
  assert.equal(db.col('ml_tokens').get('111').refresh_token, m.cuentas.get('111').refresh);
});

test('si no se puede guardar, el token no se pierde: se usa y se guarda en la siguiente llamada', async () => {
  conectada('111', { vence: -1000 });
  let n = 0;
  db.fallaEscritura = c => c === 'ml_tokens' && ++n > 1;
  const t = await ml.tokenDe('111');
  assert.ok(m.cuentas.get('111').accesos.has(t));
  assert.equal(db.col('ml_tokens').get('111').refresh_token, 'R-111-0', 'sin guardar');
  assert.equal(await ml.tokenDe('111'), t);
  assert.equal(m.renovaciones(), 1);
  db.fallaEscritura = null;
  assert.equal(await ml.tokenDe('111'), t);
  assert.equal(db.col('ml_tokens').get('111').refresh_token, m.cuentas.get('111').refresh);
});

test('un candado abandonado caduca', async () => {
  conectada('111', { vence: -1000, extra: { renovando: { por: 'muerto', hasta: Date.now() - 1 } } });
  assert.ok(await ml.tokenDe('111'));
});

test('con otro renovando y el token todavía útil, no espera ni gasta el refresh token', async () => {
  conectada('111', { vence: 2 * 60000, extra: { renovando: { por: 'otro', hasta: Date.now() + 20000 } } });
  assert.equal(await ml.tokenDe('111'), 'A-111-0');
  assert.equal(m.renovaciones(), 0);
});

test('refresh token inválido: reconectar, visible en cuenta, inventario y órdenes', async () => {
  conectada('111', { vence: -1000, extra: { refresh_token: 'gastado' } });
  for (const action of ['inventory', 'ordenes']) {
    const r = await llamar({ action, v: '2' });
    assert.equal(r.codigo, 401);
    assert.equal(r.cuerpo.error, 'token_expired');
  }
  assert.equal(db.col('ml_tokens').get('111').reconectar, true);
  assert.equal((await llamar({ action: 'cuenta' })).cuerpo.necesitaReconectar, true);
  await assert.rejects(importador.importar(), /volver a conectarla/);
});

test('falla pasajera al renovar: usa el token si aún sirve; si no, error que NO pide reconectar', async () => {
  conectada('111', { vence: 60000 });
  m.reglas.push((u, op, c) => (c ? m.r(500, {}) : undefined));
  assert.equal(await ml.tokenDe('111'), 'A-111-0');
  db.col('ml_tokens').get('111').expires_at = new Date(0);
  const r = await llamar({ action: 'ordenes' });
  assert.equal(r.codigo, 502);
  assert.notEqual(r.cuerpo.error, 'token_expired');
  assert.ok(!db.col('ml_tokens').get('111').reconectar);
  assert.equal(db.col('ml_tokens').get('111').renovando, null, 'suelta el candado');
});

test('llaves de la aplicación mal (invalid_client): lo dice, sin pedir reconectar', async () => {
  conectada('111', { vence: -1 });
  m.reglas.push((u, op, c) => (c ? m.r(400, { error: 'invalid_client' }) : undefined));
  const r = await llamar({ action: 'ordenes' });
  assert.notEqual(r.cuerpo.error, 'token_expired');
  assert.match(r.cuerpo.error, /ML_SECRET_KEY/);
});

test('un 400 cualquiera de ML no se reporta como token vencido', async () => {
  conectada('111');
  m.reglas.push(u => (u.pathname === '/orders/search' ? m.r(400, { message: 'parámetro malo' }) : undefined));
  const r = await llamar({ action: 'ordenes' });
  assert.equal(r.codigo, 502);
  assert.equal(r.cuerpo.error, 'parámetro malo');
});

test('401 con token que parecía vigente: renueva una vez y sigue; si no se puede, reconectar', async () => {
  const c = conectada('111');
  c.accesos.delete('A-111-0');
  assert.equal((await llamar({ action: 'ordenes' })).codigo, 200);
  assert.equal(m.renovaciones(), 1);
  c.accesos.clear(); c.refresh = 'revocado';
  const r = await llamar({ action: 'ordenes' });
  assert.equal(r.codigo, 401);
  assert.equal(r.cuerpo.error, 'token_expired');
});

test('429: reintenta; si no cede, lo explica', async () => {
  conectada('111');
  let n = 0;
  m.reglas.push(u => (u.pathname === '/orders/search' && ++n < 3 ? m.r(429, {}) : undefined));
  assert.equal((await llamar({ action: 'ordenes' })).codigo, 200);
  n = -100;
  assert.equal((await llamar({ action: 'ordenes' })).codigo, 429);
});

// ── B) Seguridad ──
test('sin sesión o sin ser Dirección no se puede conectar ni pedir el enlace', async () => {
  for (const action of ['login-url', 'exchange', 'confirmar-cuenta', 'cancelar-cuenta', 'cuenta', 'inventory']) {
    assert.equal((await llamar({ action, code: 'x' }, { sesion: null, post: true })).codigo, 401, action);
  }
  for (const sesion of ['alm', 'ven']) for (const action of ['login-url', 'exchange', 'confirmar-cuenta']) {
    assert.equal((await llamar({ action }, { sesion, post: true })).codigo, 403, action);
  }
  assert.equal((await llamar({ action: 'exchange', code: 'x', state: 'y' })).codigo, 405);
  assert.equal(m.llamadas.length, 0);
});

const permiso = async (sesion = 'dir') => new URL((await llamar({ action: 'login-url' }, { sesion })).cuerpo.loginUrl);
const autorizar = id => { const code = 'TG-' + id + '-' + Math.random(); m.codigos.set(code, id); return code; };
const canjear = (code, state, sesion = 'dir') => llamar({ action: 'exchange', code, state }, { sesion, post: true });

test('el enlace lleva state, redirect fijo y sirve una sola vez; state inválido, ajeno o vencido no llega a ML', async () => {
  conectada('111');
  const url = await permiso();
  assert.equal(url.searchParams.get('redirect_uri'), 'https://gestor-maya.vercel.app/callback');
  assert.equal(url.searchParams.get('client_id'), APP);
  const state = url.searchParams.get('state');
  const [nonce, exp, firma] = state.split('.');
  for (const malo of ['', 'abc', nonce + '.' + (Number(exp) + 1) + '.' + firma, nonce + '.' + exp + '.' + '0'.repeat(40)]) {
    const r = await canjear(autorizar('111'), malo);
    assert.equal(r.codigo, 400, malo);
    assert.match(r.cuerpo.error, /ya no es válido/);
  }
  assert.equal((await canjear(autorizar('111'), state, 'dir2')).codigo, 400, 'de otra persona');
  assert.equal(m.llamadas.length, 0);
  const bien = await canjear(autorizar('111'), state);
  assert.equal(bien.codigo, 200);
  assert.equal(bien.cuerpo.success, true);
  assert.equal((await canjear(autorizar('111'), state)).codigo, 400, 'repetido');
  // vencido
  const otro = (await permiso()).searchParams.get('state');
  const ahora = Date.now;
  Date.now = () => ahora() + HORA;
  try { assert.equal((await canjear(autorizar('111'), otro)).codigo, 400); } finally { Date.now = ahora; }
});

test('un state fabricado escribiendo en la base (reglas abiertas) no sirve sin la firma', async () => {
  const nonce = 'a'.repeat(32), exp = Date.now() + 1000;
  db.col('ml_tokens').set('_estado_' + nonce, { uid: 'u-dir', exp });
  assert.equal((await canjear('x', nonce + '.' + exp + '.' + 'b'.repeat(40))).codigo, 400);
});

test('reconectar la misma cuenta: queda sana, sin pedir confirmación y sin tocar importe ni copia', async () => {
  conectada('111', { vence: -1, extra: { refresh_token: 'gastado', reconectar: true } });
  const marca = new Date(Date.now() - 2 * 86400000);
  db.col('config').set('ml_importacion', { mlUserId: '111', ultimaOrden: marca, importadas: 4 });
  db.col('ml_productos').set('MLM1', { id: 'MLM1' });
  const r = await canjear(autorizar('111'), (await permiso()).searchParams.get('state'));
  assert.equal(r.cuerpo.success, true);
  assert.equal(db.col('ml_tokens').get('111').reconectar, false);
  assert.equal(db.col('ml_tokens').get('_cuenta_activa').desde, 0);
  assert.equal(db.col('config').get('ml_importacion').ultimaOrden.getTime(), marca.getTime());
  assert.equal(db.col('ml_productos').size, 1);
});

test('primera conexión sin nada guardado: queda activa directo', async () => {
  m.cuenta('111');
  const r = await canjear(autorizar('111'), (await permiso()).searchParams.get('state'));
  assert.equal(r.cuerpo.success, true);
  assert.equal(db.col('ml_tokens').get('_cuenta_activa').mlUserId, '111');
  assert.equal(db.col('config').get('ml_global').activo, true);
});

test('code vencido: error claro y la conexión anterior sigue', async () => {
  conectada('111');
  const r = await canjear('TG-nada', (await permiso()).searchParams.get('state'));
  assert.match(r.cuerpo.error, /venció o ya se usó/);
  assert.equal((await llamar({ action: 'ordenes' })).codigo, 200);
});

// ── C) Cambio de cuenta ──
test('otra cuenta: no se activa hasta confirmar; cancelar deja todo igual', async () => {
  conectada('111');
  m.cuenta('222');
  db.col('ml_productos').set('MLM1', { id: 'MLM1' });
  const r = await canjear(autorizar('222'), (await permiso()).searchParams.get('state'));
  assert.equal(r.cuerpo.requiereConfirmacion, true);
  assert.equal(r.cuerpo.anterior.mlUserId, '111');
  assert.equal(r.cuerpo.nickname, 'TIENDA222');
  assert.ok(!JSON.stringify(r.cuerpo).includes('A-222'), 'sin llaves en la respuesta');
  assert.equal((await llamar({ action: 'cuenta' })).cuerpo.mlUserId, '111');
  assert.equal((await importador.tokenValido()).mlUserId, '111');
  assert.equal(db.col('ml_productos').size, 1);
  const datos = { mlUserId: '222', confirmacion: r.cuerpo.confirmacion };
  assert.equal((await llamar(Object.assign({ action: 'confirmar-cuenta' }, datos), { sesion: 'dir2', post: true })).codigo, 400);
  assert.equal((await llamar(Object.assign({ action: 'cancelar-cuenta' }, datos), { post: true })).codigo, 200);
  assert.ok(!db.col('ml_tokens').has('222'));
  assert.equal((await llamar(Object.assign({ action: 'confirmar-cuenta' }, datos), { post: true })).codigo, 400);
});

test('cambio confirmado: cuenta activa, copia limpia, ventas conservadas e importa solo desde el cambio', async () => {
  const ayer = Date.now() - 86400000;
  conectada('111', { datos: { items: publicas(2), ordenes: [orden(1, ayer)] } });
  await importador.importar();
  assert.equal(db.col('ventas').size, 1);
  const nueva = m.cuenta('222', { items: publicas(3, 'active', 'MLM2'), ordenes: [orden(2, ayer)] });
  for (const [c, id] of [['ml_productos', 'MLM1000'], ['config', 'ml_firmas'], ['config', 'ml_ultima_sync']]) db.col(c).set(id, { x: 1 });
  const antes = Date.now();
  const p = (await canjear(autorizar('222'), (await permiso()).searchParams.get('state'))).cuerpo;
  const r = await llamar({ action: 'confirmar-cuenta', mlUserId: '222', confirmacion: p.confirmacion }, { post: true });
  assert.equal(r.codigo, 200);
  assert.equal(db.col('config').get('ml_global').mlUserId, '222');
  assert.ok(db.col('ml_tokens').get('_cuenta_activa').desde >= antes);
  assert.equal(db.col('ml_productos').size, 0);
  assert.ok(!db.col('config').has('ml_firmas') && !db.col('config').has('ml_ultima_sync'));
  assert.equal(db.col('ventas').size, 1, 'las ventas registradas siguen');
  assert.ok(db.col('ml_tokens').has('111'), 'no se borran las llaves anteriores');
  const imp = await importador.importar();
  assert.equal(imp.importadas.length, 0, 'no entran órdenes anteriores al cambio');
  assert.ok(Date.parse(imp.desde) >= antes);
  nueva.ordenes.push(orden(3, Date.now() + 5));
  assert.equal((await importador.importar()).importadas.length, 1);
  assert.ok(Date.parse((await importador.importar()).desde) >= antes, 'la mirada de 7 días no pasa del cambio');
  // Pestaña vieja: pide con el ID anterior y recibe la cuenta activa
  const inv = await llamar({ action: 'inventory', mlUserId: '111', v: '2' });
  assert.equal(inv.cuerpo.mlUserId, '222');
  assert.equal(inv.cuerpo.count, 3);
  assert.equal((await llamar({ action: 'sync', mlUserId: '111', itemId: 'MLM1000', price: 5 }, { post: true })).codigo, 409);
  assert.equal((await llamar({ action: 'sync', mlUserId: '222', itemId: 'MLM1000', price: 5 }, { post: true })).codigo, 200);
  // Notificaciones
  assert.equal((await importador.notificacion({ topic: 'orders_v2', resource: '/orders/1', user_id: 111 })).ignorada, true);
  assert.equal((await importador.notificacion({ topic: 'orders_v2', resource: '/orders/2', user_id: 222 })).motivo, 'anterior al cambio de cuenta');
  assert.equal((await importador.notificacion({ topic: 'orders_v2', resource: '/orders/3', user_id: 222, application_id: 999 })).motivo, 'otra aplicación');
  // Alguien altera la copia de pantalla: el servidor no le hace caso y la corrige
  db.col('config').get('ml_global').mlUserId = '111';
  assert.equal((await llamar({ action: 'cuenta' })).cuerpo.mlUserId, '222');
  assert.equal(db.col('config').get('ml_global').mlUserId, '222');
});

test('al publicar: con la conexión actual todo sigue igual, sin hacer nada', async () => {
  conectada('111', { vence: -1000, datos: { items: publicas(2), ordenes: [orden(1, Date.now() - 20 * 86400000)] } });
  db.col('config').set('ml_importacion', { mlUserId: '111', ultimaOrden: new Date(Date.now() - 25 * 86400000), importadas: 2 });
  const r = await importador.importar();
  assert.equal(r.importadas.length, 1);
  assert.equal(db.col('ml_tokens').get('_cuenta_activa').mlUserId, '111');
  assert.equal(db.col('ml_tokens').get('_cuenta_activa').desde, 0);
  assert.equal((await llamar({ action: 'inventory', mlUserId: '111' })).cuerpo.count, 2, 'pantalla anterior');
});

test('sin ml_global y con varias cuentas: la del último importe', async () => {
  conectada('111', { global: false });
  conectada('222', { global: false, extra: { updated_at: new Date() } });
  db.col('config').set('ml_importacion', { mlUserId: '111', ultimaOrden: new Date() });
  assert.equal((await importador.tokenValido()).mlUserId, '111');
});

test('sin ml_global ni importe: la usada más recientemente', async () => {
  conectada('111', { global: false });
  conectada('222', { global: false, extra: { updated_at: new Date() } });
  assert.equal((await importador.tokenValido()).mlUserId, '222');
});

test('si la de la pantalla (ml_global) está caída, no se cambia sola a otra cuenta guardada: pide reconectar', async () => {
  conectada('111', { global: false });
  conectada('222', { vence: -1, extra: { refresh_token: 'muerto' } });
  await assert.rejects(importador.importar(), /volver a conectarla/);
  await assert.rejects(importador.importar(), /volver a conectarla/);
  assert.ok(!db.col('ml_tokens').has('_cuenta_activa'));
  assert.equal(db.col('config').get('ml_global').mlUserId, '222');
  assert.equal((await llamar({ action: 'cuenta' })).cuerpo.mlUserId, '222');
});

test('sin ml_global, la del último importe está muerta y hay otra viva: usa la viva e importa desde ahora', async () => {
  conectada('111', { global: false, datos: { ordenes: [orden(1, Date.now() - 86400000)] } });
  conectada('222', { global: false, vence: -1, extra: { refresh_token: 'muerto' } });
  db.col('config').set('ml_importacion', { mlUserId: '222', ultimaOrden: new Date() });
  const antes = Date.now();
  const r = await importador.importar();
  assert.equal(db.col('ml_tokens').get('_cuenta_activa').mlUserId, '111');
  assert.equal(r.importadas.length, 0);
  assert.ok(Date.parse(r.desde) >= antes);
});

test('falla pasajera nunca provoca cambiar de cuenta; ya fijada, tampoco si se cae', async () => {
  conectada('111', { global: false });
  conectada('222', { vence: -1 });
  m.reglas.push((u, op, c) => (c ? m.r(503, {}) : undefined));
  await assert.rejects(ml.tokenActivo(), /503/);
  assert.ok(!db.col('ml_tokens').has('_cuenta_activa'));
  m.reglas.length = 0;
  await ml.tokenActivo();
  assert.equal(db.col('ml_tokens').get('_cuenta_activa').mlUserId, '222');
  Object.assign(db.col('ml_tokens').get('222'), { expires_at: new Date(0), refresh_token: 'muerto' });
  await assert.rejects(ml.tokenActivo(), /volver a conectarla/);
});

test('sin conexión: lo dice', async () => {
  await assert.rejects(importador.importar(), /no está conectado/);
  assert.equal((await llamar({ action: 'cuenta' })).cuerpo.conectado, false);
});

test('notificación: contesta cuando el token ya quedó guardado', async () => {
  const c = conectada('111', { vence: -1, datos: { ordenes: [orden(5, Date.now())] } });
  m.demoraToken = 30;
  const r = await llamar({ topic: 'orders_v2', resource: '/orders/5', user_id: 111 }, { sesion: null, post: true });
  assert.equal(r.codigo, 200);
  assert.equal(db.col('ml_tokens').get('111').refresh_token, c.refresh);
  await dormir(80);
  assert.equal(db.col('ventas').size, 1);
});

// ── D) Publicaciones ──
const inventario = (extra = { v: '2' }) => llamar(Object.assign({ action: 'inventory' }, extra));

test('usa /items/bulk y no el anterior', async () => {
  conectada('111', { datos: { items: [...publicas(45), ...publicas(5, 'paused', 'MLMP')] } });
  const r = await inventario();
  assert.equal(r.cuerpo.count, 50);
  assert.equal(r.cuerpo.incompleta, false);
  assert.ok(m.llamadas.every(l => !l.url.startsWith('/items?')));
});

test('si el endpoint nuevo falla, respalda con el anterior', async () => {
  conectada('111', { datos: { items: publicas(25) } });
  m.reglas.push(u => (u.pathname === '/items/bulk' ? m.r(404, {}) : undefined));
  const r = await inventario();
  assert.equal(r.cuerpo.count, 25);
  assert.equal(r.cuerpo.incompleta, false);
});

test('acepta las formas de respuesta conocidas y descarta errores', () => {
  const b = { id: 'MLM1', title: 't', available_quantity: 0 };
  assert.equal(publicaciones.leerLote([{ status_code: 200, body: { id: 'MLM1', title: 't' } }]).size, 0, 'sin existencia no se guarda en cero');
  for (const forma of [[{ id: 'MLM1', status_code: 200, body: b }], [{ code: 200, body: b }], [{ body: b }], [b], { results: [{ status_code: 200, body: b }] }]) {
    assert.equal(publicaciones.leerLote(forma).size, 1, JSON.stringify(forma));
  }
  for (const mala of [[{ id: 'MLM1', status_code: 404, error: 'x' }], [{ code: 403, body: { message: 'no' } }], [{}], [{ body: {} }], null, {}]) {
    assert.equal(publicaciones.leerLote(mala).size, 0, JSON.stringify(mala));
  }
});

test('un lote que falla en los dos: incompleta; la pantalla anterior recibe error', async () => {
  conectada('111', { datos: { items: publicas(45) } });
  m.reglas.push(u => (u.searchParams.get('ids') && u.searchParams.get('ids').includes('MLM1021') ? m.r(500, {}) : undefined));
  const r = await inventario();
  assert.equal(r.codigo, 200);
  assert.equal(r.cuerpo.incompleta, true);
  assert.equal(r.cuerpo.count, 25);
  const vieja = await inventario({});
  assert.equal(vieja.codigo, 502);
  assert.ok(vieja.cuerpo.error && !vieja.cuerpo.items);
});

test('429 pasajero en lotes: reintenta y queda completa', async () => {
  conectada('111', { datos: { items: publicas(45) } });
  let n = 0;
  m.reglas.push(u => (u.pathname === '/items/bulk' && n++ < 2 ? m.r(429, {}) : undefined));
  const r = await inventario();
  assert.equal(r.cuerpo.count, 45);
  assert.equal(r.cuerpo.incompleta, false);
});

test('falla una página o la lista de pausadas: incompleta; falla todo: error', async () => {
  conectada('111', { datos: { items: [...publicas(150), ...publicas(5, 'paused', 'MLMP')] } });
  m.reglas.push(u => (u.searchParams.get('offset') === '100' ? m.r(500, {}) : undefined));
  assert.equal((await inventario()).cuerpo.incompleta, true);
  m.reglas.length = 0;
  m.reglas.push(u => (u.searchParams.get('status') === 'paused' ? m.r(500, {}) : undefined));
  const r = await inventario();
  assert.equal(r.cuerpo.incompleta, true);
  assert.equal(r.cuerpo.count, 150);
  m.reglas.length = 0;
  m.reglas.push(u => (u.pathname.endsWith('/items/search') ? m.r(500, {}) : undefined));
  assert.equal((await inventario()).codigo, 502);
});

test('más de 1000: search_type=scan trae todas', async () => {
  conectada('111', { datos: { items: [...publicas(2350), ...publicas(1200, 'paused', 'MLMP')] } });
  const r = await inventario();
  assert.equal(r.cuerpo.count, 3550);
  assert.equal(r.cuerpo.incompleta, false);
});

test('si scan falla: primeras 1000 y marcada incompleta', async () => {
  conectada('111', { datos: { items: publicas(1300) } });
  m.reglas.push(u => (u.searchParams.get('search_type') ? m.r(400, {}) : undefined));
  const r = await inventario();
  assert.equal(r.cuerpo.count, 1000);
  assert.equal(r.cuerpo.incompleta, true);
});

test('se acaba el tiempo: incompleta antes de los 60 s', async () => {
  conectada('111', { datos: { items: publicas(400) } });
  m.reglas.push(async u => { if (u.pathname === '/items/bulk') await dormir(120); });
  const sesion = await ml.tokenActivo();
  const r = await publicaciones.leerInventario(sesion, { plazo: 500 });
  assert.equal(r.incompleta, true);
  assert.ok(r.crudos.length < 400);
});

// ── Casos adicionales ──
test('el navegador no alcanza la cuenta activa ni los permisos: todo lo del servidor va en colecciones cerradas', async () => {
  conectada('111');
  await ml.tokenActivo();
  await canjear(autorizar('111'), (await permiso()).searchParams.get('state'));
  await permiso();
  const reglas = require('fs').readFileSync(require('path').join(__dirname, '..', 'firestore.rules'), 'utf8');
  const nuevas = Object.keys(db.cols).filter(c => /^ml_/.test(c) && c !== 'ml_productos');
  assert.deepEqual(nuevas, ['ml_tokens']);
  assert.match(reglas, /'ml_tokens'/);
});

test('si borran las llaves de la cuenta activa, no se brinca a otra: pide reconectar', async () => {
  conectada('222', { global: false });
  conectada('111');
  await ml.tokenActivo();
  db.col('ml_tokens').delete('111');
  await assert.rejects(ml.tokenActivo(), e => e.reconectar === true);
  const e = (await llamar({ action: 'cuenta' })).cuerpo;
  assert.equal(e.mlUserId, '111');
  assert.equal(e.necesitaReconectar, true);
  const r = await canjear(autorizar('111'), (await permiso()).searchParams.get('state'));
  assert.equal(r.cuerpo.success, true);
  assert.equal((await ml.tokenActivo()).mlUserId, '111');
});

test('un importe que coincide con el cambio de cuenta no regresa la cuenta anterior', async () => {
  conectada('111', { datos: { ordenes: [orden(1, Date.now() - 86400000)] } });
  m.cuenta('222');
  await ml.tokenActivo();
  const obtener = db.obtener.bind(db);
  let hecho = false;
  db.obtener = async (c, id) => {
    // El cambio se confirma entre que el importador toma la cuenta y lee su marca
    if (!hecho && c === 'config' && id === 'ml_importacion') {
      hecho = true;
      db.col('ml_tokens').set('_cuenta_activa', { mlUserId: '222', desde: Date.now() });
      db.col('config').set('ml_importacion', { mlUserId: '222', ultimaOrden: new Date() });
    }
    return obtener(c, id);
  };
  const r = await importador.importar();
  assert.equal(r.importadas.length, 0);
  assert.equal(db.col('ml_tokens').get('_cuenta_activa').mlUserId, '222');
  assert.equal(db.col('config').get('ml_importacion').mlUserId, '222');
});

test('limpieza de permisos viejos: no toca las llaves', async () => {
  conectada('111');
  db.col('ml_tokens').set('_estado_viejo', { uid: 'u-dir', exp: 1 });
  await permiso();
  await dormir(20);
  assert.ok(!db.col('ml_tokens').has('_estado_viejo'));
  assert.ok(db.col('ml_tokens').has('111'));
});

test('lista sin total de Mercado Libre: incompleta, no se borra', async () => {
  conectada('111', { datos: { items: publicas(150) } });
  m.reglas.push(u => (u.pathname.endsWith('/items/search') ? m.r(200, { results: publicas(100).map(i => i.id) }) : undefined));
  assert.equal((await inventario()).cuerpo.incompleta, true);
});

// ── Revisión ──
test('un 401 en el detalle no gasta el refresh token ni da la conexión por caída', async () => {
  conectada('111', { datos: { items: publicas(100) } });
  m.reglas.push(u => (u.pathname === '/items/bulk' ? m.r(401, { message: 'no' }) : undefined));
  let r = await inventario();
  assert.equal(r.cuerpo.count, 100);
  assert.equal(r.cuerpo.incompleta, false);
  m.reglas.push(u => (u.pathname === '/items' ? m.r(401, { message: 'no' }) : undefined));
  r = await inventario();
  assert.equal(r.codigo, 502);
  assert.notEqual(r.cuerpo.error, 'token_expired');
  assert.equal(m.renovaciones(), 0);
  assert.ok(!db.col('ml_tokens').get('111').reconectar);
});

test('un aviso sin sesión sobre una orden ajena (401) no provoca renovaciones', async () => {
  conectada('111');
  m.reglas.push(u => (u.pathname === '/orders/999' ? m.r(401, {}) : undefined));
  for (let i = 0; i < 3; i++) await llamar({ topic: 'orders_v2', resource: '/orders/999' }, { sesion: null, post: true });
  assert.equal(m.renovaciones(), 0);
});

test('si scan ignorara el filtro de estado se recorre completo; si no termina, queda incompleta', async () => {
  const activas = publicas(1500), cerradas = publicas(2500, 'closed', 'MLMC');
  const c = conectada('111', { datos: { items: [...cerradas, ...activas] } });
  const todos = c.items.map(i => i.id);
  m.reglas.push(u => {
    if (!u.searchParams.get('search_type')) return undefined;
    const d = Number(u.searchParams.get('scroll_id') || 0);
    const lote = todos.slice(d, d + 100);
    return m.r(200, { results: lote, scroll_id: lote.length ? String(d + 100) : null });
  });
  const r = await inventario();
  assert.equal(r.cuerpo.incompleta, false);
  assert.equal(r.cuerpo.count, 1500);
  m.reglas.length = 0;
  m.reglas.push(u => (u.searchParams.get('search_type') ? m.r(200, { results: activas.map(i => i.id), scroll_id: 'siempre' }) : undefined));
  assert.equal((await inventario()).cuerpo.incompleta, true);
});

test('al cambiar de cuenta no se borra lo que otro equipo sincronice de la cuenta nueva mientras tanto', async () => {
  conectada('111');
  m.cuenta('222');
  db.col('ml_productos').set('MLM1', { id: 'MLM1' });
  const p = (await canjear(autorizar('222'), (await permiso()).searchParams.get('state'))).cuerpo;
  const guardar = db.guardar.bind(db);
  db.guardar = async (c, id, d) => {
    await guardar(c, id, d);
    if (id === '_cuenta_activa' && d.mlUserId === '222') {
      db.col('ml_productos').set('MLM2', { id: 'MLM2' });
      db.col('config').set('ml_firmas', { cuenta: '222', firmas: { MLM2: 'x' } });
    }
  };
  const r = await llamar({ action: 'confirmar-cuenta', mlUserId: '222', confirmacion: p.confirmacion }, { post: true });
  assert.equal(r.codigo, 200);
  assert.deepEqual([...db.col('ml_productos').keys()], ['MLM2']);
  assert.ok(!db.col('config').has('ml_firmas'), 'la siguiente sincronización compara contra lo guardado');
});

test('sin llaves ni marca del importador, config/ml_global basta para pedir confirmación', async () => {
  db.col('config').set('ml_global', { mlUserId: '111', activo: true });
  m.cuenta('222');
  const r = await canjear(autorizar('222'), (await permiso()).searchParams.get('state'));
  assert.equal(r.cuerpo.requiereConfirmacion, true);
  assert.equal(r.cuerpo.anterior.mlUserId, '111');
});

// Como queda en producción: fechas como Timestamp de Firestore
test('datos como los guarda Firestore (Timestamp) y sin variables nuevas', async () => {
  const ts = ms => ({ _seconds: Math.floor(ms / 1000), _nanoseconds: 0 });
  conectada('111', { extra: { expires_at: ts(Date.now() + HORA), updated_at: ts(1000) } });
  assert.equal((await ml.tokenActivo()).token, 'A-111-0');
  assert.equal(m.renovaciones(), 0);
  db.col('ml_tokens').get('111').expires_at = ts(Date.now() - 1000);
  assert.notEqual((await ml.tokenActivo()).token, 'A-111-0');
  assert.equal(m.renovaciones(), 1);
});

test('sin órdenes nuevas, la revisión no vuelve a leer todas las ventas (cuota de Firebase)', async t => {
  conectada('111');
  const { fb } = require('./firebase');
  const real = fb().leerColeccion;
  let lecturas = 0;
  fb().leerColeccion = function (nombre) { if (nombre === 'ventas') lecturas++; return real.apply(this, arguments); };
  t.after(() => { fb().leerColeccion = real; });
  const lista = [orden(901, Date.now() - HORA)];
  m.reglas.push(u => (u.pathname === '/orders/search' ? m.r(200, { results: lista, paging: { total: lista.length } }) : undefined));
  assert.equal((await importador.importar()).importadas.length, 1);
  assert.equal((await importador.importar()).importadas.length, 0);
  assert.equal((await importador.importar()).importadas.length, 0);
  assert.equal(lecturas, 1);
  lista.push(orden(902, Date.now()));
  assert.equal((await importador.importar()).importadas.length, 1);
  assert.equal(lecturas, 2);
  assert.equal([...db.col('ventas').values()].filter(v => v.mlOrderId).length, 2);
});
