// Checador de entradas y salidas. TODO se decide aquí, en el servidor: la hora es la del servidor y el teléfono nunca
// escribe asistencias. Colecciones (cerradas al navegador en firestore.rules; además cada una va firmada):
//   checador_ajustes/general     configuración, quién administra, teléfonos ligados y enlaces de pantalla
//   checador_dias/{AAAA-MM-DD}   los registros de ese día (cada uno firmado y encadenado al anterior)
//   checador_meses/{AAAA-MM}     por cuál versión va cada día: delata un día borrado o regresado a una copia vieja
//   checador_personas/{uid}      su historial corto, sus últimas ubicaciones, el gesto pendiente e intentos rechazados
//   checador_fotos/{huella}      la foto de cada entrada y salida (su huella va firmada en el registro); caducan solas
// Cuida la cuota gratis de Firebase: solo lee documentos sueltos por fecha, nunca colecciones del checador completas.
const crypto = require('crypto');
const { fb } = require('./firebase');
const F = require('./checador-firma');
const FOTO = require('./checador-foto');
const { esRetransmision } = require('./checador-redes');

const ZONA = 'America/Mexico_City';
const AJUSTES = 'checador_ajustes', DIAS = 'checador_dias', MESES = 'checador_meses', PERSONAS = 'checador_personas';
const TIPOS = ['entrada', 'comida_sale', 'comida_regresa', 'salida'];
const NOMBRE_TIPO = { entrada: 'entrada', comida_sale: 'salida a comer', comida_regresa: 'regreso de comer', salida: 'salida', justificante: 'justificante' };
const MAX_DIAS = 62;
const MAX_INTENTOS_CODIGO = 8;
const MAX_FOTOS_DIA = 8; // envíos con foto por persona al día (normalmente son 2): nadie puede llenar la base a propósito
const MAX_RECHAZOS = 10; // intentos rechazados que se anotan cada 10 minutos
const MAX_FALLAS = 5; // fallas que solo reporta el aparato: van en su propia cuenta
const MAX_PRUEBAS = 5, MAX_PRUEBAS_DIA = 20; // "Probar mi conexión": cada 10 minutos y al día, por persona
// Computadora fija: precisión que se le acepta (peor que la de un teléfono: no tiene GPS), margen extra sobre el radio,
// cambios de wifi al día y cada cuánto se vuelve a anotar el mismo problema
const PC_PRECISION = 200, PC_MARGEN = 100, PC_CAMBIOS_DIA = 4, PC_REPETIR = 12 * 3600000;
const FALLAS_APARATO = ['permiso_ubicacion', 'sin_ubicacion', 'permiso_camara', 'sin_camara']; // fallas que solo ve el aparato
const PRINCIPAL = 'principal', MAX_OFICINAS = 8, MAX_REDES = 6;
// La salida solo depende del teléfono de cada quien: el código de pantalla (otro aparato) nunca se le pide
const pideCodigo = (c, tipo) => !!c.requiere.qr && tipo !== 'salida';

let reloj = () => Date.now();
const usarReloj = fn => { reloj = fn || (() => Date.now()); };

const falla = (status, mensaje, motivo, extra) => Object.assign(new Error(mensaje), { status, motivo: motivo || '' }, extra || {});
const copia = v => JSON.parse(JSON.stringify(v));
// Solo texto y números: lo que alguien meta por fuera en la base (un objeto raro) no debe tronar la pantalla
// (sin caracteres de control ni medios emojis: la base los guarda distinto y el registro parecería alterado)
const texto = (v, max) => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '').replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max || 200).replace(/\p{Surrogate}/gu, '').trim();
const numero = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const tipoConocido = t => (TIPOS.includes(t) || t === 'justificante' ? t : '');
const nombreTipo = t => (tipoConocido(t) ? NOMBRE_TIPO[t] : 'desconocido');

