// La IA se va "nutriendo" de lo que las personas CONFIRMAN (no se entrena ningún modelo). Reglas que no se relajan:
//  - Lo aprendido solo SUGIERE. Nada se guarda en el inventario por lo aprendido: la persona siempre confirma.
//  - Los años nunca los inventa la IA: salen del catálogo validado, de lo que escribió la persona o (como sugerencia a
//    confirmar, "según tus piezas anteriores") de las piezas ya registradas. El estado A/B/C y los precios no se aprenden.
//  - Solo se aprende de piezas YA GUARDADAS por personas autorizadas (no de sugerencias rechazadas ni de borradores).
//    Los años que salieron del catálogo o de una sugerencia aprendida no cuentan como años nuevos (no se refuerzan solos).
//  - Una sola persona no puede "envenenar" lo aprendido: para proponer algo al catálogo hacen falta varias piezas, de más
//    de una persona y sin contradicciones; y aun así queda SIN VALIDAR hasta que Dirección lo valide.
//  - Privacidad: solo se guarda marca, modelo, años, tipo, color y conteos. Nada de fotos, nombres, correos ni SKU.
// Colecciones (solo el servidor las usa; cerradas al navegador en firestore.rules):
//  ia_modelos/{marca_modelo}  una memoria por modelo (se actualiza con UNA escritura al guardar una pieza)
//  ia_estado/resumen          UN documento chico: aciertos por día, modelos más comunes y cuántos modelos conoce
const crypto = require('crypto');
const { fb } = require('./firebase');
const piezas = require('../public/diseno/piezas.js');
const catalogo = require('./catalogo');
const almacen = require('./almacen');

const MODELOS = 'ia_modelos';
const ESTADO = 'ia_estado';
const RESUMEN = 'resumen';
const CAMPOS = ['tipo', 'lado', 'color', 'marca', 'modelo', 'anios'];
const NOMBRES = { tipo: 'la pieza', lado: 'el lado', color: 'el color', marca: 'la marca', modelo: 'el modelo', anios: 'los años sugeridos' };

// Umbrales (se pueden afinar aquí): para PROPONER al catálogo y para SUGERIR años en la captura
const PROMOVER = { piezas: 3, personas: 2, dominio: 0.8 };
const SUGERIR = { piezas: 2, dominio: 0.7 };
const CONFIABLE = { porcentaje: 90, casos: 30 };
const DIAS_PANEL = 30;
const DIAS_GUARDA = 35;
const VIGENCIA_MS = 10 * 60 * 1000;
const MAX_IDS = 30, MAX_RANGOS = 12, MAX_PERSONAS = 12, MAX_COLORES = 14, MAX_MODELOS_TOP = 80, MAX_PIEZA_EDAD = 24 * 60 * 60 * 1000;

const limpio = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max || 60);
const norm = s => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();
const hash8 = s => crypto.createHash('sha1').update('ia|' + s).digest('hex').slice(0, 8);
const hoyCDMX = (ms = Date.now()) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const rolDe = u => u && (u.rolReal || u.rol);

const modeloCompleto = (modelo, generacion) => (generacion && !catalogo.contiene(modelo, generacion) ? modelo + ' ' + generacion : modelo || '');
// Un modelo = una memoria. "Nissan" + "Versa NG" → nissan_versa_ng
function claveModelo(marca, modelo, generacion) {
  const m = norm(marca), mo = norm(modeloCompleto(modelo, generacion));
  return m && mo ? (m + ' ' + mo).replace(/ /g, '_').slice(0, 80) : '';
}
// Marca, modelo o generación: letras, números, espacios, punto, guion o diagonal; sin cadenas largas de dígitos (teléfonos)
const nombreSeguro = s => !s || (/^[\p{L}\p{N} .\-\/]{1,60}$/u.test(s) && !/\d{5,}|\d[ .\-]\d{2,}[ .\-]\d{2,}/.test(s));
const textoRango = (d, h) => (d === h ? String(d) : d + '-' + h);
const rangoValido = (d, h) => Number.isInteger(d) && Number.isInteger(h) && d >= 1950 && h <= new Date().getFullYear() + 2 && d <= h && h - d <= 40;
const frase = r => (r.desde === r.hasta ? String(r.desde) : r.desde + ' al ' + r.hasta);
const leerRango = k => { const m = /^(\d{4})(?:-(\d{4}))?$/.exec(k); return m ? { desde: Number(m[1]), hasta: Number(m[2] || m[1]) } : null; };

