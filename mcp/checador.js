// Checador de entradas y salidas. TODO se decide aquí, en el servidor: la hora es la del servidor y el teléfono nunca
// escribe asistencias. Colecciones (cerradas al navegador en firestore.rules; además cada una va firmada):
//   checador_ajustes/general     configuración, quién administra, teléfonos ligados y enlaces de pantalla
//   checador_dias/{AAAA-MM-DD}   los registros de ese día (cada uno firmado y encadenado al anterior)
//   checador_meses/{AAAA-MM}     por cuál versión va cada día: delata un día borrado o regresado a una copia vieja
//   checador_personas/{uid}      su historial corto, sus últimas ubicaciones, el gesto pendiente e intentos rechazados
//   checador_fotos/{huella}      la foto de cada entrada y salida (su huella va firmada en el registro); caducan solas
// Cuida la cuota gratis de Firebase: solo lee documentos sueltos por fecha, nunca colecciones del checador completas.
const { fb } = require('./firebase');
const F = require('./checador-firma');
const FOTO = require('./checador-foto');

const ZONA = 'America/Mexico_City';
const AJUSTES = 'checador_ajustes', DIAS = 'checador_dias', MESES = 'checador_meses', PERSONAS = 'checador_personas';
const TIPOS = ['entrada', 'comida_sale', 'comida_regresa', 'salida'];
const NOMBRE_TIPO = { entrada: 'entrada', comida_sale: 'salida a comer', comida_regresa: 'regreso de comer', salida: 'salida', justificante: 'justificante' };
const MAX_DIAS = 62;
const MAX_INTENTOS_CODIGO = 8;
const MAX_FOTOS_DIA = 8; // envíos con foto por persona al día (normalmente son 2): nadie puede llenar la base a propósito
const MAX_RECHAZOS = 10; // intentos rechazados que se anotan cada 10 minutos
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
  oficina: null, radio: 100, precisionMax: 100, requiere: { ubicacion: true, qr: false, telefono: true, red: false }, redes: [],
  horaEntrada: '08:00', tolerancia: 10, dias: [1, 2, 3, 4, 5, 6], comida: false, foto: true, fotoDias: 60, excluidos: [], admins: [], telefonos: {}, kioscos: [], bitacora: []
});
const dondeAjustes = AJUSTES + '/general';