// ── Fechas en hora de México ──
const formato = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function local(ms) {
  const p = {};
  formato.formatToParts(new Date(ms)).forEach(x => { p[x.type] = x.value; });
  const fecha = p.year + '-' + p.month + '-' + p.day;
  return { fecha, hora: p.hour + ':' + p.minute, min: Number(p.hour) * 60 + Number(p.minute), dia: new Date(fecha + 'T12:00:00Z').getUTCDay() };
}
function epochDe(fecha, hora) {
  const buscado = Date.parse(fecha + 'T' + hora + ':00Z');
  let t = buscado + 6 * 3600000;
  const l = local(t);
  t += buscado - Date.parse(l.fecha + 'T' + l.hora + ':00Z');
  return t;
}
const minutosDe = hora => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hora || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const esFecha = f => /^\d{4}-\d{2}-\d{2}$/.test(String(f || '')) && !isNaN(Date.parse(f + 'T12:00:00Z')) && new Date(f + 'T12:00:00Z').toISOString().slice(0, 10) === f;
const sumarDias = (f, n) => new Date(Date.parse(f + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const fechaCorta = f => new Date(f + 'T12:00:00Z').toLocaleDateString('es-MX', { timeZone: 'UTC', day: 'numeric', month: 'short' });

// ── Distancias y redes ──
function metros(a, b) {
  const r = x => x * Math.PI / 180;
  const s = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(s)));
}
const distanciaTexto = m => (m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m) + ' m');
function ipDe(req) {
  // En Vercel estos encabezados los pone Vercel (no se pueden falsificar desde el teléfono)
  const h = (req && req.headers) || {};
  const ip = String(h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || (req && req.socket && req.socket.remoteAddress) || '').trim().toLowerCase();
  return ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
}
// En IPv6 cada aparato tiene su dirección: se compara la red (la primera mitad)
function redDe(ip) {
  if (!ip.includes(':')) return ip;
  const [a, b] = ip.split('::');
  const ini = a ? a.split(':') : [], fin = b ? b.split(':') : [];
  const todo = b === undefined ? ini : ini.concat(Array(Math.max(0, 8 - ini.length - fin.length)).fill('0'), fin);
  return todo.slice(0, 4).map(x => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

// ── Configuración ──
const POR_DEFECTO = () => ({
  oficinaNombre: 'Oficina principal', sucursales: [], asignadas: {},
  oficina: null, radio: 100, precisionMax: 100, requiere: { ubicacion: true, qr: false, telefono: true, red: false, nfc: false }, redes: [],
  // Cómo se comprueba que está en la oficina: 'todos' (todos los candados de presencia prendidos a la vez) o 'alguno' (basta con uno)
  modoPresencia: 'todos',
  horaEntrada: '08:00', tolerancia: 10, limiteGrave: 40, decirNivel: true, dias: [1, 2, 3, 4, 5, 6], comida: false, foto: true, fotoDias: 60, excluidos: [], admins: [], telefonos: {}, kioscos: [], bitacora: [],
  computadoras: [], pcHist: [],
  // Quién no necesita el wifi (por persona), quién se lo puso, quién dejó de administrar y lo que debe saltar a la vista
  sinWifi: [], sinWifiDe: {}, exAdmins: [], marcas: [],
  // Si a la primera oficina alguna vez se le quitó la ubicación o el wifi: volver a ponerlos ya no es estrenarlos
  quitado: { punto: false, red: false },
  // Tarjeta NFC por oficina: { [idOficina]: { clave, desde, por } }. La clave NUNCA sale en la vista de configuración
  nfc: {}
});
// Lo guardado por una versión anterior no trae los campos nuevos: se completan al leer (la firma se revisó antes, sobre lo guardado)
function desdeDoc(doc) {
  const c = Object.assign(POR_DEFECTO(), copia(doc));
  c.requiere = Object.assign({}, c.requiere, { nfc: !!c.requiere && c.requiere.nfc === true });
  if (!c.nfc || typeof c.nfc !== 'object' || Array.isArray(c.nfc)) c.nfc = {};
  c.modoPresencia = c.modoPresencia === 'alguno' ? 'alguno' : 'todos';
  return c;
}
const dondeAjustes = AJUSTES + '/general';

// estado: ok | nueva (nunca se ha configurado) | alterada (la cambiaron por fuera) | borrada
async function leerConfig() {
  const doc = await fb().obtener(AJUSTES, 'general');
  if (doc && F.valido(dondeAjustes, doc)) return { estado: 'ok', c: desdeDoc(doc) };
  // Desde cuándo se cuentan faltas: manda la copia firmada del control del mes (así borrar o cambiar la configuración
  // no borra las faltas anteriores)
  const rastro = await fb().ultimo(MESES, 'mes');
  let firmado = '';
  if (rastro) {
    const m = Object.assign({}, rastro);
    delete m.id;
    if (F.valido(dondeMes(texto(m.mes, 7)), m) && esFecha(m.inicio)) firmado = m.inicio;
  }
  if (doc) return { estado: 'alterada', c: Object.assign(POR_DEFECTO(), { inicio: firmado || (esFecha(doc.inicio) ? doc.inicio : '') }) };
  return { estado: rastro ? 'borrada' : 'nueva', c: Object.assign(POR_DEFECTO(), firmado ? { inicio: firmado } : {}) };
}
function anotar(c, quien, que, ahora) {
  c.bitacora = (c.bitacora || []).concat({ t: ahora, por: quien.nombre, uid: quien.uid, que: texto(que, 300) }).slice(-80);
}
// La versión nunca baja, ni aunque borren el documento: los registros guardan con cuál se hicieron
const nuevaVersion = c => Math.max((Number(c.v) || 0) + 1, reloj());
const sellarConfig = c => F.sellar(dondeAjustes, c);

// ── Sin candado de wifi ──
// Dirección lo decide persona por persona (nunca por tipo de teléfono ni navegador). Solo quita el wifi: lo demás se le
// sigue pidiendo. Sin ubicación exigida no vale, para que nadie quede sin ninguna prueba de presencia
const sinCandadoWifi = (c, uid) => !!c.requiere.ubicacion && (c.sinWifi || []).includes(uid);
const reglasDe = (c, uid) => (sinCandadoWifi(c, uid) ? Object.assign({}, c, { requiere: Object.assign({}, c.requiere, { red: false }) }) : c);

// ── Nadie se beneficia a sí mismo ──
// Lo propio (sus registros, su wifi, si checa, su teléfono, su oficina) lo cambia OTRA persona que administre. Solo quien
// de verdad es el único lo puede hacer, y queda marcado. Cuenta como "otra" cualquiera que siga en la lista, aunque le
// hayan cambiado el rol o dado de baja: para eso hay que quitarla de la lista, y quitar a alguien frena lo propio un tiempo
const ESPERA = MAX_DIAS * 86400000; // lo mismo que se puede corregir hacia atrás
function porQueNoLoMio(c, uid, ahora, gente) {
  const otros = c.admins.filter(u => u !== uid);
  if (otros.length) {
    const nombres = (gente || []).filter(u => otros.includes(u.uid)).map(u => u.nombre);
    return 'Eso es tuyo y no lo puedes cambiar tú: pídeselo a otra persona que administre el checador' + (nombres.length ? ' (' + enLista(nombres, 'o') + ')' : '') + '.';
  }
  const quitados = (c.exAdmins || []).filter(x => x.uid !== uid && ahora - x.t < ESPERA);
  if (!quitados.length) return '';
  const hasta = local(Math.max(...quitados.map(x => x.t)) + ESPERA).fecha;
  return 'Hace poco se quitó a ' + enLista([...new Set(quitados.map(x => x.nombre))]) + ' de quién administra el checador, así que todavía no puedes cambiar lo tuyo (hasta el ' + fechaCorta(hasta) + '). Agrega en Ajustes a otra persona que administre y pídeselo.';
}
const noPropio = mensaje => falla(403, mensaje, 'propio');
// Lo marcado se guarda aparte del historial normal: llenar el historial con cambios cualquiera no lo borra. Tampoco se
// empujan unas marcas a otras: al llegar al tope ya no se guarda nada que haya que marcar
// tipo: 'yo' = se lo hizo a sí mismo; 'ojo' = ajuste general que afloja y que también le aplica a quien lo hizo;
// 'rev' = cambió quién administra (o la contraseña de alguien que administra)
const ENCABEZADO = { yo: 'SE LO HIZO A SÍ MISMO: ', ojo: 'OJO, afloja y también le aplica: ', rev: 'PARA REVISAR: ' };
const MAX_MARCAS = 300;
const marcasVigentes = (c, ahora) => (c.marcas || []).filter(m => ahora - m.t < ESPERA);
const marcasLlenas = () => falla(429, 'Ya hay demasiados cambios marcados «para revisar» en los últimos ' + MAX_DIAS + ' días y no se borran para hacer lugar. No se guardó.', 'marcas');
function marcar(c, quien, tipo, que, ahora, tope) {
  const l = marcasVigentes(c, ahora);
  if (l.length >= (tope || MAX_MARCAS)) throw marcasLlenas();
  c.marcas = l.concat({ t: ahora, uid: quien.uid, por: quien.nombre, tipo, que: texto(que, 600) });
  anotar(c, quien, ENCABEZADO[tipo] + que, ahora);
}
const vistaMarcas = l => l.slice().reverse().map(m => ({ fecha: local(m.t).fecha, hora: local(m.t).hora, por: m.por, tipo: m.tipo, que: m.que }));
// Qué cambió de lo propio de quien guarda
function loSuyo(antes, c, uid) {
  const l = [];
  const en = (x, k) => (x[k] || []).includes(uid);
  const oficina = x => (x.asignadas[uid] === '*' ? '*' : oficinasPermitidas(x, uid).map(o => o.id).join());
  if (en(antes, 'excluidos') !== en(c, 'excluidos')) l.push(en(c, 'excluidos') ? 'se quitó de «quién checa»' : 'se puso en «quién checa»');
  if (en(antes, 'sinWifi') !== en(c, 'sinWifi')) l.push(en(c, 'sinWifi') ? 'se puso «sin candado de wifi»' : 'se quitó el «sin candado de wifi»');
  if (oficina(antes) !== oficina(c)) l.push('cambió su oficina (ahora: ' + (c.asignadas[uid] === '*' ? 'todas' : nombresDe(oficinasPermitidas(c, uid))) + ')');
  return l;
}
// Ajustes generales que, cambiados hacia lo fácil, le convienen a quien también checa
function aflojado(antes, c, uid) {
  const l = [];
  if (antes.foto && !c.foto) l.push('apagó la foto al checar');
  const NOMBRES = { ubicacion: 'la ubicación', telefono: 'un teléfono por persona', red: 'el wifi', qr: 'el código de pantalla', nfc: 'la tarjeta NFC' };
  Object.keys(NOMBRES).forEach(k => { if (antes.requiere[k] && !c.requiere[k]) l.push('dejó de exigir ' + NOMBRES[k]); });
  if (antes.modoPresencia !== 'alguno' && c.modoPresencia === 'alguno') l.push('cambió a «basta con uno» para comprobar que está en la oficina');
  if (minutosDe(c.horaEntrada) > minutosDe(antes.horaEntrada)) l.push('hora de entrada más tarde (' + antes.horaEntrada + ' a ' + c.horaEntrada + ')');
  if (numero(c.limiteGrave) > numero(antes.limiteGrave)) l.push('retardo grave más tarde (' + antes.limiteGrave + ' a ' + c.limiteGrave + ' min)');
  if (c.tolerancia > antes.tolerancia) l.push('más tolerancia (' + antes.tolerancia + ' a ' + c.tolerancia + ' min)');
  if (antes.dias.some(d => !c.dias.includes(d))) l.push('quitó días laborales');
  if (c.fotoDias < antes.fotoDias) l.push('las fotos se borran antes (' + antes.fotoDias + ' a ' + c.fotoDias + ' días)');
  const viejas = new Map(oficinasDe(antes).map(o => [o.id, o]));
  oficinasPermitidas(c, uid).forEach(o => {
    const v = viejas.get(o.id);
    if (!v) return;
    const quitado = (o.id === PRINCIPAL && antes.quitado) || {};
    if (v.punto && o.punto && F.canon(v.punto) !== F.canon(o.punto)) l.push('movió la ubicación de ' + o.nombre);
    if (v.punto && !o.punto) l.push('quitó la ubicación de ' + o.nombre);
    // Estrenar otra oficina donde quien lo hace puede checar (con «Todas», podría registrarla en su casa), o volver a
    // registrar la primera después de quitarla (sería moverla en dos pasos)
    if (!v.punto && o.punto && (o.id !== PRINCIPAL || quitado.punto)) l.push('registró la ubicación de ' + o.nombre + ', donde puede checar');
    if (o.radio > v.radio) l.push('más radio en ' + o.nombre + ' (' + v.radio + ' a ' + o.radio + ' m)');
    if (o.precisionMax > v.precisionMax) l.push('acepta un GPS menos preciso en ' + o.nombre);
    if ((v.redes.length || o.id !== PRINCIPAL || quitado.red) && o.redes.some(x => !v.redes.some(y => mismaRed(x.ip, y.ip)))) l.push('agregó un wifi a ' + o.nombre);
  });
  return l;
}

// Cambia la configuración en una transacción. fn(c) regresa false para no guardar
async function cambiarConfig(fn) {
  let resultado = null, motivo = '';
  await fb().modificar(AJUSTES, 'general', doc => {
    resultado = null; motivo = '';
    if (!F.valido(dondeAjustes, doc)) { motivo = 'alterada'; return null; }
    const c = desdeDoc(doc);
    if (fn(c) === false) { resultado = c; return null; }
    c.v = nuevaVersion(c);
    resultado = sellarConfig(c);
    return resultado;
  });
  if (motivo || !resultado) throw falla(409, 'La configuración del checador cambió por fuera del sistema. Dirección debe revisarla en Ajustes.', 'config');
  return resultado;
}

// ── Oficinas ──
// La primera es la de siempre: sus datos siguen donde estaban (oficina, radio, precisionMax, redes), así lo ya guardado
// vale igual sin volver a configurar. Las demás van en "sucursales". En "asignadas" solo aparece quien no es de la
// principal: lista de oficinas, o '*' (todas, también las que se agreguen después)
function oficinasDe(c) {
  const primera = { id: PRINCIPAL, nombre: c.oficinaNombre || 'Oficina principal', punto: c.oficina || null, radio: c.radio, precisionMax: c.precisionMax, redes: c.redes || [] };
  return [primera].concat((c.sucursales || []).map(s => ({ id: s.id, nombre: s.nombre, punto: s.punto || null, radio: s.radio, precisionMax: s.precisionMax, redes: s.redes || [] })));
}
const CAMPOS_PRINCIPAL = { nombre: 'oficinaNombre', punto: 'oficina', radio: 'radio', precisionMax: 'precisionMax', redes: 'redes' };
// Cambia datos de UNA oficina; las demás ni se tocan
function ponerEnOficina(c, id, datos) {
  if (id === PRINCIPAL) Object.keys(datos).forEach(k => { c[CAMPOS_PRINCIPAL[k]] = datos[k]; });
  else c.sucursales = c.sucursales.map(s => (s.id === id ? Object.assign({}, s, datos) : s));
}
function oficinaPorId(c, id) {
  const o = oficinasDe(c).find(x => x.id === id);
  if (!o) throw falla(400, 'Esa oficina ya no existe. Vuelve a abrir Ajustes.', 'oficina');
  return o;
}
// En qué oficinas puede checar esa persona (nunca se queda sin ninguna)
function oficinasPermitidas(c, uid) {
  const todas = oficinasDe(c);
  const a = Object.prototype.hasOwnProperty.call(c.asignadas || {}, uid) ? c.asignadas[uid] : null;
  if (a === '*') return todas;
  const suyas = todas.filter(o => Array.isArray(a) && a.includes(o.id));
  return suyas.length ? suyas : [todas[0]];
}
const mismaRed = (a, b) => redDe(a) === redDe(b);
// Las que sí valen como wifi: una de Relay privado o VPN guardada antes se queda a la vista, pero no cuenta
const redesBuenas = o => o.redes.filter(r => !esRetransmision(r.ip));
const conWifi = o => redesBuenas(o).length > 0;
const tieneRed = (o, ip) => redesBuenas(o).some(r => mismaRed(r.ip, ip));
const hayRedes = c => oficinasDe(c).some(conWifi);
const hayGuardadas = c => oficinasDe(c).some(o => o.redes.length);
// Oficinas donde alguien checa y que todavía no tienen wifi: exigirlo dejaría a esa gente sin poder checar
const sinWifiEnUso = (c, gente) => oficinasDe(c).filter(o => !conWifi(o) && gente.some(u => !c.excluidos.includes(u.uid) && !sinCandadoWifi(c, u.uid) && oficinasPermitidas(c, u.uid).some(x => x.id === o.id)));
const enLista = (nombres, nexo) => (nombres.length > 1 ? nombres.slice(0, -1).join(', ') + ' ' + (nexo || 'y') + ' ' + nombres[nombres.length - 1] : nombres[0] || '');
const nombresDe = (l, nexo) => enLista(l.map(o => o.nombre), nexo);

// ── Tarjeta NFC (candado opcional) ──
// Una etiqueta NFC pegada en la oficina guarda un enlace con una clave secreta: quien la acerca prueba que está ahí.
// La clave solo vive en la configuración firmada y solo la ve Dirección (admin_nfc); nunca va en bitácoras ni errores
const NFC_PIDE = 'Acerca tu celular a la tarjeta NFC de la oficina para checar.';
const NFC_MALA = 'La tarjeta no es válida o ya fue cambiada. Avisa a Dirección.';
const tarjetaDe = (c, id) => {
  const t = c.nfc && Object.prototype.hasOwnProperty.call(c.nfc, id) ? c.nfc[id] : null;
  return t && typeof t.clave === 'string' && t.clave ? t : null;
};
const conTarjeta = (c, o) => !!tarjetaDe(c, o.id);
const claveNueva = () => crypto.randomBytes(24).toString('base64url');
// Se comparan las huellas (mismo largo siempre) en tiempo constante
const mismaClave = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
function leerNfc(v) {
  const m = /^([A-Za-z0-9]{1,16})\.([A-Za-z0-9_-]{24,64})$/.exec(typeof v === 'string' ? v.trim() : '');
  return m ? { id: m[1], clave: m[2] } : null;
}
// Oficinas donde alguien checa y que todavía no tienen tarjeta
const sinNfcEnUso = (c, gente) => oficinasDe(c).filter(o => !conTarjeta(c, o) && gente.some(u => !c.excluidos.includes(u.uid) && oficinasPermitidas(c, u.uid).some(x => x.id === o.id)));
const hayNfcEnUso = (c, gente) => oficinasDe(c).some(o => conTarjeta(c, o) && gente.some(u => !c.excluidos.includes(u.uid) && oficinasPermitidas(c, u.uid).some(x => x.id === o.id)));
// Regresa { ok: true } o { ok: false, status, motivo, texto, hacer, falta }. Si no se exige, siempre ok. Nunca incluye la clave
function revisarNfc(c, mias, valor) {
  if (!c.requiere.nfc) return { ok: true, exigido: false };
  if (!mias.some(o => conTarjeta(c, o))) return { ok: false, status: 409, motivo: 'sin_nfc', texto: 'Dirección todavía no crea la tarjeta NFC de ' + nombresDe(mias) + '. Avísale.', hacer: 'Avísale a Dirección.' };
  if (valor === undefined || valor === null || valor === '') return { ok: false, status: 403, motivo: 'nfc', texto: NFC_PIDE, hacer: 'Acerca tu celular a la tarjeta NFC de la oficina y vuelve a probar.', falta: true };
  const t = leerNfc(valor);
  const o = t && mias.find(x => x.id === t.id), real = o && tarjetaDe(c, o.id);
  const igual = mismaClave(t ? t.clave : '', real ? real.clave : 'sin-tarjeta');
  if (real && igual) return { ok: true, exigido: true, oficina: o };
  return { ok: false, status: 403, motivo: 'nfc', texto: NFC_MALA, hacer: 'Avísale a Dirección: la tarjeta pudo haberse cambiado.' };
}
function enlaceNfc(req, id, clave) {
  const h = (req && req.headers) || {};
  let host = String(h['x-forwarded-host'] || h.host || '').split(',')[0].trim().toLowerCase();
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(host)) host = 'gestor-maya.vercel.app';
  return 'https://' + host + '/?nfc=' + id + '.' + clave;
}

// ── Quién administra el checador ──
// No basta con decir "admin" en la lista de usuarios (con reglas abiertas alguien podría ponérselo): la lista de quién
// administra va firmada dentro de la configuración
async function puedeAdministrar(quien, conf) {
  if (!quien || quien.rol !== 'admin') return false;
  if (conf.estado !== 'ok') return true;
  if (conf.c.admins.includes(quien.uid)) return true;
  // Solo se puede retomar si todos los de la lista fueron dados de baja: sin cuenta activa Y sin perfil. Con una sola
  // de las dos no basta (usuarioActivo también responde "no" si Firebase falla en ese momento)
  for (const uid of conf.c.admins) if (await fb().usuarioActivo(uid) || await fb().perfil(uid)) return false;
  return true;
}
async function exigirAdmin(quien) {
  const conf = await leerConfig();
  if (!(await puedeAdministrar(quien, conf))) {
    throw falla(403, quien.rol === 'admin' ? 'No estás en la lista de quién administra el checador. Pide a quien lo configuró que te agregue en Ajustes.' : 'Esto es solo de Dirección', 'permiso');
  }
  return conf;
}
async function equipo() {
  const lista = await fb().leerColeccion('usuarios');
  const por = new Map();
  lista.slice().sort((a, b) => String(a.id).localeCompare(String(b.id))).forEach(u => {
    if (typeof u.uid === 'string' && u.uid && !u.uid.includes('/') && !por.has(u.uid)) por.set(u.uid, { uid: u.uid, nombre: texto(u.nombre, 80) || texto(u.email, 80) || 'Sin nombre', rol: texto(u.rol, 20) || 'vendedor', creado: fechaDe(u.createdAt) });
  });
  return [...por.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}
function fechaDe(v) {
  // La lista de usuarios la puede tocar la app: una fecha rara se ignora
  try {
    const ms = !v ? 0 : typeof v.toMillis === 'function' ? v.toMillis() : v.seconds ? v.seconds * 1000 : v._seconds ? v._seconds * 1000 : typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) || 0 : 0;
    return ms ? local(ms).fecha : '';
  } catch (e) {
    return '';
  }
}

// ── Un día de registros ──
const dondeDia = f => DIAS + '/' + f;
const diaVacio = fecha => ({ fecha, v: 0, registros: [], marcas: [] });
const dondeReg = (fecha, r) => dondeDia(fecha) + '/' + r.id;

// Revisa un día: cuáles registros son auténticos y qué señales hay de que alguien lo tocó
function revisarDia(fecha, doc, versionEsperada) {
  const alertas = [];
  const d = fecha ? fechaCorta(fecha) : '';
  if (!doc) {
    if (versionEsperada > 0) alertas.push(d + ': se borraron los registros de todo el día.');
    return { registros: [], falsos: [], alertas, tocado: versionEsperada > 0 };
  }
  let tocado = false;
  const registros = [], falsos = [];
  const lista = Array.isArray(doc.registros) ? doc.registros : [];
  lista.forEach(r => {
    if (r && r.fecha === fecha && F.valido(dondeReg(fecha, r), r)) registros.push(r);
    else falsos.push(r || {});
  });
  falsos.forEach(r => alertas.push(d + ': hay un registro alterado o falso (' + (texto(r.nombre, 60) || 'sin nombre') + ', ' + nombreTipo(r.tipo) + ' ' + texto(r.hora, 8) + '). No se toma en cuenta.'));
  // Cada registro apunta al anterior: si falta uno, se nota
  const firmas = new Set(lista.map(r => r && r.firma));
  if (registros.some(r => r.prev && !firmas.has(r.prev))) alertas.push(d + ': falta un registro (alguien lo borró por fuera).');
  if (!F.valido(dondeDia(fecha), doc)) { tocado = true; alertas.push(d + ': el día fue modificado por fuera del checador.'); }
  else if (versionEsperada > numero(doc.v)) { tocado = true; alertas.push(d + ': se regresó a una copia anterior o se borraron registros.'); }
  (Array.isArray(doc.marcas) ? doc.marcas : []).forEach(m => alertas.push(d + ': ' + texto(m, 200)));
  return { registros, falsos, alertas, tocado };
}

const dondeMes = m => MESES + '/' + m;
async function leerMes(mes) {
  const doc = await fb().obtener(MESES, mes);
  if (!doc) return { dias: {}, falta: true, mal: false };
  if (!F.valido(dondeMes(mes), doc)) return { dias: {}, falta: false, mal: true };
  return { dias: doc.dias || {}, falta: false, mal: !!doc.alterado };
}
async function anotarEnMes(fecha, v, inicio) {
  const mes = fecha.slice(0, 7), dd = fecha.slice(8);
  const desde = esFecha(inicio) ? { inicio } : {};
  await fb().crear(MESES, mes, F.sellar(dondeMes(mes), Object.assign({ mes, dias: {} }, desde)));
  await fb().modificar(MESES, mes, doc => {
    const bien = F.valido(dondeMes(mes), doc);
    const dias = {};
    Object.keys(Object(doc.dias)).forEach(k => { if (numero(doc.dias[k])) dias[k] = doc.dias[k]; });
    if (bien && (dias[dd] || 0) >= v) return null;
    dias[dd] = Math.max(v, dias[dd] || 0);
    const nuevo = Object.assign({ mes, dias }, desde, bien && esFecha(doc.inicio) ? { inicio: doc.inicio } : {});
    if (!bien || doc.alterado) nuevo.alterado = true;
    return F.sellar(dondeMes(mes), nuevo);
  });
}

// Agrega un registro al día sin pisar nada. decidir(auténticos) regresa { nuevo } o { repetido }, o lanza el rechazo
async function agregarAlDia(fecha, inicio, decidir) {
  const mes = await leerMes(fecha.slice(0, 7));
  const esperada = mes.dias[fecha.slice(8)] || 0;
  await fb().crear(DIAS, fecha, F.sellar(dondeDia(fecha), diaVacio(fecha)));
  let salida = null, error = null, version = 0;
  await fb().modificar(DIAS, fecha, doc => {
    salida = null; error = null; version = 0;
    const rev = revisarDia(fecha, doc, esperada);
    let r;
    try { r = decidir(rev.registros); } catch (e) { error = e; return null; }
    if (r.repetido) { salida = r; return null; }
    const lista = Array.isArray(doc.registros) ? doc.registros.slice() : [];
    const marcas = Array.isArray(doc.marcas) ? doc.marcas.slice() : [];
    // Volver a firmar el día no borra la huella de que lo tocaron
    if (rev.tocado && marcas.length < 5) marcas.push('se detectaron cambios hechos por fuera del checador (revisado a las ' + local(reloj()).hora + ').');
    const anterior = lista[lista.length - 1];
    const registro = F.sellar(dondeReg(fecha, r.nuevo), Object.assign(r.nuevo, { prev: (anterior && anterior.firma) || '' }));
    lista.push(registro);
    version = Math.max(numero(doc.v), esperada) + 1;
    salida = { nuevo: registro };
    return F.sellar(dondeDia(fecha), { fecha, v: version, registros: lista, marcas });
  });
  if (error) throw error;
  if (!salida) throw falla(500, 'No se pudo guardar. Inténtalo de nuevo.');
  if (version) await anotarEnMes(fecha, version, inicio);
  return salida;
}

// ── Cada persona ──
const dondePersona = uid => PERSONAS + '/' + uid;
const personaVacia = uid => ({ uid, hist: [], ult: [], rech: [], intentos: null, reto: null, gestos: null, huellas: [], subidas: null, avisoFoto: null });
function personaDe(uid, doc) {
  if (!doc) return personaVacia(uid);
  if (F.valido(dondePersona(uid), doc)) return Object.assign(personaVacia(uid), copia(doc));
  return Object.assign(personaVacia(uid), { alterado: reloj() }); // cuándo se descubrió
}
async function leerPersona(uid) { return personaDe(uid, await fb().obtener(PERSONAS, uid)); }
async function cambiarPersona(uid, fn) {
  await fb().crear(PERSONAS, uid, F.sellar(dondePersona(uid), personaVacia(uid)));
  let reparada = null;
  await fb().modificar(PERSONAS, uid, doc => {
    reparada = null;
    const p = personaDe(uid, doc);
    const rota = !F.valido(dondePersona(uid), doc);
    // Tocar la ficha no sirve para reiniciar la cuenta de códigos equivocados
    if (rota) p.intentos = { desde: reloj(), n: MAX_INTENTOS_CODIGO };
    const guardar = fn(p) !== false || rota;
    if (!guardar) return null;
    p.intentos = p.intentos || null;
    p.alterado = p.alterado || 0;
    const sellada = F.sellar(dondePersona(uid), p);
    if (!rota) return sellada;
    reparada = sellada;
    return null;
  });
  // Una ficha tocada por fuera se reemplaza completa (si solo se le encimaran campos, nunca volvería a quedar bien)
  if (reparada) await fb().guardar(PERSONAS, uid, reparada);
}
const resumenReg = r => ({ id: r.id, fecha: r.fecha, tipo: r.tipo, hora: r.hora, t: r.t, retardo: r.retardo || 0, manual: !!r.manual });
// Lo que ve cada quien de sí mismo: solo sus horas. Retardos, faltas y señales son solo de Dirección y no se mandan
const resumenPropio = r => ({ id: r.id, fecha: r.fecha, tipo: r.tipo, hora: r.hora, t: r.t, manual: !!r.manual });
function guardarEnHistorial(p, r) {
  p.hist = (p.hist || []).filter(x => x.id !== r.id).concat(resumenReg(r)).sort((a, b) => a.t - b.t).slice(-120);
}

// El registro que cuenta de cada tipo: la corrección manual más nueva; si no hay, el primero que checó la persona
function efectivos(registros) {
  const o = {};
  registros.forEach(r => {
    const actual = o[r.tipo];
    if (!actual || r.manual) o[r.tipo] = r;
  });
  return o;
}
const retardoDe = (c, l, tipo) => {
  if (tipo !== 'entrada' || !c.dias.includes(l.dia)) return 0;
  const tarde = l.min - minutosDe(c.horaEntrada);
  return tarde > c.tolerancia ? tarde : 0;
};
// Cómo llegó (Maya Check): puntual (a la hora o antes), tolerancia (dentro de los minutos de tolerancia), retardo, y
// retardo grave (después de limiteGrave). El retardo se decide con lo que quedó firmado al checar (r.retardo); la
// diferencia entre puntual y tolerancia, con la hora del registro. Solo informa: no multa ni descuenta nada.
const NIVELES = { puntual: 'Puntual', tolerancia: 'En tolerancia', retardo: 'Retardo', grave: 'Retardo grave' };
function nivelDe(c, r) {
  if (!r || r.tipo !== 'entrada') return '';
  const retardo = numero(r.retardo);
  // Si los minutos de retardo grave no pasan de la tolerancia, no hay "grave": todo retardo es retardo
  const lg = numero(c.limiteGrave);
  if (retardo > 0) return lg > numero(c.tolerancia) && retardo > lg ? 'grave' : 'retardo';
  const dia = r.fecha ? new Date(r.fecha + 'T12:00:00Z').getUTCDay() : -1;
  const tarde = (minutosDe(r.hora) || 0) - (minutosDe(c.horaEntrada) || 0);
  return c.dias.includes(dia) && tarde > 0 ? 'tolerancia' : 'puntual';
}
const minutosTarde = (c, r) => (r && r.tipo === 'entrada' ? Math.max(0, (minutosDe(r.hora) || 0) - (minutosDe(c.horaEntrada) || 0)) : 0);
// Folio del registro: MC-AAAAMMDD-XXXX (sale del id firmado, así no se puede repetir ni cambiar)
const folioDe = r => (r && r.id && r.fecha ? 'MC-' + String(r.fecha).replace(/-/g, '') + '-' + String(r.id).replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() : '');
// Lo que se le confirma a la persona. Cómo llegó (puntual, retardo…) solo si Dirección lo dejó prendido (decirNivel)
function reciboDe(c, r) {
  const rc = { tipo: r.tipo, nombreTipo: nombreTipo(r.tipo), fecha: r.fecha, hora: r.hora, folio: folioDe(r) };
  const nivel = c.decirNivel ? nivelDe(c, r) : '';
  if (nivel) Object.assign(rc, { nivel, nivelTexto: NIVELES[nivel] });
  return rc;
}
const textoRecibo = rc => (rc.tipo === 'entrada' ? 'Entrada' : rc.nombreTipo.charAt(0).toUpperCase() + rc.nombreTipo.slice(1)) + ' registrada ' + rc.hora + (rc.nivelTexto ? ' | ' + rc.nivelTexto : '') + ' | Folio ' + rc.folio;
function revisarOrden(mios, tipo, ahora) {
  const e = efectivos(mios);
  if (e[tipo]) return { repetido: true, registro: e[tipo] };
  if (tipo !== 'entrada' && !e.entrada) throw falla(409, 'Hoy no tienes entrada registrada. Primero checa tu entrada; si se te olvidó, pide a Dirección una corrección.', 'orden');
  if (e.salida) throw falla(409, 'Hoy ya checaste tu salida.', 'orden');
  if (tipo === 'comida_regresa' && !e.comida_sale) throw falla(409, 'No has registrado tu salida a comer.', 'orden');
  const ultimo = mios.filter(r => !r.manual).sort((a, b) => b.t - a.t)[0];
  if (ultimo && ahora - ultimo.t < 2 * 60000) throw falla(409, 'Acabas de checar tu ' + NOMBRE_TIPO[ultimo.tipo] + '. Espera un par de minutos.', 'seguido');
  return null;
}

// ── Pruebas de presencia ──
function leerUbicacion(u) {
  if (!u || typeof u !== 'object') return null;
  const lat = u.lat, lng = u.lng, precision = u.precision, edad = u.edad;
  if (![lat, lng, precision, edad].every(x => typeof x === 'number' && Number.isFinite(x))) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0) || precision < 0) return null;
  return { lat, lng, precision, edad };
}
// Distancia a la más cercana de esas oficinas (null si ninguna tiene ubicación o no llegó la del teléfono)
function cercana(lista, ubic) {
  if (!ubic) return null;
  return lista.filter(o => o.punto).map(o => ({ oficina: o, dist: metros(o.punto, ubic) })).sort((a, b) => a.dist - b.dist)[0] || null;
}
// En cuál oficina está: la ubicación y el wifi (lo que se exija) tienen que coincidir con LA MISMA de las suyas.
// Los mensajes solo nombran las oficinas de esa persona
const OCULTO = 'Tu aparato está escondiendo por dónde sale a internet (Relay privado de iCloud, "Limitar rastreo de dirección IP" o una VPN) y así no se reconoce el wifi.';
function revisarLugar(c, mias, ubic, ip) {
  const exige = c.requiere;
  const enRed = exige.red ? mias.filter(o => tieneRed(o, ip)) : mias;
  const oculto = exige.red && esRetransmision(ip);
  const faltaWifi = lista => {
    const malas = lista.filter(o => o.redes.length); // tienen algo guardado, pero no sirve
    return falla(409, malas.length ? 'El wifi guardado de ' + nombresDe(malas) + ' no sirve (es de Relay privado o VPN) y Dirección tiene que registrarlo de nuevo. Avísale.'
      : 'Dirección todavía no registra el wifi de ' + nombresDe(lista) + '. Avísale.', 'sin_red', { ofi: nombresDe(lista) });
  };
  const otraRed = (lista, antes) => {
    const con = lista.filter(conWifi);
    const inicio = antes || (mias.length > 1 ? 'Tus oficinas son ' : 'Tu oficina es ') + nombresDe(mias) + '. ';
    if (oculto) return falla(403, inicio + OCULTO + ' Apágalo, quédate en el wifi de ' + nombresDe(con, 'o') + ' y vuelve a intentar.', 'relay', { ofi: nombresDe(con, 'o') });
    return falla(403, inicio + 'Conéctate al wifi de ' + nombresDe(con, 'o') + ' (no uses los datos del celular) y vuelve a intentar.', 'red', { ofi: nombresDe(con, 'o') });
  };
  if (exige.red && !mias.some(conWifi)) throw faltaWifi(mias);
  if (!exige.ubicacion) {
    if (!enRed.length) throw otraRed(mias);
    const c1 = cercana(enRed, ubic);
    return c1 || { oficina: enRed[0], dist: null };
  }
  if (!enRed.length && !ubic) throw otraRed(mias);
  const conPunto = mias.filter(o => o.punto);
  const faltaPunto = lista => falla(409, 'Dirección todavía no registra la ubicación de ' + nombresDe(lista) + '. Avísale.', 'sin_oficina');
  if (!conPunto.length) throw faltaPunto(mias);
  if (!ubic) throw falla(400, 'No llegó tu ubicación. Permite la ubicación (GPS) para checar.', 'sin_ubicacion');
  if (ubic.edad > 60000 || ubic.edad < -10000) throw falla(400, 'La ubicación que mandó tu teléfono es vieja. Vuelve a intentar.', 'ubicacion_vieja');
  const dentro = conPunto.map(o => ({ oficina: o, dist: metros(o.punto, ubic) })).filter(x => ubic.precision <= x.oficina.precisionMax && x.dist <= x.oficina.radio).sort((a, b) => a.dist - b.dist);
  const buena = dentro.find(x => enRed.includes(x.oficina));
  if (buena) return buena;
  if (dentro.length) {
    const o = (dentro.find(x => conWifi(x.oficina)) || dentro[0]).oficina;
    if (!conWifi(o)) throw faltaWifi([o]);
    throw otraRed([o], oculto ? 'Estás en ' + o.nombre + '. ' : 'Estás en ' + o.nombre + ', pero tu teléfono no está en su wifi. ');
  }
  // No está dentro de ninguna: se le habla de la oficina a cuyo wifi está conectado, o de la más cercana
  if (exige.red && enRed.length && !enRed.some(o => o.punto)) throw faltaPunto(enRed);
  const x = cercana(exige.red && enRed.length ? enRed : conPunto, ubic), o = x.oficina;
  if (ubic.precision > o.precisionMax) throw falla(400, 'El GPS está impreciso (±' + distanciaTexto(ubic.precision) + '; se necesita ±' + o.precisionMax + ' m o menos). Acércate a una ventana o a la puerta, activa la "ubicación precisa" y vuelve a intentar.', 'precision', { ofi: o.nombre });
  throw falla(403, (mias.length > 1 ? 'Tus oficinas son ' + nombresDe(mias) + '. De ' + o.nombre + ' estás a ' : 'Tu oficina es ' + o.nombre + ' y estás a ') + distanciaTexto(x.dist) + ' (se puede checar hasta ' + o.radio + ' m).'
    + (exige.red && !enRed.length && conWifi(o) ? (oculto ? ' Además: ' + OCULTO : ' Además, conéctate a su wifi.') : ''), 'lejos', { distancia: Math.round(x.dist), ofi: o.nombre });
}
// ── Modo de presencia ──
// 'todos': hay que cumplir TODOS los candados de presencia prendidos (ubicación, wifi, tarjeta NFC). 'alguno': basta con uno.
// Con un solo candado prendido (o ninguno) los dos modos son lo mismo. Cuenta, teléfono, foto y código se piden siempre
const PRESENCIA = ['ubicacion', 'red', 'nfc'];
const PRIORIDAD = ['nfc', 'ubicacion', 'red']; // de cuál candado sale la oficina si pasan varios
const candadosPresencia = c => PRESENCIA.filter(k => c.requiere[k]);
const bastaUno = c => c.modoPresencia === 'alguno' && candadosPresencia(c).length >= 2;
const FRASE_PRESENCIA = { ubicacion: 'estar en la ubicación de la oficina', red: 'estar en su wifi', nfc: 'acercar tu celular a la tarjeta NFC' };
const textoPresencia = activos => 'Para checar necesitas ' + enLista(activos.map(k => FRASE_PRESENCIA[k]), 'o') + '. Prueba cualquiera de las ' + (activos.length === 2 ? 'dos' : 'tres') + '.';
const aDistancia = (o, ubic) => (o.punto && ubic ? metros(o.punto, ubic) : null);
// Regresa { lugar: { oficina, dist }, pasaron: [candados que dieron ok], alguno: bool, sosp: [] }. Nunca incluye la clave de la tarjeta
function revisarPresencia(reglas, mias, ubic, ip, valorNfc) {
  const activos = candadosPresencia(reglas);
  if (!bastaUno(reglas)) {
    const lugar = revisarLugar(reglas, mias, ubic, ip);
    const nfc = revisarNfc(reglas, lugar && lugar.oficina ? [lugar.oficina] : mias, valorNfc);
    if (!nfc.ok) throw falla(nfc.status, nfc.texto, nfc.motivo);
    return { lugar, pasaron: activos, alguno: false, sosp: [] };
  }
  // Cada candado se revisa por separado: uno roto o que no coincide no estorba si otro sí pasa
  const base = { qr: false, telefono: false, ubicacion: false, red: false, nfc: false };
  const ok = {}, mal = {};
  const intentar = (k, fn) => { try { ok[k] = fn(); } catch (e) { if (!e.status) throw e; mal[k] = e; } };
  if (reglas.requiere.nfc) {
    const r = revisarNfc(reglas, mias, valorNfc);
    if (r.ok) ok.nfc = { oficina: r.oficina }; else mal.nfc = r;
  }
  if (reglas.requiere.ubicacion) intentar('ubicacion', () => revisarLugar(Object.assign({}, reglas, { requiere: Object.assign({}, base, { ubicacion: true }) }), mias, ubic, ip));
  if (reglas.requiere.red) intentar('red', () => revisarLugar(Object.assign({}, reglas, { requiere: Object.assign({}, base, { red: true }) }), mias, ubic, ip));
  const pasaron = PRESENCIA.filter(k => ok[k]);
  if (!pasaron.length) {
    const det = PRESENCIA.filter(k => mal[k]).map(k => k + '=' + (mal[k].motivo || 'x')).join(', ');
    throw falla(403, textoPresencia(activos), 'presencia', { ofi: nombresDe(mias, 'o'), det, distancia: mal.ubicacion && mal.ubicacion.distancia != null ? mal.ubicacion.distancia : undefined });
  }
  // La oficina sale del candado que pasó: tarjeta, luego ubicación, luego wifi
  const oficina = ok[PRIORIDAD.find(k => ok[k])].oficina;
  const sosp = [];
  if (!ok.ubicacion && mal.ubicacion && mal.ubicacion.motivo === 'lejos') sosp.push('Checó con ' + (ok.nfc ? 'la tarjeta NFC' : 'el wifi') + ', pero su ubicación quedó a ' + distanciaTexto(mal.ubicacion.distancia) + ' de la oficina.');
  else if (!ok.ubicacion && mal.ubicacion) sosp.push('Checó con ' + (ok.nfc ? 'la tarjeta NFC' : 'el wifi') + ' sin una ubicación válida (' + (mal.ubicacion.motivo || 'sin dato') + ').');
  return { lugar: { oficina, dist: aDistancia(oficina, ubic) }, pasaron, alguno: true, sosp };
}
const decimales = x => (String(x).split('.')[1] || '').length;
// Señales raras. No bloquean: Dirección las ve
function sospechasDe(c, p, ubic, ahora) {
  const s = [];
  if (!ubic) return s;
  if (ubic.precision <= 1) s.push('Precisión del GPS demasiado perfecta (±' + ubic.precision + ' m): común en apps de ubicación falsa.');
  if (decimales(ubic.lat) <= 4 && decimales(ubic.lng) <= 4) s.push('Coordenadas redondas, como escritas a mano.');
  if (oficinasDe(c).some(o => o.punto && ubic.lat === o.punto.lat && ubic.lng === o.punto.lng)) s.push('Coordenadas idénticas al punto registrado de la oficina.');
  const hoy = local(ahora).fecha;
  const igual = (p.ult || []).filter(x => x.lat === ubic.lat && x.lng === ubic.lng && local(x.t).fecha !== hoy).pop();
  if (igual) s.push('Misma ubicación exacta que el ' + fechaCorta(local(igual.t).fecha) + ' (un GPS real casi nunca repite).');
  const antes = (p.ult || [])[(p.ult || []).length - 1];
  if (antes && ahora - antes.t < 24 * 3600000) {
    const d = metros(antes, ubic) - (antes.precision || 0) - ubic.precision;
    const min = Math.max(1, (ahora - antes.t) / 60000);
    if (d > 1000 && d / 1000 / (min / 60) > 150) s.push('Salto imposible: ' + distanciaTexto(d) + ' en ' + Math.round(min) + ' min.');
  }
  return s;
}
const apuntarUbicacion = (p, ubic, ahora) => { if (ubic) p.ult = (p.ult || []).concat({ lat: ubic.lat, lng: ubic.lng, precision: ubic.precision, t: ahora }).slice(-12); };