// ── Caché del servidor (cuota gratis): una lectura cada tanto, no una por captura ──
let cResumen = null;
const cModelos = new Map();
const olvidar = () => { cResumen = null; cModelos.clear(); };

async function leerResumen(fresco) {
  if (!fresco && cResumen && Date.now() - cResumen.ts < VIGENCIA_MS) return cResumen.doc;
  const doc = (await fb().obtener(ESTADO, RESUMEN).catch(() => null)) || {};
  cResumen = { ts: Date.now(), doc };
  return doc;
}
async function leerModelo(id) {
  const c = cModelos.get(id);
  if (c && Date.now() - c.ts < VIGENCIA_MS / 2) return c.doc;
  const doc = await fb().obtener(MODELOS, id).catch(() => null);
  cModelos.set(id, { ts: Date.now(), doc });
  return doc;
}

// ── Lo que dice la memoria de un modelo ──
const sumar = (m, k, tope) => {
  m[k] = (m[k] || 0) + 1;
  const llaves = Object.keys(m);
  if (llaves.length > tope) { const menor = llaves.sort((a, b) => m[a] - m[b])[0]; if (menor !== k) delete m[menor]; }
};
const masFrecuentes = (m, n) => Object.entries(m || {}).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, n).map(x => x[0]);

// El rango que más se repite y qué tan firme es
function dominante(d) {
  const lista = Object.entries(d.anios || {}).map(([k, v]) => Object.assign({ k }, v)).filter(x => leerRango(x.k));
  const total = lista.reduce((s, x) => s + x.n, 0);
  const top = lista.sort((a, b) => b.n - a.n || (a.k < b.k ? -1 : 1))[0];
  return top ? { rango: top.k, n: top.n, personas: (top.p || []).length, total, parte: top.n / total } : null;
}
// ¿Ya se puede proponer al catálogo? Varias piezas, más de una persona y sin contradicciones
const sePuedePromover = x => !!x && x.n >= PROMOVER.piezas && x.personas >= PROMOVER.personas && x.parte >= PROMOVER.dominio;
// ¿Ya se puede SUGERIR en la captura (siempre a confirmar)?
const sePuedeSugerir = x => !!x && x.n >= SUGERIR.piezas && x.parte >= SUGERIR.dominio && (x.n >= PROMOVER.piezas || x.personas >= 2);

// Sugerencia de años "según tus piezas anteriores". null si no hay base suficiente. Una sola lectura (con caché)
async function sugerirAnios(marca, modelo, generacion) {
  const id = claveModelo(marca, modelo, generacion);
  if (!id) return null;
  const d = await leerModelo(id);
  const x = d && dominante(d);
  if (!sePuedeSugerir(x)) return null;
  const r = leerRango(x.rango);
  return { desde: r.desde, hasta: r.hasta, texto: textoRango(r.desde, r.hasta), piezas: x.n,
    frase: 'Según tus piezas anteriores de este modelo: ' + frase(r) + ' (' + x.n + (x.n === 1 ? ' pieza' : ' piezas') + '). ¿Igual?' };
}

