// Conexión con Mercado Libre: cuál es la cuenta activa, la ÚNICA renovación del token (la usan api/ml.js y el
// importador de ventas) y las llamadas a la API de ML con reintentos.
//   ml_tokens/{mlUserId}      llaves de cada cuenta (solo servidor)
//   ml_tokens/_cuenta_activa  cuenta activa; "desde" = momento del último cambio de cuenta. Va en ml_tokens porque las
//                             reglas de Firestore (los dos niveles) ya la tienen cerrada al navegador
//   config/ml_global          copia para la pantalla (el servidor la corrige si no coincide)
const crypto = require('crypto');
const { fb } = require('./firebase');

const API = 'https://api.mercadolibre.com';
const CUENTA = '_cuenta_activa';
const MARGEN = 5 * 60000;     // se renueva 5 minutos antes de vencer
const CANDADO = 30000;        // cuánto dura apartada una renovación
const PLAZO_ML = 12000;       // espera máxima por llamada a Mercado Libre
// Ajustes que las pruebas acortan
const ritmo = { paso: 500, espera: 20000, reintento: 700, guardado: [0, 300, 1000, 2500] };

const appId = () => process.env.ML_APP_ID || '6541042886481524';
const secreto = () => String(process.env.ML_SECRET_KEY || '').trim();
const dormir = ms => new Promise(r => setTimeout(r, ms));
const msDe = v => (!v ? 0 : v.toMillis ? v.toMillis() : v.toDate ? v.toDate().getTime() : v._seconds ? v._seconds * 1000 : v instanceof Date ? v.getTime() : typeof v === 'number' ? v : (Date.parse(v) || 0));
const tieneToken = d => !!(d && (d.access_token || d.refresh_token));
const vigente = (d, margen) => !!(d && d.access_token) && msDe(d.expires_at) > Date.now() + margen;

const NO_CONECTADO = 'Mercado Libre no está conectado en el gestor (módulo Mercado Libre → Conectar ML).';
const RECONECTAR = 'La conexión con Mercado Libre se cayó. Dirección tiene que volver a conectarla en el módulo Mercado Libre.';
const noConectado = () => Object.assign(new Error(NO_CONECTADO), { sinConexion: true, reconectar: true });
const caida = () => Object.assign(new Error(RECONECTAR), { reconectar: true });
const pasajero = (mensaje, status) => Object.assign(new Error(mensaje || 'Mercado Libre no contestó. Inténtalo de nuevo en unos minutos.'), { pasajero: true, status });

const leerToken = id => fb().obtener('ml_tokens', String(id));

// ── Renovación ──────────────────────────────────────────────────────────────
const enCurso = new Map();     // id -> promesa: una sola renovación a la vez en este proceso
const pendientes = new Map();  // id -> { base, campos }: token ya renovado que no se pudo guardar

// Guarda SOLO los campos del token, y solo si el documento sigue con el refresh_token que se gastó (si alguien
// volvió a conectar la cuenta mientras tanto, lo suyo manda). Regresa el documento nuevo ajeno, o null.
async function escribirTokens(id, base, campos) {
  let ajeno = null;
  await fb().modificar('ml_tokens', id, d => {
    ajeno = null;
    if (d.refresh_token === base || d.refresh_token === campos.refresh_token) return campos;
    ajeno = d;
    return null;
  });
  return ajeno;
}

async function guardarPendiente(id) {
  const p = pendientes.get(id);
  if (!p) return;
  try {
    await escribirTokens(id, p.base, p.campos);
    pendientes.delete(id);
    console.log('ML: se guardó el token que había quedado pendiente de', id);
  } catch (e) {
    console.error('ML: el token renovado sigue sin guardarse:', e.message);
  }
}

const soltar = (id, yo) => fb().modificar('ml_tokens', id, d => (d.renovando && d.renovando.por === yo ? { renovando: null } : null)).catch(() => {});

async function pedirToken(cuerpo) {
  for (let intento = 0; ; intento++) {
    let r, j;
    try {
      r = await fetch(API + '/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(cuerpo),
        signal: AbortSignal.timeout(PLAZO_ML)
      });
      j = await r.json().catch(() => ({}));
    } catch (e) {
      return { ok: false, status: 0, j: {} };
    }
    // 429: Mercado Libre no llegó a usar el refresh_token, se puede repetir
    if (r.status === 429 && intento < 2) { await dormir(ritmo.reintento * (intento + 1)); continue; }
    return { ok: !!(r.ok && j && j.access_token), status: r.status, j: j || {} };
  }
}