// Un teléfono no puede quedar ligado a dos personas: regresa a quién (más) está ligado
const duenoDe = (c, uid, h) => Object.keys(c.telefonos).find(u => u !== uid && c.telefonos[u].h === h) || '';
const telefonoAjeno = (c, u) => falla(403, 'Este teléfono ya está ligado a otra persona. Cada quien checa con el suyo. Si el teléfono cambió de dueño, pide a Dirección que lo libere.', 'telefono_ajeno', { con: c.telefonos[u].nombre });

// ── Intentos que no pasaron (los ve Dirección) ──
// Se anotan pocos cada 10 minutos: insistir (aun con muchos envíos a la vez) no gasta la cuota en escrituras
// Lo que reporta el propio aparato ("solo") se cuenta aparte: no puede tapar ni sacar de la lista lo que rechazó el servidor
const rechazosLlenos = (p, ahora) => (p.rech || []).filter(x => !x.solo && ahora - x.t < 10 * 60000).length >= MAX_RECHAZOS;
function recortarRechazos(l) {
  const de = solo => l.filter(x => !!x.solo === solo);
  const quedan = new Set(de(false).slice(-15).concat(de(true).slice(-MAX_FALLAS)));
  return l.filter(x => quedan.has(x));
}
// La misma falla del aparato se anota una vez cada 10 minutos, y pocas distintas
function fallaDeMas(p, anotado, ahora) {
  const recientes = (p.rech || []).filter(x => x.solo && ahora - x.t < 10 * 60000);
  return recientes.length >= MAX_FALLAS || recientes.some(x => x.tipo === anotado.tipo && x.motivo === anotado.motivo);
}
async function anotarRechazo(uid, ahora, anotado, ubic) {
  await cambiarPersona(uid, p => {
    if (anotado.solo ? fallaDeMas(p, anotado, ahora) : rechazosLlenos(p, ahora)) return false;
    p.rech = recortarRechazos((p.rech || []).concat(anotado));
    apuntarUbicacion(p, ubic, ahora);
  }).catch(x => console.error('checador: no se anotó el rechazo', x && x.message));
}
// Lo que pasó en el propio aparato (sin permiso de ubicación o de cámara) y por eso nunca llegó a intentar checar
async function fallaAparato(quien, d) {
  const ahora = reloj(), tipo = String(d.tipo || ''), motivo = String(d.motivo || '');
  if (!TIPOS.includes(tipo) || !FALLAS_APARATO.includes(motivo)) throw falla(400, 'No se entendió la falla');
  const conf = await leerConfig();
  if (conf.estado !== 'ok' || conf.c.excluidos.includes(quien.uid)) return { ok: true };
  const anotado = { t: ahora, tipo, motivo, dist: null, con: '', ap: texto(d.equipo, 40), solo: true };
  if (!fallaDeMas(await leerPersona(quien.uid), anotado, ahora)) await anotarRechazo(quien.uid, ahora, anotado, null);
  return { ok: true };
}