// Lo que más se captura de un modelo (para la carga rápida de stock; no se usa para llenar nada solo)
async function memoriaDe(marca, modelo, generacion) {
  const d = await leerModelo(claveModelo(marca, modelo, generacion));
  if (!d) return null;
  const x = dominante(d);
  return { vistas: d.vistas || 0, colores: masFrecuentes(d.colores, 3), tipos: masFrecuentes(d.tipos, 5), anios: x ? { texto: x.rango, piezas: x.n, personas: x.personas } : null };
}

// ── Aprender de una pieza ya guardada ──
// p: el documento de "productos" tal como quedó guardado. op: { deMemoria, sugeridas: { campo: valor } }
// Nunca truena: si algo falla, la pieza ya está guardada y simplemente no se aprende esta vez.
async function aprenderDeProducto(u, productoId, p, op = {}) {
  try { return await aprender(u, productoId, p, op); } catch (e) { console.error('aprendizaje:', e.message); return { aprendido: false, razon: 'error' }; }
}
async function aprender(u, productoId, p, op) {
  if (!u || !u.uid || !productoId || !p || !p.sku) return { aprendido: false, razon: 'sin pieza' };
  const ap = (Array.isArray(p.aplicaciones) ? p.aplicaciones : [])[0] || {};
  const marca = limpio(p.marca || ap.marca, 40), modelo = limpio(ap.modelo, 60), generacion = limpio(p.generacion, 30);
  // Solo se aprende de nombres que parecen marca/modelo: un texto libre (teléfono, correo, frase) no entra a la memoria
  const id = [marca, modelo, generacion].every(nombreSeguro) ? claveModelo(marca, modelo, generacion) : '';
  const tipo = piezas.tipoDe(p.tipoPieza);
  const color = piezas.COLORES.find(c => norm(c) === norm(p.color)) || '';
  const d0 = Number(ap.anioDesde), h0 = Number(ap.anioHasta);
  // Los años solo cuentan si los escribió la persona: no los del catálogo ni los que vinieron de una sugerencia aprendida
  const contarAnios = !p.catalogoId && !op.deMemoria && p.anioMemoria !== true && rangoValido(d0, h0);
  const rango = contarAnios ? textoRango(d0, h0) : '';
  const persona = hash8(u.uid), pieza = hash8(productoId), ahora = Date.now();
  let repetida = false, nuevo = false, promover = null;

  if (id) {
    await fb().escribir(MODELOS, id, actual => {
      repetida = false; nuevo = !actual; promover = null;
      const d = actual || { marca, modelo: modeloCompleto(modelo, generacion), generacion: '', vistas: 0, anios: {}, colores: {}, tipos: {}, personas: [], ids: [], propuestos: {}, creada: ahora };
      if ((d.ids || []).includes(pieza)) { repetida = true; return null; }
      d.vistas = (d.vistas || 0) + 1;
      d.ultima = ahora;
      d.personas = (d.personas || []).includes(persona) ? d.personas : (d.personas || []).concat(persona).slice(-MAX_PERSONAS);
      if (color) { d.colores = d.colores || {}; sumar(d.colores, color, MAX_COLORES); }
      if (tipo && tipo.prefijo !== 'OTR') { d.tipos = d.tipos || {}; sumar(d.tipos, tipo.prefijo, MAX_COLORES); }
      if (rango) {
        d.anios = d.anios || {};
        const r = d.anios[rango] || { n: 0, p: [] };
        r.n++;
        if (!r.p.includes(persona)) r.p = r.p.concat(persona).slice(-MAX_PERSONAS);
        d.anios[rango] = r;
        const llaves = Object.keys(d.anios);
        if (llaves.length > MAX_RANGOS) { const menor = llaves.filter(k => k !== rango).sort((a, b) => d.anios[a].n - d.anios[b].n)[0]; delete d.anios[menor]; }
      }
      d.ids = (d.ids || []).concat(pieza).slice(-MAX_IDS);
      const x = dominante(d);
      d.propuestos = d.propuestos || {};
      if (sePuedePromover(x) && !d.propuestos[x.rango]) {
        d.propuestos[x.rango] = ahora;
        promover = { rango: x.rango, n: x.n, personas: x.personas };
      }
      return d;
    });
    if (repetida) return { aprendido: false, razon: 'ya aprendida' };
    cModelos.delete(id);
  }

  // Una segunda escritura: el documento de resumen (aciertos por día, modelos más comunes, cuántos modelos conoce)
  const sug = op.sugeridas && typeof op.sugeridas === 'object' ? op.sugeridas : {};
  const dia = hoyCDMX(ahora);
  const final = { tipo: p.tipoPieza, lado: p.lado, color: p.color, marca: p.marca || ap.marca, modelo: ap.modelo, anios: rangoValido(d0, h0) ? textoRango(d0, h0) : '' };
  const iguales = { tipo: (a, b) => limpio(a) === limpio(b), anios: (a, b) => String(a).replace(/\s*(al|a|-)\s*/g, '-') === b };
  const aciertos = {};
  CAMPOS.forEach(k => {
    const s = limpio(sug[k], 60);
    if (!s) return;
    const acepto = k === 'modelo' ? [ap.modelo, modeloCompleto(ap.modelo, p.generacion)].some(m => norm(m) === norm(s))
      : (iguales[k] || ((a, b) => norm(a) === norm(b)))(s, final[k]);
    aciertos[k] = acepto ? 1 : 0;
  });
  await fb().escribir(ESTADO, RESUMEN, actual => {
    const r = actual || { nModelos: 0, tipos: {}, modelos: {}, dias: {} };
    r.tipos = r.tipos || {}; r.modelos = r.modelos || {}; r.dias = r.dias || {};
    if (tipo && tipo.prefijo !== 'OTR') r.tipos[tipo.prefijo] = (r.tipos[tipo.prefijo] || 0) + 1;
    if (id) {
      const m = r.modelos[id] || { m: marca + ' ' + modeloCompleto(modelo, generacion), n: 0 };
      m.n++;
      r.modelos[id] = m;
      const llaves = Object.keys(r.modelos);
      if (llaves.length > MAX_MODELOS_TOP) { const menor = llaves.filter(k => k !== id).sort((a, b) => r.modelos[a].n - r.modelos[b].n)[0]; delete r.modelos[menor]; }
      if (nuevo) r.nModelos = (r.nModelos || 0) + 1;
    }
    if (Object.keys(aciertos).length) {
      const hoy = r.dias[dia] || {};
      Object.entries(aciertos).forEach(([k, ok]) => { const c = hoy[k] || [0, 0]; hoy[k] = [c[0] + 1, c[1] + ok]; });
      r.dias[dia] = hoy;
    }
    const corte = hoyCDMX(ahora - DIAS_GUARDA * 86400000);
    Object.keys(r.dias).forEach(k => { if (k < corte) delete r.dias[k]; });
    r.actualizado = ahora;
    return r;
  });
  cResumen = null;

  if (promover) {
    // Si no se pudo dejar la propuesta (falla de red), se quita la marca para que se intente con la siguiente pieza
    await proponerAlCatalogo(marca, modelo, generacion, promover).catch(async e => {
      console.error('aprendizaje: catálogo', e.message);
      await fb().escribir(MODELOS, id, d => { if (!d || !d.propuestos || !d.propuestos[promover.rango]) return null; delete d.propuestos[promover.rango]; return d; }).catch(() => {});
    });
  }
  return { aprendido: true, nuevoModelo: nuevo, propuesto: !!promover };
}