async function canjear(id, doc, base, yo, fallido) {
  const sirveTodavia = () => (vigente(doc, 0) && doc.access_token !== fallido ? doc.access_token : null);
  if (!secreto()) {
    await soltar(id, yo);
    if (sirveTodavia()) return sirveTodavia();
    throw new Error('El token de Mercado Libre venció y falta la variable ML_SECRET_KEY en Vercel para renovarlo.');
  }
  const { ok, status, j } = await pedirToken({ grant_type: 'refresh_token', client_id: appId(), client_secret: secreto(), refresh_token: doc.refresh_token });
  if (!ok) {
    if (j.error === 'invalid_grant') {
      const ahora = await leerToken(id).catch(() => null);
      if (ahora && ahora.refresh_token !== base && vigente(ahora, 0) && ahora.access_token !== fallido) return ahora.access_token;
      console.error('ML: el refresh_token ya no sirve para', id);
      await fb().modificar('ml_tokens', id, d => (d.refresh_token === base ? { reconectar: true, renovando: null } : null)).catch(e => console.error('ML: no se pudo marcar', e.message));
      if (sirveTodavia()) return sirveTodavia();
      throw caida();
    }
    await soltar(id, yo);
    console.error('ML: no se renovó el token:', status, j.error || '');
    if (sirveTodavia()) return sirveTodavia();
    if (/invalid_client|unauthorized_client|unauthorized_application/.test(j.error || '')) {
      throw new Error('Mercado Libre rechazó la aplicación (' + j.error + '). Hay que revisar ML_APP_ID y ML_SECRET_KEY en Vercel y la aplicación en Mercado Libre Developers.');
    }
    throw pasajero('Mercado Libre no pudo renovar la conexión ahora (' + (status || 'sin respuesta') + '). Inténtalo de nuevo en unos minutos.', status);
  }

  const campos = {
    access_token: j.access_token,
    refresh_token: j.refresh_token || doc.refresh_token,
    expires_at: new Date(Date.now() + (Number(j.expires_in) || 21600) * 1000),
    updated_at: new Date(),
    renovando: null,
    reconectar: false
  };
  for (let i = 0; i < ritmo.guardado.length; i++) {
    await dormir(ritmo.guardado[i]);
    try {
      const ajeno = await escribirTokens(id, base, campos);
      pendientes.delete(id);
      return ajeno && vigente(ajeno, 0) ? ajeno.access_token : campos.access_token;
    } catch (e) {
      console.error('ML: no se pudo guardar el token renovado (intento ' + (i + 1) + '):', e.message);
    }
  }
  // No se pierde: queda en memoria y se vuelve a intentar guardar en la siguiente llamada
  pendientes.set(id, { base, campos });
  return campos.access_token;
}

async function renovarSiHaceFalta(id, fallido) {
  await guardarPendiente(id);
  const sirve = d => vigente(d, MARGEN) && d.access_token !== fallido;
  // Lo pendiente de guardar vale más que lo guardado, mientras nadie haya vuelto a conectar
  const conPendiente = d => { const p = pendientes.get(id); return p && d && d.refresh_token === p.base ? Object.assign({}, d, p.campos) : d; };
  const primero = conPendiente(await leerToken(id));
  if (!tieneToken(primero)) throw noConectado();
  if (sirve(primero)) return primero.access_token;

  const yo = crypto.randomBytes(8).toString('hex');
  const limite = Date.now() + ritmo.espera;
  for (;;) {
    let leido = null, cambios = null;
    try {
      cambios = await fb().modificar('ml_tokens', id, d => {
        leido = d;
        const x = conPendiente(d);
        if (sirve(x) || !x.refresh_token) return null;
        if (d.renovando && d.renovando.por !== yo && d.renovando.hasta > Date.now()) return null;
        return { renovando: { por: yo, hasta: Date.now() + CANDADO } };
      });
    } catch (e) {
      if (vigente(primero, 0) && primero.access_token !== fallido) return primero.access_token;
      if (Date.now() > limite) throw pasajero('No se pudo leer la conexión con Mercado Libre (' + e.message + ').');
      await dormir(ritmo.paso);
      continue;
    }
    if (!leido) throw noConectado();
    const actual = conPendiente(leido);
    if (cambios) return canjear(id, actual, leido.refresh_token, yo, fallido);
    if (sirve(actual)) return actual.access_token; // otro ya renovó: se usa el suyo
    if (!actual.refresh_token) {
      if (vigente(actual, 0) && actual.access_token !== fallido) return actual.access_token;
      throw caida();
    }
    // Otro está renovando: si el token todavía sirve se usa; si no, se espera su resultado
    if (vigente(actual, 30000) && actual.access_token !== fallido) return actual.access_token;
    if (Date.now() > limite) throw pasajero('Se está renovando la conexión con Mercado Libre. Inténtalo de nuevo en un minuto.');
    await dormir(ritmo.paso);
  }
}