// ── Probar mi conexión ── sin foto y sin checar: qué candado pasa y cuál no. Solo habla de las oficinas de esa persona
// y nunca dice direcciones de internet. Lecturas: configuración y su ficha (para el límite de uso)
const candado = (id, bien, dice, hacer) => ({ id, ok: bien, texto: dice, hacer: bien === false ? hacer || '' : '' });
function candadoUbicacion(c, mias, ubic) {
  if (!c.requiere.ubicacion) return candado('ubicacion', null, 'La ubicación no se exige.');
  const conPunto = mias.filter(o => o.punto);
  if (!conPunto.length) return candado('ubicacion', false, 'Dirección todavía no registra la ubicación de ' + nombresDe(mias) + '.', 'Avísale a Dirección.');
  if (!ubic) return candado('ubicacion', false, 'No llegó tu ubicación.', 'Prende la ubicación (GPS), da permiso al navegador y vuelve a probar.');
  if (ubic.edad > 60000 || ubic.edad < -10000) return candado('ubicacion', false, 'Tu aparato mandó una ubicación vieja.', 'Vuelve a probar.');
  const l = conPunto.map(o => ({ o, dist: metros(o.punto, ubic) })).sort((a, b) => a.dist - b.dist);
  const dentro = l.find(x => ubic.precision <= x.o.precisionMax && x.dist <= x.o.radio);
  if (dentro) return candado('ubicacion', true, 'Estás en ' + dentro.o.nombre + ' (a ' + distanciaTexto(dentro.dist) + ').');
  const x = l[0];
  if (ubic.precision > x.o.precisionMax) return candado('ubicacion', false, 'El GPS está impreciso (±' + distanciaTexto(ubic.precision) + '; se necesita ±' + x.o.precisionMax + ' m o menos).', 'Activa la "ubicación precisa", acércate a una ventana o a la puerta y vuelve a probar.');
  return candado('ubicacion', false, 'Estás a ' + distanciaTexto(x.dist) + ' de ' + x.o.nombre + ' (se puede checar hasta ' + x.o.radio + ' m).', 'Prueba estando dentro de tu oficina.');
}
function candadoWifi(c, mias, ip, libre) {
  if (!c.requiere.red) return candado('wifi', null, 'El wifi no se exige.');
  if (libre) return candado('wifi', null, 'A ti no se te pide el wifi de la oficina. Lo demás sí.');
  const buenas = mias.filter(conWifi);
  if (!buenas.length) return candado('wifi', false, 'Dirección todavía no tiene un wifi que sirva para ' + nombresDe(mias) + '.', 'Avísale a Dirección.');
  if (esRetransmision(ip)) return candado('wifi', false, OCULTO, 'Apágalo (abajo vienen los pasos), quédate en el wifi de ' + nombresDe(buenas, 'o') + ' y vuelve a probar.');
  const en = mias.find(o => tieneRed(o, ip));
  if (en) return candado('wifi', true, 'Estás en el wifi de ' + en.nombre + '.');
  return candado('wifi', false, 'No se reconoce que estés en el wifi de ' + nombresDe(buenas, 'o') + '.', 'Conéctate a ese wifi (no uses los datos del celular) y apaga cualquier VPN. Si ya estás conectado, avísale a Dirección: puede que haya cambiado el internet de la oficina.');
}
function candadoTelefono(c, uid, aparato) {
  if (!c.requiere.telefono) return candado('telefono', null, 'No se exige un teléfono ligado.');
  if (!aparato) return candado('telefono', false, 'No se pudo identificar este aparato.', 'No uses modo incógnito, actualiza tu navegador y vuelve a probar.');
  const ligado = c.telefonos[uid];
  if (ligado) {
    return ligado.h === aparato.h ? candado('telefono', true, 'Este es tu teléfono ligado.')
      : candado('telefono', false, 'Este no es tu teléfono ligado (otro aparato, otro navegador, modo incógnito o se borraron los datos).', 'Usa el tuyo o pide a Dirección que lo libere.');
  }
  if (duenoDe(c, uid, aparato.h)) return candado('telefono', false, 'Este aparato ya está ligado a otra persona.', 'Usa tu propio teléfono o pide a Dirección que lo libere.');
  return candado('telefono', true, 'Todavía no tienes teléfono ligado: quedará ligado el primero con el que cheques.');
}
function candadoNfc(c, mias, valor) {
  const r = revisarNfc(c, mias, valor);
  if (r.ok) return candado('nfc', true, 'Se leyó la tarjeta NFC de ' + r.oficina.nombre + '.');
  return candado('nfc', false, r.falta ? 'Todavía no se lee la tarjeta NFC de la oficina.' : r.texto, r.hacer);
}
async function probar(quien, d, req) {
  const ahora = reloj(), l = local(ahora);
  const conf = await leerConfig(), c = conf.c;
  if (conf.estado !== 'ok') throw falla(409, 'El checador no está listo. Avísale a Dirección.', conf.estado === 'nueva' ? 'sin_configurar' : 'config');
  let lleno = false;
  await cambiarPersona(quien.uid, p => {
    const x = p.prob || {};
    const reciente = ahora - numero(x.desde) < 10 * 60000;
    const n = reciente ? numero(x.n) : 0, hoy = x.fecha === l.fecha ? numero(x.hoy) : 0;
    lleno = n >= MAX_PRUEBAS || hoy >= MAX_PRUEBAS_DIA;
    if (lleno) return false;
    p.prob = { desde: reciente ? x.desde : ahora, n: n + 1, fecha: l.fecha, hoy: hoy + 1 };
  });
  if (lleno) throw falla(429, 'Ya probaste varias veces. Espera unos 10 minutos (hay un máximo de ' + MAX_PRUEBAS_DIA + ' pruebas al día).', 'muchas_pruebas');
  const ubic = leerUbicacion(d.ubicacion), ip = ipDe(req), mias = oficinasPermitidas(c, quien.uid);
  const aparato = F.aparatoDe(d.aparato, mensajeFirmado({ reto: 'probar', tipo: 'probar' }, ubic, ''));
  const libre = sinCandadoWifi(c, quien.uid), suyo = reglasDe(c, quien.uid);
  const candados = [candadoUbicacion(c, mias, ubic), candadoWifi(c, mias, ip, libre), candadoTelefono(c, quien.uid, aparato)];
  if (c.requiere.nfc) candados.push(candadoNfc(c, mias, d.nfc)); // apagado: la lista queda igual que siempre
  // Cada uno puede estar bien por separado y aun así no ser de la misma oficina (con «basta con uno» no hace falta)
  const alguno = bastaUno(suyo);
  if (!alguno && candados[0].ok !== false && candados[1].ok !== false) {
    try { revisarLugar(suyo, mias, ubic, ip); } catch (e) {
      candados[1] = candado('wifi', false, e.message, 'La ubicación y el wifi tienen que ser de la misma oficina.');
    }
  }
  const salida = { ok: true, candados, oculto: !!suyo.requiere.red && esRetransmision(ip), foto: !!c.foto, excluido: c.excluidos.includes(quien.uid), modoPresencia: c.modoPresencia };
  if (alguno) {
    const ids = { ubicacion: 'ubicacion', red: 'wifi', nfc: 'nfc' }, nombres = { ubicacion: 'ubicación', red: 'wifi', nfc: 'tarjeta NFC' };
    const activos = candadosPresencia(suyo), pasan = activos.filter(k => candados.find(x => x.id === ids[k]).ok === true);
    salida.resumen = {
      modo: 'alguno', candados: activos.map(k => ids[k]), pasan: pasan.map(k => ids[k]), puedes: pasan.length > 0,
      texto: 'Pasas si cumples cualquiera de las ' + (activos.length === 2 ? 'dos' : 'tres') + ': ' + enLista(activos.map(k => nombres[k]), 'o') + '.',
      resultado: pasan.length ? 'Ya puedes checar: cumples ' + enLista(pasan.map(k => nombres[k])) + '.' : 'Todavía no cumples ninguno.'
    };
  }
  return salida;
}

// ── Checar ──
// El gesto pendiente se queda igual unos minutos: pedirlo muchas veces no sirve para escoger uno conocido
const gestoVigente = (p, fecha, ahora) => !!p.reto && p.reto.fecha === fecha && ahora - p.reto.desde < FOTO.GESTO_FIJO && !!FOTO.GESTOS[p.reto.g];
async function reto(quien, d) {
  const ahora = reloj(), l = local(ahora), tipo = String((d && d.tipo) || '');
  const conf = await leerConfig(), c = conf.c;
  if (conf.estado !== 'ok' || !FOTO.pide(c, tipo) || c.excluidos.includes(quien.uid)) return { ok: true, ahora, reto: F.crearReto(quien.uid, ahora, F.azar(8), 'x'), foto: false };
  let p = await leerPersona(quien.uid);
  if (!gestoVigente(p, l.fecha, ahora)) {
    await cambiarPersona(quien.uid, x => {
      p = x;
      if (gestoVigente(x, l.fecha, ahora)) return false;
      x.reto = { n: F.azar(8), g: FOTO.gestoAlAzar(), desde: ahora, fecha: l.fecha };
      x.gestos = { fecha: l.fecha, sin: (x.gestos && x.gestos.fecha === l.fecha ? numero(x.gestos.sin) : 0) + 1 };
    });
  }
  return { ok: true, ahora, reto: F.crearReto(quien.uid, ahora, p.reto.n, String(p.reto.g)), foto: true, gesto: FOTO.GESTOS[p.reto.g], vence: F.VIDA_RETO };
}
// Lo que firma el teléfono: así nadie puede cambiar los datos (ni la foto) en el camino
const mensajeFirmado = (d, ubic, huella) => ['maya-checador', d.reto, d.tipo, ubic ? ubic.lat : '', ubic ? ubic.lng : '', ubic ? ubic.precision : '', d.codigo || '', huella || ''].join('|');

// Las fotos vencidas se borran solas (una consulta que casi siempre regresa vacía)
async function limpiarFotos(c, hoy) {
  try {
    for (let vuelta = 0; vuelta < 4; vuelta++) {
      const viejas = await fb().anteriores(FOTO.COLECCION, 'fecha', sumarDias(hoy, -c.fotoDias));
      for (const f of viejas) await fb().borrar(FOTO.COLECCION, f.id);
      if (viejas.length < 50) break;
    }
  } catch (e) { console.error('checador: no se borraron las fotos vencidas', e && e.message); }
}
const fotoVencida = (c, fecha, hoy) => fecha < sumarDias(hoy, -c.fotoDias);

async function checar(quien, d, req) {
  const ahora = reloj(), l = local(ahora);
  const tipo = String(d.tipo || '');
  if (!TIPOS.includes(tipo)) throw falla(400, 'No se entendió qué quieres checar');
  const conf = await leerConfig();
  if (conf.estado === 'nueva') throw falla(409, 'El checador todavía no está configurado. Avísale a Dirección.', 'sin_configurar');
  if (conf.estado !== 'ok') throw falla(409, 'La configuración del checador fue modificada o borrada por fuera del sistema. Avísale a Dirección.', 'config');
  const c = conf.c;
  if (c.excluidos.includes(quien.uid)) throw falla(403, 'Dirección marcó que tú no checas.', 'excluido');
  if (!c.comida && tipo.startsWith('comida')) throw falla(400, 'El registro de comida está apagado.', 'orden');
  const rt = F.leerReto(quien.uid, d.reto, ahora);
  if (!rt || local(rt.t).fecha !== l.fecha) throw falla(400, 'La solicitud caducó. Vuelve a tocar el botón.', 'reto');
  const pideFoto = FOTO.pide(c, tipo);

  const persona = await leerPersona(quien.uid);
  const previo = await fb().obtener(DIAS, l.fecha);
  const mios = revisarDia(l.fecha, previo, 0).registros.filter(r => r.uid === quien.uid);
  const ya = revisarOrden(mios, tipo, ahora);
  if (ya) return { ok: true, repetido: true, registro: resumenPropio(ya.registro), ahora };

  const ubic = leerUbicacion(d.ubicacion);
  const sosp = sospechasDe(c, persona, ubic, ahora);
  let dist = null, lugar = null, qr = null, foto = null, pres = { alguno: false, pasaron: [] };
  const ip = ipDe(req);
  const mias = oficinasPermitidas(c, quien.uid);
  const aparato = F.aparatoDe(d.aparato, mensajeFirmado(d, ubic, FOTO.huellaDe(d.foto)));
  const ligado = c.telefonos[quien.uid] || null;
  try {
    if (c.requiere.telefono) {
      if (!aparato) throw falla(400, 'No se pudo identificar tu teléfono. No uses modo incógnito y actualiza la página.', 'sin_telefono');
      if (ligado && ligado.h !== aparato.h) throw falla(403, 'Este no es tu teléfono ligado (es otro aparato, otro navegador, modo incógnito o se borraron los datos). Usa el tuyo o pide a Dirección que lo libere.', 'otro_telefono');
      if (!ligado && duenoDe(c, quien.uid, aparato.h)) throw telefonoAjeno(c, duenoDe(c, quien.uid, aparato.h));
    }
    pres = revisarPresencia(reglasDe(c, quien.uid), mias, ubic, ip, d.nfc);
    lugar = pres.lugar;
    dist = lugar.dist;
    sosp.push(...pres.sosp);
    if (pideFoto) {
      const g = persona.reto;
      if (!g || g.n !== rt.n || String(g.g) !== rt.g) throw falla(400, 'Ese gesto ya se usó o ya no vale. Vuelve a tocar el botón para tomar otra foto.', 'reto');
      if (!persona.avisoFoto && d.aviso !== FOTO.AVISO) throw falla(400, 'Primero lee y acepta el aviso de privacidad de la foto.', 'aviso');
      foto = FOTO.revisar(d.foto);
    }
    if (pideCodigo(c, tipo)) {
      if (!String(d.codigo || '').trim()) throw falla(400, 'Falta el código de la pantalla de la oficina.', 'sin_codigo');
      // Se aparta el intento antes de revisar: así no se puede adivinar a la fuerza
      let bloqueado = false;
      await cambiarPersona(quien.uid, p => {
        const i = p.intentos && ahora - p.intentos.desde < 10 * 60000 ? p.intentos : { desde: ahora, n: 0 };
        bloqueado = i.n >= MAX_INTENTOS_CODIGO;
        if (bloqueado) return false;
        p.intentos = { desde: i.desde, n: i.n + 1 };
      });
      if (bloqueado) throw falla(429, 'Demasiados códigos equivocados. Espera 10 minutos.', 'codigo');
      qr = F.codigoValido(d.codigo, ['dir'].concat(c.kioscos.map(k => k.id)), ahora);
      if (!qr) throw falla(403, 'Ese código no sirve o ya caducó. Escribe el que está ahorita en la pantalla de la oficina.', 'codigo');
      if (mios.some(r => r.qr && r.qr.w === qr.w && r.qr.c === qr.c)) throw falla(403, 'Ya usaste ese código. Espera a que cambie.', 'codigo');
    }
    if (foto) {
      // Se aparta el envío antes de guardar la foto (aunque lleguen muchos a la vez, no pasan del tope)
      let lleno = false;
      await cambiarPersona(quien.uid, p => {
        const n = p.subidas && p.subidas.fecha === l.fecha ? numero(p.subidas.n) : 0;
        lleno = n >= MAX_FOTOS_DIA;
        if (lleno) return false;
        p.subidas = { fecha: l.fecha, n: n + 1 };
      });
      if (lleno) throw falla(429, 'Hoy ya se mandaron demasiadas fotos desde tu cuenta. Pide a Dirección que registre tu hora a mano.', 'muchas_fotos');
    }
  } catch (e) {
    if (e.status && !rechazosLlenos(persona, ahora)) {
      const cerca = cercana(mias, ubic);
      const anotado = { t: ahora, tipo, motivo: e.motivo, dist: e.distancia != null ? e.distancia : cerca ? Math.round(cerca.dist) : null, con: texto(e.con, 80), ap: texto(d.equipo, 40) };
      if (c.sucursales.length) anotado.ofi = texto(e.ofi || (cerca ? cerca.oficina.nombre : nombresDe(mias, 'o')), 120);
      if (e.det) anotado.det = texto(e.det, 160);
      await anotarRechazo(quien.uid, ahora, anotado, ubic);
    }
    delete e.det;
    delete e.con; // el nombre es solo para Dirección
    throw e;
  }

  // Dos personas con exactamente las mismas coordenadas: la misma ubicación falsa o el mismo aparato
  if (ubic) {
    const gemelo = revisarDia(l.fecha, previo, 0).registros.find(r => r.uid !== quien.uid && r.ubic && r.ubic.lat === ubic.lat && r.ubic.lng === ubic.lng);
    if (gemelo) sosp.push('Exactamente la misma ubicación que ' + gemelo.nombre + ' hoy (a veces pasa con la ubicación por wifi).');
  }

  // El primer teléfono queda ligado (solo después de pasar todas las pruebas)
  if (aparato) {
    const otro = duenoDe(c, quien.uid, aparato.h);
    if (otro) sosp.push('El mismo teléfono está ligado a ' + c.telefonos[otro].nombre + '.');
    if (!ligado) {
      let ocupado = false, ajeno = null;
      await cambiarConfig(x => {
        const t = x.telefonos[quien.uid];
        ocupado = !!t && t.h !== aparato.h;
        ajeno = null;
        if (t) return false;
        // Dos cuentas que estrenan el mismo teléfono a la vez: solo la primera lo liga
        const u = x.requiere.telefono && duenoDe(x, quien.uid, aparato.h);
        if (u) { ajeno = telefonoAjeno(x, u); delete ajeno.con; return false; }
        x.telefonos[quien.uid] = { h: aparato.h, desde: ahora, equipo: texto(d.equipo, 40) || 'Teléfono', nombre: quien.nombre };
        anotar(x, quien, 'Se ligó su teléfono (' + (texto(d.equipo, 40) || 'sin nombre') + ')', ahora);
      });
      if (ajeno) throw ajeno;
      if (ocupado && c.requiere.telefono) throw falla(403, 'Se acaba de ligar otro teléfono a tu cuenta. Avísale a Dirección.', 'otro_telefono');
      sosp.push('Teléfono nuevo (se ligó en este registro).');
    } else if (ligado.h !== aparato.h) sosp.push('Usó un teléfono distinto al ligado.');
    if (revisarDia(l.fecha, previo, 0).registros.some(r => r.uid !== quien.uid && r.equipo === aparato.h) && !otro) sosp.push('Hoy otra persona checó con este mismo teléfono.');
  } else sosp.push('Sin identificación del teléfono.');

  // La foto se guarda antes que el registro: sin foto guardada no hay registro. Su nombre es su huella, así que
  // volver a mandar la misma foto (de quien sea) se nota sin gastar lecturas
  let fotoDoc = '';
  // Checó sin estar en el wifi porque a esta persona no se le pide: Dirección lo ve en ese registro
  const sinWifi = !!c.requiere.red && sinCandadoWifi(c, quien.uid) && !tieneRed(lugar.oficina, ip);
  if (foto) {
    const camara = texto(d.camara, 60);
    sosp.push(...foto.senales);
    if (FOTO.CAMARA_VIRTUAL.test(camara)) sosp.push('Cámara que parece virtual o simulada: "' + camara + '".');
    if (ahora - rt.t < 2000) sosp.push('La foto llegó menos de 2 segundos después de pedir el gesto (puede ser un envío automático).');
    const sin = persona.gestos && persona.gestos.fecha === l.fecha ? numero(persona.gestos.sin) : 0;
    if (sin >= 3) sosp.push('Pidió ' + sin + ' gestos distintos antes de checar (pudo estar esperando uno que ya tuviera).');
    const datos = { fecha: l.fecha, uid: quien.uid, t: ahora, jpg: foto.base64 };
    fotoDoc = foto.imagen.slice(0, 40);
    let repetida = (persona.huellas || []).includes(foto.imagen.slice(0, 24));
    if (!(await fb().crear(FOTO.COLECCION, fotoDoc, datos))) {
      repetida = true;
      fotoDoc += '-' + F.azar(4);
      await fb().guardar(FOTO.COLECCION, fotoDoc, datos);
    }
    if (repetida) sosp.push('Foto repetida: es exactamente la misma que ya se había enviado antes.');
  }
  const quitarFoto = () => (fotoDoc ? fb().borrar(FOTO.COLECCION, fotoDoc).catch(() => {}) : null);

  let resultado;
  try {
    resultado = await agregarAlDia(l.fecha, c.inicio, auten => {
    const suyos = auten.filter(r => r.uid === quien.uid);
    const repetido = revisarOrden(suyos, tipo, ahora);
    if (repetido) return repetido;
    if (auten.some(r => r.reto === rt.n)) throw falla(400, 'Esa solicitud ya se usó. Vuelve a tocar el botón.', 'reto');
    if (qr && suyos.some(r => r.qr && r.qr.w === qr.w && r.qr.c === qr.c)) throw falla(403, 'Ya usaste ese código. Espera a que cambie.', 'codigo');
    return {
      nuevo: {
        id: F.azar(8), uid: quien.uid, nombre: quien.nombre, tipo, t: ahora, fecha: l.fecha, hora: l.hora, manual: false,
        retardo: retardoDe(c, l, tipo), sosp,
        dist: dist == null ? null : Math.round(dist), radio: lugar.oficina.radio, ofi: lugar.oficina.id, ofiNombre: lugar.oficina.nombre,
        ubic: ubic ? { lat: ubic.lat, lng: ubic.lng, precision: ubic.precision } : null,
        ip, equipo: aparato ? aparato.h : '', equipoNombre: texto(d.equipo, 40), qr: qr ? { w: qr.w, c: qr.c } : null,
        pruebas: Object.keys(c.requiere).filter(k => (k === 'qr' ? pideCodigo(c, tipo) : c.requiere[k] && !(k === 'red' && sinWifi) && !(pres.alguno && PRESENCIA.includes(k) && !pres.pasaron.includes(k)))).concat(foto ? 'foto' : []).sort(), cfgV: c.v || 0, reto: rt.n,
        ...(sinWifi ? { sinWifi: true } : {}),
        ...(pres.alguno ? { modo: 'alguno', presencia: pres.pasaron.slice().sort() } : {}),
        foto: foto ? { doc: fotoDoc, h: foto.huella, bytes: foto.bytes, gesto: FOTO.GESTOS[Number(rt.g)], camara: texto(d.camara, 60) } : null
      }
    };
    });
  } catch (e) {
    // Solo si fue un rechazo: con una falla de la base el registro pudo haber quedado guardado
    if (e.status && e.status < 500) await quitarFoto();
    throw e;
  }
  if (resultado.repetido) {
    await quitarFoto();
    return { ok: true, repetido: true, registro: resumenPropio(resultado.registro), ahora };
  }
  // El registro ya quedó guardado: si el historial personal falla, no se le dice que no checó
  await cambiarPersona(quien.uid, p => {
    guardarEnHistorial(p, resultado.nuevo); apuntarUbicacion(p, ubic, ahora); p.cfgV = c.v || 0;
    if (!foto) return;
    p.reto = null; // el gesto sirve una sola vez
    p.gestos = { fecha: l.fecha, sin: 0 };
    p.avisoFoto = p.avisoFoto || { v: FOTO.AVISO, t: ahora };
    p.huellas = (p.huellas || []).concat(foto.imagen.slice(0, 24)).slice(-120);
  }).catch(e => console.error('checador: no se actualizó el historial', e && e.message));
  // Con el primer registro de cada día se borran las fotos vencidas
  if (!resultado.nuevo.prev) await limpiarFotos(c, l.fecha);
  return { ok: true, registro: resumenPropio(resultado.nuevo), recibo: reciboDe(c, resultado.nuevo), ahora };
}