// Deja la propuesta en el catálogo (sin validar). No toca lo que ya exista de ese modelo en años que se traslapan
async function proponerAlCatalogo(marca, modelo, generacion, x) {
  const r = leerRango(x.rango);
  const lista = await catalogo.leer();
  const mismo = v => v.activo !== false && catalogo.contiene(v.marca, marca) && catalogo.contiene(marca, v.marca) && catalogo.contiene(modelo, v.modelo) && catalogo.contiene(v.modelo, modelo);
  const evidencia = { piezas: x.n, personas: x.personas };
  const iguales = lista.filter(v => mismo(v) && v.anioDesde === r.desde && v.anioHasta === r.hasta);
  // Ya estaba propuesta con esos mismos años (por una captura): ahora tiene el respaldo de varias piezas y personas
  if (iguales.length) { const sinRespaldo = iguales.find(v => v.validado !== true && !v.evidencia); return sinRespaldo ? catalogo.anotarEvidencia(sinRespaldo.id, evidencia) : null; }
  // Solo estorba lo validado o lo que ya propuso la propia memoria: una propuesta suelta de una captura no debe callar lo aprendido
  if (lista.some(v => mismo(v) && (v.validado === true || v.origen === 'aprendido') && v.anioDesde && v.anioHasta && v.anioDesde <= r.hasta && v.anioHasta >= r.desde)) return null;
  return catalogo.proponer({ nombre: 'Aprendido de las piezas' }, { marca, modelo, generacion, anioDesde: r.desde, anioHasta: r.hasta, origen: 'aprendido',
    evidencia, notas: 'Aprendida de ' + x.n + ' piezas confirmadas por ' + x.personas + ' personas. Falta que Dirección la valide.' });
}