// Token vigente de una cuenta. "fallido": un token que ML ya rechazó con 401 y no se debe volver a entregar.
async function tokenDe(mlUserId, { fallido } = {}) {
  const id = String(mlUserId);
  while (enCurso.has(id)) {
    const t = await enCurso.get(id);
    if (t !== fallido) return t;
    if (enCurso.has(id)) await dormir(ritmo.paso);
  }
  const p = renovarSiHaceFalta(id, fallido).finally(() => enCurso.delete(id));
  enCurso.set(id, p);
  return p;
}

// ── Cuenta activa ───────────────────────────────────────────────────────────
const leerCuenta = () => fb().obtener('ml_tokens', CUENTA);
const guardarCuenta = datos => fb().guardar('ml_tokens', CUENTA, datos);
// Anota desde cuándo se importa, solo si la cuenta activa sigue siendo esa: false si cambió mientras tanto
async function marcarDesde(mlUserId, desde) {
  return !!(await fb().modificar('ml_tokens', CUENTA, d => (d.mlUserId === mlUserId ? { desde, fecha: new Date(desde) } : null)));
}

// La cuenta que fijó el servidor, o la que usa hoy la pantalla (config/ml_global), nunca se cambia sola por otra: si se
// cayó, se pide reconectar. Solo cuando los datos anteriores no dicen cuál es, se ordenan las cuentas guardadas:
// primero las sanas, la del último importe y la usada más recientemente.
async function candidatas() {
  const servidor = await leerCuenta();
  if (servidor && servidor.mlUserId) return { fija: true, ids: [String(servidor.mlUserId)], servidor };
  const [global, cfg, todos] = await Promise.all([fb().obtener('config', 'ml_global'), fb().obtener('config', 'ml_importacion'), fb().leerColeccion('ml_tokens')]);
  const guardadas = todos.filter(t => /^\d{1,20}$/.test(t.id) && tieneToken(t));
  const dePantalla = global && global.activo !== false && guardadas.find(t => t.id === String(global.mlUserId));
  const es = t => (cfg && String(cfg.mlUserId) === t.id ? 0 : 1);
  const ids = (dePantalla ? [dePantalla] : guardadas.sort((a, b) => (a.reconectar ? 1 : 0) - (b.reconectar ? 1 : 0) ||
    es(a) - es(b) || msDe(b.updated_at) - msDe(a.updated_at) || a.id.localeCompare(b.id))).map(t => t.id);
  return { fija: false, ids, servidor: null, cfg, global };
}

async function cuentaActiva() {
  return (await candidatas()).ids[0] || null;
}

// La copia que lee la pantalla
async function copiarAPantalla(mlUserId, extra) {
  const previo = (await fb().obtener('config', 'ml_global')) || {};
  if (!extra && String(previo.mlUserId) === String(mlUserId) && previo.activo === true) return;
  await fb().guardar('config', 'ml_global', Object.assign({}, previo, { mlUserId: String(mlUserId), activo: true }, extra || {}));
}