// ── Mi pantalla ── (3 lecturas del checador: configuración, mi ficha y el día de hoy)
async function estado(quien) {
  const ahora = reloj(), l = local(ahora);
  const conf = await leerConfig();
  const c = conf.c;
  const puedeAdmin = await puedeAdministrar(quien, conf);
  const base = { ok: true, ahora, hoy: l.fecha, configurado: conf.estado === 'ok', estadoConfig: conf.estado, direccion: puedeAdmin, adminSinPermiso: quien.rol === 'admin' && !puedeAdmin, uid: quien.uid };
  if (conf.estado !== 'ok') return Object.assign(base, { checa: false, registros: [], historial: [] });
  const [persona, dia] = [await leerPersona(quien.uid), await fb().obtener(DIAS, l.fecha)];
  const mios = revisarDia(l.fecha, dia, 0).registros.filter(r => r.uid === quien.uid);
  const tel = c.telefonos[quien.uid];
  const mias = oficinasPermitidas(c, quien.uid), conPunto = mias.filter(o => o.punto), exige = reglasDe(c, quien.uid).requiere;
  return Object.assign(base, {
    checa: !c.excluidos.includes(quien.uid), requiere: exige, modoPresencia: c.modoPresencia, candadosPresencia: candadosPresencia({ requiere: exige }), comida: c.comida,
    precisionMax: Math.min(...(conPunto.length ? conPunto : mias).map(o => o.precisionMax)),
    oficinas: c.sucursales.length ? mias.map(o => o.nombre) : [],
    faltaOficina: c.requiere.ubicacion && !conPunto.length, faltaWifi: exige.red && !mias.some(conWifi), faltaNfc: !!exige.nfc && !mias.some(o => conTarjeta(c, o)), laboral: c.dias.includes(l.dia),
    foto: c.foto, fotoDias: c.fotoDias, avisoFoto: !!persona.avisoFoto,
    telefono: tel ? { equipo: tel.equipo, desde: tel.desde } : null,
    registros: Object.values(efectivos(mios.filter(r => r.tipo !== 'justificante'))).map(resumenPropio).sort((a, b) => a.t - b.t),
    historial: (persona.hist || []).filter(x => x.tipo !== 'justificante' && x.fecha >= sumarDias(l.fecha, -31)).map(resumenPropio)
  });
}

// ── Dirección ──
function vistaConfig(c, ip) {
  const vistaRed = r => ({ ip: r.ip, desde: r.desde, pc: r.pc || '', sirve: !esRetransmision(r.ip), coincide: !!ip && !esRetransmision(r.ip) && mismaRed(r.ip, ip) });
  const nombreOfi = id => (oficinasDe(c).find(o => o.id === id) || { nombre: 'una oficina que ya se quitó' }).nombre;
  return {
    oficina: c.oficina, radio: c.radio, precisionMax: c.precisionMax, requiere: c.requiere, modoPresencia: c.modoPresencia, redes: c.redes, horaEntrada: c.horaEntrada,
    oficinas: oficinasDe(c).map(o => ({ id: o.id, nombre: o.nombre, oficina: o.punto, radio: o.radio, precisionMax: o.precisionMax, redes: o.redes.map(vistaRed), nfc: { activo: conTarjeta(c, o), desde: conTarjeta(c, o) && Number.isFinite(tarjetaDe(c, o.id).desde) ? tarjetaDe(c, o.id).desde : null } })), asignadas: c.asignadas,
    computadoras: c.computadoras.map(p => ({ id: p.id, oficina: p.oficina, equipo: p.equipo, uid: p.uid, por: p.por, desde: p.desde })),
    pcHist: c.pcHist.slice(-30).reverse().map(h => Object.assign({}, h, { nombreOficina: nombreOfi(h.oficina) })),
    tolerancia: c.tolerancia, limiteGrave: c.limiteGrave, decirNivel: c.decirNivel, dias: c.dias, comida: c.comida, foto: c.foto, fotoDias: c.fotoDias, excluidos: c.excluidos, admins: c.admins, inicio: c.inicio || '',
    telefonos: Object.keys(c.telefonos).map(uid => ({ uid, nombre: c.telefonos[uid].nombre, equipo: c.telefonos[uid].equipo, desde: c.telefonos[uid].desde })),
    kioscos: c.kioscos.map(k => ({ id: k.id, nombre: k.nombre, creado: k.creado, token: F.enlaceKiosco(k.id) })),
    sinWifi: c.sinWifi, sinWifiDe: c.sinWifiDe, marcas: vistaMarcas(marcasVigentes(c, reloj())),
    bitacora: c.bitacora.slice(-40).reverse()
  };
}
// Desde dónde está entrando quien mira: si esconde su internet y a qué oficina corresponde (sin enseñar números)
function conexionDe(c, ip) {
  const o = oficinasDe(c).find(x => tieneRed(x, ip));
  return { oculta: esRetransmision(ip), oficina: o ? o.id : '' };
}
// "yo": si quien mira puede cambiar lo suyo (y si no, por qué). El servidor lo vuelve a revisar al guardar
async function respuestaConfig(conf, c, req, quien) {
  const gente = await equipo();
  return Object.assign({ ok: true, estadoConfig: conf, config: vistaConfig(c, ipDe(req)), equipo: gente, ip: ipDe(req), conexion: conexionDe(c, ipDe(req)), yo: { uid: quien.uid, bloqueo: porQueNoLoMio(c, quien.uid, reloj(), gente) } },
    c.requiere.nfc ? { faltaNfc: sinNfcEnUso(c, gente).map(o => o.nombre) } : {}); // oficinas con gente que aún no tienen tarjeta
}

async function adminConfig(quien, d, req) {
  const conf = await exigirAdmin(quien);
  if (conf.estado === 'ok') await limpiarFotos(conf.c, local(reloj()).fecha);
  // Nunca configurado o alterado: al guardar, administran todos los que tengan rol Dirección
  const c = conf.estado === 'ok' ? conf.c : Object.assign({}, conf.c, { admins: (await equipo()).filter(u => u.rol === 'admin').map(u => u.uid) });
  return respuestaConfig(conf.estado, c, req, quien);
}

const entero = (v, min, max, que) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw falla(400, que + ' debe estar entre ' + min + ' y ' + max); return n; };
const radioValido = v => entero(v, 30, 1000, 'El radio (en metros)');
const precisionValida = v => entero(v, 20, 500, 'La precisión del GPS (en metros)');
function puntoValido(p) {
  const { lat, lng } = p || {};
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) throw falla(400, 'La ubicación de la oficina no es válida');
  return { lat, lng };
}
function nombreValido(v) {
  const n = texto(v, 40);
  if (!n) throw falla(400, 'Ponle nombre a la oficina');
  return n;
}
function sinNombresRepetidos(c) {
  const vistos = new Set();
  oficinasDe(c).forEach(o => {
    const n = o.nombre.toLocaleLowerCase('es');
    if (vistos.has(n)) throw falla(400, 'Ya hay una oficina que se llama ' + o.nombre + '. Usa otro nombre.');
    vistos.add(n);
  });
}
// Nombre, radio y precisión de cada oficina. La ubicación y el wifi solo se registran con su propio botón
function editarOficinas(c, lista) {
  (Array.isArray(lista) ? lista : []).forEach(e => {
    const o = oficinaPorId(c, String((e && e.id) || ''));
    const x = {};
    if (e.nombre !== undefined) x.nombre = nombreValido(e.nombre);
    if (e.radio !== undefined) x.radio = radioValido(e.radio);
    if (e.precisionMax !== undefined) x.precisionMax = precisionValida(e.precisionMax);
    ponerEnOficina(c, o.id, x);
  });
  sinNombresRepetidos(c);
}
// Quién checa en qué oficina. Solo se tocan las personas que vengan
function asignar(c, pedido, gente) {
  const ids = oficinasDe(c).map(o => o.id);
  const nuevas = Object.assign({}, c.asignadas);
  gente.forEach(u => {
    if (!Object.prototype.hasOwnProperty.call(pedido, u.uid)) return;
    const v = pedido[u.uid];
    if (v === '*') { nuevas[u.uid] = '*'; return; }
    const l = ids.filter(id => Array.isArray(v) && v.includes(id));
    if (!l.length) throw falla(400, u.nombre + ' necesita al menos una oficina.');
    if (l.length === 1 && l[0] === PRINCIPAL) delete nuevas[u.uid]; else nuevas[u.uid] = l;
  });
  c.asignadas = nuevas;
}
function aplicarCambios(c, d, gente) {
  const nfcAntes = c.requiere.nfc === true;
  Object.assign(c, validarCambios(d, gente));
  if (d.requiere !== undefined && c.requiere.nfc === undefined) c.requiere.nfc = nfcAntes; // quien no manda el campo no lo cambia
  if (d.oficinas !== undefined) editarOficinas(c, d.oficinas);
  if (d.asignadas !== undefined) asignar(c, Object(d.asignadas), gente);
}

function validarCambios(d, gente) {
  const x = {};
  if (d.oficina !== undefined) x.oficina = d.oficina === null ? null : puntoValido(d.oficina); // la principal
  if (d.radio !== undefined) x.radio = radioValido(d.radio);
  if (d.precisionMax !== undefined) x.precisionMax = precisionValida(d.precisionMax);
  if (d.tolerancia !== undefined) x.tolerancia = entero(d.tolerancia, 0, 120, 'La tolerancia (en minutos)');
  if (d.decirNivel !== undefined) x.decirNivel = d.decirNivel === true;
  if (d.limiteGrave !== undefined) x.limiteGrave = entero(d.limiteGrave, 1, 240, 'Los minutos para retardo grave');
  if (d.horaEntrada !== undefined) { if (minutosDe(d.horaEntrada) === null) throw falla(400, 'La hora de entrada no es válida'); x.horaEntrada = d.horaEntrada; }
  if (d.dias !== undefined) {
    const dias = [...new Set((Array.isArray(d.dias) ? d.dias : []).map(Number))].filter(n => Number.isInteger(n) && n >= 0 && n <= 6).sort();
    if (!dias.length) throw falla(400, 'Marca al menos un día laboral');
    x.dias = dias;
  }
  if (d.comida !== undefined) x.comida = d.comida === true;
  if (d.foto !== undefined) x.foto = d.foto === true;
  if (d.fotoDias !== undefined) x.fotoDias = entero(d.fotoDias, 7, 365, 'Los días que se guardan las fotos');
  if (d.requiere !== undefined) {
    const r = d.requiere || {};
    x.requiere = { ubicacion: r.ubicacion === true, qr: r.qr === true, telefono: r.telefono === true, red: r.red === true };
    if (r.nfc !== undefined) x.requiere.nfc = r.nfc === true;
  }
  if (d.modoPresencia !== undefined) {
    if (d.modoPresencia !== 'todos' && d.modoPresencia !== 'alguno') throw falla(400, 'No se entendió cómo se comprueba que está en la oficina. Escoge «Basta con uno» o «Todos a la vez».', 'modo_presencia');
    x.modoPresencia = d.modoPresencia;
  }
  const uids = new Set(gente.map(u => u.uid));
  if (d.excluidos !== undefined) x.excluidos = [...new Set((Array.isArray(d.excluidos) ? d.excluidos : []).filter(u => uids.has(u)))];
  if (d.sinWifi !== undefined) x.sinWifi = [...new Set((Array.isArray(d.sinWifi) ? d.sinWifi : []).filter(u => uids.has(u)))];
  if (d.admins !== undefined) x.admins = [...new Set((Array.isArray(d.admins) ? d.admins : []).filter(u => gente.some(g => g.uid === u && g.rol === 'admin')))];
  return x;
}
const ETIQUETA_CAMBIO = { tolerancia: 'tolerancia', limiteGrave: 'minutos para retardo grave', decirNivel: 'decirle a cada quien cómo llegó', horaEntrada: 'hora de entrada', dias: 'días laborales', comida: 'comida', foto: 'pedir foto al checar', fotoDias: 'días que se guardan las fotos', requiere: 'qué se exige para checar', modoPresencia: 'cómo se comprueba que está en la oficina', excluidos: 'quién checa', admins: 'quién administra' };
// Qué cambió, para el historial de Dirección
function cambiosHechos(antes, c, gente) {
  const l = Object.keys(ETIQUETA_CAMBIO).filter(k => F.canon(antes[k]) !== F.canon(c[k])).map(k => ETIQUETA_CAMBIO[k] +
    (k === 'foto' ? (c.foto ? ' (activada)' : ' (APAGADA)') : k === 'fotoDias' ? ' (' + antes[k] + ' a ' + c[k] + ')' : k === 'modoPresencia' ? (c.modoPresencia === 'alguno' ? ' (basta con uno)' : ' (todos a la vez)') : ''));
  const viejas = new Map(oficinasDe(antes).map(o => [o.id, o]));
  oficinasDe(c).forEach(o => {
    const v = viejas.get(o.id);
    viejas.delete(o.id);
    if (!v) return l.push('agregó la oficina ' + o.nombre);
    if (v.nombre !== o.nombre) l.push('la oficina ' + v.nombre + ' ahora se llama ' + o.nombre);
    if (F.canon(v.punto) !== F.canon(o.punto)) l.push('ubicación de ' + o.nombre);
    if (F.canon(v.redes) !== F.canon(o.redes)) l.push('wifi de ' + o.nombre);
    if (v.radio !== o.radio) l.push('radio de ' + o.nombre + ' (' + v.radio + ' a ' + o.radio + ' m)');
    if (v.precisionMax !== o.precisionMax) l.push('precisión del GPS de ' + o.nombre + ' (' + v.precisionMax + ' a ' + o.precisionMax + ' m)');
  });
  viejas.forEach(v => l.push('quitó la oficina ' + v.nombre));
  gente.forEach(u => {
    const estaba = antes.sinWifi.includes(u.uid), esta = c.sinWifi.includes(u.uid);
    if (estaba !== esta) l.push(u.nombre + (esta ? ' ahora checa SIN candado de wifi' : ' vuelve a necesitar el wifi'));
  });
  const movidos = gente.filter(u => F.canon(oficinasPermitidas(antes, u.uid).map(o => o.id)) !== F.canon(oficinasPermitidas(c, u.uid).map(o => o.id)) || (antes.asignadas[u.uid] === '*') !== (c.asignadas[u.uid] === '*'));
  movidos.forEach(u => l.push(u.nombre + ' checa en ' + (c.asignadas[u.uid] === '*' ? 'todas las oficinas' : nombresDe(oficinasPermitidas(c, u.uid)))));
  return l;
}