// ── Pistas para reconocer mejor la foto: lista corta, en texto, de lo más común de la tienda ──
async function pistas() {
  const r = await leerResumen().catch(() => ({}));
  const seguro = s => { s = String(s || ''); return /^[\p{L}\p{N} .\-]{1,32}$/u.test(s) && s.split(' ').length <= 5 && nombreSeguro(s) ? s : ''; };
  const modelos = Object.values(r.modelos || {}).filter(m => m && m.n >= 2).sort((a, b) => b.n - a.n).slice(0, 15).map(m => seguro(m.m)).filter(Boolean);
  const tipos = masFrecuentes(r.tipos, 6).map(k => piezas.tipoDe(k)).filter(t => t && t.prefijo !== 'OTR').map(t => t.prefijo + ' ' + t.nombre);
  if (!modelos.length && !tipos.length) return '';
  return 'Pista de esta tienda (solo orienta; si la foto no lo muestra con claridad NO lo pongas): ' +
    (modelos.length ? 'modelos más comunes: ' + modelos.join(', ') + '. ' : '') + (tipos.length ? 'piezas más comunes: ' + tipos.join(', ') + '.' : '');
}

// ── Panel "Cómo va la IA" (solo informativo, para Dirección) ──
function panelDe(r, hoy = Date.now()) {
  const desde = hoyCDMX(hoy - DIAS_PANEL * 86400000);
  const suma = {};
  Object.entries((r && r.dias) || {}).forEach(([dia, v]) => { if (dia >= desde) CAMPOS.forEach(k => { if (v[k]) { const c = suma[k] || [0, 0]; suma[k] = [c[0] + v[k][0], c[1] + v[k][1]]; } }); });
  const campos = CAMPOS.map(k => {
    const [s, a] = suma[k] || [0, 0];
    const pct = s ? Math.round(a * 100 / s) : null;
    return { campo: k, nombre: NOMBRES[k], sugeridas: s, aceptadas: a, corregidas: s - a, porcentaje: pct, confiable: s >= CONFIABLE.casos && pct >= CONFIABLE.porcentaje };
  });
  const con = campos.filter(c => c.sugeridas > 0);
  const bien = con.filter(c => c.confiable), falta = con.filter(c => !c.confiable);
  let texto;
  if (!con.length) texto = 'Todavía no hay casos: la IA va aprendiendo conforme el equipo confirma piezas con sugerencias.';
  else if (!falta.length && bien.length === con.length) texto = 'Ya es confiable en todo lo que sugiere (' + CONFIABLE.porcentaje + '% o más con ' + CONFIABLE.casos + ' casos o más). Aun así, cada dato se sigue confirmando.';
  else texto = (bien.length ? 'Ya es confiable en ' + bien.map(c => c.nombre).join(', ') + '. ' : 'Todavía no es confiable en nada. ') +
    'Todavía no en ' + falta.map(c => c.nombre + ' (' + (c.porcentaje || 0) + '%, ' + c.sugeridas + ' casos)').join(', ') + '. Es confiable con ' + CONFIABLE.porcentaje + '% o más y ' + CONFIABLE.casos + ' casos o más.';
  return { dias: DIAS_PANEL, modelos: (r && r.nModelos) || 0, campos, frase: texto };
}