async function fijar(mlUserId, c) {
  const antes = (c.cfg && c.cfg.mlUserId) || (c.global && c.global.mlUserId);
  // Si no es la cuenta de la que se venía importando, sus ventas se traen desde ahora y no 30 días atrás
  const desde = antes && String(antes) !== mlUserId ? Date.now() : 0;
  if (!(await fb().crear('ml_tokens', CUENTA, { mlUserId, desde, fecha: new Date() }))) return;
  await copiarAPantalla(mlUserId).catch(e => console.error('ML: config/ml_global', e.message));
}

// Token de la cuenta activa: { token, mlUserId, desde }
async function tokenActivo() {
  const c = await candidatas();
  if (!c.ids.length) throw noConectado();
  let primerError = null;
  for (const id of c.ids) {
    let token;
    try {
      token = await tokenDe(id);
    } catch (e) {
      if (c.fija || !e.reconectar) throw e;
      primerError = primerError || e;
      continue; // solo sin cuenta fijada: se prueba la siguiente en vez de cortar la conexión
    }
    if (!c.fija) {
      await fijar(id, c).catch(e => console.error('ML: no se pudo fijar la cuenta activa', e.message));
      c.servidor = await leerCuenta().catch(() => null);
    }
    return { token, mlUserId: id, desde: (c.servidor && String(c.servidor.mlUserId) === id && c.servidor.desde) || 0 };
  }
  throw primerError;
}

// ── Llamadas a la API ───────────────────────────────────────────────────────
// sesion = { token, mlUserId } (de tokenActivo). Ante 401 renueva una vez; ante 429 o fallas de ML, reintenta.
// "renovar: false": un 401 sale como error de esa consulta, sin gastar el refresh_token ni dar la conexión por caída
async function pedir(ruta, sesion, { metodo = 'GET', cuerpo, limite = Date.now() + 45000, intentos = 3, renovar = true } = {}) {
  let renovado = false;
  for (let intento = 1; ; intento++) {
    const usado = sesion.token;
    const resta = limite - Date.now();
    if (resta <= 200) throw pasajero('Mercado Libre tardó demasiado en contestar.');
    let r = null, fallo = null;
    try {
      const op = { method: metodo, headers: { Authorization: 'Bearer ' + usado, Accept: 'application/json' }, signal: AbortSignal.timeout(Math.min(PLAZO_ML, resta)) };
      if (cuerpo) { op.headers['Content-Type'] = 'application/json'; op.body = JSON.stringify(cuerpo); }
      r = await fetch(API + ruta, op);
    } catch (e) { fallo = e; }
    if (r && r.ok) {
      try { return await r.json(); } catch (e) { fallo = e; r = null; }
    }
    if (r && r.status === 401 && renovar) {
      if (renovado) throw caida();
      renovado = true;
      sesion.token = await tokenDe(sesion.mlUserId, { fallido: usado });
      intento--;
      continue;
    }
    const status = r ? r.status : 0;
    // Un cambio (PUT) que no se sabe si llegó no se repite; con 429 no llegó
    const repetible = status === 429 || (metodo === 'GET' && (!r || status >= 500));
    if (repetible && intento < intentos) {
      const pide = Number(r && r.headers && r.headers.get && r.headers.get('retry-after')) * 1000;
      const pausa = Math.min(pide > 0 ? pide : ritmo.reintento * intento * intento, 5000);
      if (Date.now() + pausa < limite) { await dormir(pausa); continue; }
    }
    if (!r) throw pasajero('No se pudo hablar con Mercado Libre' + (fallo ? ' (' + fallo.message + ')' : '') + '.');
    let texto = '';
    try { texto = r.text ? await r.text() : JSON.stringify(await r.json()); } catch (e) { /* sin cuerpo */ }
    let data = null;
    try { data = JSON.parse(texto); } catch (e) { /* no es JSON */ }
    throw Object.assign(new Error('Mercado Libre contestó ' + status + ' en ' + ruta.split('?')[0] + (texto ? ': ' + texto.slice(0, 160) : '')), { status, data });
  }
}

module.exports = {
  API, MARGEN, ritmo, appId, secreto, msDe, tieneToken, vigente, leerToken, caida, noConectado,
  tokenDe, candidatas, cuentaActiva, leerCuenta, guardarCuenta, marcarDesde, copiarAPantalla, tokenActivo, pedir, pedirToken,
  // Para las pruebas: olvida lo que quedó en memoria
  reiniciar() { enCurso.clear(); pendientes.clear(); }
};