// Guarda cambios. Si nunca se había configurado (o la alteraron), crea la configuración desde cero
async function guardarConfig(quien, aplicar) {
  const conf = await exigirAdmin(quien);
  const gente = await equipo();
  const ahora = reloj();
  const nueva = conf.estado === 'nueva'; // la primera configuración no tiene un "antes" que comparar
  const hacer = c => {
    const antes = copia(c);
    aplicar(c, gente);
    const sinBitacora = x => F.canon(Object.assign({}, x, { bitacora: null }));
    // El código de pantalla no cuenta aquí: a la salida no se pide, y la salida no puede quedar sin ninguna prueba
    const alguno = c.modoPresencia === 'alguno';
    // Al volver de «basta con uno» a «todos», lo prendido se revisa como si se estrenara
    const antesR = !alguno && antes.modoPresencia === 'alguno' ? Object.assign({}, antes.requiere, { red: false, nfc: false }) : antes.requiere;
    const redValida = !!c.requiere.red && (hayRedes(c) || (antes.requiere.red && hayGuardadas(c)));
    const nfcValida = !!c.requiere.nfc && hayNfcEnUso(c, gente);
    // Con «basta con uno», si hay ubicación o una tarjeta que sirve, lo que falte de wifi o tarjeta ya no deja a nadie sin poder checar
    const otroPasa = alguno && (!!c.requiere.ubicacion || nfcValida);
    if (alguno) {
      if (!c.requiere.ubicacion && !redValida && !nfcValida) throw falla(400, 'Deja prendido al menos un candado que sí funcione: la ubicación, el wifi de la oficina (ya registrado) o la tarjeta NFC (ya creada). Sin uno, nadie podría checar.', 'sin_presencia');
    }
    // El código de pantalla no cuenta aquí: a la salida no se pide, y la salida no puede quedar sin ninguna prueba
    if (!alguno && !c.requiere.ubicacion && !c.requiere.red) throw falla(400, 'Deja activada la ubicación (o el internet de la oficina). El código de pantalla es solo un extra al llegar: a la salida no se pide.');
    // (si ya se exigía y lo guardado resulta ser de Relay o VPN, eso no impide guardar lo demás)
    if (!alguno && c.requiere.red && !hayRedes(c) && !(antesR.red && hayGuardadas(c))) throw falla(400, 'Primero registra el wifi de una oficina (botón "Registrar el wifi de esta oficina").');
    // Sin ninguna tarjeta NFC creada (en una oficina con gente) nadie podría checar
    if (!alguno && c.requiere.nfc && !antesR.nfc && !hayNfcEnUso(c, gente)) throw falla(400, 'Primero crea la tarjeta NFC de una oficina (botón "Crear la tarjeta"). Sin una tarjeta, nadie podría checar.', 'sin_nfc');
    // Al empezar a exigirlo, ninguna oficina con gente puede quedar sin wifi registrado
    const faltan = c.requiere.red && !antesR.red && !otroPasa ? sinWifiEnUso(c, gente) : [];
    if (faltan.length) throw falla(400, 'Antes de exigir el wifi, registra el de ' + nombresDe(faltan) + '. Si no, quien checa ahí no podría checar.');
    if (!c.admins.includes(quien.uid)) c.admins = c.admins.concat(quien.uid); // nadie se puede dejar fuera a sí mismo
    c.quitado = { punto: !!(c.quitado.punto || (antes.oficina && !c.oficina)), red: !!(c.quitado.red || antes.redes.some(r => !c.redes.some(x => x.ip === r.ip))) };
    const mio = loSuyo(antes, c, quien.uid);
    const bloqueo = mio.length ? porQueNoLoMio(antes, quien.uid, ahora, gente) : '';
    if (bloqueo) throw noPropio(bloqueo);
    const nuevos = c.sinWifi.filter(u => !antes.sinWifi.includes(u));
    const libres = gente.filter(u => c.sinWifi.includes(u.uid));
    if (libres.length && !c.requiere.ubicacion && (nuevos.length || antes.requiere.ubicacion)) {
      throw falla(400, 'Sin la ubicación, quien está «sin candado de wifi» se quedaría sin ninguna prueba de dónde checa. Deja activada la ubicación o quita primero esa marca a ' + enLista(libres.map(u => u.nombre)) + '.');
    }
    // Volver a pedirle el wifi a alguien cuya oficina no tiene uno lo dejaría sin poder checar
    const varado = c.requiere.red && !otroPasa && gente.find(u => antes.sinWifi.includes(u.uid) && !c.sinWifi.includes(u.uid) && !c.excluidos.includes(u.uid) && !oficinasPermitidas(c, u.uid).some(conWifi));
    if (varado) throw falla(400, 'Antes de volver a pedirle el wifi a ' + varado.nombre + ', registra el de ' + nombresDe(oficinasPermitidas(c, varado.uid), 'o') + '.');
    c.sinWifiDe = Object.fromEntries(c.sinWifi.map(u => [u, antes.sinWifi.includes(u) && c.sinWifiDe[u] ? c.sinWifiDe[u] : { por: quien.nombre, t: ahora }]));
    const quitados = nueva ? [] : antes.admins.filter(u => !c.admins.includes(u));
    if (quitados.length) {
      c.exAdmins = c.exAdmins.filter(x => ahora - x.t < ESPERA).concat(quitados.map(u => ({ uid: u, nombre: (gente.find(g => g.uid === u) || { nombre: 'una cuenta que ya no está' }).nombre, t: ahora, por: quien.nombre }))).slice(-60);
    }
    const cambiados = cambiosHechos(antes, c, gente);
    if (cambiados.length) anotar(c, quien, 'Cambió: ' + cambiados.join(', '), ahora);
    if (mio.length) marcar(c, quien, 'yo', mio.join(', '), ahora);
    if (!nueva && quitados.length && !c.excluidos.includes(quien.uid)) marcar(c, quien, 'ojo', 'quitó de «quién administra» a ' + enLista(c.exAdmins.slice(-quitados.length).map(x => x.nombre)), ahora);
    // Agregar a alguien también se ve: podría ser una segunda cuenta de la misma persona para "pedirse" lo suyo
    const agregados = nueva ? [] : gente.filter(u => c.admins.includes(u.uid) && !antes.admins.includes(u.uid));
    if (agregados.length) marcar(c, quien, 'rev', 'agregó a «quién administra» a ' + enLista(agregados.map(u => u.nombre)), ahora);
    // Solo no se marca si quien lo hace no checaba ni antes ni después de este cambio
    const flojo = nueva || (antes.excluidos.includes(quien.uid) && c.excluidos.includes(quien.uid)) ? [] : aflojado(antes, c, quien.uid);
    if (flojo.length) marcar(c, quien, 'ojo', flojo.join(', '), ahora);
    return sinBitacora(antes) !== sinBitacora(c);
  };
  if (conf.estado === 'ok') {
    let error = null;
    const c = await cambiarConfig(x => { error = null; try { return hacer(x); } catch (e) { error = e; return false; } });
    if (error) throw error;
    return c;
  }
  const c = Object.assign(POR_DEFECTO(), { inicio: conf.c.inicio && esFecha(conf.c.inicio) ? conf.c.inicio : local(ahora).fecha, creado: ahora });
  c.admins = gente.filter(u => u.rol === 'admin').map(u => u.uid);
  anotar(c, quien, conf.estado === 'nueva' ? 'Configuró el checador por primera vez' : 'ATENCIÓN: rehízo la configuración después de que la ' + (conf.estado === 'borrada' ? 'borraron' : 'modificaron') + ' por fuera (hay que volver a ligar teléfonos y crear enlaces de pantalla)', ahora);
  hacer(c);
  c.v = nuevaVersion(c);
  const sellada = sellarConfig(c);
  if (conf.estado === 'nueva' && !(await fb().crear(AJUSTES, 'general', sellada))) throw falla(409, 'Alguien más acaba de configurarlo. Vuelve a abrir Ajustes.', 'config');
  if (conf.estado !== 'nueva') await fb().guardar(AJUSTES, 'general', sellada);
  return sellada;
}

async function adminGuardar(quien, d, req) {
  const c = await guardarConfig(quien, (x, gente) => aplicarCambios(x, d.cambios || {}, gente));
  return respuestaConfig('ok', c, req, quien);
}
// Tarjeta NFC de una oficina: crear, cambiar la clave (las tarjetas viejas dejan de servir), quitar o ver el enlace.
// La clave solo sale aquí (crear, cambiar y ver), en "enlaceNfc", y solo para Dirección. Todo queda en la bitácora sin la clave
async function adminNfc(quien, d, req) {
  const hacer = String(d.hacer || ''), id = String(d.oficina || PRINCIPAL);
  if (!['crear', 'cambiar', 'quitar', 'ver'].includes(hacer)) throw falla(400, 'No se entendió qué hacer con la tarjeta NFC.', 'nfc_accion');
  const conf = await exigirAdmin(quien);
  if (conf.estado !== 'ok') throw falla(409, 'Primero guarda la configuración en Ajustes.', 'sin_configurar');
  const sinTarjeta = o => falla(409, 'La oficina ' + o.nombre + ' todavía no tiene tarjeta NFC. Primero créala.', 'nfc_sin_tarjeta');
  let c;
  if (hacer === 'ver') {
    let error = null;
    c = await cambiarConfig(x => {
      error = null;
      try {
        const o = oficinaPorId(x, id);
        if (!tarjetaDe(x, o.id)) throw sinTarjeta(o);
        const vio = 'Vio el enlace de la tarjeta NFC de ' + o.nombre, ult = (x.bitacora || [])[(x.bitacora || []).length - 1];
        if (!(ult && ult.uid === quien.uid && ult.que === vio && reloj() - ult.t < 10 * 60000)) anotar(x, quien, vio, reloj());
      } catch (e) { error = e; return false; }
    });
    if (error) throw error;
  } else {
    c = await guardarConfig(quien, (x, gente) => {
      const o = oficinaPorId(x, id), ya = tarjetaDe(x, o.id), ahora = reloj();
      if (hacer === 'crear') {
        if (ya) throw falla(409, 'La oficina ' + o.nombre + ' ya tiene su tarjeta NFC. Si quieres una clave nueva, usa "Cambiar la clave".', 'nfc_existe');
        x.nfc = Object.assign({}, x.nfc, { [o.id]: { clave: claveNueva(), desde: ahora, por: quien.nombre } });
        anotar(x, quien, 'Creó la tarjeta NFC de ' + o.nombre, ahora);
      } else if (hacer === 'cambiar') {
        if (!ya) throw sinTarjeta(o);
        x.nfc = Object.assign({}, x.nfc, { [o.id]: { clave: claveNueva(), desde: ahora, por: quien.nombre } });
        anotar(x, quien, 'Cambió la clave de la tarjeta NFC de ' + o.nombre + ' (las tarjetas anteriores ya no sirven)', ahora);
      } else {
        if (!ya) return false;
        const resto = Object.assign({}, x.nfc);
        delete resto[o.id];
        x.nfc = resto;
        anotar(x, quien, 'Quitó la tarjeta NFC de ' + o.nombre + ' (la tarjeta pegada ya no sirve)', ahora);
        if (x.requiere.nfc && !hayNfcEnUso(x, gente)) {
          x.requiere.nfc = false;
          anotar(x, quien, 'Se apagó el candado de tarjeta NFC: ya no queda ninguna tarjeta en una oficina con gente', ahora);
        }
      }
    });
  }
  const salida = await respuestaConfig('ok', c, req, quien);
  if (hacer !== 'quitar') salida.enlaceNfc = enlaceNfc(req, id, tarjetaDe(c, id).clave);
  return salida;
}
// Agregar o quitar una oficina, o registrar dónde está. d.cambios: lo que Dirección tenía capturado sin guardar
async function adminOficina(quien, d, req) {
  const c = await guardarConfig(quien, (x, gente) => {
    if (d.cambios) aplicarCambios(x, d.cambios, gente);
    if (d.agregar !== undefined) {
      if (oficinasDe(x).length >= MAX_OFICINAS) throw falla(400, 'Ya hay ' + MAX_OFICINAS + ' oficinas. Quita una.');
      x.sucursales = x.sucursales.concat({ id: F.azar(4), nombre: nombreValido(d.agregar), punto: null, radio: 100, precisionMax: 100, redes: [] });
      sinNombresRepetidos(x);
    } else if (d.quitar !== undefined) {
      if (d.quitar === PRINCIPAL) throw falla(400, 'La primera oficina no se puede quitar (así nadie se queda sin oficina). Puedes cambiarle el nombre o registrarla en otro lugar.');
      // Su computadora fija se va con ella, y queda en el historial
      x.computadoras.filter(p => p.oficina === d.quitar).forEach(p => desmarcar(x, p.id, quien, 'se quitó su oficina', reloj()));
      x.sucursales = x.sucursales.filter(s => s.id !== d.quitar);
      // Quien solo era de la que se quitó pasa a la principal
      const nuevas = {};
      Object.keys(x.asignadas).forEach(uid => {
        const a = x.asignadas[uid];
        const l = a === '*' ? a : a.filter(id => id !== d.quitar);
        if (l === '*' || (l.length && !(l.length === 1 && l[0] === PRINCIPAL))) nuevas[uid] = l;
      });
      x.asignadas = nuevas;
      if (!hayGuardadas(x)) x.requiere.red = false;
      // Su tarjeta NFC se va con ella; si ya no queda ninguna donde haya gente, el candado se apaga
      if (tarjetaDe(x, d.quitar)) {
        const resto = Object.assign({}, x.nfc);
        delete resto[d.quitar];
        x.nfc = resto;
      }
      if (x.requiere.nfc && !hayNfcEnUso(x, gente)) x.requiere.nfc = false;
    } else if (d.punto !== undefined) {
      ponerEnOficina(x, oficinaPorId(x, String(d.oficina || '')).id, { punto: puntoValido(d.punto) });
    } else throw falla(400, 'No se entendió qué cambiar de las oficinas');
  });
  return respuestaConfig('ok', c, req, quien);
}
async function adminRed(quien, d, req) {
  const ip = ipDe(req);
  const id = String(d.oficina || PRINCIPAL);
  let faltan = [];
  const c = await guardarConfig(quien, (x, gente) => {
    const seExigia = x.requiere.red;
    if (d.cambios) aplicarCambios(x, d.cambios, gente);
    const o = oficinaPorId(x, id);
    faltan = [];
    if (d.quitar) {
      // Si era el que mantenía una computadora, también se desmarca (si no, lo volvería a poner sola)
      o.redes.filter(r => r.ip === d.quitar && r.pc).forEach(r => desmarcar(x, r.pc, quien, 'se quitó el wifi que mantenía', reloj()));
      ponerEnOficina(x, id, { redes: oficinaPorId(x, id).redes.filter(r => r.ip !== d.quitar) });
      if (!hayGuardadas(x)) x.requiere.red = false;
    } else {
      if (!ip) throw falla(400, 'No se pudo ver la red desde la que te conectas');
      if (esRetransmision(ip)) throw falla(400, 'No se guardó: este aparato está escondiendo su internet (Relay privado de iCloud, "Limitar rastreo de dirección IP" o una VPN). Apágalo, conéctate al wifi de ' + o.nombre + ' y vuelve a intentar.', 'relay');
      const otra = oficinasDe(x).find(y => y.id !== id && tieneRed(y, ip));
      if (otra) throw falla(400, 'Ese internet ya está registrado en ' + otra.nombre + ' y una red solo sirve para una oficina. Revisa que estés conectado al wifi de ' + o.nombre + ' (no a otro ni a los datos del celular).', 'red_repetida');
      if (!tieneRed(o, ip)) {
        // Antes se borraba el más viejo sin avisar; ahora Dirección decide cuál quitar
        if (o.redes.length >= MAX_REDES) throw falla(400, '"' + o.nombre + '" ya tiene ' + MAX_REDES + ' wifis guardados. Quita alguno (el que ya no uses) y vuelve a intentar.', 'muchas_redes');
        ponerEnOficina(x, id, { redes: o.redes.concat({ ip, nombre: o.nombre, desde: reloj() }) });
      }
      // Registrado a mano: la computadora fija ya no lo reemplaza
      else if (o.redes.some(r => r.pc && mismaRed(r.ip, ip))) ponerEnOficina(x, id, { redes: o.redes.map(r => (r.pc && mismaRed(r.ip, ip) ? { ip: r.ip, nombre: r.nombre, desde: r.desde } : r)) });
      // Pedido del dueño: con que coincida la ubicación se puede checar. Registrar el wifi NO lo vuelve obligatorio;
      // solo se exige si Dirección lo activa a propósito en "Qué se exige para checar"
      x.requiere.red = seExigia;
    }
  });
  return Object.assign(await respuestaConfig('ok', c, req, quien), { faltaWifi: !d.quitar && !c.requiere.red ? faltan.map(o => o.nombre) : [] });
}
async function adminLiberar(quien, d, req) {
  await exigirAdmin(quien);
  const uid = String(d.uid || '');
  const gente = await equipo();
  let bloqueo = '';
  const c = await cambiarConfig(x => {
    bloqueo = '';
    if (!x.telefonos[uid]) return false;
    if (uid === quien.uid) {
      bloqueo = porQueNoLoMio(x, uid, reloj(), gente);
      if (bloqueo) return false;
      marcar(x, quien, 'yo', 'liberó su propio teléfono', reloj());
    } else anotar(x, quien, 'Liberó el teléfono de ' + x.telefonos[uid].nombre, reloj());
    delete x.telefonos[uid];
  });
  if (bloqueo) throw noPropio(bloqueo);
  return respuestaConfig('ok', c, req, quien);
}
async function adminKiosco(quien, d, req) {
  const c = await guardarConfig(quien, x => {
    if (d.quitar) {
      const k = x.kioscos.find(y => y.id === d.quitar);
      if (!k) return;
      x.kioscos = x.kioscos.filter(y => y.id !== d.quitar);
      anotar(x, quien, 'Quitó el enlace de pantalla "' + k.nombre + '"', reloj());
    } else {
      if (x.kioscos.length >= 5) throw falla(400, 'Ya hay 5 enlaces de pantalla. Quita uno.');
      const k = { id: F.azar(6), nombre: texto(d.nombre, 40) || 'Pantalla de la oficina', creado: reloj(), por: quien.nombre };
      x.kioscos = x.kioscos.concat(k);
      anotar(x, quien, 'Creó el enlace de pantalla "' + k.nombre + '"', reloj());
    }
  });
  return respuestaConfig('ok', c, req, quien);
}