// Freno por persona y memoria de piezas ya vistas (una persona autorizada no debe gastar lecturas repitiendo llamadas)
const usoPor = new Map(), yaVistas = new Map();
const LIMITE_MIN = 40;
function pasaFreno(uid) {
  const ahora = Date.now(), c = usoPor.get(uid);
  if (!c || ahora - c.t > 60000) { if (usoPor.size > 500) usoPor.clear(); usoPor.set(uid, { t: ahora, n: 1 }); return true; }
  return ++c.n <= LIMITE_MIN;
}

// ── Entradas de la API (api/pepito.js): devuelven { status, json } ──
async function atender(u, cuerpo) {
  const accion = cuerpo && cuerpo.accion;
  if (accion === 'ia_resumen') {
    if (rolDe(u) !== 'admin') return { status: 403, json: { error: 'Solo Dirección ve cómo va la IA.' } };
    return { status: 200, json: panelDe(await leerResumen(true)) };
  }
  if (!almacen.puede(u)) return { status: 403, json: { error: 'Tu rol no puede recibir piezas.' } };
  if (!pasaFreno(u.uid)) return { status: 429, json: { error: 'Muchas consultas seguidas. Espera un minuto.' } };
  if (accion === 'ia_anios') {
    const s = await sugerirAnios(limpio(cuerpo.marca, 40), limpio(cuerpo.modelo, 60), limpio(cuerpo.generacion, 30)).catch(() => null);
    return { status: 200, json: { sugerencia: s } };
  }
  if (accion === 'aprender') {
    const id = String(cuerpo.productoId || '');
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return { status: 400, json: { error: 'Pieza no válida.' } };
    if (yaVistas.has(id) && Date.now() - yaVistas.get(id) < MAX_PIEZA_EDAD) return { status: 200, json: { aprendido: false, razon: 'ya aprendida' } };
    // Se aprende de lo que de verdad quedó guardado y lo guardó esta misma persona, hace poco: no de lo que diga la app
    const p = await fb().obtener('productos', id).catch(() => null);
    if (!p || !p.sku || p.recibidoPorUid !== u.uid || !(Date.now() - Number(p.recibidoEn || 0) < MAX_PIEZA_EDAD)) return { status: 200, json: { aprendido: false } };
    const sug = {};
    CAMPOS.forEach(k => { const v = cuerpo.sugeridas && cuerpo.sugeridas[k]; if (typeof v === 'string' && v.trim()) sug[k] = v; });
    const r = await aprenderDeProducto(u, id, p, { sugeridas: sug });
    if (r.aprendido || r.razon === 'ya aprendida') { if (yaVistas.size > 2000) yaVistas.clear(); yaVistas.set(id, Date.now()); }
    return { status: 200, json: r };
  }
  return { status: 400, json: { error: 'Acción no válida.' } };
}

module.exports = { MODELOS, ESTADO, RESUMEN, PROMOVER, SUGERIR, CONFIABLE, claveModelo, sugerirAnios, memoriaDe, aprenderDeProducto, pistas, panelDe, leerResumen, atender, olvidar: () => { olvidar(); usoPor.clear(); yaVistas.clear(); } };