// estado: ok | nueva (nunca se ha configurado) | alterada (la cambiaron por fuera) | borrada
async function leerConfig() {
  const doc = await fb().obtener(AJUSTES, 'general');
  if (doc && F.valido(dondeAjustes, doc)) return { estado: 'ok', c: Object.assign(POR_DEFECTO(), copia(doc)) };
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

// Cambia la configuración en una transacción. fn(c) regresa false para no guardar
async function cambiarConfig(fn) {
  let resultado = null, motivo = '';
  await fb().modificar(AJUSTES, 'general', doc => {
    resultado = null; motivo = '';
    if (!F.valido(dondeAjustes, doc)) { motivo = 'alterada'; return null; }
    const c = Object.assign(POR_DEFECTO(), copia(doc));
    if (fn(c) === false) { resultado = c; return null; }
    c.v = nuevaVersion(c);
    resultado = sellarConfig(c);
    return resultado;
  });
  if (motivo || !resultado) throw falla(409, 'La configuración del checador cambió por fuera del sistema. Dirección debe revisarla en Ajustes.', 'config');
  return resultado;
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
function revisarUbicacion(c, ubic) {
  if (!c.oficina) throw falla(409, 'Dirección todavía no registra la ubicación de la oficina.', 'sin_oficina');
  if (!ubic) throw falla(400, 'No llegó tu ubicación. Permite la ubicación (GPS) para checar.', 'sin_ubicacion');
  if (ubic.edad > 60000 || ubic.edad < -10000) throw falla(400, 'La ubicación que mandó tu teléfono es vieja. Vuelve a intentar.', 'ubicacion_vieja');
  if (ubic.precision > c.precisionMax) throw falla(400, 'El GPS está impreciso (±' + distanciaTexto(ubic.precision) + '; se necesita ±' + c.precisionMax + ' m o menos). Acércate a una ventana o a la puerta, activa la "ubicación precisa" y vuelve a intentar.', 'precision');
  const dist = metros(c.oficina, ubic);
  if (dist > c.radio) throw falla(403, 'Estás a ' + distanciaTexto(dist) + ' de la oficina (se puede checar hasta ' + c.radio + ' m).', 'lejos', { distancia: Math.round(dist) });
  return dist;
}
const decimales = x => (String(x).split('.')[1] || '').length;
// Señales raras. No bloquean: Dirección las ve
function sospechasDe(c, p, ubic, ahora) {
  const s = [];
  if (!ubic) return s;
  if (ubic.precision <= 1) s.push('Precisión del GPS demasiado perfecta (±' + ubic.precision + ' m): común en apps de ubicación falsa.');
  if (decimales(ubic.lat) <= 4 && decimales(ubic.lng) <= 4) s.push('Coordenadas redondas, como escritas a mano.');
  if (c.oficina && ubic.lat === c.oficina.lat && ubic.lng === c.oficina.lng) s.push('Coordenadas idénticas al punto registrado de la oficina.');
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
  let dist = null, qr = null, foto = null;
  const ip = ipDe(req);
  const aparato = F.aparatoDe(d.aparato, mensajeFirmado(d, ubic, FOTO.huellaDe(d.foto)));
  const ligado = c.telefonos[quien.uid] || null;
  try {
    if (c.requiere.telefono) {
      if (!aparato) throw falla(400, 'No se pudo identificar tu teléfono. No uses modo incógnito y actualiza la página.', 'sin_telefono');
      if (ligado && ligado.h !== aparato.h) throw falla(403, 'Este no es tu teléfono ligado (es otro aparato, otro navegador, modo incógnito o se borraron los datos). Usa el tuyo o pide a Dirección que lo libere.', 'otro_telefono');
      if (!ligado && duenoDe(c, quien.uid, aparato.h)) throw telefonoAjeno(c, duenoDe(c, quien.uid, aparato.h));
    }
    if (c.requiere.red && !c.redes.some(r => redDe(r.ip) === redDe(ip))) throw falla(403, 'No estás conectado al internet de la oficina. Conéctate al wifi de la oficina y vuelve a intentar.', 'red');
    if (c.requiere.ubicacion) dist = revisarUbicacion(c, ubic);
    else if (ubic && c.oficina) dist = metros(c.oficina, ubic);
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
    // Se anotan pocos rechazos cada 10 minutos: insistir (aun con muchos envíos a la vez) no gasta la cuota en escrituras
    const lleno = p => (p.rech || []).filter(x => ahora - x.t < 10 * 60000).length >= MAX_RECHAZOS;
    if (e.status && e.motivo !== 'sin_oficina' && !lleno(persona)) {
      await cambiarPersona(quien.uid, p => {
        if (lleno(p)) return false;
        p.rech = (p.rech || []).concat({ t: ahora, tipo, motivo: e.motivo, dist: ubic && c.oficina ? Math.round(metros(c.oficina, ubic)) : null, con: texto(e.con, 80) }).slice(-15);
        apuntarUbicacion(p, ubic, ahora);
      }).catch(x => console.error('checador: no se anotó el rechazo', x && x.message));
    }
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
        dist: dist == null ? null : Math.round(dist), radio: c.radio,
        ubic: ubic ? { lat: ubic.lat, lng: ubic.lng, precision: ubic.precision } : null,
        ip, equipo: aparato ? aparato.h : '', equipoNombre: texto(d.equipo, 40), qr: qr ? { w: qr.w, c: qr.c } : null,
        pruebas: Object.keys(c.requiere).filter(k => (k === 'qr' ? pideCodigo(c, tipo) : c.requiere[k])).concat(foto ? 'foto' : []).sort(), cfgV: c.v || 0, reto: rt.n,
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
  return { ok: true, registro: resumenPropio(resultado.nuevo), ahora };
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
  return Object.assign(base, {
    checa: !c.excluidos.includes(quien.uid), requiere: c.requiere, comida: c.comida, precisionMax: c.precisionMax, radio: c.radio,
    faltaOficina: c.requiere.ubicacion && !c.oficina, laboral: c.dias.includes(l.dia),
    foto: c.foto, fotoDias: c.fotoDias, avisoFoto: !!persona.avisoFoto,
    telefono: tel ? { equipo: tel.equipo, desde: tel.desde } : null,
    registros: Object.values(efectivos(mios.filter(r => r.tipo !== 'justificante'))).map(resumenPropio).sort((a, b) => a.t - b.t),
    historial: (persona.hist || []).filter(x => x.tipo !== 'justificante' && x.fecha >= sumarDias(l.fecha, -31)).map(resumenPropio)
  });
}

// ── Dirección ──
function vistaConfig(c) {
  return {
    oficina: c.oficina, radio: c.radio, precisionMax: c.precisionMax, requiere: c.requiere, redes: c.redes, horaEntrada: c.horaEntrada,
    tolerancia: c.tolerancia, dias: c.dias, comida: c.comida, foto: c.foto, fotoDias: c.fotoDias, excluidos: c.excluidos, admins: c.admins, inicio: c.inicio || '',
    telefonos: Object.keys(c.telefonos).map(uid => ({ uid, nombre: c.telefonos[uid].nombre, equipo: c.telefonos[uid].equipo, desde: c.telefonos[uid].desde })),
    kioscos: c.kioscos.map(k => ({ id: k.id, nombre: k.nombre, creado: k.creado, token: F.enlaceKiosco(k.id) })),
    bitacora: c.bitacora.slice(-40).reverse()
  };
}
const respuestaConfig = async (conf, c, req) => ({ ok: true, estadoConfig: conf, config: vistaConfig(c), equipo: await equipo(), ip: ipDe(req) });

async function adminConfig(quien, d, req) {
  const conf = await exigirAdmin(quien);
  if (conf.estado === 'ok') await limpiarFotos(conf.c, local(reloj()).fecha);
  return respuestaConfig(conf.estado, conf.c, req);
}

function validarCambios(d, gente) {
  const x = {};
  const entero = (v, min, max, que) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw falla(400, que + ' debe estar entre ' + min + ' y ' + max); return n; };
  if (d.oficina !== undefined) {
    if (d.oficina === null) x.oficina = null;
    else {
      const { lat, lng } = d.oficina || {};
      if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) throw falla(400, 'La ubicación de la oficina no es válida');
      x.oficina = { lat, lng };
    }
  }
  if (d.radio !== undefined) x.radio = entero(d.radio, 30, 1000, 'El radio (en metros)');
  if (d.precisionMax !== undefined) x.precisionMax = entero(d.precisionMax, 20, 500, 'La precisión del GPS (en metros)');
  if (d.tolerancia !== undefined) x.tolerancia = entero(d.tolerancia, 0, 120, 'La tolerancia (en minutos)');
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
  }
  const uids = new Set(gente.map(u => u.uid));
  if (d.excluidos !== undefined) x.excluidos = [...new Set((Array.isArray(d.excluidos) ? d.excluidos : []).filter(u => uids.has(u)))];
  if (d.admins !== undefined) x.admins = [...new Set((Array.isArray(d.admins) ? d.admins : []).filter(u => gente.some(g => g.uid === u && g.rol === 'admin')))];
  return x;
}
const ETIQUETA_CAMBIO = { oficina: 'ubicación de la oficina', radio: 'radio', precisionMax: 'precisión del GPS', tolerancia: 'tolerancia', horaEntrada: 'hora de entrada', dias: 'días laborales', comida: 'comida', foto: 'pedir foto al checar', fotoDias: 'días que se guardan las fotos', requiere: 'qué se exige para checar', excluidos: 'quién checa', admins: 'quién administra', redes: 'redes de la oficina' };