// ── Computadora fija de una oficina ──
// Es opcional. Dirección, sentada en esa computadora, la marca. La computadora genera una llave que no se puede copiar y,
// mientras tenga el gestor abierto con la sesión de quien la marcó, mantiene al día el internet de SU oficina: reemplaza
// solo lo que ella misma puso. Cambia algo únicamente si además su ubicación sigue dentro de la oficina.
const dondePc = (c, id) => c.computadoras.find(p => p.id === id);
function anotarPc(c, pc, que, ahora, extra) {
  const l = c.pcHist.concat(Object.assign({ t: ahora, pc: pc.id, oficina: pc.oficina, equipo: pc.equipo, por: pc.por, que }, extra || {}));
  // Se recorta por lo más viejo, pero los cambios de hoy se quedan: de ahí sale el tope diario (llenar el historial con
  // otras cosas no lo reinicia)
  const hoy = local(ahora).fecha;
  let sobran = l.length - 40;
  c.pcHist = l.filter(h => {
    if (sobran <= 0 || (h.que === 'cambio' && local(h.t).fecha === hoy)) return true;
    sobran--;
    return false;
  });
}
// Una computadora quieta puede repetir justo el punto de la oficina (si se registró desde ella), así que no se rechaza:
// se deja dicho en el historial, porque también es lo que pasa si alguien copia el punto a mano
const ojoPunto = (o, ubic) => (ubic.lat === o.punto.lat && ubic.lng === o.punto.lng ? '. Ojo: mandó exactamente la ubicación registrada de la oficina (es normal si esa ubicación se tomó desde esta computadora)' : '');
// Se deja de usar: lo que mantenía se queda guardado como registrado a mano (nadie lo vuelve a cambiar solo)
function desmarcar(c, id, quien, motivo, ahora) {
  const pc = dondePc(c, id);
  if (!pc) return false;
  c.computadoras = c.computadoras.filter(p => p.id !== id);
  const o = oficinasDe(c).find(x => x.id === pc.oficina);
  if (o) ponerEnOficina(c, o.id, { redes: o.redes.map(r => (r.pc === id ? { ip: r.ip, nombre: r.nombre, desde: r.desde } : r)) });
  anotarPc(c, pc, 'quitada', ahora, { texto: quien.nombre + ' la dejó de usar' + (motivo ? ' (' + motivo + ')' : '') });
  anotar(c, quien, 'Dejó de usar la computadora fija de ' + (o ? o.nombre : 'una oficina'), ahora);
  return true;
}
// ¿Hay algo que cambiar? No, si lo que ella puso sigue siendo este internet, o si no ha puesto nada y este ya vale ahí
function faltaCambiar(o, pcId, ip) {
  const suya = o.redes.find(r => r.pc === pcId);
  if (suya) return !mismaRed(suya.ip, ip);
  return !tieneRed(o, ip);
}
// Todos los candados: si algo no cuadra regresa por qué, y no se cambia nada
function problemaPc(c, o, pcId, ip, ubic) {
  const no = (motivo, dice) => ({ motivo, texto: dice });
  if (!ip) return no('sin_internet', 'No se pudo ver desde qué internet está conectada.');
  if (esRetransmision(ip)) return no('relay', 'La computadora está escondiendo su internet (VPN o Relay privado). Hay que apagarlo.');
  const otra = oficinasDe(c).find(y => y.id !== o.id && tieneRed(y, ip));
  if (otra) return no('otra_oficina', 'Está saliendo por el internet registrado en ' + otra.nombre + '.');
  if (!o.punto) return no('sin_punto', 'Primero registra la ubicación de ' + o.nombre + '.');
  if (!ubic) return no('sin_ubicacion', 'No llegó la ubicación de la computadora. Revisa que tenga la ubicación prendida y con permiso.');
  if (ubic.edad > 60000 || ubic.edad < -10000) return no('ubicacion_vieja', 'La computadora mandó una ubicación vieja.');
  if (ubic.precision > PC_PRECISION) return no('precision', 'La ubicación de la computadora es muy imprecisa (±' + distanciaTexto(ubic.precision) + '; se necesita ±' + PC_PRECISION + ' m o menos).');
  if (ubic.precision <= 1) return no('ubicacion_rara', 'La ubicación parece escrita a mano o falsa.');
  const dist = metros(o.punto, ubic);
  if (dist > o.radio + Math.min(ubic.precision, PC_MARGEN)) return no('lejos', 'La computadora está a ' + distanciaTexto(dist) + ' de ' + o.nombre + '.');
  if (!o.redes.some(r => r.pc === pcId) && !tieneRed(o, ip) && redesBuenas(o).length >= MAX_REDES) return no('lleno', o.nombre + ' ya tiene ' + MAX_REDES + ' wifis guardados. Quita uno.');
  return null;
}
const cambiosDeHoy = (c, oficina, ahora) => c.pcHist.filter(h => h.oficina === oficina && h.que === 'cambio' && local(h.t).fecha === local(ahora).fecha).length;
// Pone el internet actual como el que mantiene esa computadora: solo se reemplaza lo suyo. Regresa el que tenía
function ponerRedPc(c, o, pcId, ip, ahora) {
  const antes = o.redes.find(r => r.pc === pcId);
  let redes = o.redes.filter(r => r.pc !== pcId);
  if (!redes.some(r => !esRetransmision(r.ip) && mismaRed(r.ip, ip))) redes = redes.concat({ ip, nombre: o.nombre, desde: ahora, pc: pcId });
  // Si no caben, salen primero las que de todos modos no sirven
  if (redes.length > MAX_REDES) { const i = redes.findIndex(r => esRetransmision(r.ip)); if (i >= 0) redes.splice(i, 1); }
  ponerEnOficina(c, o.id, { redes });
  return antes ? antes.ip : '';
}
function verificarPc(quien, d, req, destino) {
  const ahora = reloj(), ip = ipDe(req), ubic = leerUbicacion(d.ubicacion);
  if (!F.retoPcValido(quien.uid, ip, d.reto, ahora)) throw falla(400, 'La solicitud caducó o cambió el internet en ese momento. Vuelve a intentar.', 'reto');
  const aparato = F.aparatoDe(d.aparato, mensajeFirmado({ reto: d.reto, tipo: 'pc:' + destino }, ubic, ''));
  if (!aparato) throw falla(400, 'No se pudo identificar esta computadora. No uses modo incógnito.', 'pc_llave');
  return { ahora, ip, ubic, aparato };
}
async function adminPcReto(quien, d, req) {
  const ahora = reloj();
  return { ok: true, ahora, reto: F.crearRetoPc(quien.uid, ipDe(req), ahora) };
}
// Marcar esta computadora como la fija de una oficina, o dejar de usar una
async function adminPc(quien, d, req) {
  const conf = await exigirAdmin(quien);
  if (conf.estado !== 'ok') throw falla(409, 'Primero guarda la configuración en Ajustes.', 'sin_configurar');
  if (d.quitar !== undefined) {
    const c = await guardarConfig(quien, x => { desmarcar(x, String(d.quitar), quien, '', reloj()); });
    return respuestaConfig('ok', c, req, quien);
  }
  const id = String(d.oficina || '');
  if (/iPhone|iPad|Android|Mobile/i.test(String((req.headers || {})['user-agent'] || ''))) throw falla(400, 'Esto solo se hace en una computadora de la oficina, no en un teléfono o tableta.', 'pc_telefono');
  const v = verificarPc(quien, d, req, id);
  const nuevoId = F.azar(6);
  const c = await guardarConfig(quien, (x, gente) => {
    if (d.cambios) aplicarCambios(x, d.cambios, gente);
    oficinaPorId(x, id);
    const seExigia = x.requiere.red;
    // Una computadora por oficina y una oficina por computadora. La anterior se va junto con lo que ella mantenía
    x.computadoras.filter(p => p.oficina === id || p.h === v.aparato.h).forEach(p => {
      const y = oficinasDe(x).find(z => z.id === p.oficina);
      if (y && y.id === id) ponerEnOficina(x, id, { redes: y.redes.filter(r => r.pc !== p.id) });
      desmarcar(x, p.id, quien, 'se marcó otra vez', v.ahora);
    });
    const o = oficinaPorId(x, id);
    const mal = problemaPc(x, o, nuevoId, v.ip, v.ubic);
    if (mal) throw falla(400, 'No se marcó. ' + mal.texto, mal.motivo);
    const pc = { id: nuevoId, oficina: id, h: v.aparato.h, uid: quien.uid, por: quien.nombre, equipo: texto(d.equipo, 40) || 'Computadora', desde: v.ahora };
    x.computadoras = x.computadoras.concat(pc);
    ponerRedPc(x, o, nuevoId, v.ip, v.ahora);
    x.requiere.red = seExigia;
    anotarPc(x, pc, 'marcada', v.ahora, { texto: quien.nombre + ' la marcó como computadora fija' + ojoPunto(o, v.ubic), ahora: v.ip });
    anotar(x, quien, 'Marcó una computadora fija para ' + o.nombre + ' (' + pc.equipo + ')', v.ahora);
  });
  return Object.assign(await respuestaConfig('ok', c, req, quien), { marcada: nuevoId });
}
// Lo que manda la computadora cada tantos minutos. Lecturas: la configuración. Solo escribe si hay que cambiar algo, o
// la primera vez (cada 12 horas) que algo no cuadra
async function adminPcLatido(quien, d, req) {
  const conf = await exigirAdmin(quien);
  if (conf.estado !== 'ok') throw falla(409, 'La configuración del checador cambió por fuera. Dirección debe revisarla en Ajustes.', 'config');
  const id = String(d.id || '');
  const pc = dondePc(conf.c, id);
  if (!pc) return { ok: true, estado: 'no_marcada' };
  if (pc.uid !== quien.uid) throw falla(403, 'Esta computadora la marcó otra persona. Solo funciona con su sesión.', 'pc_sesion');
  const v = verificarPc(quien, d, req, id);
  if (v.aparato.h !== pc.h) {
    // Con la sesión correcta pero otra llave: puede ser alguien haciéndose pasar. No cambia nada y Dirección lo ve
    await cambiarConfig(x => {
      const p = dondePc(x, id);
      if (!p || x.pcHist.some(h => h.pc === id && h.motivo === 'pc_llave' && v.ahora - h.t < PC_REPETIR)) return false;
      anotarPc(x, p, 'rechazo', v.ahora, { motivo: 'pc_llave', texto: 'No cambió nada. Un aparato que no es la computadora marcada quiso cambiar el wifi con la sesión de ' + p.por + ' (o a esa computadora se le borraron los datos).', ahora: v.ip });
    }).catch(e => console.error('checador: no se anotó la otra llave', e && e.message));
    throw falla(403, 'Esta no es la computadora que se marcó (o se le borraron los datos). Márcala otra vez en Ajustes.', 'pc_llave');
  }
  const o = oficinasDe(conf.c).find(x => x.id === pc.oficina);
  if (!o) return { ok: true, estado: 'no_marcada' };
  if (!faltaCambiar(o, id, v.ip)) return { ok: true, estado: 'igual', oficina: o.nombre };
  let salida = null;
  await cambiarConfig(x => {
    // Se revisa otra vez ya dentro de la transacción: pudieron desmarcarla o cambiar algo en ese momento
    const p = dondePc(x, id), y = p && oficinasDe(x).find(z => z.id === p.oficina);
    if (!p || p.h !== v.aparato.h || !y) { salida = { estado: 'no_marcada' }; return false; }
    if (!faltaCambiar(y, id, v.ip)) { salida = { estado: 'igual', oficina: y.nombre }; return false; }
    let mal = problemaPc(x, y, id, v.ip, v.ubic);
    if (!mal && cambiosDeHoy(x, y.id, v.ahora) >= PC_CAMBIOS_DIA) mal = { motivo: 'limite', texto: 'Hoy el internet ya cambió ' + PC_CAMBIOS_DIA + ' veces. Ya no se cambia solo: revisa la conexión y, si está bien, regístralo a mano.' };
    if (mal) {
      salida = { estado: 'rechazado', oficina: y.nombre, motivo: mal.motivo, texto: mal.texto };
      if (x.pcHist.some(h => h.pc === id && h.que === 'rechazo' && h.motivo === mal.motivo && v.ahora - h.t < PC_REPETIR)) return false;
      anotarPc(x, p, 'rechazo', v.ahora, { motivo: mal.motivo, texto: 'No cambió nada. ' + mal.texto, ahora: v.ip });
      return true;
    }
    const antes = ponerRedPc(x, y, id, v.ip, v.ahora);
    anotarPc(x, p, 'cambio', v.ahora, { texto: 'Actualizó sola el wifi de ' + y.nombre + ojoPunto(y, v.ubic), antes, ahora: v.ip });
    anotar(x, { nombre: 'Computadora fija (' + p.por + ')', uid: p.uid }, 'Actualizó sola el wifi de ' + y.nombre, v.ahora);
    salida = { estado: 'cambiado', oficina: y.nombre };
    return true;
  });
  return Object.assign({ ok: true }, salida);
}

// Códigos para la pantalla: se entregan varios minutos de una vez (una sola lectura cada 5 minutos)
const LOTE_CODIGOS = 11;
async function codigos(quien, tokenKiosco) {
  let id = 'dir', nombre = 'Oficina';
  if (tokenKiosco !== undefined) {
    id = F.kioscoDe(tokenKiosco);
    if (!id) throw falla(401, 'Este enlace de pantalla no es válido.', 'kiosco');
    const conf = await leerConfig();
    const k = conf.estado === 'ok' && conf.c.kioscos.find(x => x.id === id);
    if (!k) throw falla(401, 'Este enlace de pantalla ya no es válido. Pide uno nuevo a Dirección.', 'kiosco');
    nombre = k.nombre;
  } else {
    const conf = await exigirAdmin(quien);
    if (conf.estado !== 'ok') throw falla(409, 'Primero configura el checador en Ajustes.', 'sin_configurar');
  }
  const ahora = reloj(), w = F.ventanaDe(ahora);
  return { ok: true, ahora, paso: F.PASO, nombre, codigos: Array.from({ length: LOTE_CODIGOS }, (_, i) => ({ desde: (w + i) * F.PASO, codigo: F.codigoDe(id, w + i) })) };
}

// Corrección manual: no borra ni cambia nada; agrega un registro marcado como manual, con motivo y quién lo hizo
async function adminCorregir(quien, d) {
  const conf = await exigirAdmin(quien);
  if (conf.estado !== 'ok') throw falla(409, 'Primero guarda la configuración en Ajustes.', 'sin_configurar');
  const c = conf.c, ahora = reloj(), hoy = local(ahora).fecha;
  const tipo = String(d.tipo || ''), fecha = String(d.fecha || ''), motivo = texto(d.motivo, 300);
  if (!TIPOS.concat('justificante').includes(tipo)) throw falla(400, 'Elige qué vas a corregir');
  if (!esFecha(fecha) || fecha > hoy || fecha < sumarDias(hoy, -MAX_DIAS)) throw falla(400, 'La fecha debe ser de los últimos ' + MAX_DIAS + ' días');
  if (motivo.length < 5) throw falla(400, 'Escribe el motivo de la corrección');
  const hora = tipo === 'justificante' ? '00:00' : String(d.hora || '');
  if (minutosDe(hora) === null) throw falla(400, 'La hora no es válida');
  const t = epochDe(fecha, hora);
  if (t > ahora) throw falla(400, 'Esa hora todavía no llega');
  const gente = await equipo();
  const persona = gente.find(u => u.uid === d.uid);
  if (!persona) throw falla(400, 'Elige a la persona');
  const propio = persona.uid === quien.uid;
  const bloqueo = propio ? porQueNoLoMio(c, quien.uid, ahora, gente) : '';
  if (bloqueo) throw noPropio(bloqueo);
  if (propio && marcasVigentes(c, ahora).length >= MAX_MARCAS) throw marcasLlenas(); // antes de guardar el registro
  const l = local(t);
  const r = await agregarAlDia(fecha, c.inicio, () => ({
    nuevo: {
      id: F.azar(8), uid: persona.uid, nombre: persona.nombre, tipo, t, fecha, hora: tipo === 'justificante' ? '' : hora, manual: true,
      motivo, por: quien.uid, porNombre: quien.nombre, capturado: ahora, retardo: retardoDe(c, l, tipo), sosp: [], cfgV: c.v || 0
    }
  }));
  await cambiarPersona(persona.uid, p => { guardarEnHistorial(p, r.nuevo); });
  // Si esta corrección fue lo primero de ese día, la limpieza de fotos no debe saltarse
  if (!r.nuevo.prev) await limpiarFotos(c, hoy);
  const hecho = 'Corrección manual: ' + NOMBRE_TIPO[tipo] + ' de ' + persona.nombre + ' el ' + fechaCorta(fecha) + (r.nuevo.hora ? ' a las ' + r.nuevo.hora : '') + '. Motivo: ' + motivo;
  await cambiarConfig(x => { if (propio) marcar(x, quien, 'yo', hecho, ahora); else anotar(x, quien, hecho, ahora); });
  return { ok: true, registro: resumenReg(r.nuevo) };
}

// Lo llama api/usuarios cuando se reactiva una cuenta dada de baja con contraseña nueva: si esa persona está en «quién
// administra», quien la reactivó podría entrar como ella, así que Dirección lo ve
async function cuentaReactivada(por, uid, nombre) {
  const conf = await leerConfig();
  if (conf.estado !== 'ok' || !conf.c.admins.includes(uid)) return;
  await cambiarConfig(x => { marcar(x, por, 'rev', 'reactivó con contraseña nueva la cuenta de ' + texto(nombre, 80) + ', que está en «quién administra»', reloj(), MAX_MARCAS + 50); });
}

// La foto de un registro, solo cuando Dirección la pide. Lecturas: configuración, el día y la foto
async function adminFoto(quien, d) {
  const conf = await exigirAdmin(quien);
  // Con la configuración tocada por fuera no se sabe quién administra de verdad: las fotos no se enseñan
  if (conf.estado !== 'ok') throw falla(409, 'Primero revisa y guarda la configuración en Ajustes.', 'sin_configurar');
  const fecha = String(d.fecha || ''), id = String(d.id || '');
  if (!esFecha(fecha)) throw falla(400, 'Fecha no válida');
  const r = revisarDia(fecha, await fb().obtener(DIAS, fecha), 0).registros.find(x => x.id === id);
  if (!r || !r.foto || !/^[a-f0-9]{40}(-[a-f0-9]{8})?$/.test(r.foto.doc)) throw falla(404, 'Ese registro no tiene foto, o fue alterado.', 'foto');
  const base = { ok: true, nombre: r.nombre, tipo: r.tipo, fecha, hora: r.hora, gesto: r.foto.gesto, sosp: r.sosp || [] };
  if (fotoVencida(conf.c, fecha, local(reloj()).fecha)) {
    await fb().borrar(FOTO.COLECCION, r.foto.doc).catch(() => {});
    return Object.assign(base, { estado: 'vencida' });
  }
  const doc = await fb().obtener(FOTO.COLECCION, r.foto.doc);
  if (!doc) return Object.assign(base, { estado: 'falta' });
  if (FOTO.huellaDe(doc.jpg) !== r.foto.h) return Object.assign(base, { estado: 'alterada' });
  return Object.assign(base, { estado: 'ok', imagen: 'data:image/jpeg;base64,' + doc.jpg });
}