// Guarda cambios. Si nunca se había configurado (o la alteraron), crea la configuración desde cero
async function guardarConfig(quien, aplicar) {
  const conf = await exigirAdmin(quien);
  const gente = await equipo();
  const ahora = reloj();
  const hacer = c => {
    const antes = copia(c);
    aplicar(c, gente);
    const sinBitacora = x => F.canon(Object.assign({}, x, { bitacora: null }));
    // El código de pantalla no cuenta aquí: a la salida no se pide, y la salida no puede quedar sin ninguna prueba
    if (!c.requiere.ubicacion && !c.requiere.red) throw falla(400, 'Deja activada la ubicación (o el internet de la oficina). El código de pantalla es solo un extra al llegar: a la salida no se pide.');
    if (c.requiere.red && !c.redes.length) throw falla(400, 'Primero registra el internet de la oficina (botón "Registrar el wifi del trabajo").');
    if (!c.admins.includes(quien.uid)) c.admins = c.admins.concat(quien.uid); // nadie se puede dejar fuera a sí mismo
    const cambiados = Object.keys(ETIQUETA_CAMBIO).filter(k => F.canon(antes[k]) !== F.canon(c[k])).map(k => ETIQUETA_CAMBIO[k] +
      (k === 'radio' || k === 'precisionMax' ? ' (' + antes[k] + ' a ' + c[k] + ' m)' : k === 'foto' ? (c.foto ? ' (activada)' : ' (APAGADA)') : k === 'fotoDias' ? ' (' + antes[k] + ' a ' + c[k] + ')' : ''));
    if (cambiados.length) anotar(c, quien, 'Cambió: ' + cambiados.join(', '), ahora);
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
  const c = await guardarConfig(quien, (x, gente) => Object.assign(x, validarCambios(d.cambios || {}, gente)));
  return respuestaConfig('ok', c, req);
}
async function adminRed(quien, d, req) {
  const ip = ipDe(req);
  const c = await guardarConfig(quien, x => {
    if (d.quitar) {
      x.redes = x.redes.filter(r => r.ip !== d.quitar);
      if (!x.redes.length) x.requiere.red = false;
    } else {
      if (!ip) throw falla(400, 'No se pudo ver la red desde la que te conectas');
      if (!x.redes.some(r => redDe(r.ip) === redDe(ip))) x.redes = x.redes.concat({ ip, nombre: texto(d.nombre, 40) || 'Oficina', desde: reloj() }).slice(-6);
      x.requiere.red = true; // pedido del dueño: al registrar el wifi del trabajo, queda exigido
    }
  });
  return respuestaConfig('ok', c, req);
}
async function adminLiberar(quien, d, req) {
  await exigirAdmin(quien);
  const uid = String(d.uid || '');
  const c = await cambiarConfig(x => {
    if (!x.telefonos[uid]) return false;
    anotar(x, quien, 'Liberó el teléfono de ' + x.telefonos[uid].nombre, reloj());
    delete x.telefonos[uid];
  });
  return respuestaConfig('ok', c, req);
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
  return respuestaConfig('ok', c, req);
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
  const persona = (await equipo()).find(u => u.uid === d.uid);
  if (!persona) throw falla(400, 'Elige a la persona');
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
  await cambiarConfig(x => { anotar(x, quien, 'Corrección manual: ' + NOMBRE_TIPO[tipo] + ' de ' + persona.nombre + ' el ' + fechaCorta(fecha) + (r.nuevo.hora ? ' a las ' + r.nuevo.hora : '') + '. Motivo: ' + motivo, ahora); });
  return { ok: true, registro: resumenReg(r.nuevo) };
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
async function adminReporte(quien, d) {
  const conf = await exigirAdmin(quien);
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
        uid: p.uid, nombre: p.nombre, situacion, entrada: hora('entrada'), comidaSale: hora('comida_sale'), comidaRegresa: hora('comida_regresa'), salida: hora('salida'),
        retardo: e.entrada ? e.entrada.retardo : 0, sinSalida: !!e.entrada && !e.salida && f < hoy,
        manual: suyos.some(r => r.manual), alterado: malos.length > 0, justificante: e.justificante ? e.justificante.motivo : '',
        sospechas: [...new Set(suyos.reduce((a, r) => a.concat(r.sosp || []), []))],
        registros: suyos.map(r => Object.assign(resumenReg(r), { dist: r.dist == null ? null : r.dist, precision: r.ubic ? r.ubic.precision : null, equipo: r.equipoNombre || '', sosp: r.sosp || [], motivo: r.motivo || '', porNombre: r.porNombre || '', foto: r.foto ? (fotoVencida(c, f, hoy) ? 'vencida' : 'si') : '', gesto: r.foto ? r.foto.gesto : '' }))
          .concat(malos.map(r => ({ tipo: tipoConocido(r.tipo), hora: texto(r.hora, 8), alterado: true, sosp: [] })))
      });
    });
    return { fecha: f, laboral, filas };
  });
  const rechazos = [];
  fichas.forEach((p, i) => (p.rech || []).forEach(r => { const f = local(r.t).fecha; if (f >= desde && f <= hasta) rechazos.push({ nombre: gente[i].nombre, fecha: f, hora: local(r.t).hora, t: r.t, tipo: r.tipo, motivo: r.motivo, dist: r.dist, con: texto(r.con, 80) }); }));
  rechazos.sort((a, b) => b.t - a.t);
  return { ok: true, ahora, hoy, desde, hasta, estadoConfig: conf.estado, horaEntrada: c.horaEntrada, tolerancia: c.tolerancia, inicio: c.inicio || '', personas, dias, alertas: [...new Set(alertas)], rechazos: rechazos.slice(0, 60) };
}

module.exports = {
  TIPOS, MAX_DIAS, MAX_FOTOS_DIA, texto, local, epochDe, metros, redDe, ipDe, mensajeFirmado, usarReloj,
  reto, checar, estado, codigos, adminConfig, adminGuardar, adminRed, adminLiberar, adminKiosco, adminCorregir, adminReporte, adminFoto
};