// Reporte por fechas. Lecturas: 1 por cada día pedido + los meses + una ficha por persona
// Resumen por trabajador del periodo (semanal o mensual): solo cuenta e informa. "Cumple bono" es una sugerencia
// (puntual o en tolerancia todas las jornadas elegibles, sin retardos ni faltas sin justificar); no toca la nómina.
function resumenPorPersona(personas, dias) {
  return personas.map(p => {
    const r = { uid: p.uid, nombre: p.nombre, programados: 0, justificados: 0, elegibles: 0, asistencias: 0, puntual: 0, tolerancia: 0, retardo: 0, grave: 0, minutosRetardo: 0, faltas: 0, sinSalida: 0, porLlegar: 0 };
    dias.forEach(dia => {
      const f = dia.filas.find(x => x.uid === p.uid);
      if (!f || f.situacion === 'descanso') return;
      if (f.situacion === 'por_llegar') { r.porLlegar++; return; }
      if (dia.laboral) r.programados++;
      if (f.situacion === 'justificado') { r.justificados++; return; }
      if (f.situacion === 'falta') { r.faltas++; return; }
      if (f.entrada) {
        r.asistencias++;
        if (f.nivel && r[f.nivel] !== undefined) r[f.nivel]++;
        if (f.nivel === 'retardo' || f.nivel === 'grave') r.minutosRetardo += f.tarde || 0;
      }
      if (f.sinSalida) r.sinSalida++;
    });
    r.elegibles = Math.max(0, r.programados - r.justificados);
    r.puntualidad = r.elegibles ? Math.round((r.puntual + r.tolerancia) / r.elegibles * 100) : null;
    r.cumpleBono = r.elegibles > 0 && r.retardo === 0 && r.grave === 0 && r.faltas === 0 && r.puntual + r.tolerancia >= r.elegibles;
    return r;
  }).filter(r => r.programados || r.asistencias || r.porLlegar);
}

async function adminReporte(quien, d) {
  return reporteDe(await exigirAdmin(quien), d || {});
}
async function reporteDe(conf, d) {
  const c = conf.c, ahora = reloj(), l = local(ahora), hoy = l.fecha;
  const hasta = esFecha(d.hasta) && d.hasta < hoy ? d.hasta : hoy;
  const desde = esFecha(d.desde) && d.desde <= hasta ? d.desde : hasta;
  const fechas = [];
  for (let f = desde; f <= hasta && fechas.length <= MAX_DIAS; f = sumarDias(f, 1)) fechas.push(f);
  if (fechas.length > MAX_DIAS) throw falla(400, 'Pide como máximo ' + MAX_DIAS + ' días a la vez');
  const gente = await equipo();
  // Desde cuándo se le cuentan faltas: la fecha de su cuenta (esa no se puede cambiar desde la base)
  await Promise.all(gente.map(async u => { const t = await fb().cuentaCreada(u.uid); if (t) u.creado = local(t).fecha; }));
  // Primero los meses y luego los días: así un registro que entra en ese instante no parece borrado
  const meses = {};
  for (const m of [...new Set(fechas.map(f => f.slice(0, 7)))]) meses[m] = await leerMes(m);
  // (al guardar se escribe el día y después el mes y la ficha; las fichas se leen antes que los días)
  const fichas = await Promise.all(gente.map(u => leerPersona(u.uid)));
  const docs = await Promise.all(fechas.map(f => fb().obtener(DIAS, f)));

  const alertas = [];
  if (conf.estado === 'alterada') alertas.push('La configuración del checador fue modificada por fuera del sistema. Revísala y guárdala de nuevo en Ajustes.');
  if (conf.estado === 'borrada') alertas.push('La configuración del checador fue borrada. Vuelve a guardarla en Ajustes.');
  Object.keys(meses).forEach(m => {
    const idx = meses[m];
    if (idx.mal) alertas.push('El control del mes ' + m + ' fue modificado por fuera del checador.');
    if (idx.falta && fechas.some((f, i) => f.startsWith(m) && docs[i] && docs[i].v > 0)) alertas.push('Falta el control del mes ' + m + ' (alguien lo borró).');
  });

  const porDia = fechas.map((f, i) => revisarDia(f, docs[i], meses[f.slice(0, 7)].dias[f.slice(8)] || 0));
  porDia.forEach(x => alertas.push(...x.alertas));
  // La ficha de cada persona recuerda sus registros: si uno ya no está en su día, alguien lo quitó
  fichas.forEach((p, i) => {
    if (p.alterado && local(p.alterado).fecha >= desde) alertas.push('La ficha de ' + gente[i].nombre + ' fue modificada por fuera del checador.');
    (p.hist || []).forEach(h => {
      const n = fechas.indexOf(h.fecha);
      if (n >= 0 && !porDia[n].registros.some(r => r.id === h.id)) alertas.push(fechaCorta(h.fecha) + ': desapareció o se alteró la ' + NOMBRE_TIPO[h.tipo] + ' de ' + gente[i].nombre + ' (' + h.hora + ').');
    });
  });
  if (conf.estado === 'ok' && porDia.some(x => x.registros.some(r => r.cfgV > (c.v || 0)))) alertas.push('La configuración se regresó a una copia anterior (alguien la reemplazó por fuera).');

  // Mismo teléfono usado por dos personas en el periodo
  const aparatos = new Map();
  porDia.forEach(x => x.registros.forEach(r => { if (r.equipo) aparatos.set(r.equipo, (aparatos.get(r.equipo) || new Map()).set(r.uid, r.nombre)); }));
  aparatos.forEach(m => { if (m.size > 1) alertas.push('Un mismo teléfono se usó para: ' + [...m.values()].join(' y ') + '.'); });

  const nombres = new Map(gente.map(u => [u.uid, u]));
  porDia.forEach(x => x.registros.forEach(r => { if (!nombres.has(r.uid)) nombres.set(r.uid, { uid: r.uid, nombre: r.nombre, rol: '', baja: true }); }));
  const personas = [...nombres.values()].map(u => ({ uid: u.uid, nombre: u.nombre, rol: u.rol, baja: !!u.baja, creado: u.creado || '', checa: !u.baja && !c.excluidos.includes(u.uid) }));

  const limite = (minutosDe(c.horaEntrada) || 0) + c.tolerancia;
  // En cuál oficina se hizo cada registro (los anteriores a tener varias son de la principal; los manuales, de ninguna)
  const oficinas = oficinasDe(c);
  const oficinaDe = r => {
    if (!r || r.manual) return '';
    const o = oficinas.find(x => x.id === (r.ofi || PRINCIPAL));
    return o ? o.nombre : texto(r.ofiNombre, 40);
  };
  const dias = fechas.map((f, i) => {
    const laboral = c.dias.includes(new Date(f + 'T12:00:00Z').getUTCDay());
    const filas = [];
    personas.forEach(p => {
      const suyos = porDia[i].registros.filter(r => r.uid === p.uid);
      const malos = porDia[i].falsos.filter(r => r.uid === p.uid);
      const debia = p.checa && laboral && !!c.inicio && f >= c.inicio && (!p.creado || f >= p.creado);
      if (!suyos.length && !malos.length && !debia) return;
      const e = efectivos(suyos);
      let situacion;
      if (e.entrada) situacion = e.entrada.retardo ? 'retardo' : 'a_tiempo';
      else if (e.justificante) situacion = 'justificado';
      else if (!debia) situacion = suyos.length || malos.length ? 'sin_entrada' : 'descanso';
      else if (f === hoy && l.min <= limite) situacion = 'por_llegar';
      else situacion = 'falta';
      const hora = t => (e[t] ? e[t].hora : '');
      filas.push({
        uid: p.uid, nombre: p.nombre, situacion, oficina: oficinaDe(e.entrada), oficinaSalida: oficinaDe(e.salida), entrada: hora('entrada'), comidaSale: hora('comida_sale'), comidaRegresa: hora('comida_regresa'), salida: hora('salida'),
        retardo: e.entrada ? e.entrada.retardo : 0, nivel: nivelDe(c, e.entrada), tarde: minutosTarde(c, e.entrada), folio: folioDe(e.entrada), sinSalida: !!e.entrada && !e.salida && f < hoy,
        sinWifi: suyos.some(r => r.sinWifi), propio: suyos.some(r => r.manual && r.por === r.uid),
        manual: suyos.some(r => r.manual), alterado: malos.length > 0, justificante: e.justificante ? e.justificante.motivo : '',
        sospechas: [...new Set(suyos.reduce((a, r) => a.concat(r.sosp || []), []))],
        registros: suyos.map(r => Object.assign(resumenReg(r), { folio: folioDe(r), nivel: nivelDe(c, r), sinWifi: !!r.sinWifi, propio: !!r.manual && r.por === r.uid, oficina: oficinaDe(r), dist: r.dist == null ? null : r.dist, precision: r.ubic ? r.ubic.precision : null, equipo: r.equipoNombre || '', sosp: r.sosp || [], motivo: r.motivo || '', porNombre: r.porNombre || '', foto: r.foto ? (fotoVencida(c, f, hoy) ? 'vencida' : 'si') : '', gesto: r.foto ? r.foto.gesto : '', ...(r.presencia ? { presencia: r.presencia.map(k => texto(k, 12)) } : {}) }))
          .concat(malos.map(r => ({ tipo: tipoConocido(r.tipo), hora: texto(r.hora, 8), alterado: true, sosp: [] })))
      });
    });
    return { fecha: f, laboral, filas };
  });
  const rechazos = [];
  fichas.forEach((p, i) => (p.rech || []).forEach(r => { const f = local(r.t).fecha; if (f >= desde && f <= hasta) rechazos.push({ uid: gente[i].uid, nombre: gente[i].nombre, fecha: f, hora: local(r.t).hora, t: r.t, tipo: r.tipo, motivo: r.motivo, dist: r.dist, con: texto(r.con, 80), ofi: texto(r.ofi, 120), ap: texto(r.ap, 40), ...(r.det ? { det: texto(r.det, 160) } : {}) }); }));
  rechazos.sort((a, b) => b.t - a.t);
  // Aunque ya se haya quitado la otra oficina, en esas fechas se sigue viendo dónde fue cada registro
  const varias = oficinas.length > 1 || porDia.some(x => x.registros.some(r => r.ofi && r.ofi !== PRINCIPAL));
  // Lo que Dirección debe atender del wifi: guardados que no sirven y lo que hizo o no pudo hacer la computadora fija
  const wifiMalo = conf.estado === 'ok' ? oficinas.filter(o => o.redes.some(r => esRetransmision(r.ip))).map(o => o.nombre) : [];
  const computadora = c.pcHist.filter(h => ahora - h.t < 3 * 86400000).slice(-8).reverse()
    .map(h => ({ fecha: local(h.t).fecha, hora: local(h.t).hora, que: h.que, texto: texto(h.texto, 300), oficina: (oficinas.find(o => o.id === h.oficina) || { nombre: '' }).nombre }));
  // Lo marcado de las fechas pedidas; y lo de los últimos 7 días se ve siempre
  const marcas = conf.estado === 'ok' ? vistaMarcas(c.marcas.filter(m => { const f = local(m.t).fecha; return f >= sumarDias(hoy, -6) || (f >= desde && f <= hasta); })) : [];
  return { ok: true, ahora, hoy, desde, hasta, marcas, varias, estadoConfig: conf.estado, horaEntrada: c.horaEntrada, tolerancia: c.tolerancia, limiteGrave: c.limiteGrave, inicio: c.inicio || '', personas, dias,
    resumen: resumenPorPersona(personas, dias), alertas: [...new Set(alertas)], rechazos: rechazos.slice(0, 60), wifiMalo, computadora };
}

// ── Alertas a Dirección (Maya Check), con el tick de cada 5 minutos ──
// · Al acabarse la tolerancia (08:16 con entrada 08:00 y 15 min) y al empezar el retardo grave (08:41): quién no ha
//   registrado entrada (sin registro no es falta: puede tener permiso o comisión) y quién llegó con retardo.
// · Sábado después de las 14:00: resumen de la semana por persona, con quien acumula retardos (sin sanción automática).
// Cada una sale una sola vez (reservar). Devuelve [{ clave, titulo, texto }] para que avisos.js las mande.
const RESERVA = 'config';
async function alertasDireccion(ahora) {
  const t = ahora || reloj(), l = local(t);
  const conf = await leerConfig();
  if (conf.estado !== 'ok' || !conf.c.inicio || l.fecha < conf.c.inicio) return [];
  const c = conf.c, base = minutosDe(c.horaEntrada) || 0, salida = [];
  const momentos = [{ k: 'tolerancia', min: base + c.tolerancia + 1, titulo: 'Checador: se acabó la tolerancia' }];
  if (c.limiteGrave > c.tolerancia) momentos.push({ k: 'grave', min: base + c.limiteGrave + 1, titulo: 'Checador: empieza el retardo grave' });
  const hhmm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  const laboral = c.dias.includes(l.dia);
  // Solo el último momento que ya pasó (si el tick se atrasó, no salen dos seguidos), y antes de 2 horas
  const toca = laboral ? momentos.filter(m => l.min >= m.min && l.min < m.min + 120).pop() : null;
  if (toca && await fb().reservar(RESERVA, 'checador_alerta_' + toca.k, 'dia', l.fecha)) {
    const rep = await reporteDe(conf, {});
    const d = rep.dias[rep.dias.length - 1];
    const sin = d.filas.filter(f => f.situacion === 'falta' || (f.situacion === 'por_llegar' && !f.entrada)).map(f => f.nombre);
    const tarde = d.filas.filter(f => f.nivel === 'retardo' || f.nivel === 'grave').map(f => f.nombre + ' ' + f.entrada + (f.nivel === 'grave' ? ' (grave)' : ''));
    if (sin.length || tarde.length) {
      salida.push({ clave: toca.k, titulo: toca.titulo, texto: '*' + toca.titulo + ' (' + hhmm(toca.min) + ')*' +
        (sin.length ? '\nSin registro de entrada: ' + sin.join(', ') + '. Puede tener permiso o comisión: confírmalo antes de marcar falta.' : '\nTodos registraron entrada.') +
        (tarde.length ? '\nCon retardo: ' + tarde.join(', ') + '.' : '') });
    }
  }
  if (l.dia === 6 && l.min >= 14 * 60 && await fb().reservar(RESERVA, 'checador_semanal', 'dia', l.fecha)) {
    const rep = await reporteDe(conf, { desde: sumarDias(l.fecha, -5), hasta: l.fecha });
    const filas = rep.resumen.filter(r => r.programados || r.asistencias);
    if (filas.length) {
      const lineas = filas.map(r => '• ' + r.nombre + ': ' + r.asistencias + '/' + r.programados + ' asistencias' +
        (r.retardo + r.grave ? ' · ' + (r.retardo + r.grave) + ' retardo' + (r.retardo + r.grave > 1 ? 's' : '') + ' (' + r.minutosRetardo + ' min)' : '') +
        (r.faltas ? ' · ' + r.faltas + ' sin registro' : '') + (r.justificados ? ' · ' + r.justificados + ' justificado' + (r.justificados > 1 ? 's' : '') : '') +
        (r.puntualidad != null ? ' · ' + r.puntualidad + ' %' : ''));
      const acumulan = filas.filter(r => r.retardo + r.grave >= 3).map(r => r.nombre);
      salida.push({ clave: 'semanal', titulo: 'Checador: resumen de la semana', texto: '*Checador · semana del ' + fechaCorta(rep.desde) + ' al ' + fechaCorta(rep.hasta) + '*\n' + lineas.join('\n') +
        (acumulan.length ? '\n\nAcumulan 3 o más retardos: ' + acumulan.join(', ') + '. Solo es aviso: no se aplica ninguna sanción sola.' : '') +
        '\n\nEl detalle y el Excel están en Checador → Reporte.' });
    }
  }
  return salida;
}
// A quién le llegan: quien administra el checador (si no hay lista, todo Dirección)
async function destinatariosAlertas() {
  const conf = await leerConfig();
  const lista = await fb().leerColeccion('usuarios');
  return lista.filter(u => u && u.rol === 'admin' && typeof u.uid === 'string' && (!conf.c.admins.length || conf.c.admins.includes(u.uid)));
}

// ── WhatsApp (Maya Check): comandos fijos, sin IA ──
// "entrada", "salida", "mi asistencia" (con o sin acentos, mayúsculas o signos). '' si no es un comando del checador
function comandoWhatsApp(t) {
  const n = String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(checar )?entrada$/.test(n)) return 'entrada';
  if (/^(checar )?salida$/.test(n)) return 'salida';
  if (/^(mi )?asistencia$/.test(n) || n === 'mis checadas') return 'asistencia';
  return '';
}
// Sus registros de los últimos 7 días (2 lecturas: configuración y su ficha)
async function miAsistencia(uid) {
  const conf = await leerConfig();
  const c = conf.c, hoy = local(reloj()).fecha, desde = sumarDias(hoy, -6);
  const p = await leerPersona(uid);
  if (conf.estado === 'ok' && c.excluidos.includes(uid)) return 'Dirección marcó que tú no checas.';
  const hist = (p.hist || []).filter(h => h.fecha >= desde && h.fecha <= hoy);
  if (!hist.length) return 'No tienes registros en los últimos 7 días. Para checar escribe *ENTRADA* o *SALIDA*.';
  const lineas = [];
  for (let f = hoy; f >= desde; f = sumarDias(f, -1)) {
    const e = efectivos(hist.filter(h => h.fecha === f));
    if (!e.entrada && !e.salida) continue;
    const nivel = c.decirNivel && e.entrada ? NIVELES[nivelDe(c, e.entrada)] : '';
    lineas.push('• ' + fechaCorta(f) + ': ' + (e.entrada ? 'entrada ' + e.entrada.hora + (nivel ? ' (' + nivel.toLowerCase() + ')' : '') : 'sin entrada') + (e.salida ? ' · salida ' + e.salida.hora : ''));
  }
  return '*Tu asistencia, últimos 7 días*\n' + lineas.join('\n');
}

module.exports = {
  NIVELES, nivelDe, folioDe, reciboDe, textoRecibo, comandoWhatsApp, miAsistencia, resumenPorPersona, alertasDireccion, destinatariosAlertas,
  TIPOS, MAX_DIAS, MAX_FOTOS_DIA, texto, local, epochDe, metros, redDe, ipDe, mensajeFirmado, usarReloj,
  reto, checar, estado, codigos, probar, fallaAparato, cuentaReactivada, adminPc, adminPcReto, adminPcLatido, adminConfig, adminGuardar, adminOficina, adminNfc, adminRed, adminLiberar, adminKiosco, adminCorregir, adminReporte, adminFoto
};
