// Checador (api/checador.js) con base simulada: pruebas de presencia, teléfono ligado, código de pantalla, doble toque,
// registros alterados o borrados por fuera, correcciones, reporte y gasto de lecturas. No toca Firebase.
process.env.TZ = 'UTC'; // en Vercel la máquina va en UTC: la hora de México debe salir bien igual
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: 'prueba', private_key: 'llave-de-prueba-que-no-es-real' });

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const { usar } = require('./firebase');
const checador = require('./checador');
const F = require('./checador-firma');
const FOTO = require('./checador-foto');
const manejar = require('../api/checador');

// Como Firestore: no acepta undefined ni listas dentro de listas y no respeta el orden de los campos
function comoFirestore(v, enLista) {
  if (v === undefined) throw new Error('Firestore no acepta undefined');
  if (Array.isArray(v)) { if (enLista) throw new Error('Firestore no acepta listas dentro de listas'); return v.map(x => comoFirestore(x, true)); }
  if (v && typeof v === 'object') return Object.keys(v).sort(() => Math.random() - 0.5).reduce((o, k) => { o[k] = comoFirestore(v[k]); return o; }, {});
  return v;
}
function crearBase() {
  const cols = new Map();
  const col = n => cols.get(n) || cols.set(n, new Map()).get(n);
  const turnos = new Map();
  const cuenta = { lecturas: 0, escrituras: 0, borrados: 0, porColeccion: {} };
  const leer = (c, id) => { cuenta.lecturas++; cuenta.porColeccion[c] = (cuenta.porColeccion[c] || 0) + 1; return col(c).has(id) ? comoFirestore(col(c).get(id)) : null; };
  const poner = (c, id, d) => { cuenta.escrituras++; col(c).set(id, comoFirestore(d)); };
  const activos = new Set();
  const api = {
    col, cuenta, activos,
    async obtener(c, id) { return leer(c, id); },
    async guardar(c, id, d) { poner(c, id, d); },
    async crear(c, id, d) { if (col(c).has(id)) return false; poner(c, id, d); return true; },
    async modificar(c, id, fn) {
      const k = c + '/' + id;
      const antes = turnos.get(k) || Promise.resolve();
      const mio = antes.catch(() => {}).then(async () => {
        const d = leer(c, id);
        await new Promise(r => setImmediate(r));
        const cambios = d ? fn(d) : null;
        if (cambios) poner(c, id, Object.assign({}, col(c).get(id), cambios));
        return cambios || null;
      });
      turnos.set(k, mio);
      return mio;
    },
    async ultimo(c, campo) {
      cuenta.lecturas++;
      const l = [...col(c).values()].sort((a, b) => String(b[campo]).localeCompare(String(a[campo])));
      return l[0] ? Object.assign({ id: 'doc' }, comoFirestore(l[0])) : null; // como el de verdad, trae el id
    },
    async leerColeccion(c) {
      assert.equal(c, 'usuarios', 'el checador no debe leer colecciones completas: ' + c);
      return [...col(c)].map(([id, d]) => { cuenta.lecturas++; return Object.assign({ id }, d); });
    },
    async perfil(uid) { cuenta.lecturas++; return [...col('usuarios').values()].find(u => u.uid === uid) || null; },
    async cuentaCreada() { return Date.parse('2026-11-20T12:00:00Z'); },
    async borrar(c, id) { cuenta.borrados++; col(c).delete(id); },
    async anteriores(c, campo, valor) {
      const l = [...col(c)].filter(([, d]) => d[campo] < valor).slice(0, 50);
      cuenta.lecturas += Math.max(1, l.length);
      return l.map(([id, d]) => Object.assign({ id }, comoFirestore(d)));
    },
    async verificarIdToken(t) { if (!/^t:/.test(t)) throw new Error('token'); return { uid: t.slice(2), email: t.slice(2) + '@x.mx' }; },
    async usuarioActivo(uid) { return activos.has(uid); },
    async reservar(c, id, campo, valor) { const d = col(c).get(id); if (d && d[campo] === valor) return false; poner(c, id, Object.assign({}, d, { [campo]: valor })); return true; }
  };
  [['us1', 'dir', 'Omar Dirección', 'admin'], ['us2', 'ana', 'Ana Ventas', 'vendedor'], ['us3', 'beto', 'Beto Almacén', 'almacen'], ['us4', 'cho', 'Chucho Entregas', 'entregas']]
    .forEach(([id, uid, nombre, rol]) => { col('usuarios').set(id, { uid, nombre, rol, createdAt: '2026-01-10T12:00:00Z' }); activos.add(uid); });
  return api;
}

let db, ahora;
const OFICINA = { lat: 19.4326077, lng: -99.1332081 };
// 3 de diciembre de 2026 (jueves), hora de México
const aLas = (hora, fecha = '2026-12-03') => { ahora = Date.parse(fecha + 'T' + hora + ':00-06:00'); };
beforeEach(() => { db = crearBase(); usar(db); aLas('08:55'); checador.usarReloj(() => ahora); });

async function pedir(uid, datos, opciones = {}) {
  const req = { method: opciones.metodo || 'POST', headers: Object.assign({ 'x-real-ip': opciones.ip || '189.200.10.5' }, uid ? { authorization: 'Bearer t:' + uid } : {}, opciones.headers || {}), body: datos };
  const res = { cabeceras: {}, setHeader(k, v) { this.cabeceras[k] = v; }, status(s) { this.codigo = s; return this; }, json(j) { this.cuerpo = j; return this; } };
  await manejar(req, res);
  return { status: res.codigo, c: res.cuerpo, cabeceras: res.cabeceras };
}
function telefono() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  return { jwk, firmar: m => crypto.sign('sha256', Buffer.from(m), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') };
}
// Un JPEG con la estructura completa (tablas, tamaño y datos de imagen); cada llamada da uno distinto
const marca = (m, cuerpo) => Buffer.concat([Buffer.from([0xff, m, (cuerpo.length + 2) >> 8, (cuerpo.length + 2) & 255]), cuerpo]);
function jpeg({ ancho = 480, alto = 360, datos = 12000, extra = [] } = {}) {
  const imagen = crypto.randomBytes(datos).map(b => (b === 0xff ? 0xfe : b));
  return Buffer.concat([Buffer.from([0xff, 0xd8]), marca(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')), ...extra, marca(0xdb, Buffer.alloc(65, 1)),
    marca(0xc0, Buffer.from([8, alto >> 8, alto & 255, ancho >> 8, ancho & 255, 1, 1, 0x11, 0])), marca(0xc4, Buffer.alloc(30, 0)), marca(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    imagen, Buffer.from([0xff, 0xd9])]).toString('base64');
}
let jitter = 0;
const enOficina = cambios => { jitter++; return Object.assign({ lat: OFICINA.lat + 0.0000013 * (jitter % 90), lng: OFICINA.lng + 0.0000011, precision: 18.4, edad: 900 }, cambios); };
async function checar(uid, tel, tipo, extra = {}, opciones) {
  const r = await pedir(uid, { accion: 'reto', tipo });
  assert.equal(r.status, 200, JSON.stringify(r.c));
  const d = { accion: 'checar', tipo, reto: r.c.reto, equipo: 'Android', ubicacion: extra.ubicacion === undefined ? enOficina() : extra.ubicacion, codigo: extra.codigo || '' };
  if (r.c.foto) Object.assign(d, { foto: extra.foto === undefined ? jpeg() : extra.foto, aviso: 1, camara: extra.camara || 'camera2 1, facing front' });
  ahora += extra.tarda === undefined ? 5000 : extra.tarda; // lo que tarda la persona en tomarse la foto
  const u = d.ubicacion, completa = u && ['lat', 'lng', 'precision', 'edad'].every(k => typeof u[k] === 'number') && u.precision >= 0 && !(u.lat === 0 && u.lng === 0);
  if (tel) d.aparato = { jwk: tel.jwk, firma: tel.firmar(checador.mensajeFirmado(d, completa ? u : null, FOTO.huellaDe(d.foto))) };
  if (extra.cambiar) extra.cambiar(d);
  return pedir(uid, d, opciones);
}
const configurar = async (cambios = {}) => {
  const r = await pedir('dir', { accion: 'admin_guardar', cambios: Object.assign({ oficina: OFICINA, horaEntrada: '09:00' }, cambios) });
  assert.equal(r.status, 200, JSON.stringify(r.c));
  return r.c;
};
const reporte = async (desde = '2026-12-03', hasta = desde) => { const r = await pedir('dir', { accion: 'admin_reporte', desde, hasta }); assert.equal(r.status, 200, JSON.stringify(r.c)); return r.c; };
const fila = (rep, uid, fecha) => rep.dias.find(d => d.fecha === (fecha || rep.hasta)).filas.find(f => f.uid === uid);
const registros = (fecha = '2026-12-03') => db.col('checador_dias').get(fecha).registros;

test('hora de México aunque el servidor vaya en UTC', () => {
  assert.deepEqual(checador.local(Date.parse('2026-12-04T05:30:00Z')), { fecha: '2026-12-03', hora: '23:30', min: 1410, dia: 4 });
  assert.equal(checador.epochDe('2026-12-03', '09:00'), Date.parse('2026-12-03T15:00:00Z'));
});

test('sesión, método y permisos', async () => {
  assert.equal((await pedir(null, { accion: 'estado' })).status, 401);
  assert.equal((await pedir(null, { accion: 'reto' })).status, 401);
  assert.equal((await pedir('dir', {}, { metodo: 'GET' })).status, 405);
  for (const accion of ['admin_config', 'admin_guardar', 'admin_red', 'admin_liberar', 'admin_kiosco', 'admin_corregir', 'admin_reporte', 'admin_foto']) assert.equal((await pedir('ana', { accion })).status, 403, accion);
  assert.equal((await pedir('ana', { accion: 'codigos' })).status, 403);
  assert.equal((await pedir('dir', { accion: '__proto__' })).status, 400);
  assert.equal((await pedir('ana', { accion: 'estado' })).cabeceras['Cache-Control'], 'no-store');
});

test('sin configurar no se puede checar; los valores iniciales son ubicación y un teléfono', async () => {
  const r = await checar('ana', telefono(), 'entrada');
  assert.equal(r.c.motivo, 'sin_configurar');
  const g = await pedir('dir', { accion: 'admin_guardar', cambios: { radio: 120 } });
  assert.equal(g.status, 200);
  assert.deepEqual(g.c.config.requiere, { ubicacion: true, qr: false, telefono: true, red: false, nfc: false });
  assert.deepEqual(g.c.config.admins, ['dir']);
  assert.equal((await checar('ana', telefono(), 'entrada')).c.motivo, 'sin_oficina');
});

test('entrada en la oficina: hora del servidor, teléfono ligado y retardo', async () => {
  await configurar();
  aLas('09:25');
  const tel = telefono();
  const r = await checar('ana', tel, 'entrada', { cambiar: d => { d.t = 1; d.hora = '07:00'; d.fecha = '2020-01-01'; } });
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.equal(r.c.registro.hora, '09:25');
  assert.equal(registros()[0].retardo, 25);
  const e = (await pedir('ana', { accion: 'estado' })).c;
  assert.equal(e.registros[0].hora, '09:25');
  assert.equal(e.telefono.equipo, 'Android');
  assert.equal(e.historial.length, 1);
  assert.ok(registros()[0].sosp.some(s => /Teléfono nuevo/.test(s)));
  assert.ok(!JSON.stringify(e).includes('"lat"'), 'la pantalla del empleado no regresa coordenadas');
});

test('lejos, imprecisa, vieja o sin ubicación: no deja y dice por qué', async () => {
  await configurar();
  const tel = telefono();
  let r = await checar('ana', tel, 'entrada', { ubicacion: enOficina({ lat: OFICINA.lat + 0.01 }) });
  assert.equal(r.status, 403); assert.equal(r.c.motivo, 'lejos'); assert.match(r.c.error, /1\.1 km/); assert.ok(r.c.distancia > 1000);
  assert.equal((await checar('ana', tel, 'entrada', { ubicacion: enOficina({ precision: 800 }) })).c.motivo, 'precision');
  assert.equal((await checar('ana', tel, 'entrada', { ubicacion: enOficina({ edad: 600000 }) })).c.motivo, 'ubicacion_vieja');
  for (const u of [null, {}, { lat: 19.4, lng: -99.1 }, { lat: '19.43', lng: '-99.13', precision: 5, edad: 1 }, { lat: 0, lng: 0, precision: 5, edad: 1 }, enOficina({ precision: -1 })]) {
    assert.equal((await checar('ana', tel, 'entrada', { ubicacion: u })).c.motivo, 'sin_ubicacion', JSON.stringify(u));
  }
  assert.ok(!db.col('checador_dias').has('2026-12-03'));
  assert.deepEqual((await pedir('dir', { accion: 'admin_config' })).c.config.telefonos, [], 'un intento rechazado no liga el teléfono');
  const rep = await reporte();
  assert.ok(rep.rechazos.some(x => x.motivo === 'lejos' && x.dist > 1000));
});

test('un teléfono por persona: otro no pasa hasta que Dirección lo libera', async () => {
  await configurar();
  const suyo = telefono(), otro = telefono();
  assert.equal((await checar('ana', suyo, 'entrada')).status, 200);
  aLas('18:00');
  assert.equal((await checar('ana', otro, 'salida')).c.motivo, 'otro_telefono');
  assert.equal((await checar('ana', null, 'salida')).c.motivo, 'sin_telefono');
  // Firma de otro teléfono con la llave pública del ligado
  assert.equal((await checar('ana', { jwk: suyo.jwk, firmar: otro.firmar }, 'salida')).c.motivo, 'sin_telefono');
  // Datos cambiados después de firmar
  assert.equal((await checar('ana', suyo, 'salida', { cambiar: d => { d.ubicacion = enOficina(); } })).c.motivo, 'sin_telefono');
  assert.equal((await pedir('dir', { accion: 'admin_liberar', uid: 'ana' })).status, 200);
  assert.equal((await checar('ana', otro, 'salida')).status, 200);
  assert.ok(registros().at(-1).sosp.some(s => /Teléfono nuevo/.test(s)));
});

test('reto: caducado, de otra persona o inventado no sirve', async () => {
  await configurar();
  const tel = telefono();
  const viejo = (await pedir('ana', { accion: 'reto' })).c.reto;
  const ajeno = (await pedir('beto', { accion: 'reto' })).c.reto;
  aLas('09:00');
  for (const reto of [viejo, ajeno, '123.abc', ahora + '.' + 'a'.repeat(43), '']) {
    const r = await checar('ana', tel, 'entrada', { cambiar: d => { d.reto = reto; } });
    assert.equal(r.c.motivo, 'reto', reto);
  }
});

test('doble toque: un solo registro; y no se checa la salida por accidente', async () => {
  await configurar();
  const tel = telefono();
  const dos = await Promise.all([checar('ana', tel, 'entrada'), checar('ana', tel, 'entrada')]);
  assert.deepEqual(dos.map(r => r.status), [200, 200]);
  assert.equal(registros().length, 1);
  assert.equal(dos.filter(r => r.c.repetido).length, 1);
  assert.equal((await checar('ana', tel, 'salida')).c.motivo, 'seguido');
  aLas('18:05');
  assert.equal((await checar('ana', tel, 'salida')).status, 200);
  assert.equal((await checar('ana', tel, 'salida')).c.repetido, true);
  assert.equal(registros().length, 2);
});

test('varias personas al mismo tiempo: no se pierde ninguno', async () => {
  await configurar();
  const r = await Promise.all(['dir', 'ana', 'beto', 'cho'].map(u => checar(u, telefono(), 'entrada')));
  assert.deepEqual(r.map(x => x.status), [200, 200, 200, 200], JSON.stringify(r.map(x => x.c)));
  assert.equal(registros().length, 4);
  assert.equal((await pedir('dir', { accion: 'admin_config' })).c.config.telefonos.length, 4);
  assert.deepEqual((await reporte()).alertas, []);
});

test('orden de entrada, comida y salida', async () => {
  await configurar();
  const tel = telefono();
  assert.equal((await checar('ana', tel, 'salida')).c.motivo, 'orden');
  assert.equal((await checar('ana', tel, 'entrada')).status, 200);
  aLas('14:00');
  assert.equal((await checar('ana', tel, 'comida_sale')).c.motivo, 'orden', 'comida apagada');
  await configurar({ comida: true });
  assert.equal((await checar('ana', tel, 'comida_regresa')).c.motivo, 'orden');
  assert.equal((await checar('ana', tel, 'comida_sale')).status, 200);
  aLas('15:00');
  assert.equal((await checar('ana', tel, 'comida_regresa')).status, 200);
  aLas('18:00');
  assert.equal((await checar('ana', tel, 'salida')).status, 200);
  const f = fila(await reporte(), 'ana');
  assert.deepEqual([f.entrada, f.comidaSale, f.comidaRegresa, f.salida], ['08:55', '14:00', '15:00', '18:00']);
});

test('código de pantalla: vigente, caducado, repetido, adivinando; kiosco revocable', async () => {
  await configurar({ requiere: { ubicacion: true, qr: true, telefono: true, red: false } });
  const k = (await pedir('dir', { accion: 'admin_kiosco', nombre: 'Tablet' })).c.config.kioscos[0];
  assert.ok(k && k.token, 'el enlace se creó y se guardó');
  assert.equal((await pedir('dir', { accion: 'admin_config' })).c.config.kioscos.length, 1);
  const antes = db.cuenta.lecturas;
  const lote = await pedir(null, { accion: 'codigos', kiosco: k.token });
  assert.equal(lote.status, 200);
  assert.equal(db.cuenta.lecturas - antes, 1, 'un lote de códigos = una lectura');
  assert.ok(lote.c.codigos.length >= 10 && /^\d{6}$/.test(lote.c.codigos[0].codigo));
  assert.ok(!JSON.stringify(lote.c).includes('oficina"'));
  // El enlace no sirve para nada más
  assert.equal((await pedir(null, { accion: 'estado', kiosco: k.token })).status, 401);
  assert.equal((await pedir(null, { accion: 'admin_reporte', kiosco: k.token })).status, 401);
  const sinLeer = db.cuenta.lecturas;
  assert.equal((await pedir(null, { accion: 'codigos', kiosco: k.token.slice(0, -2) + 'xx' })).status, 401);
  assert.equal(db.cuenta.lecturas, sinLeer, 'un enlace inventado no gasta lecturas');

  const codigo = lote.c.codigos[0].codigo, tel = telefono();
  assert.equal((await checar('ana', tel, 'entrada')).c.motivo, 'sin_codigo');
  assert.equal((await checar('ana', tel, 'entrada', { codigo: codigo === '000000' ? '111111' : '000000' })).c.motivo, 'codigo');
  const r = await checar('ana', tel, 'entrada', { codigo });
  assert.equal(r.status, 200, JSON.stringify(r.c));
  ahora += 100000;
  assert.equal((await checar('beto', telefono(), 'entrada', { codigo })).c.motivo, 'codigo', 'caducado');
  // El de la pantalla con sesión de Dirección también sirve; cada persona lo usa una vez
  const deDir = (await pedir('dir', { accion: 'codigos' })).c.codigos[0].codigo;
  assert.equal((await checar('beto', telefono(), 'entrada', { codigo: deDir })).status, 200);
  // Adivinar a la fuerza se bloquea
  const t3 = telefono();
  let ultimo;
  for (let i = 0; i < 9; i++) ultimo = await checar('cho', t3, 'entrada', { codigo: String(100000 + i) });
  assert.equal(ultimo.status, 429);
  assert.equal((await checar('cho', t3, 'entrada', { codigo: (await pedir('dir', { accion: 'codigos' })).c.codigos[0].codigo })).status, 429);
  // Quitar el enlace lo apaga de inmediato, también sus códigos ya entregados
  const nuevoLote = (await pedir(null, { accion: 'codigos', kiosco: k.token })).c.codigos[0].codigo;
  await pedir('dir', { accion: 'admin_kiosco', quitar: k.id });
  assert.equal((await pedir(null, { accion: 'codigos', kiosco: k.token })).status, 401);
  assert.equal((await checar('dir', telefono(), 'entrada', { codigo: nuevoLote })).c.motivo, 'codigo');
});

test('un código usado no sirve dos veces a la misma persona', async () => {
  await configurar({ comida: true, requiere: { ubicacion: true, qr: true, telefono: false, red: false } });
  const codigo = (await pedir('dir', { accion: 'codigos' })).c.codigos[0].codigo;
  assert.equal((await checar('ana', null, 'entrada', { codigo })).status, 200);
  // Una corrección no cuenta para la espera de 2 minutos; se simula que pasó justo en el límite de vida del código
  const dia = db.col('checador_dias').get('2026-12-03');
  assert.ok(dia.registros[0].qr);
  assert.equal(F.codigoValido(codigo, ['dir'], ahora + 80000).k, 'dir');
  assert.equal(F.codigoValido(codigo, ['dir'], ahora + 95000), null);
});

test('la salida solo depende del teléfono de cada quien: con el código activado nunca se le pide', async () => {
  const inicial = (await configurar()).config.requiere;
  assert.deepEqual(inicial, { ubicacion: true, qr: false, telefono: true, red: false, nfc: false }, 'sin otro aparato de inicio');
  await configurar({ comida: true, requiere: { ubicacion: true, qr: true, telefono: true, red: false } });
  const tel = telefono();
  assert.equal((await checar('ana', tel, 'entrada')).c.motivo, 'sin_codigo');
  assert.equal((await checar('ana', tel, 'entrada', { codigo: (await pedir('dir', { accion: 'codigos' })).c.codigos[0].codigo })).status, 200);
  ahora += 3600000;
  assert.equal((await checar('ana', tel, 'comida_sale')).c.motivo, 'sin_codigo');
  // Salida: sin código, o con uno cualquiera, pasa; las demás pruebas siguen
  assert.equal((await checar('ana', tel, 'salida', { ubicacion: enOficina({ lat: 20 }) })).c.motivo, 'lejos');
  assert.equal((await checar('ana', telefono(), 'salida')).c.motivo, 'otro_telefono');
  assert.equal((await checar('ana', tel, 'salida', { foto: '' })).c.motivo, 'sin_foto');
  const r = await checar('ana', tel, 'salida', { codigo: '000000' });
  assert.equal(r.status, 200, JSON.stringify(r.c));
  const s = registros().at(-1);
  assert.deepEqual([s.tipo, s.qr, s.pruebas], ['salida', null, ['foto', 'telefono', 'ubicacion']]);
  assert.ok(s.foto && s.foto.gesto);
  assert.deepEqual(registros()[0].pruebas, ['foto', 'qr', 'telefono', 'ubicacion']);
});

test('internet de la oficina', async () => {
  await configurar();
  assert.equal((await pedir('dir', { accion: 'admin_guardar', cambios: { requiere: { ubicacion: false, red: true } } })).status, 400, 'sin red registrada');
  await pedir('dir', { accion: 'admin_red' }, { ip: '201.10.20.30' });
  // Registrar la red NO la exige: con que coincida la ubicación se puede checar (Dirección la exige a propósito, abajo)
  assert.equal((await pedir('dir', { accion: 'admin_config' }, { ip: '201.10.20.30' })).c.config.requiere.red, false);
  await configurar({ requiere: { ubicacion: true, qr: false, telefono: true, red: true } });
  const tel = telefono();
  assert.equal((await checar('ana', tel, 'entrada', {}, { ip: '189.1.1.1' })).c.motivo, 'red');
  assert.equal((await checar('ana', tel, 'entrada', {}, { ip: '201.10.20.30' })).status, 200);
  assert.equal(checador.redDe('2806:2f0:9000:1::aaaa'), checador.redDe('2806:02f0:9000:0001:abcd:1:2:3'));
  assert.notEqual(checador.redDe('2806:2f0:9000:2::1'), checador.redDe('2806:2f0:9000:1::1'));
  assert.equal(checador.ipDe({ headers: { 'x-forwarded-for': '::ffff:10.0.0.1, 2.2.2.2' } }), '10.0.0.1');
});

test('la configuración no puede quedar sin ninguna prueba de presencia, y se valida', async () => {
  await configurar();
  const mal = c => pedir('dir', { accion: 'admin_guardar', cambios: c }).then(r => r.status);
  assert.equal(await mal({ requiere: { ubicacion: false, qr: false, telefono: true, red: false } }), 400);
  assert.equal(await mal({ requiere: { ubicacion: false, qr: true, telefono: true, red: false } }), 400, 'solo el código dejaría la salida sin prueba');
  assert.equal(await mal({ radio: 100000 }), 400);
  assert.equal(await mal({ horaEntrada: '25:00' }), 400);
  assert.equal(await mal({ dias: [] }), 400);
  assert.equal(await mal({ oficina: { lat: 'a', lng: 1 } }), 400);
  const r = await configurar({ admins: [], excluidos: ['dir', 'nadie'] });
  assert.deepEqual(r.config.admins, ['dir'], 'no se puede dejar sin quien administre');
  assert.deepEqual(r.config.excluidos, ['dir']);
  assert.equal((await checar('dir', telefono(), 'entrada')).c.motivo, 'excluido');
});

test('señales sospechosas: se marcan sin bloquear', async () => {
  await configurar({ radio: 150 });
  const tel = telefono();
  const fija = { lat: OFICINA.lat + 0.0000501, lng: OFICINA.lng, precision: 0, edad: 10 };
  aLas('08:50', '2026-12-02');
  assert.equal((await checar('ana', tel, 'entrada', { ubicacion: fija })).status, 200);
  aLas('08:50');
  assert.equal((await checar('ana', tel, 'entrada', { ubicacion: Object.assign({}, fija) })).status, 200);
  let s = registros()[0].sosp.join(' | ');
  assert.match(s, /demasiado perfecta/); assert.match(s, /Misma ubicación exacta/);
  // Salto imposible: intento desde otra ciudad y minutos después "en la oficina"
  const t2 = telefono();
  await checar('beto', t2, 'entrada', { ubicacion: { lat: 20.67, lng: -103.35, precision: 20.5, edad: 10 } });
  ahora += 5 * 60000;
  assert.equal((await checar('beto', t2, 'entrada')).status, 200);
  assert.match(registros()[1].sosp.join(' '), /Salto imposible/);
  // Mismo teléfono en dos personas: con "un teléfono por persona" no pasa; apagado, se marca
  assert.equal((await checar('cho', t2, 'entrada')).c.motivo, 'telefono_ajeno');
  await configurar({ requiere: { ubicacion: true, qr: false, telefono: false, red: false } });
  assert.equal((await checar('cho', t2, 'entrada')).status, 200);
  assert.match(registros()[2].sosp.join(' '), /mismo teléfono está ligado a Beto/);
  assert.ok((await reporte()).alertas.some(a => /mismo teléfono se usó para/.test(a)));
});

test('registro alterado, falso o copiado de otro día: se detecta y no cuenta', async () => {
  await configurar();
  aLas('09:40');
  await checar('ana', telefono(), 'entrada');
  assert.deepEqual((await reporte()).alertas, []);
  const dia = db.col('checador_dias').get('2026-12-03');
  dia.registros[0].hora = '08:59'; dia.registros[0].retardo = 0;
  dia.registros.push({ id: 'falso', uid: 'beto', nombre: 'Beto Almacén', tipo: 'entrada', fecha: '2026-12-03', hora: '08:00', t: ahora, firma: dia.registros[0].firma });
  let rep = await reporte();
  assert.ok(rep.alertas.some(a => /alterado o falso \(Ana/.test(a)));
  assert.ok(rep.alertas.some(a => /alterado o falso \(Beto/.test(a)));
  assert.ok(rep.alertas.some(a => /modificado por fuera/.test(a)));
  assert.equal(fila(rep, 'ana').situacion, 'falta');
  assert.equal(fila(rep, 'ana').alterado, true);
  assert.equal(fila(rep, 'beto').entrada, '');
  // Otra persona checa: el día se vuelve a firmar, pero la huella queda
  assert.equal((await checar('cho', telefono(), 'entrada')).status, 200);
  rep = await reporte();
  assert.ok(rep.alertas.some(a => /se detectaron cambios hechos por fuera/.test(a)));
  assert.equal(fila(rep, 'cho').entrada, '09:40');
});

test('borrar un registro, el último o el día completo: se nota', async () => {
  await configurar();
  for (const u of ['ana', 'beto', 'cho']) assert.equal((await checar(u, telefono(), 'entrada')).status, 200);
  const sano = comoFirestore(db.col('checador_dias').get('2026-12-03'));
  const poner = d => db.col('checador_dias').set('2026-12-03', comoFirestore(d));
  poner(Object.assign({}, sano, { registros: [sano.registros[0], sano.registros[2]] }));
  assert.ok((await reporte()).alertas.some(a => /falta un registro/.test(a)));
  poner(Object.assign({}, sano, { registros: sano.registros.slice(0, 2) }));
  let a = (await reporte()).alertas.join(' | ');
  assert.match(a, /modificado por fuera/); assert.match(a, /desapareció o se alteró la entrada de Chucho/);
  db.col('checador_dias').delete('2026-12-03');
  assert.ok((await reporte()).alertas.some(x => /se borraron los registros de todo el día/.test(x)));
  // Aunque alguien cheque después, la señal sigue
  assert.equal((await checar('dir', telefono(), 'entrada')).status, 200);
  assert.ok((await reporte()).alertas.some(x => /se detectaron cambios/.test(x)));
});

test('ficha de una persona o control del mes alterados: se avisa', async () => {
  await configurar();
  await checar('ana', telefono(), 'entrada');
  db.col('checador_personas').get('ana').hist = [];
  assert.ok((await reporte()).alertas.some(a => /ficha de Ana/.test(a)));
  assert.equal((await pedir('ana', { accion: 'estado' })).c.historialAlterado, undefined, 'esa señal es solo de Dirección');
  db.col('checador_meses').get('2026-12').dias = {};
  assert.ok((await reporte()).alertas.some(a => /control del mes/.test(a)));
  await checar('beto', telefono(), 'entrada');
  assert.ok((await reporte()).alertas.some(a => /control del mes/.test(a)), 'la huella queda aunque se vuelva a firmar');
});

test('regresar el día a una copia vieja (válida) se nota por el control del mes', async () => {
  await configurar();
  await checar('ana', telefono(), 'entrada');
  const copiaVieja = comoFirestore(db.col('checador_dias').get('2026-12-03'));
  aLas('09:50');
  await checar('beto', telefono(), 'entrada');
  db.col('checador_dias').set('2026-12-03', copiaVieja);
  assert.ok((await reporte()).alertas.some(a => /copia anterior/.test(a)));
  db.col('checador_meses').delete('2026-12');
  assert.ok((await reporte()).alertas.some(a => /Falta el control del mes/.test(a)));
});

test('configuración alterada o borrada: no se checa, y Dirección la rehace dejando constancia', async () => {
  await configurar();
  const tel = telefono();
  await checar('ana', tel, 'entrada');
  db.col('checador_ajustes').get('general').radio = 999999;
  aLas('18:00');
  assert.equal((await checar('ana', tel, 'salida', { ubicacion: enOficina({ lat: 20 }) })).c.motivo, 'config');
  assert.ok((await reporte()).alertas.some(a => /configuración del checador fue modificada/.test(a)));
  let r = await configurar();
  assert.ok(r.config.bitacora.some(b => /ATENCIÓN: rehízo/.test(b.que)));
  assert.deepEqual(r.config.telefonos, []);
  db.col('checador_ajustes').delete('general');
  assert.equal((await pedir('dir', { accion: 'admin_config' })).c.estadoConfig, 'borrada');
  assert.equal((await checar('ana', tel, 'salida')).c.motivo, 'config');
  r = await configurar();
  assert.ok(r.config.bitacora.some(b => /borraron/.test(b.que)));
  assert.ok(!(await reporte()).alertas.some(a => /copia anterior/.test(a)), 'rehacer no se confunde con regresar una copia');
});

test('ponerse rol de admin en la base no abre el checador', async () => {
  await configurar();
  db.col('usuarios').get('us2').rol = 'admin';
  for (const accion of ['admin_config', 'admin_guardar', 'admin_reporte', 'codigos', 'admin_liberar']) assert.equal((await pedir('ana', { accion, cambios: { radio: 1000 } })).status, 403, accion);
  assert.equal((await pedir('ana', { accion: 'estado' })).c.direccion, false);
  // Si Dirección la agrega, entonces sí
  await configurar({ admins: ['dir', 'ana'] });
  assert.equal((await pedir('ana', { accion: 'admin_config' })).status, 200);
  // Si todos los de la lista se dieron de baja (cuenta deshabilitada), otro admin puede retomarlo
  db.col('usuarios').get('us3').rol = 'admin';
  assert.equal((await pedir('beto', { accion: 'admin_config' })).status, 403);
  // Que Firebase conteste "no activa" (o falle) no basta mientras sigan en la lista de usuarios
  db.activos.delete('dir'); db.activos.delete('ana');
  assert.equal((await pedir('beto', { accion: 'admin_config' })).status, 403);
  db.col('usuarios').delete('us1'); db.col('usuarios').delete('us2');
  assert.equal((await pedir('beto', { accion: 'admin_config' })).status, 200);
});

test('corrección manual: con motivo, marcada, sin borrar lo anterior', async () => {
  await configurar();
  const tel = telefono();
  aLas('09:45');
  await checar('ana', tel, 'entrada');
  aLas('12:00', '2026-12-04');
  const corregir = x => pedir('dir', Object.assign({ accion: 'admin_corregir', uid: 'ana', fecha: '2026-12-03', tipo: 'entrada', hora: '09:00', motivo: 'Llegó a tiempo, no había señal' }, x));
  assert.equal((await corregir({ motivo: '' })).status, 400);
  assert.equal((await corregir({ fecha: '2026-12-05' })).status, 400);
  assert.equal((await corregir({ fecha: '2026-12-04', hora: '15:00' })).status, 400);
  assert.equal((await corregir({ uid: 'nadie' })).status, 400);
  assert.equal((await corregir({})).status, 200);
  assert.equal((await corregir({ tipo: 'salida', hora: '18:00', motivo: 'Olvidó checar salida' })).status, 200);
  assert.equal((await corregir({ uid: 'beto', tipo: 'justificante', motivo: 'Permiso médico' })).status, 200);
  const rep = await reporte('2026-12-03');
  const f = fila(rep, 'ana');
  assert.deepEqual([f.entrada, f.salida, f.manual, f.retardo, f.sinSalida], ['09:00', '18:00', true, 0, false]);
  assert.equal(f.registros.filter(r => r.tipo === 'entrada').length, 2, 'el original se conserva');
  assert.equal(fila(rep, 'beto').situacion, 'justificado');
  assert.deepEqual(rep.alertas, []);
  assert.equal((await pedir('ana', { accion: 'estado' })).c.historial.length, 3);
  assert.ok((await pedir('dir', { accion: 'admin_config' })).c.config.bitacora.some(b => /Corrección manual/.test(b.que)));
});

test('reporte: quién falta, quién está por llegar, domingos, olvido de salida y quien no checa', async () => {
  aLas('08:00', '2026-12-04'); await configurar({ excluidos: ['dir'] });
  // el checador "empezó" el 4; antes no cuenta como falta
  aLas('08:50', '2026-12-04');
  await checar('ana', telefono(), 'entrada');
  aLas('09:05', '2026-12-07');
  const rep = await reporte('2026-12-03', '2026-12-07');
  assert.deepEqual(rep.dias.map(d => d.fecha), ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']);
  assert.equal(rep.dias[0].filas.length, 0);
  assert.equal(fila(rep, 'ana', '2026-12-04').sinSalida, true);
  assert.equal(fila(rep, 'beto', '2026-12-04').situacion, 'falta');
  assert.equal(fila(rep, 'dir', '2026-12-04'), undefined);
  assert.equal(rep.dias[3].filas.length, 0, 'domingo');
  assert.equal(fila(rep, 'beto', '2026-12-07').situacion, 'por_llegar');
  aLas('09:11', '2026-12-07');
  assert.equal(fila(await reporte('2026-12-07'), 'beto').situacion, 'falta');
  assert.equal((await pedir('dir', { accion: 'admin_reporte', desde: '2026-01-01', hasta: '2026-12-07' })).status, 400);
});

test('cuota de Firebase: lecturas por persona y por reporte', async () => {
  await configurar();
  const tel = telefono();
  await checar('ana', tel, 'entrada');
  aLas('18:00');
  let n = db.cuenta.lecturas;
  await pedir('ana', { accion: 'estado' });
  assert.ok(db.cuenta.lecturas - n <= 5, 'estado: ' + (db.cuenta.lecturas - n));
  n = db.cuenta.lecturas;
  await checar('ana', tel, 'salida');
  assert.ok(db.cuenta.lecturas - n <= 14, 'pedir gesto y checar: ' + (db.cuenta.lecturas - n));
  n = db.cuenta.lecturas;
  await reporte('2026-12-03');
  assert.ok(db.cuenta.lecturas - n <= 16, 'hoy: ' + (db.cuenta.lecturas - n));
});

test('valores iniciales del horario: entrada 8:00, 10 minutos, lunes a sábado', async () => {
  const g = (await pedir('dir', { accion: 'admin_guardar', cambios: { oficina: OFICINA } })).c.config;
  assert.deepEqual([g.horaEntrada, g.tolerancia, g.dias], ['08:00', 10, [1, 2, 3, 4, 5, 6]]);
  assert.deepEqual([g.foto, g.fotoDias], [true, 60], 'la foto viene activada');
  aLas('08:10');
  assert.equal((await checar('ana', telefono(), 'entrada')).status, 200);
  aLas('08:11');
  assert.equal((await checar('beto', telefono(), 'entrada')).status, 200);
  assert.deepEqual(registros().map(r => r.retardo), [0, 11], 'hasta 8:10 a tiempo; 8:11 es retardo');
  aLas('12:00');
  const rep = await reporte();
  assert.deepEqual([fila(rep, 'ana').situacion, fila(rep, 'beto').situacion, fila(rep, 'cho').situacion], ['a_tiempo', 'retardo', 'falta']);
});

test('basura metida por fuera (en el checador o en usuarios) no truena ninguna pantalla', async () => {
  await configurar();
  await checar('ana', telefono(), 'entrada');
  const raro = { toString: 'x', valueOf: 'y' };
  const dia = db.col('checador_dias').get('2026-12-03');
  dia.registros.push({ uid: 'ana', fecha: '2026-12-03', nombre: raro, tipo: raro, hora: raro }, 'texto suelto', null);
  dia.v = raro; dia.marcas = [raro];
  db.col('checador_meses').get('2026-12').dias = { '03': raro };
  Object.assign(db.col('usuarios').get('us3'), { createdAt: { toMillis: 'no' }, nombre: raro, rol: raro });
  db.col('usuarios').get('us4').createdAt = { seconds: 1e30 };
  db.col('usuarios').get('us2').nombre = raro;
  const rep = await reporte();
  assert.ok(rep.alertas.some(a => /alterado o falso/.test(a)));
  assert.ok(fila(rep, 'ana').registros.every(r => typeof r.tipo === 'string' && typeof r.hora === 'string'));
  assert.equal((await pedir('dir', { accion: 'admin_config' })).status, 200);
  assert.equal((await pedir('ana', { accion: 'estado' })).status, 200);
  assert.equal((await checar('cho', telefono(), 'entrada')).status, 200);
  aLas('18:00');
  await pedir('dir', { accion: 'admin_liberar', uid: 'ana' });
  const r = await checar('ana', telefono(), 'salida');
  assert.equal(r.status, 200, JSON.stringify(r.c));
  db.col('checador_ajustes').get('general').inicio = raro;
  assert.equal((await pedir('dir', { accion: 'admin_config' })).c.estadoConfig, 'alterada');
  await configurar();
  class Especial { constructor() { this.yo = this; } }
  assert.equal(F.valido('x/y', { a: new Especial(), firma: 'z' }), false);
});

test('borrar o cambiar la configuración no borra las faltas anteriores', async () => {
  aLas('08:00', '2026-12-01'); await configurar();
  await checar('ana', telefono(), 'entrada');
  aLas('12:00');
  db.col('checador_ajustes').delete('general');
  assert.equal((await configurar()).config.inicio, '2026-12-01');
  const doc = db.col('checador_ajustes').get('general');
  doc.inicio = '2026-12-03';
  assert.equal((await configurar()).config.inicio, '2026-12-01');
  assert.equal(fila(await reporte('2026-12-02'), 'beto').situacion, 'falta');
});

test('tocar la propia ficha no reinicia los intentos del código, y la ficha se repara', async () => {
  await configurar({ requiere: { ubicacion: true, qr: true, telefono: false, red: false } });
  const codigo = async () => (await pedir('dir', { accion: 'codigos' })).c.codigos[0].codigo;
  await checar('ana', null, 'entrada', { codigo: '000001' });
  db.col('checador_personas').get('ana').extra = 1;
  assert.equal((await checar('ana', null, 'entrada', { codigo: await codigo() })).status, 429);
  assert.equal(db.col('checador_personas').get('ana').extra, undefined);
  ahora += 11 * 60000;
  assert.equal((await checar('ana', null, 'entrada', { codigo: await codigo() })).status, 200);
});

test('insistir con rechazos no sigue escribiendo; misma ubicación exacta entre dos personas se marca', async () => {
  await configurar();
  const tel = telefono();
  for (let i = 0; i < 15; i++) await checar('ana', tel, 'entrada', { ubicacion: enOficina({ lat: 20 }) });
  const n = db.cuenta.escrituras;
  for (let i = 0; i < 5; i++) await checar('ana', tel, 'entrada', { ubicacion: enOficina({ lat: 20 }) });
  assert.equal(db.cuenta.escrituras, n);
  const igual = enOficina();
  await checar('beto', telefono(), 'entrada', { ubicacion: Object.assign({}, igual) });
  await checar('cho', telefono(), 'entrada', { ubicacion: Object.assign({}, igual) });
  assert.match(registros()[1].sosp.join(' '), /misma ubicación que Beto/);
});

test('medianoche: cada registro cae en su día de México', async () => {
  aLas('08:00', '2026-12-03'); await configurar({ dias: [0, 1, 2, 3, 4, 5, 6] });
  const tel = telefono();
  aLas('23:59');
  assert.equal((await checar('ana', tel, 'entrada')).status, 200);
  aLas('00:02', '2026-12-04');
  assert.equal((await checar('ana', tel, 'salida')).c.motivo, 'orden');
  const r = (await pedir('dir', { accion: 'admin_reporte' })).c;
  assert.equal(r.hasta, '2026-12-04');
  assert.equal(fila(await reporte('2026-12-03'), 'ana').sinSalida, true);
});

const fotos = () => db.col('checador_fotos');
const pedirReto = async (uid, tipo = 'entrada') => (await pedir(uid, { accion: 'reto', tipo })).c;
const verFoto = async (id, fecha = '2026-12-03', uid = 'dir') => pedir(uid, { accion: 'admin_foto', fecha, id });

test('sin foto válida no se checa: falta, no es JPEG, enorme, chiquita o rota', async () => {
  await configurar();
  const tel = telefono();
  const base = Buffer.from(jpeg(), 'base64');
  const casos = {
    nada: '', texto: 'hola', 'no texto': { a: 1 }, 'con prefijo': 'data:image/jpeg;base64,' + jpeg(),
    png: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), crypto.randomBytes(9000)]).toString('base64'),
    'solo encabezado y basura': Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.randomBytes(9000), Buffer.from([0xff, 0xd9])]).toString('base64'),
    cortada: base.subarray(0, 8000).toString('base64'),
    'con cola pegada': Buffer.concat([base, Buffer.from('<script>')]).toString('base64'),
    enorme: jpeg({ datos: 60000 }), diminuta: jpeg({ datos: 500 }), 'sin pixeles': jpeg({ ancho: 8, alto: 8 }), gigante: jpeg({ ancho: 4000, alto: 3000 })
  };
  for (const [nombre, foto] of Object.entries(casos)) {
    const r = await checar('ana', tel, 'entrada', { foto });
    assert.equal(r.status, 400, nombre);
    assert.equal(r.c.motivo, nombre === 'nada' ? 'sin_foto' : 'foto', nombre + ' ' + r.c.error);
  }
  assert.equal(fotos().size, 0, 'una foto rechazada no se guarda');
  assert.ok(!db.col('checador_dias').has('2026-12-03'));
  assert.deepEqual((await pedir('dir', { accion: 'admin_config' })).c.config.telefonos, [], 'tampoco liga el teléfono');
  assert.ok(FOTO.revisar(jpeg({ datos: FOTO.MAXIMO - 400 })).bytes <= FOTO.MAXIMO);
});

test('gesto: lo elige el servidor, no cambia al insistir, sirve una vez y no es de otro', async () => {
  await configurar();
  const tel = telefono();
  const a = await pedirReto('ana');
  assert.ok(a.foto && FOTO.GESTOS.includes(a.gesto));
  const escrituras = db.cuenta.escrituras;
  for (let i = 0; i < 6; i++) { ahora += 20000; assert.equal((await pedirReto('ana')).gesto, a.gesto); }
  assert.equal(db.cuenta.escrituras, escrituras, 'insistir no escribe ni cambia el gesto');
  // El teléfono no puede escoger el gesto
  const r1 = await checar('ana', tel, 'entrada', { cambiar: d => { const p = d.reto.split('.'); p[2] = String((Number(p[2]) + 1) % FOTO.GESTOS.length); d.reto = p.join('.'); } });
  assert.equal(r1.c.motivo, 'reto');
  // Un reto "sin foto" (de comida) no sirve para saltarse la foto
  const comida = await pedirReto('ana', 'comida_sale');
  assert.equal(comida.foto, false);
  assert.equal((await checar('ana', tel, 'entrada', { cambiar: d => { d.reto = comida.reto; delete d.foto; } })).status >= 400, true);
  // La foto va firmada por el teléfono: cambiarla en el camino no sirve
  assert.equal((await checar('ana', tel, 'entrada', { cambiar: d => { d.foto = jpeg(); } })).c.motivo, 'sin_telefono');
  let usado;
  assert.equal((await checar('ana', tel, 'entrada', { cambiar: d => { usado = Object.assign({}, d); } })).status, 200);
  assert.equal(registros()[0].foto.gesto, FOTO.GESTOS[Number(usado.reto.split('.')[2])]);
  // Reusar el mismo reto para la salida
  ahora += 150000;
  const otra = Object.assign({}, usado, { tipo: 'salida', ubicacion: enOficina(), foto: jpeg() });
  otra.aparato = { jwk: tel.jwk, firma: tel.firmar(checador.mensajeFirmado(otra, otra.ubicacion, FOTO.huellaDe(otra.foto))) };
  assert.equal((await pedir('ana', otra)).c.motivo, 'reto');
  assert.equal(registros().length, 1);
  // El reto de otra persona tampoco
  const ajeno = await pedirReto('beto');
  assert.equal((await checar('ana', tel, 'salida', { cambiar: d => { d.reto = ajeno.reto; } })).c.motivo, 'reto');
});

test('pasado el rato el gesto cambia; pedir muchos antes de checar se marca', async () => {
  await configurar();
  for (let i = 0; i < 3; i++) { await pedirReto('ana'); ahora += FOTO.GESTO_FIJO + 1000; }
  assert.equal((await checar('ana', telefono(), 'entrada')).status, 200);
  assert.match(registros()[0].sosp.join(' '), /gestos distintos/);
  ahora += 3600000;
  assert.equal((await checar('beto', telefono(), 'entrada')).status, 200);
  assert.doesNotMatch(registros()[1].sosp.join(' '), /gestos distintos/);
});

test('aviso de privacidad: sin aceptarlo no se guarda la primera foto', async () => {
  await configurar();
  assert.equal((await pedir('ana', { accion: 'estado' })).c.avisoFoto, false);
  const tel = telefono();
  assert.equal((await checar('ana', tel, 'entrada', { cambiar: d => { delete d.aviso; } })).c.motivo, 'aviso');
  assert.equal(fotos().size, 0);
  assert.equal((await checar('ana', tel, 'entrada')).status, 200);
  assert.equal((await pedir('ana', { accion: 'estado' })).c.avisoFoto, true);
  ahora += 3600000;
  assert.equal((await checar('ana', tel, 'salida', { cambiar: d => { delete d.aviso; } })).status, 200, 'solo se pide una vez');
});

test('foto repetida (propia o de otro), automática, oscura, de otra cámara o cámara virtual: se marca', async () => {
  await configurar();
  const misma = jpeg();
  assert.equal((await checar('ana', telefono(), 'entrada', { foto: misma })).status, 200);
  assert.doesNotMatch(registros()[0].sosp.join(' '), /Foto repetida|segundos|virtual/);
  assert.equal((await checar('beto', telefono(), 'entrada', { foto: misma })).status, 200);
  assert.match(registros()[1].sosp.join(' '), /Foto repetida/);
  assert.equal(fotos().size, 2, 'cada registro conserva su copia');
  // La propia, aunque la original ya se haya borrado
  fotos().clear();
  const tel = telefono();
  ahora += 3600000;
  assert.equal((await pedir('dir', { accion: 'admin_liberar', uid: 'ana' })).status, 200);
  assert.equal((await checar('ana', tel, 'salida', { foto: misma })).status, 200);
  assert.match(registros()[2].sosp.join(' '), /Foto repetida/);
  const exif = Buffer.alloc(40); exif.write('Exif\0\0MM', 0, 'latin1'); exif.writeUInt16BE(42, 8); exif.writeUInt32BE(8, 10); exif.writeUInt16BE(1, 14); exif.writeUInt16BE(0x010f, 16);
  assert.equal((await checar('cho', telefono(), 'entrada', { foto: jpeg({ datos: 4000, extra: [marca(0xe1, exif)] }), camara: 'OBS Virtual Camera', tarda: 300 })).status, 200);
  const s = registros()[3].sosp.join(' | ');
  assert.match(s, /virtual/); assert.match(s, /menos de 2 segundos/); assert.match(s, /casi no tiene detalle/); assert.match(s, /de otra cámara/);
});

test('Dirección ve foto y gesto; nadie más; cambiarla o borrarla se nota sin romper el registro', async () => {
  await configurar();
  const foto = jpeg();
  await checar('ana', telefono(), 'entrada', { foto });
  const reg = registros()[0];
  let n = db.cuenta.porColeccion.checador_fotos || 0;
  let rep = await reporte();
  const g = fila(rep, 'ana').registros[0];
  assert.deepEqual([g.foto, g.gesto], ['si', reg.foto.gesto]);
  assert.equal(db.cuenta.porColeccion.checador_fotos || 0, n, 'el reporte no lee fotos');
  assert.ok(!JSON.stringify(rep).includes(foto.slice(200, 300)));
  assert.equal((await verFoto(reg.id, '2026-12-03', 'ana')).status, 403);
  assert.equal((await verFoto(reg.id, '2026-12-03', 'beto')).status, 403);
  assert.equal((await pedir(null, { accion: 'admin_foto', fecha: '2026-12-03', id: reg.id })).status, 401);
  assert.equal((await verFoto('no-existe')).status, 404);
  const antes = db.cuenta.lecturas;
  const v = (await verFoto(reg.id)).c;
  assert.ok(db.cuenta.lecturas - antes <= 4, 'ver una foto: ' + (db.cuenta.lecturas - antes));
  assert.deepEqual([v.estado, v.gesto, v.imagen], ['ok', reg.foto.gesto, 'data:image/jpeg;base64,' + foto]);
  fotos().get(reg.foto.doc).jpg = jpeg();
  const cambiada = (await verFoto(reg.id)).c;
  assert.equal(cambiada.estado, 'alterada'); assert.equal(cambiada.imagen, undefined);
  fotos().delete(reg.foto.doc);
  assert.equal((await verFoto(reg.id)).c.estado, 'falta');
  rep = await reporte();
  assert.deepEqual(rep.alertas, []);
  assert.equal(fila(rep, 'ana').entrada, '08:55');
  // Con la configuración tocada por fuera, las fotos no se enseñan
  db.col('checador_ajustes').get('general').radio = 5;
  assert.equal((await verFoto(reg.id)).status, 409);
});

test('las fotos vencidas se borran solas y el registro sigue siendo válido', async () => {
  aLas('08:00', '2026-12-03'); await configurar();
  await checar('ana', telefono(), 'entrada');
  const reg = registros()[0];
  aLas('08:00', '2027-02-01'); // 60 días después: todavía está
  await checar('beto', telefono(), 'entrada');
  assert.ok(fotos().has(reg.foto.doc));
  aLas('08:00', '2027-02-02');
  await checar('cho', telefono(), 'entrada');
  assert.ok(!fotos().has(reg.foto.doc), 'se borró con el primer registro del día');
  assert.equal(fotos().size, 2);
  const rep = await reporte('2026-12-03');
  assert.deepEqual(rep.alertas, []);
  assert.equal(fila(rep, 'ana').entrada, '08:00');
  assert.equal(fila(rep, 'ana').registros[0].foto, 'vencida');
  assert.equal((await verFoto(reg.id)).c.estado, 'vencida');
  // Plazo configurable
  assert.equal((await pedir('dir', { accion: 'admin_guardar', cambios: { fotoDias: 3 } })).status, 400);
  await configurar({ fotoDias: 7 });
  aLas('08:00', '2027-02-20');
  await pedir('dir', { accion: 'admin_config' });
  assert.equal(fotos().size, 0, 'abrir Ajustes también limpia');
});

test('el empleado no recibe retardos, faltas ni señales por ninguna vía (con «decirle cómo llegó» apagado)', async () => {
  await configurar({ comida: true, decirNivel: false });
  aLas('09:40');
  const tel = telefono();
  const r = await checar('ana', tel, 'entrada', { camara: 'OBS Virtual Camera' });
  ahora += 3600000;
  await pedir('dir', { accion: 'admin_corregir', uid: 'ana', fecha: '2026-12-02', tipo: 'justificante', motivo: 'Permiso médico' });
  const repetida = await checar('ana', tel, 'entrada');
  const prohibido = /retardo|"falta"|situacion|sosp|virtual|tolerancia|horaEntrada|justificante|alterad|médico/i;
  const mio = (await pedir('ana', { accion: 'estado' })).c;
  assert.equal(mio.historial.length, 1, 'solo sus horas (el justificante no viaja)');
  assert.deepEqual(Object.keys(mio.historial[0]).sort(), ['fecha', 'hora', 'id', 'manual', 't', 'tipo']);
  db.col('checador_personas').get('ana').extra = 1;
  for (const x of [r.c, repetida.c, mio, (await pedir('ana', { accion: 'estado' })).c, await pedirReto('ana', 'salida')]) assert.doesNotMatch(JSON.stringify(x), prohibido, JSON.stringify(x));
  const salida = await checar('ana', tel, 'comida_sale');
  assert.doesNotMatch(JSON.stringify(salida.c), /retardo|sosp/);
});

test('comida sin foto, foto apagada y corrección manual cuando no hay cámara', async () => {
  await configurar({ comida: true });
  const tel = telefono();
  await checar('ana', tel, 'entrada');
  ahora += 3600000;
  assert.equal((await checar('ana', tel, 'comida_sale')).status, 200);
  assert.equal(registros()[1].foto, null);
  await configurar({ foto: false });
  assert.equal((await pedirReto('beto')).foto, false);
  assert.equal((await checar('beto', telefono(), 'entrada')).status, 200);
  assert.equal(registros()[2].foto, null);
  assert.ok((await pedir('dir', { accion: 'admin_config' })).c.config.bitacora.some(b => /pedir foto al checar \(APAGADA\)/.test(b.que)));
  await configurar({ foto: true });
  assert.equal((await pedir('dir', { accion: 'admin_corregir', uid: 'cho', fecha: '2026-12-03', tipo: 'entrada', hora: '08:00', motivo: 'No le funciona la cámara' })).status, 200);
  assert.equal(fila(await reporte(), 'cho').registros[0].manual, true);
});

test('las colecciones del checador quedan cerradas al navegador en las reglas', () => {
  const fs = require('fs'), path = require('path');
  const reglas = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
  const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'PERMISOS_FIREBASE.md'), 'utf8');
  for (const c of ['checador_ajustes', 'checador_dias', 'checador_meses', 'checador_personas', 'checador_fotos']) {
    assert.ok(reglas.includes("'" + c + "'"), c + ' en la lista cerrada');
    assert.ok(!new RegExp('match /' + c).test(reglas + doc), c + ' no debe tener permisos');
    assert.ok(doc.includes(c));
  }
  const roles = require('../public/diseno/roles.js');
  roles.LISTA.forEach(r => assert.ok(roles.puedeModulo(r, 'checador'), r));
});

test('un teléfono no sirve para estrenar la cuenta de otra persona (ni a la vez)', async () => {
  await configurar();
  const tel = telefono();
  assert.equal((await checar('beto', tel, 'entrada')).status, 200);
  const r = await checar('ana', tel, 'entrada');
  assert.deepEqual([r.status, r.c.motivo], [403, 'telefono_ajeno']);
  assert.ok(!JSON.stringify(r.c).includes('Beto'), 'a quien intenta no se le dice de quién es');
  assert.equal(fotos().size, 1, 'no se guarda foto de un rechazo');
  const x = (await reporte()).rechazos[0];
  assert.deepEqual([x.nombre, x.motivo, x.con], ['Ana Ventas', 'telefono_ajeno', 'Beto Almacén']);
  // Dos cuentas estrenando el mismo aparato al mismo tiempo: solo una
  const otro = telefono();
  const dos = await Promise.all([checar('ana', otro, 'entrada'), checar('cho', otro, 'entrada')]);
  assert.deepEqual(dos.map(y => y.status).sort(), [200, 403]);
  assert.equal((await pedir('dir', { accion: 'admin_config' })).c.config.telefonos.length, 2);
  assert.equal(fotos().size, 2);
  // Si el teléfono cambia de dueño, Dirección lo libera
  await pedir('dir', { accion: 'admin_liberar', uid: 'beto' });
  const quedo = dos[0].status === 200 ? 'cho' : 'ana';
  assert.equal((await checar(quedo, tel, 'entrada')).status, 200);
});

test('una foto repetida no se disfraza cambiándole un comentario, un encabezado o el relleno', async () => {
  await configurar();
  const base = Buffer.from(jpeg(), 'base64');
  assert.equal((await checar('ana', telefono(), 'entrada', { foto: base.toString('base64') })).status, 200);
  const conComentario = Buffer.concat([base.subarray(0, 2), marca(0xfe, Buffer.from('otra')), base.subarray(2, base.length - 2), Buffer.from([0xff, 0xff, 0xd9])]);
  assert.equal((await checar('beto', telefono(), 'entrada', { foto: conComentario.toString('base64') })).status, 200);
  assert.match(registros()[1].sosp.join(' '), /Foto repetida/);
  assert.notEqual(registros()[1].foto.h, registros()[0].foto.h, 'la huella firmada sigue siendo del archivo completo');
  assert.equal((await verFoto(registros()[1].id)).c.estado, 'ok');
});

test('tipos raros de JPEG (tamaño gigante escondido) no pasan', async () => {
  await configurar();
  for (const m of [0xc3, 0xc9, 0xcc, 0xcf]) {
    const foto = jpeg({ extra: [marca(m, Buffer.from([8, 255, 255, 255, 255, 1, 1, 0x11, 0]))] });
    assert.equal((await checar('ana', telefono(), 'entrada', { foto })).c.motivo, 'foto', m.toString(16));
  }
  assert.equal(fotos().size, 0);
});

test('no se puede llenar la base: tope de fotos al día y de rechazos anotados, aun todo a la vez', async () => {
  await configurar();
  const tel = telefono();
  // La base falla al guardar el registro: la foto puede quedarse, pero solo hasta el tope
  const modificar = db.modificar;
  db.modificar = async (c, id, fn) => { if (c === 'checador_dias') throw new Error('contención'); return modificar(c, id, fn); };
  const antes = console.error; console.error = () => {};
  const r = [];
  try { r.push(...await Promise.all(Array.from({ length: 30 }, () => checar('ana', tel, 'entrada', { tarda: 10 })))); }
  finally { console.error = antes; db.modificar = modificar; }
  assert.ok(fotos().size <= checador.MAX_FOTOS_DIA, 'fotos: ' + fotos().size);
  assert.ok(r.some(x => x.c.motivo === 'muchas_fotos'));
  assert.equal((await checar('ana', tel, 'entrada')).c.motivo, 'muchas_fotos');
  // Al día siguiente vuelve a poder
  aLas('08:55', '2026-12-04');
  assert.equal((await checar('ana', tel, 'entrada')).status, 200);
  // Rechazos en ráfaga
  await Promise.all(Array.from({ length: 40 }, () => checar('beto', telefono(), 'entrada', { ubicacion: enOficina({ lat: 20 }) })));
  const n = db.cuenta.escrituras;
  await Promise.all(Array.from({ length: 10 }, () => checar('beto', telefono(), 'entrada', { ubicacion: enOficina({ lat: 20 }) })));
  assert.equal(db.cuenta.escrituras, n);
  assert.equal(db.col('checador_personas').get('beto').rech.length, 10);
});

test('medios emojis o caracteres de control no estropean la firma de los registros', async () => {
  await configurar();
  db.col('usuarios').get('us2').nombre = 'A'.repeat(79) + '\u{1F600}';
  const r = await checar('ana', telefono(), 'entrada', { camara: 'x'.repeat(59) + '\u{1F600}', cambiar: d => { d.equipo = 'tel\u0001\ud800'; } });
  assert.equal(r.status, 200, JSON.stringify(r.c));
  const reg = registros()[0];
  for (const v of [reg.nombre, reg.equipoNombre, reg.foto.camara]) assert.ok(!/\p{Surrogate}|[\u0000-\u001f]/u.test(v), JSON.stringify(v));
});

test('la limpieza de fotos no se salta si lo primero del día es una corrección', async () => {
  await configurar();
  await checar('ana', telefono(), 'entrada');
  aLas('09:00', '2027-02-20');
  assert.equal((await pedir('dir', { accion: 'admin_corregir', uid: 'beto', tipo: 'entrada', fecha: '2027-02-20', hora: '08:00', motivo: 'sin cámara' })).status, 200);
  assert.equal(fotos().size, 0);
});

// Llamadas directas a la API: lo que intentaría alguien con conocimientos
test('llamadas directas: sin foto, con foto en otro campo, gesto de otro tipo o datos raros no pasan', async () => {
  await configurar({ comida: true });
  const tel = telefono();
  const rc = await pedirReto('ana', 'comida_sale');
  assert.equal(rc.foto, false);
  assert.equal((await checar('ana', tel, 'entrada', { cambiar: d => { d.reto = rc.reto; } })).status, 400);
  for (const raro of [['x'], {}, 5, true]) assert.equal((await checar('ana', tel, 'entrada', { foto: raro })).status, 400);
  assert.equal((await checar('ana', tel, 'ENTRADA')).status, 400);
  assert.equal((await checar('ana', tel, 'justificante')).status, 400);
  assert.equal(fotos().size, 0);
  const e = (await pedir('ana', { accion: 'estado' })).c;
  assert.ok(!/retardo|sosp|falta"|rech|tolerancia|horaEntrada/.test(JSON.stringify(e)), JSON.stringify(e));
});

// ── Varias oficinas ──
const NORTE = { lat: 19.5100000, lng: -99.1300000 }; // a unos 8.6 km de la primera
const IP1 = '189.200.10.5', IP2 = '201.55.66.77', IPX = '38.1.2.3';
const enNorte = cambios => enOficina(Object.assign({ lat: NORTE.lat + 0.000002, lng: NORTE.lng + 0.000001 }, cambios));
const dir = async (accion, datos, ip) => { const r = await pedir('dir', Object.assign({ accion }, datos), { ip: ip || IP1 }); assert.equal(r.status, 200, JSON.stringify(r.c)); return r.c; };
// Registrar el wifi NO lo exige: Dirección tiene que activar a propósito "Solo con el wifi de su oficina"
const REQUIERE_RED = { ubicacion: true, qr: false, telefono: true, red: true };
const exigirWifi = (extra = {}) => dir('admin_guardar', { cambios: Object.assign({ requiere: Object.assign({}, REQUIERE_RED) }, extra) });
// Principal + "Oficina de Eli" (cho hace de Eli), cada una con su ubicación y su wifi; con exigir (por defecto si hay wifi), el wifi queda exigido
async function dosOficinas({ wifi = true, exigir = wifi } = {}) {
  await configurar();
  if (wifi) await dir('admin_red', {}, IP1);
  const id = (await dir('admin_oficina', { agregar: 'Oficina de Eli' })).config.oficinas[1].id;
  await dir('admin_oficina', { oficina: id, punto: NORTE, cambios: { asignadas: { cho: [id] } } });
  let c = wifi ? (await dir('admin_red', { oficina: id }, IP2)).config : (await dir('admin_config')).config;
  if (exigir) c = (await exigirWifi()).config;
  return { id, c };
}

test('configuración y registros como los guardó la versión anterior: siguen valiendo sin volver a configurar', async () => {
  const tel = telefono();
  await configurar();
  await dir('admin_red', {}, IP1);
  await exigirWifi();
  await checar('ana', tel, 'entrada', {}, { ip: IP1 });
  // Se dejan los documentos tal como eran antes de que hubiera varias oficinas, firmados
  const cfg = comoFirestore(db.col('checador_ajustes').get('general'));
  for (const k of ['oficinaNombre', 'sucursales', 'asignadas', 'firma']) delete cfg[k];
  db.col('checador_ajustes').set('general', F.sellar('checador_ajustes/general', cfg));
  const dia = db.col('checador_dias').get('2026-12-03');
  const reg = Object.assign({}, dia.registros[0]);
  for (const k of ['ofi', 'ofiNombre', 'firma']) delete reg[k];
  dia.registros = [F.sellar('checador_dias/2026-12-03/' + reg.id, reg)];
  delete dia.firma;
  db.col('checador_dias').set('2026-12-03', F.sellar('checador_dias/2026-12-03', dia));
  const fichaAntes = db.col('checador_personas').get('ana');
  fichaAntes.hist.length && assert.ok(F.valido('checador_personas/ana', fichaAntes));

  const a = await dir('admin_config');
  assert.equal(a.estadoConfig, 'ok');
  assert.deepEqual(a.config.oficinas.map(o => [o.id, o.nombre, o.oficina, o.redes.length]), [['principal', 'Oficina principal', OFICINA, 1]]);
  assert.equal(a.config.telefonos.length, 1);
  assert.deepEqual((await pedir('ana', { accion: 'estado' })).c.oficinas, [], 'con una sola oficina no cambia su pantalla');
  let rep = await reporte();
  assert.deepEqual(rep.alertas, []);
  assert.deepEqual([fila(rep, 'ana').entrada, fila(rep, 'ana').oficina, rep.varias], ['08:55', 'Oficina principal', false]);
  aLas('18:00');
  assert.equal((await checar('ana', tel, 'salida', {}, { ip: IP1 })).status, 200, 'con su mismo teléfono, sin religar');
  assert.equal((await checar('beto', telefono(), 'entrada', {}, { ip: IPX })).c.motivo, 'red');
  // Agregar otra oficina no toca lo anterior
  const id = (await dir('admin_oficina', { agregar: 'Bodega' })).config.oficinas[1].id;
  await dir('admin_oficina', { oficina: id, punto: NORTE });
  rep = await reporte();
  assert.deepEqual(rep.alertas, []);
  assert.deepEqual([fila(rep, 'ana').oficina, fila(rep, 'ana').oficinaSalida, fila(rep, 'ana').salida], ['Oficina principal', 'Oficina principal', '18:00']);
});

test('cada quien en su oficina: ubicación y wifi de LA MISMA; el mensaje solo habla de la suya', async () => {
  const { id, c } = await dosOficinas();
  assert.equal(c.requiere.red, true);
  assert.deepEqual(c.oficinas.map(o => [o.nombre, o.redes.map(r => r.ip)]), [['Oficina principal', [IP1]], ['Oficina de Eli', [IP2]]]);
  const eli = telefono(), ana = telefono();
  const suya = (await pedir('cho', { accion: 'estado' })).c;
  assert.deepEqual(suya.oficinas, ['Oficina de Eli']);
  assert.doesNotMatch(JSON.stringify(suya), /principal"|Oficina principal|"lat"|201\.55|189\.200/);
  // Eli en la principal (con su ubicación y su wifi): no puede, y no se le habla de la otra
  let r = await checar('cho', eli, 'entrada', {}, { ip: IP1 });
  assert.deepEqual([r.status, r.c.motivo], [403, 'lejos']);
  assert.match(r.c.error, /^Tu oficina es Oficina de Eli y estás a 8\.6 km \(se puede checar hasta 100 m\)\. Además, conéctate a su wifi\.$/);
  assert.doesNotMatch(r.c.error, /principal/);
  // En su oficina pero con el wifi de la otra, o con datos
  for (const ip of [IP1, IPX]) {
    r = await checar('cho', eli, 'entrada', { ubicacion: enNorte() }, { ip });
    assert.equal(r.c.motivo, 'red', ip);
    assert.match(r.c.error, /Estás en Oficina de Eli, pero tu teléfono no está en su wifi\. Conéctate al wifi de Oficina de Eli/);
    assert.doesNotMatch(r.c.error, /principal/);
  }
  // Con su wifi pero parada en la principal: el wifi de una y la ubicación de otra no sirven
  r = await checar('cho', eli, 'entrada', {}, { ip: IP2 });
  assert.equal(r.c.motivo, 'lejos');
  assert.equal((await checar('ana', ana, 'entrada', { ubicacion: enNorte() }, { ip: IP2 })).c.motivo, 'lejos');
  assert.equal((await checar('ana', ana, 'entrada', {}, { ip: IP2 })).c.motivo, 'red', 'la red de otra oficina no sirve');
  assert.equal((await checar('cho', eli, 'entrada', { ubicacion: enNorte() }, { ip: IP2 })).status, 200);
  assert.equal((await checar('ana', ana, 'entrada', {}, { ip: IP1 })).status, 200);
  assert.deepEqual(registros().map(x => [x.uid, x.ofi, x.ofiNombre, x.radio]), [['cho', id, 'Oficina de Eli', 100], ['ana', 'principal', 'Oficina principal', 100]]);
  const rep = await reporte();
  assert.deepEqual(rep.alertas, []);
  assert.equal(rep.varias, true);
  assert.deepEqual([fila(rep, 'cho').oficina, fila(rep, 'ana').oficina, fila(rep, 'cho').registros[0].oficina], ['Oficina de Eli', 'Oficina principal', 'Oficina de Eli']);
  const x = rep.rechazos.find(y => y.nombre === 'Chucho Entregas' && y.motivo === 'lejos');
  assert.deepEqual([x.ofi, x.dist > 8000], ['Oficina de Eli', true]);
});

test('quien visita ambas: puede en cualquiera de las suyas, siempre completa', async () => {
  const { id } = await dosOficinas();
  for (const valor of [['principal', id], '*']) {
    await dir('admin_guardar', { cambios: { asignadas: { beto: valor } } });
    assert.deepEqual((await pedir('beto', { accion: 'estado' })).c.oficinas, ['Oficina principal', 'Oficina de Eli']);
  }
  const tel = telefono();
  let r = await checar('beto', tel, 'entrada', { ubicacion: enNorte() }, { ip: IP1 });
  assert.match(r.c.error, /Estás en Oficina de Eli, pero tu teléfono no está en su wifi/);
  r = await checar('beto', tel, 'entrada', { ubicacion: enOficina({ lat: 19.47 }) }, { ip: IPX });
  assert.match(r.c.error, /Tus oficinas son Oficina principal y Oficina de Eli\. De Oficina (principal|de Eli) estás a/);
  assert.equal((await checar('beto', tel, 'entrada', {}, { ip: IP1 })).status, 200);
  aLas('18:00');
  assert.equal((await checar('beto', tel, 'salida', { ubicacion: enNorte() }, { ip: IP2 })).status, 200);
  const f = fila(await reporte(), 'beto');
  assert.deepEqual([f.oficina, f.oficinaSalida], ['Oficina principal', 'Oficina de Eli']);
  // "Todas" incluye las que se agreguen después
  await dir('admin_oficina', { agregar: 'Tercera' });
  assert.equal((await pedir('beto', { accion: 'estado' })).c.oficinas.length, 3);
});

test('registrar ubicación o wifi de una oficina nunca cambia las de otra; una red es de una sola', async () => {
  const { id } = await dosOficinas();
  const foto = async () => (await dir('admin_config')).config.oficinas;
  const [principal] = await foto();
  await dir('admin_oficina', { oficina: id, punto: { lat: 19.52, lng: -99.14 } });
  await dir('admin_red', { oficina: id }, '201.55.66.99');
  await dir('admin_guardar', { cambios: { oficinas: [{ id, radio: 300, precisionMax: 60, nombre: 'Taller' }] } });
  assert.deepEqual((await foto())[0], principal);
  let r = await pedir('dir', { accion: 'admin_red', oficina: id }, { ip: IP1 });
  assert.deepEqual([r.status, r.c.motivo], [400, 'red_repetida']);
  assert.match(r.c.error, /ya está registrado en Oficina principal/);
  // Quitar una red que no es de esa oficina no hace nada
  await dir('admin_red', { oficina: id, quitar: IP1 });
  assert.deepEqual((await foto())[0], principal);
  const otra = (await foto())[1];
  // Lo que manda una pantalla abierta de la versión anterior (sin oficinas) cae solo en la principal
  await dir('admin_guardar', { cambios: { oficina: OFICINA, radio: 150 } });
  await dir('admin_red', {}, '189.200.99.99');
  assert.deepEqual((await foto())[1], otra);
  // La ubicación y el wifi no se pueden colar por "oficinas" al guardar
  await dir('admin_guardar', { cambios: { oficinas: [{ id, punto: OFICINA, oficina: OFICINA, redes: [{ ip: IPX }] }] } });
  assert.deepEqual((await foto())[1], otra);
  const bit = (await dir('admin_config')).config.bitacora.map(b => b.que).join(' | ');
  assert.match(bit, /agregó la oficina Oficina de Eli/); assert.match(bit, /ubicación de Oficina de Eli/); assert.match(bit, /ahora se llama Taller/); assert.match(bit, /Chucho Entregas checa en Oficina de Eli/);
});

test('agregar, renombrar y quitar oficinas sin dejar a nadie sin oficina', async () => {
  const { id } = await dosOficinas();
  const mal = async (accion, datos, re) => { const r = await pedir('dir', Object.assign({ accion }, datos)); assert.equal(r.status, 400, JSON.stringify(datos)); assert.match(r.c.error, re); };
  await mal('admin_oficina', { agregar: '   ' }, /nombre/);
  await mal('admin_oficina', { agregar: 'oficina PRINCIPAL' }, /Ya hay una oficina/);
  await mal('admin_oficina', { quitar: 'principal' }, /no se puede quitar/);
  await mal('admin_oficina', { oficina: 'inventada', punto: OFICINA }, /ya no existe/);
  await mal('admin_oficina', { oficina: id, punto: { lat: 'x', lng: 1 } }, /no es válida/);
  await mal('admin_oficina', {}, /No se entendió/);
  await mal('admin_red', { oficina: 'inventada' }, /ya no existe/);
  await mal('admin_guardar', { cambios: { asignadas: { cho: [] } } }, /Chucho Entregas necesita al menos una oficina/);
  await mal('admin_guardar', { cambios: { asignadas: { cho: ['inventada'] } } }, /al menos una oficina/);
  await mal('admin_guardar', { cambios: { oficinas: [{ id, nombre: '' }] } }, /nombre/);
  await mal('admin_guardar', { cambios: { oficinas: [{ id, radio: 5 }] } }, /radio/);
  assert.equal((await pedir('ana', { accion: 'admin_oficina', agregar: 'x' })).status, 403);
  await dir('admin_guardar', { cambios: { oficinas: [{ id: 'principal', nombre: 'Matriz' }], asignadas: { beto: ['principal', id] } } });
  const tel = telefono();
  assert.equal((await checar('cho', tel, 'entrada', { ubicacion: enNorte() }, { ip: IP2 })).status, 200);
  const c = (await dir('admin_oficina', { quitar: id })).config;
  assert.deepEqual([c.oficinas.map(o => o.nombre), c.asignadas, c.requiere.red], [['Matriz'], {}, true]);
  await dir('admin_oficina', { quitar: id }); // doble toque
  aLas('18:00');
  assert.equal((await checar('cho', tel, 'salida', {}, { ip: IP1 })).status, 200, 'pasó a la principal');
  const f = fila(await reporte(), 'cho');
  assert.deepEqual([f.oficina, f.oficinaSalida], ['Oficina de Eli', 'Matriz'], 'el registro conserva dónde fue');
  assert.deepEqual([(await reporte()).alertas, (await reporte()).varias], [[], true], 'sin la otra oficina, ese día sigue diciendo dónde fue');
  for (let i = 0; i < 7; i++) await dir('admin_oficina', { agregar: 'Sucursal ' + i });
  await mal('admin_oficina', { agregar: 'Una más' }, /Ya hay 8/);
});

test('registrar el wifi de una oficina no deja a las demás sin poder checar', async () => {
  await configurar();
  const id = (await dir('admin_oficina', { agregar: 'Oficina de Eli' })).config.oficinas[1].id;
  await dir('admin_oficina', { oficina: id, punto: NORTE, cambios: { asignadas: { cho: [id] } } });
  // Primero se registra la de Eli: la principal (donde están los demás) no tiene wifi, así que todavía no se podría exigir
  let r = await dir('admin_red', { oficina: id }, IP2);
  assert.equal(r.config.requiere.red, false);
  assert.equal((await checar('ana', telefono(), 'entrada', {}, { ip: IPX })).status, 200);
  const m = await pedir('dir', { accion: 'admin_guardar', cambios: { requiere: { ubicacion: true, qr: false, telefono: true, red: true } } });
  assert.equal(m.status, 400); assert.match(m.c.error, /registra el de Oficina principal/);
  r = await dir('admin_red', {}, IP1);
  assert.deepEqual([r.config.requiere.red, r.faltaWifi], [false, []], 'registrar el wifi no lo exige');
  assert.equal((await exigirWifi()).config.requiere.red, true);
  // Ya exigido: una oficina nueva sin wifi (o sin ubicación) lo dice claro y no se anota como intento de la persona
  const t = (await dir('admin_oficina', { agregar: 'Nueva' })).config.oficinas[2].id;
  await dir('admin_guardar', { cambios: { asignadas: { beto: [t] } } });
  let x = await checar('beto', telefono(), 'entrada', {}, { ip: IPX });
  assert.deepEqual([x.status, x.c.motivo], [409, 'sin_red']); assert.match(x.c.error, /el wifi de Nueva/);
  assert.equal((await pedir('beto', { accion: 'estado' })).c.faltaWifi, true);
  await dir('admin_red', { oficina: t }, '45.1.1.1');
  x = await checar('beto', telefono(), 'entrada', {}, { ip: '45.1.1.1' });
  assert.deepEqual([x.status, x.c.motivo], [409, 'sin_oficina']); assert.match(x.c.error, /la ubicación de Nueva/);
  assert.equal((await pedir('beto', { accion: 'estado' })).c.faltaOficina, true);
  // Dirección sí ve que no pudo, y por qué
  assert.deepEqual((await reporte()).rechazos.filter(y => y.uid === 'beto').map(y => y.motivo).sort(), ['sin_oficina', 'sin_red']);
  // Quitar el único wifi de una oficina no apaga la exigencia mientras otras tengan
  assert.equal((await dir('admin_red', { oficina: t, quitar: '45.1.1.1' })).config.requiere.red, true);
  await dir('admin_red', { oficina: id, quitar: IP2 });
  assert.equal((await dir('admin_red', { quitar: IP1 })).config.requiere.red, false, 'sin ningún wifi ya no se exige');
});

test('solo wifi (sin ubicación) y solo ubicación: cada cosa contra sus oficinas', async () => {
  const { id } = await dosOficinas();
  await dir('admin_guardar', { cambios: { requiere: { ubicacion: false, qr: false, telefono: true, red: true } } });
  let x = await checar('cho', telefono(), 'entrada', { ubicacion: null }, { ip: IP1 });
  assert.equal(x.c.motivo, 'red'); assert.match(x.c.error, /Tu oficina es Oficina de Eli\. Conéctate al wifi de Oficina de Eli/);
  assert.equal((await checar('cho', telefono(), 'entrada', { ubicacion: null }, { ip: IP2 })).status, 200);
  assert.equal(registros()[0].ofi, id);
  await dir('admin_guardar', { cambios: { requiere: { ubicacion: true, qr: false, telefono: true, red: false } } });
  assert.equal((await checar('ana', telefono(), 'entrada', { ubicacion: enNorte() }, { ip: IP2 })).c.motivo, 'lejos');
  assert.equal((await checar('ana', telefono(), 'entrada', {}, { ip: IP2 })).status, 200);
  // Radio y precisión de cada oficina
  await dir('admin_guardar', { cambios: { oficinas: [{ id, radio: 1000, precisionMax: 20 }], asignadas: { beto: [id] } } });
  const t = telefono();
  assert.equal((await checar('beto', t, 'entrada', { ubicacion: enNorte({ precision: 50 }) })).c.motivo, 'precision');
  assert.equal((await pedir('beto', { accion: 'estado' })).c.precisionMax, 20);
  assert.equal((await checar('beto', t, 'entrada', { ubicacion: enNorte({ lat: NORTE.lat + 0.005 }) })).status, 200);
});

test('con varias oficinas la cuota de Firebase no sube', async () => {
  await dosOficinas();
  const tel = telefono();
  await checar('cho', tel, 'entrada', { ubicacion: enNorte() }, { ip: IP2 });
  aLas('18:00');
  let n = db.cuenta.lecturas;
  await pedir('cho', { accion: 'estado' });
  assert.ok(db.cuenta.lecturas - n <= 5);
  n = db.cuenta.lecturas;
  await checar('cho', tel, 'salida', { ubicacion: enNorte() }, { ip: IP2 });
  assert.ok(db.cuenta.lecturas - n <= 14, String(db.cuenta.lecturas - n));
});

test('el Excel dice en qué oficina checó cada quien', async () => {
  await dosOficinas();
  await checar('cho', telefono(), 'entrada', { ubicacion: enNorte() }, { ip: IP2 });
  const fs = require('fs'), path = require('path');
  const fuente = fs.readFileSync(path.join(__dirname, '..', 'public', 'diseno', 'checador.js'), 'utf8');
  const parte = (desde, hasta) => fuente.slice(fuente.indexOf(desde), fuente.indexOf(hasta)).replace(/^export /gm, '');
  const hojas = new Function(parte('const NOMBRE = {', '// ── Lo que viene') + parte('export function resumirRango', 'function htmlReporte') + parte('export function hojasExcel', 'async function exportar') + 'return hojasExcel;')()(await reporte());
  for (const h of hojas.slice(1, 3)) {
    const i = h.columnas.findIndex(c => c[0] === 'Oficina');
    assert.equal(h.filas.find(f => f[1] === 'Chucho Entregas')[i], 'Oficina de Eli', h.nombre);
    h.filas.forEach(f => assert.equal(f.length, h.columnas.length));
  }
});

// ── Relay privado / VPN, "Probar mi conexión" y computadora fija ──
const REDES = require('./checador-redes');
const OCULTAS = ['104.28.0.1', '172.224.0.1', '2a02:26f7::1', '2606:54c0::1'];
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130';
async function conIp(uid, datos, ip, ua) {
  const req = { method: 'POST', headers: { 'x-real-ip': ip, authorization: 'Bearer t:' + uid, 'user-agent': ua || UA_PC }, body: datos };
  const res = { setHeader() {}, status(s) { this.codigo = s; return this; }, json(j) { this.cuerpo = j; return this; } };
  await manejar(req, res);
  return { status: res.codigo, c: res.cuerpo };
}
const enPc = cambios => enOficina(Object.assign({ precision: 60 }, cambios));
async function firmaPc(uid, llave, destino, ip, ubic) {
  const reto = (await conIp(uid, { accion: 'admin_pc_reto' }, ip)).c.reto;
  return { reto, ubicacion: ubic, aparato: { jwk: llave.jwk, firma: llave.firmar(checador.mensajeFirmado({ reto, tipo: 'pc:' + destino }, ubic, '')) } };
}
async function marcar(llave, oficina = 'principal', ip = IP1, ubic = enPc(), ua) {
  return conIp('dir', Object.assign({ accion: 'admin_pc', oficina, equipo: 'Computadora Windows Chrome' }, await firmaPc('dir', llave, oficina, ip, ubic)), ip, ua);
}
async function latido(llave, id, ip, ubic = enPc(), uid = 'dir') {
  return conIp(uid, Object.assign({ accion: 'admin_pc_latido', id }, await firmaPc(uid, llave, id, ip, ubic)), ip);
}
const guardada = () => db.col('checador_ajustes').get('general');
const redesDe = async () => (await dir('admin_config')).config.oficinas.map(o => o.redes.map(r => r.ip + (r.pc ? '*' : '')));
async function probar(uid, tel, { ubic = enOficina(), ip = IP1, nfc } = {}) {
  const d = { accion: 'probar', ubicacion: ubic };
  if (nfc !== undefined) d.nfc = nfc;
  if (tel) d.aparato = { jwk: tel.jwk, firma: tel.firmar(checador.mensajeFirmado({ reto: 'probar', tipo: 'probar' }, ubic, '')) };
  return pedir(uid, d, { ip });
}
const estados = r => Object.fromEntries(r.c.candados.map(x => [x.id, x.ok]));

test('salidas de Relay privado / VPN: se reconocen sin bloquear internet mexicano normal', () => {
  for (const ip of OCULTAS.concat('172.239.255.254', '146.75.200.9', '140.248.3.3', '2a04:4e41::7', '2a09:bac2::9', '2606:54c3:1::2', '::ffff:104.28.9.9')) assert.ok(REDES.esRetransmision(ip), ip);
  for (const ip of [IP1, IP2, IPX, '172.240.0.1', '172.16.0.1', '104.29.0.1', '146.75.1.1', '187.190.1.1', '201.141.1.1', '2806:2f0::1', '2606:54d0::1', '', 'x', '1.2.3', '::1']) assert.ok(!REDES.esRetransmision(ip), ip);
});

test('nunca se registra como wifi una salida de Relay o VPN', async () => {
  await configurar();
  const antes = JSON.stringify(guardada());
  for (const ip of OCULTAS) {
    const r = await pedir('dir', { accion: 'admin_red', cambios: { radio: 300 } }, { ip });
    assert.deepEqual([r.status, r.c.motivo], [400, 'relay'], ip);
    assert.match(r.c.error, /No se guardó.*Limitar rastreo/);
    assert.ok(!r.c.error.includes(ip));
  }
  assert.equal(JSON.stringify(guardada()), antes, 'no se guardó nada');
  const c = await dir('admin_config', {}, OCULTAS[0]);
  assert.deepEqual(c.conexion, { oculta: true, oficina: '' });
});

test('una de Relay guardada antes: se marca, no cuenta, no estorba para guardar y se puede quitar', async () => {
  await configurar();
  await dir('admin_red', {}, IP1);
  await exigirWifi();
  const cfg = comoFirestore(guardada());
  delete cfg.firma; delete cfg.computadoras; delete cfg.pcHist;
  cfg.redes = [{ ip: OCULTAS[0], nombre: 'Oficina principal', desde: ahora }];
  db.col('checador_ajustes').set('general', F.sellar('checador_ajustes/general', cfg));
  let c = await dir('admin_config');
  assert.equal(c.estadoConfig, 'ok');
  assert.deepEqual(c.config.oficinas[0].redes.map(r => [r.sirve, r.coincide]), [[false, false]]);
  const r = await checar('ana', telefono(), 'entrada', {}, { ip: OCULTAS[0] });
  assert.deepEqual([r.status, r.c.motivo], [409, 'sin_red']);
  assert.match(r.c.error, /no sirve \(es de Relay privado o VPN\)/);
  assert.deepEqual((await reporte()).wifiMalo, ['Oficina principal']);
  await dir('admin_guardar', { cambios: { radio: 150 } });
  // Registrar el bueno encima: ya se puede checar, y la mala sigue a la vista hasta quitarla
  c = await dir('admin_red', {}, IP1);
  assert.deepEqual(c.config.oficinas[0].redes.map(r => [r.sirve, r.coincide]), [[false, false], [true, true]]);
  assert.equal((await checar('ana', telefono(), 'entrada', {}, { ip: IP1 })).status, 200);
  c = await dir('admin_red', { quitar: OCULTAS[0] });
  assert.deepEqual([c.config.oficinas[0].redes.length, c.config.requiere.red], [1, true]);
  assert.deepEqual((await reporte()).wifiMalo, []);
});

test('iPhone con Relay en el wifi del trabajo: mensaje claro, sin números, y Dirección ve por qué', async () => {
  await dosOficinas();
  let r = await checar('ana', telefono(), 'entrada', {}, { ip: OCULTAS[1] });
  assert.deepEqual([r.status, r.c.motivo], [403, 'relay']);
  assert.match(r.c.error, /Estás en Oficina principal\. Tu aparato está escondiendo/);
  assert.doesNotMatch(r.c.error, /\d+\.\d+\.\d+|Eli/);
  r = await checar('ana', telefono(), 'entrada', { ubicacion: enOficina({ lat: 19.47 }) }, { ip: OCULTAS[1] });
  assert.equal(r.c.motivo, 'lejos'); assert.match(r.c.error, /escondiendo/);
  const rep = await reporte();
  assert.deepEqual(rep.rechazos.map(x => [x.uid, x.motivo, x.ap]), [['ana', 'lejos', 'Android'], ['ana', 'relay', 'Android']]);
  // Sin exigir wifi, el Relay no estorba
  await dir('admin_guardar', { cambios: { requiere: { ubicacion: true, qr: false, telefono: true, red: false } } });
  assert.equal((await checar('ana', telefono(), 'entrada', {}, { ip: OCULTAS[1] })).status, 200);
});

test('probar mi conexión: verde o rojo por candado, sin checar, sin ligar, sin números ni otras oficinas', async () => {
  await dosOficinas();
  const tel = telefono();
  const escrito = () => JSON.stringify([guardada(), [...db.col('checador_dias')], [...db.col('checador_fotos')]]);
  const antes = escrito();
  let n = db.cuenta.lecturas;
  let r = await probar('cho', tel, { ubic: enNorte(), ip: IP2 });
  assert.ok(db.cuenta.lecturas - n <= 3, 'lecturas: ' + (db.cuenta.lecturas - n));
  assert.deepEqual(estados(r), { ubicacion: true, wifi: true, telefono: true });
  r = await probar('cho', tel, { ubic: enOficina(), ip: IP1 });
  assert.deepEqual(estados(r), { ubicacion: false, wifi: false, telefono: true });
  assert.ok(r.c.candados.filter(x => x.ok === false).every(x => x.hacer));
  assert.doesNotMatch(JSON.stringify(r.c), /Oficina principal|\d+\.\d+\.\d+\.\d+|"lat"/);
  r = await probar('cho', null, { ubic: null, ip: OCULTAS[0] });
  assert.deepEqual([estados(r), r.c.oculto], [{ ubicacion: false, wifi: false, telefono: false }, true]);
  assert.doesNotMatch(JSON.stringify(r.c), /104\.28/);
  assert.equal(escrito(), antes, 'probar no registra, no liga ni guarda fotos');
  assert.deepEqual((await reporte()).rechazos, []);
  // Quien visita ambas: ubicación de una y wifi de otra salen en rojo
  await dir('admin_guardar', { cambios: { asignadas: { beto: '*' } } });
  r = await probar('beto', tel, { ubic: enNorte(), ip: IP1 });
  assert.deepEqual([estados(r).ubicacion, estados(r).wifi], [true, false]);
  // Teléfono de otro
  assert.equal((await checar('ana', tel, 'entrada', {}, { ip: IP1 })).status, 200);
  assert.equal(estados(await probar('beto', tel)).telefono, false);
  assert.equal(estados(await probar('ana', telefono())).telefono, false);
  assert.deepEqual((await reporte()).alertas, []);
});

test('probar mi conexión tiene límite: 5 cada 10 minutos y 20 al día, sin escribir al pasarse', async () => {
  await configurar();
  for (let i = 0; i < 5; i++) assert.equal((await probar('ana', null)).status, 200);
  const n = db.cuenta.escrituras;
  for (let i = 0; i < 5; i++) assert.equal((await probar('ana', null)).c.motivo, 'muchas_pruebas');
  assert.equal(db.cuenta.escrituras, n);
  let bien = 5;
  for (let i = 0; i < 8; i++) { ahora += 11 * 60000; for (let j = 0; j < 5; j++) if ((await probar('ana', null)).status === 200) bien++; }
  assert.equal(bien, 20);
});

test('sin permiso de ubicación o cámara: Dirección también ve quién no pudo (con tope)', async () => {
  await configurar();
  assert.equal((await pedir('ana', { accion: 'falla', tipo: 'entrada', motivo: 'permiso_camara', equipo: 'iPhone Safari' })).status, 200);
  assert.equal((await pedir('ana', { accion: 'falla', tipo: 'entrada', motivo: 'inventado' })).status, 400);
  for (let i = 0; i < 20; i++) await pedir('ana', { accion: 'falla', tipo: 'entrada', motivo: 'permiso_ubicacion' });
  const l = (await reporte()).rechazos;
  assert.equal(l.length, 2, 'la misma falla se anota una vez cada 10 minutos');
  assert.ok(l.some(x => x.motivo === 'permiso_camara' && x.ap === 'iPhone Safari'));
});

test('llamar "falla" a propósito no tapa ni borra lo que el servidor rechazó', async () => {
  await configurar();
  assert.equal((await checar('ana', telefono(), 'entrada', { ubicacion: enOficina({ lat: 20 }) })).c.motivo, 'lejos');
  const motivos = ['permiso_ubicacion', 'sin_ubicacion', 'permiso_camara', 'sin_camara'];
  for (let v = 0; v < 6; v++) {
    for (const tipo of ['entrada', 'salida', 'comida_sale']) for (const motivo of motivos) await pedir('ana', { accion: 'falla', tipo, motivo });
    ahora += 11 * 60000;
  }
  ahora -= 11 * 60000;
  const n = db.cuenta.escrituras;
  await pedir('ana', { accion: 'falla', tipo: 'salida', motivo: 'sin_camara' });
  assert.equal(db.cuenta.escrituras, n, 'ya llena su cuenta, no escribe');
  assert.equal((await checar('ana', telefono(), 'entrada', { ubicacion: enOficina({ lat: 20 }) })).c.motivo, 'lejos');
  const l = (await reporte()).rechazos;
  assert.equal(l.filter(x => x.motivo === 'lejos').length, 2, 'los del servidor siguen ahí');
  assert.equal(l.length, 7);
});

test('computadora fija: reemplaza solo lo que ella puso; no toca lo manual ni otras oficinas', async () => {
  const { id } = await dosOficinas();
  const pc = telefono();
  const r = await marcar(pc, 'principal', '189.200.77.1');
  assert.equal(r.status, 200, JSON.stringify(r.c));
  const mia = r.c.marcada;
  assert.ok(!JSON.stringify(r.c.config.computadoras).includes('"h"'));
  assert.deepEqual(await redesDe(), [[IP1, '189.200.77.1*'], [IP2]]);
  // Sin cambios no escribe y lee muy poco
  let n = db.cuenta.escrituras, l = db.cuenta.lecturas;
  assert.equal((await latido(pc, mia, '189.200.77.1')).c.estado, 'igual');
  assert.equal((await latido(pc, mia, IP1)).c.estado, 'cambiado', 'ahora sale por el registrado a mano: se quita el viejo de ella');
  assert.deepEqual(await redesDe(), [[IP1], [IP2]]);
  assert.equal((await latido(pc, mia, IP1)).c.estado, 'igual');
  n = db.cuenta.escrituras; l = db.cuenta.lecturas;
  await latido(pc, mia, IP1);
  assert.equal(db.cuenta.escrituras, n);
  assert.ok(db.cuenta.lecturas - l <= 3, 'lecturas por revisión (sesión incluida): ' + (db.cuenta.lecturas - l));
  assert.equal((await latido(pc, mia, '189.200.77.2')).c.estado, 'cambiado');
  assert.equal((await latido(pc, mia, '189.200.77.3')).c.estado, 'cambiado');
  assert.deepEqual(await redesDe(), [[IP1, '189.200.77.3*'], [IP2]]);
  assert.equal((await checar('ana', telefono(), 'entrada', {}, { ip: '189.200.77.3' })).status, 200);
  const c = (await dir('admin_config')).config;
  assert.ok(c.pcHist.some(h => h.que === 'cambio' && h.antes === '189.200.77.2' && h.ahora === '189.200.77.3'));
  assert.ok(c.bitacora.some(b => /Actualizó sola el wifi de Oficina principal/.test(b.que)));
  const rep = await reporte();
  assert.deepEqual(rep.alertas, []);
  assert.ok(rep.computadora.some(h => h.que === 'cambio'));
  assert.doesNotMatch(JSON.stringify(rep.computadora), /189\.200/);
  assert.ok(id);
});

test('computadora fija: si algo no cuadra no cambia nada, avisa una vez y hay tope de cambios al día', async () => {
  await dosOficinas();
  const pc = telefono();
  const mia = (await marcar(pc, 'principal', '189.200.77.1')).c.marcada;
  const antes = await redesDe();
  const casos = [
    ['relay', OCULTAS[0], enPc()], ['otra_oficina', IP2, enPc()], ['lejos', '189.9.9.9', enPc({ lat: OFICINA.lat + 0.01 })],
    ['precision', '189.9.9.9', enPc({ precision: 900 })], ['ubicacion_vieja', '189.9.9.9', enPc({ edad: 600000 })],
    ['ubicacion_rara', '189.9.9.9', enPc({ precision: 0.5 })], ['sin_ubicacion', '189.9.9.9', null]
  ];
  for (const [motivo, ip, ubic] of casos) {
    const r = await latido(pc, mia, ip, ubic);
    assert.deepEqual([r.status, r.c.estado, r.c.motivo], [200, 'rechazado', motivo], JSON.stringify(r.c));
    const n = db.cuenta.escrituras;
    await latido(pc, mia, ip, ubic);
    assert.equal(db.cuenta.escrituras, n, motivo + ': el mismo problema no se vuelve a escribir');
  }
  assert.deepEqual(await redesDe(), antes);
  assert.equal((await reporte()).computadora.filter(h => h.que === 'rechazo').length, 7);
  for (let i = 2; i < 6; i++) assert.equal((await latido(pc, mia, '189.200.77.' + i)).c.estado, 'cambiado');
  assert.equal((await latido(pc, mia, '189.200.77.9')).c.motivo, 'limite');
  aLas('09:00', '2026-12-04');
  assert.equal((await latido(pc, mia, '189.200.77.9')).c.estado, 'cambiado', 'al día siguiente sí');
});

test('computadora fija: sesión robada, otra llave, respuesta copiada, teléfono, y desmarcarla', async () => {
  await dosOficinas();
  db.col('usuarios').set('us9', { uid: 'omar2', nombre: 'Otro Director', rol: 'admin' });
  await dir('admin_guardar', { cambios: { admins: ['dir', 'omar2'] } });
  const pc = telefono();
  assert.equal((await marcar(pc, 'principal', IP1, enPc(), 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile')).c.motivo, 'pc_telefono');
  assert.equal((await marcar(pc, 'principal', OCULTAS[0])).c.motivo, 'relay');
  assert.equal((await marcar(pc, 'principal', IP1, enPc({ lat: 20 }))).c.motivo, 'lejos');
  assert.equal((await marcar(pc, 'principal', IP2)).c.motivo, 'otra_oficina');
  assert.equal((await pedir('ana', { accion: 'admin_pc', oficina: 'principal' })).status, 403);
  assert.equal((await pedir('ana', { accion: 'admin_pc_latido' })).status, 403);
  const mia = (await marcar(pc, 'principal', '189.200.77.1')).c.marcada;
  const antes = await redesDe();
  assert.ok((await reporte()).computadora.some(h => h.que === 'marcada'), 'marcar una se ve en "Hoy"');
  // Con la sesión pero sin la llave de esa computadora
  assert.equal((await latido(telefono(), mia, '189.5.5.5')).c.motivo, 'pc_llave');
  const escritas = db.cuenta.escrituras;
  assert.equal((await latido(telefono(), mia, '189.5.5.6')).c.motivo, 'pc_llave');
  assert.equal(db.cuenta.escrituras, escritas, 'se anota una vez');
  assert.ok((await reporte()).computadora.some(h => /no es la computadora marcada/.test(h.texto)), 'Dirección lo ve');
  assert.equal((await latido({ jwk: pc.jwk, firmar: telefono().firmar }, mia, '189.5.5.5')).c.motivo, 'pc_llave');
  // La llave sin la sesión de quien la marcó
  assert.equal((await latido(pc, mia, '189.5.5.5', enPc(), 'omar2')).c.motivo, 'pc_sesion');
  // Una respuesta copiada y mandada desde otro internet, o cambiada en el camino, o vieja
  const d = Object.assign({ accion: 'admin_pc_latido', id: mia }, await firmaPc('dir', pc, mia, '189.200.77.1', enPc()));
  assert.equal((await conIp('dir', d, '189.5.5.5')).c.motivo, 'reto');
  assert.equal((await conIp('dir', Object.assign({}, d, { ubicacion: enPc() }), '189.200.77.1')).c.motivo, 'pc_llave');
  ahora += 4 * 60000;
  assert.equal((await conIp('dir', d, '189.200.77.1')).c.motivo, 'reto');
  assert.deepEqual(await redesDe(), antes);
  // Desmarcar: deja de cambiar y lo que tenía queda como manual
  const c = (await dir('admin_pc', { quitar: mia })).config;
  assert.deepEqual([c.computadoras, c.oficinas[0].redes.map(r => r.pc)], [[], ['', '']]);
  assert.equal((await latido(pc, mia, '189.5.5.5')).c.estado, 'no_marcada');
  // Marcar de nuevo, y quitar su wifi también la desmarca
  const otra = (await marcar(pc, 'principal', '189.200.88.1')).c.marcada;
  assert.deepEqual((await dir('admin_red', { quitar: '189.200.88.1' })).config.computadoras, []);
  assert.equal((await latido(pc, otra, '189.200.88.1')).c.estado, 'no_marcada');
  // Otra computadora en la misma oficina reemplaza a la anterior (y lo que aquella mantenía)
  await marcar(pc, 'principal', '189.200.90.1');
  const nueva = await marcar(telefono(), 'principal', '189.200.91.1');
  assert.deepEqual([nueva.c.config.computadoras.length, nueva.c.config.oficinas[0].redes.map(r => r.ip)], [1, [IP1, '189.200.77.1', '189.200.91.1']]);
  // Registrar a mano lo mismo que ella puso: ya no lo reemplaza
  await dir('admin_red', {}, '189.200.91.1');
  assert.ok((await redesDe())[0].every(x => !x.endsWith('*')));
  // Quitar la oficina quita su computadora
  const id = (await dir('admin_config')).config.oficinas[1].id;
  const r = await marcar(telefono(), id, '201.55.66.88', enPc({ lat: NORTE.lat + 0.00001, lng: NORTE.lng }));
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.ok(!(await dir('admin_oficina', { quitar: id })).config.computadoras.some(p => p.oficina === id));
  // Si sale de la lista de quién administra, ya no puede
  const tercera = telefono();
  const t = (await marcar(tercera, 'principal', '189.200.92.1')).c.marcada;
  await pedir('omar2', { accion: 'admin_guardar', cambios: { admins: ['omar2'] } });
  assert.equal((await latido(tercera, t, '189.200.93.1')).status, 403);
  assert.deepEqual((await pedir('omar2', { accion: 'admin_reporte' })).c.alertas, []);
});

test('computadora fija: si repite justo el punto registrado sí funciona, pero queda dicho en el historial', async () => {
  await dosOficinas();
  const pc = telefono();
  const punto = { lat: OFICINA.lat, lng: OFICINA.lng, precision: 60, edad: 10 };
  const r = await marcar(pc, 'principal', '189.200.77.1', punto);
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.equal((await latido(pc, r.c.marcada, '189.200.77.2', punto)).c.estado, 'cambiado');
  const l = (await reporte()).computadora;
  assert.equal(l.filter(h => /exactamente la ubicación registrada/.test(h.texto)).length, 2);
});

test('computadora fija: llenar el historial no reinicia el tope diario; quitar la oficina queda anotado', async () => {
  const { id } = await dosOficinas();
  const pc = telefono();
  let mia = (await marcar(pc, 'principal', '189.200.77.1')).c.marcada;
  for (let i = 2; i < 6; i++) assert.equal((await latido(pc, mia, '189.200.77.' + i)).c.estado, 'cambiado');
  for (let i = 0; i < 25; i++) mia = (await marcar(pc, 'principal', '189.200.77.5')).c.marcada;
  assert.equal(guardada().pcHist.length, 40);
  assert.equal((await latido(pc, mia, '189.200.77.9')).c.motivo, 'limite');
  const otra = await marcar(telefono(), id, '201.55.66.88', enPc({ lat: NORTE.lat + 0.00001, lng: NORTE.lng }));
  assert.equal(otra.status, 200, JSON.stringify(otra.c));
  const c = (await dir('admin_oficina', { quitar: id })).config;
  assert.ok(c.pcHist.some(h => h.pc === otra.c.marcada && h.que === 'quitada' && /se quitó su oficina/.test(h.texto)));
});

test('con varias oficinas, el aviso de wifi inservible solo nombra a las que tienen uno guardado', async () => {
  await dosOficinas();
  const cfg = comoFirestore(guardada());
  delete cfg.firma;
  cfg.redes = [{ ip: OCULTAS[0], nombre: 'x', desde: ahora }];
  cfg.sucursales[0].redes = [];
  db.col('checador_ajustes').set('general', F.sellar('checador_ajustes/general', cfg));
  await dir('admin_guardar', { cambios: { asignadas: { beto: '*' } } });
  const r = await checar('beto', telefono(), 'entrada', {}, { ip: IP1 });
  assert.equal(r.c.motivo, 'sin_red', JSON.stringify(r.c));
  assert.match(r.c.error, /^El wifi guardado de Oficina principal no sirve/);
});

// ── Sin candado de wifi (por persona) y nadie se beneficia a sí mismo ──
const FUERA = { ip: IPX }; // un internet que no es el de la oficina
const pide = (uid, accion, datos, ip) => pedir(uid, Object.assign({ accion }, datos), { ip: ip || IP1 });
const cambiar = (uid, cambios) => pide(uid, 'admin_guardar', { cambios });
const corregir = (uid, para, extra) => pide(uid, 'admin_corregir', Object.assign({ uid: para, tipo: 'entrada', fecha: '2026-12-03', hora: '08:00', motivo: 'se le olvidó' }, extra));
function segundoAdmin() {
  db.col('usuarios').set('us9', { uid: 'eli', nombre: 'Eli Dirección', rol: 'admin', createdAt: '2026-01-10T12:00:00Z' });
  db.activos.add('eli');
}
async function conWifiExigido() {
  await configurar();
  await dir('admin_red', {}, IP1);
  await exigirWifi();
}

test('sin candado de wifi: solo a esa persona se le quita el wifi; lo demás se le sigue pidiendo y Dirección lo ve', async () => {
  await conWifiExigido();
  const tel = telefono();
  assert.equal((await checar('ana', tel, 'entrada', {}, FUERA)).c.motivo, 'red');
  const g = await cambiar('dir', { sinWifi: ['ana'] });
  assert.equal(g.status, 200, JSON.stringify(g.c));
  assert.equal(g.c.config.sinWifiDe.ana.por, 'Omar Dirección');
  assert.ok(g.c.config.bitacora.some(b => b.uid === 'dir' && /Ana Ventas ahora checa SIN candado de wifi/.test(b.que)));
  const e = (await pide('ana', 'estado')).c;
  assert.equal(e.requiere.red, false);
  assert.equal(e.requiere.ubicacion, true);
  const p = (await pide('ana', 'probar', { ubicacion: enOficina() }, IPX)).c;
  assert.equal(p.candados.find(x => x.id === 'wifi').ok, null);
  assert.match(p.candados.find(x => x.id === 'wifi').texto, /A ti no se te pide el wifi/);
  assert.equal(p.oculto, false);
  assert.equal((await pide('beto', 'probar', { ubicacion: enOficina() }, IPX)).c.candados.find(x => x.id === 'wifi').ok, false);
  assert.equal((await checar('ana', tel, 'entrada', { ubicacion: enOficina({ lat: NORTE.lat }) }, FUERA)).c.motivo, 'lejos');
  assert.equal((await checar('ana', tel, 'entrada', { foto: '' }, FUERA)).status, 400);
  const bien = await checar('ana', tel, 'entrada', {}, FUERA);
  assert.equal(bien.status, 200, JSON.stringify(bien.c));
  assert.equal(bien.c.registro.sinWifi, undefined); // a la persona no se le manda la marca
  assert.equal(registros()[0].sinWifi, true);
  assert.ok(!registros()[0].pruebas.includes('red'));
  assert.equal((await checar('ana', telefono(), 'salida', {}, FUERA)).c.motivo, 'seguido');
  aLas('18:00');
  assert.equal((await checar('ana', telefono(), 'salida', {}, FUERA)).c.motivo, 'otro_telefono');
  assert.equal((await checar('beto', telefono(), 'entrada', {}, FUERA)).c.motivo, 'red');
  const f = fila(await reporte(), 'ana');
  assert.equal(f.sinWifi, true);
  assert.equal(f.registros[0].sinWifi, true);
  // Estando en el wifi de la oficina no se marca
  assert.equal((await checar('ana', tel, 'salida', {}, { ip: IP1 })).status, 200);
  assert.equal(registros()[1].sinWifi, undefined);
});

test('sin candado de wifi: nadie se queda sin ninguna prueba de presencia', async () => {
  await conWifiExigido();
  assert.equal((await cambiar('dir', { sinWifi: ['ana'] })).status, 200);
  const r = await cambiar('dir', { requiere: { ubicacion: false, red: true, telefono: true, qr: false } });
  assert.equal(r.status, 400);
  assert.match(r.c.error, /Ana Ventas/);
  assert.equal((await cambiar('dir', { sinWifi: [], requiere: { ubicacion: false, red: true, telefono: true, qr: false } })).status, 200);
  assert.equal((await cambiar('dir', { sinWifi: ['ana'] })).status, 400);
});

test('con dos administradores, lo propio lo tiene que hacer el otro', async () => {
  segundoAdmin();
  await conWifiExigido();
  const tel = telefono();
  assert.equal((await checar('dir', tel, 'entrada', {}, { ip: IP1 })).status, 200);
  const antes = JSON.stringify(db.col('checador_ajustes').get('general').sinWifi);
  for (const r of [
    await corregir('dir', 'dir'), await corregir('dir', 'dir', { tipo: 'justificante', fecha: '2026-12-02' }), await corregir('dir', 'dir', { tipo: 'salida', hora: '08:30' }),
    await cambiar('dir', { sinWifi: ['dir'] }), await cambiar('dir', { excluidos: ['dir'] }), await pide('dir', 'admin_liberar', { uid: 'dir' }),
    await pide('dir', 'admin_oficina', { agregar: 'Casa', cambios: { sinWifi: ['dir'] } })
  ]) { assert.equal(r.status, 403, JSON.stringify(r.c)); assert.equal(r.c.motivo, 'propio'); assert.match(r.c.error, /Eli Dirección/); }
  assert.equal(JSON.stringify(db.col('checador_ajustes').get('general').sinWifi), antes);
  assert.equal(registros().length, 1);
  const id = (await dir('admin_oficina', { agregar: 'Sur' })).config.oficinas[1].id;
  assert.equal((await cambiar('dir', { asignadas: { dir: [id] } })).c.motivo, 'propio');
  assert.equal((await cambiar('dir', { asignadas: { dir: '*' } })).c.motivo, 'propio');
  assert.match((await dir('admin_config')).yo.bloqueo, /Eli Dirección/);
  // A otras personas sí; y la otra persona sí puede hacerlo por él
  assert.equal((await corregir('dir', 'ana')).status, 200);
  assert.equal((await cambiar('eli', { sinWifi: ['dir'], asignadas: { dir: [id] } })).status, 200);
  assert.equal((await cambiar('dir', { sinWifi: [] })).c.motivo, 'propio'); // tampoco quitárselo
  assert.equal((await cambiar('dir', { tolerancia: 15 })).status, 200); // lo que no toca lo suyo se guarda
  assert.equal((await pide('eli', 'admin_liberar', { uid: 'dir' })).status, 200);
  assert.equal((await corregir('eli', 'dir', { tipo: 'salida', hora: '08:30' })).status, 200);
  const rep = await reporte();
  assert.equal(fila(rep, 'dir').propio, false);
  assert.deepEqual(rep.marcas.filter(m => m.tipo === 'yo'), []);
});

test('quitar o dar de baja al otro administrador no sirve para quedarse solo y cambiar lo propio', async () => {
  segundoAdmin();
  await conWifiExigido();
  // Cambiarle el rol o darlo de baja: sigue en la lista y cuenta
  db.col('usuarios').get('us9').rol = 'vendedor';
  assert.equal((await corregir('dir', 'dir')).c.motivo, 'propio');
  db.col('usuarios').delete('us9'); db.activos.delete('eli');
  assert.equal((await corregir('dir', 'dir')).c.motivo, 'propio');
  // Quitarlo de la lista (aun en el mismo guardado) tampoco
  assert.equal((await cambiar('dir', { admins: ['dir'], sinWifi: ['dir'] })).c.motivo, 'propio');
  const q = await cambiar('dir', { admins: ['dir'], tolerancia: 11 });
  assert.equal(q.status, 200, JSON.stringify(q.c));
  assert.deepEqual(q.c.config.admins, ['dir']);
  assert.ok(q.c.config.marcas.some(m => m.tipo === 'ojo' && /quitó de «quién administra»/.test(m.que)));
  assert.match(q.c.yo.bloqueo, /Hace poco se quitó/);
  assert.equal((await corregir('dir', 'dir')).c.motivo, 'propio');
  assert.equal((await cambiar('dir', { excluidos: ['dir'] })).c.motivo, 'propio');
  // Pasado el plazo, quien de verdad quedó solo puede, y queda marcado
  aLas('08:55', '2027-02-05');
  assert.equal((await corregir('dir', 'dir', { fecha: '2027-02-04' })).status, 200);
});

test('quien es el único que administra sí puede con lo suyo, pero queda muy a la vista', async () => {
  await conWifiExigido();
  assert.equal((await dir('admin_config')).yo.bloqueo, '');
  const tel = telefono();
  assert.equal((await checar('dir', tel, 'entrada', {}, { ip: IP1 })).status, 200);
  assert.equal((await pide('dir', 'admin_liberar', { uid: 'dir' })).status, 200);
  assert.equal((await cambiar('dir', { sinWifi: ['dir'] })).status, 200);
  assert.equal((await corregir('dir', 'dir', { tipo: 'salida', hora: '08:30' })).status, 200);
  assert.equal((await cambiar('dir', { foto: false, tolerancia: 90, horaEntrada: '10:00', dias: [1] })).status, 200);
  // Llenar el historial normal no borra lo marcado
  for (let i = 0; i < 100; i++) await cambiar('dir', { comida: i % 2 === 0 });
  const c = (await dir('admin_config')).config;
  assert.ok(!c.bitacora.some(b => /SE LO HIZO/.test(b.que)));
  const yo = c.marcas.filter(m => m.tipo === 'yo').map(m => m.que).join(' | ');
  assert.match(yo, /liberó su propio teléfono/);
  assert.match(yo, /se puso «sin candado de wifi»/);
  assert.match(yo, /Corrección manual: salida de Omar/);
  assert.match(c.marcas.find(m => m.tipo === 'ojo').que, /apagó la foto.*más tarde.*más tolerancia.*quitó días/);
  const rep = await reporte();
  assert.equal(rep.marcas.length, c.marcas.length);
  assert.equal(fila(rep, 'dir').propio, true);
  assert.ok(fila(rep, 'dir').registros.some(r => r.propio));
  // En "Hoy" se sigue viendo unos días después
  aLas('09:00', '2026-12-08');
  assert.ok((await reporte('2026-12-08')).marcas.length);
  aLas('09:00', '2026-12-20');
  assert.deepEqual((await reporte('2026-12-20')).marcas, []);
});

test('apretar los ajustes no marca nada', async () => {
  await conWifiExigido();
  assert.equal((await cambiar('dir', { tolerancia: 5, horaEntrada: '08:30', radio: 80 })).status, 200);
  assert.deepEqual((await dir('admin_config')).config.marcas, []);
});

test('quien no es de Dirección no puede editar nada del checador', async () => {
  await conWifiExigido();
  const foto = () => JSON.stringify([...db.col('checador_ajustes')].concat([...db.col('checador_dias')]));
  const antes = foto();
  for (const accion of ['admin_config', 'admin_guardar', 'admin_oficina', 'admin_red', 'admin_liberar', 'admin_kiosco', 'admin_corregir', 'admin_reporte', 'admin_foto', 'admin_pc', 'admin_pc_reto', 'admin_pc_latido']) {
    assert.equal((await pide('ana', accion, { uid: 'ana', tipo: 'entrada', fecha: '2026-12-03', hora: '08:00', motivo: 'yo mero', cambios: { sinWifi: ['ana'], admins: ['ana'] }, agregar: 'Casa' })).status, 403, accion);
  }
  // Aunque se ponga rol Dirección desde la base, no está en la lista firmada
  db.col('usuarios').get('us2').rol = 'admin';
  assert.equal((await cambiar('ana', { sinWifi: ['ana'] })).status, 403);
  assert.equal(foto(), antes);
});

test('una configuración guardada sin los campos nuevos sigue valiendo', async () => {
  await conWifiExigido();
  const cfg = comoFirestore(db.col('checador_ajustes').get('general'));
  ['firma', 'sinWifi', 'sinWifiDe', 'exAdmins', 'marcas'].forEach(k => delete cfg[k]);
  db.col('checador_ajustes').set('general', F.sellar('checador_ajustes/general', cfg));
  assert.equal((await pide('ana', 'estado')).c.requiere.red, true);
  assert.equal((await checar('ana', telefono(), 'entrada', {}, { ip: IP1 })).status, 200);
  assert.equal((await cambiar('dir', { sinWifi: ['beto'] })).status, 200);
});

test('mover la oficina o el wifi en dos pasos (quitar y volver a poner) también queda marcado', async () => {
  await conWifiExigido();
  assert.equal((await cambiar('dir', { oficina: null })).status, 200);
  let c = (await dir('admin_oficina', { oficina: 'principal', punto: NORTE })).config;
  assert.ok(c.marcas.some(m => /quitó la ubicación/.test(m.que)));
  assert.ok(c.marcas.some(m => /registró la ubicación de Oficina principal/.test(m.que)));
  await dir('admin_red', { quitar: c.redes[0].ip }, IP1);
  c = (await dir('admin_red', {}, IP2)).config;
  assert.ok(c.marcas.some(m => /agregó un wifi a Oficina principal/.test(m.que)));
});

test('quien no checaba y se vuelve a poner en el mismo guardado en que afloja, queda marcado', async () => {
  await conWifiExigido();
  assert.equal((await cambiar('dir', { excluidos: ['dir'] })).status, 200);
  const c = (await cambiar('dir', { excluidos: [], tolerancia: 60 })).c.config;
  assert.ok(c.marcas.some(m => m.tipo === 'ojo' && /más tolerancia/.test(m.que)));
});

test('las marcas no se empujan unas a otras: al llenarse ya no se guarda nada marcado', async () => {
  await conWifiExigido();
  assert.equal((await corregir('dir', 'dir')).status, 200);
  let r;
  for (let i = 0; i < 700; i++) {
    r = await cambiar('dir', { tolerancia: i % 2 ? 10 : 11 });
    if (r.status !== 200) break;
  }
  assert.equal(r.status, 429, JSON.stringify(r.c));
  const c = (await dir('admin_config')).config;
  assert.equal(c.marcas.length, 300);
  assert.equal(c.marcas[299].tipo, 'yo', 'la primera sigue ahí y se ve en Ajustes');
  const antes = JSON.stringify([...db.col('checador_dias')]);
  assert.equal((await corregir('dir', 'dir', { tipo: 'salida', hora: '08:30' })).c.motivo, 'marcas');
  assert.equal(JSON.stringify([...db.col('checador_dias')]), antes);
});

test('agregar un administrador y reactivar la cuenta de uno quedan a la vista', async () => {
  await conWifiExigido();
  segundoAdmin();
  let c = (await cambiar('dir', { admins: ['dir', 'eli'] })).c.config;
  assert.ok(c.marcas.some(m => m.tipo === 'rev' && /agregó a «quién administra» a Eli/.test(m.que)));
  await checador.cuentaReactivada({ uid: 'dir', nombre: 'Omar Dirección' }, 'ana', 'Ana');
  await checador.cuentaReactivada({ uid: 'dir', nombre: 'Omar Dirección' }, 'eli', 'Eli Dirección');
  c = (await dir('admin_config')).config;
  assert.equal(c.marcas.filter(m => /reactivó/.test(m.que)).length, 1);
});

test('con «Todas», estrenar una oficina propia queda marcado', async () => {
  segundoAdmin();
  await conWifiExigido();
  assert.equal((await cambiar('eli', { asignadas: { dir: '*' } })).status, 200);
  const id = (await dir('admin_oficina', { agregar: 'Otra' })).config.oficinas[1].id;
  const c = (await dir('admin_oficina', { oficina: id, punto: NORTE })).config;
  assert.ok(c.marcas.some(m => m.tipo === 'ojo' && /registró la ubicación de Otra/.test(m.que)));
});

// ── Con que coincida la ubicación se puede checar: el wifi solo se exige si Dirección lo activa a propósito ──
test('registrar el wifi de la oficina no lo exige: con la ubicación correcta se checa desde cualquier internet', async () => {
  await configurar();
  const c = await dir('admin_red', {}, IP1);
  assert.equal(c.config.requiere.red, false, 'registrar el wifi no activa "Solo con el wifi de su oficina"');
  assert.deepEqual(c.config.oficinas[0].redes.map(r => r.ip), [IP1]);
  assert.deepEqual(c.faltaWifi, []);
  // Datos del celular u otro wifi (otra IP): con la ubicación dentro del radio pasa
  const r = await checar('ana', telefono(), 'entrada', {}, { ip: IPX });
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.ok(!registros()[0].pruebas.includes('red'), 'el wifi no se exigió, no cuenta como prueba');
  assert.equal(registros()[0].sinWifi, undefined, 'y no se marca como "sin wifi"');
  assert.equal(guardada().requiere.red, false);
  // La ubicación sigue mandando: lejos del radio no pasa aunque venga por el wifi registrado
  const lejos = await checar('beto', telefono(), 'entrada', { ubicacion: enOficina({ lat: 20 }) }, { ip: IP1 });
  assert.deepEqual([lejos.status, lejos.c.motivo], [403, 'lejos']);
  // Dirección sigue viendo en la pantalla de la persona y en "probar" que el wifi no se pide
  assert.equal((await pedir('beto', { accion: 'estado' }, { ip: IPX })).c.requiere.red, false);
  assert.equal((await pedir('beto', { accion: 'probar', ubicacion: enOficina() }, { ip: IPX })).c.candados.find(x => x.id === 'wifi').ok, null);
});

test('si Dirección activa a propósito el wifi, desde otro internet sí se bloquea; con el registrado pasa', async () => {
  await configurar();
  await dir('admin_red', {}, IP1);
  assert.equal(guardada().requiere.red, false);
  const g = await exigirWifi();
  assert.equal(g.config.requiere.red, true);
  assert.ok(g.config.bitacora.some(b => /wifi/i.test(b.que)), 'queda anotado en la bitácora');
  const tel = telefono();
  const r = await checar('ana', tel, 'entrada', {}, { ip: IPX });
  assert.deepEqual([r.status, r.c.motivo], [403, 'red']);
  assert.ok(!db.col('checador_dias').get('2026-12-03'), 'rechazado: no se registró nada');
  assert.equal((await checar('ana', tel, 'entrada', {}, { ip: IP1 })).status, 200);
  assert.ok(registros()[0].pruebas.includes('red'));
  // Y se puede volver a soltar: otra vez basta la ubicación
  await dir('admin_guardar', { cambios: { requiere: { ubicacion: true, qr: false, telefono: true, red: false } } });
  aLas('18:00');
  assert.equal((await checar('ana', tel, 'salida', {}, { ip: IPX })).status, 200);
});

test('con 6 wifis guardados, registrar uno nuevo responde 400 muchas_redes y no borra ninguno', async () => {
  await configurar();
  const ips = [1, 2, 3, 4, 5, 6].map(n => '189.50.1.' + n);
  for (const ip of ips) await dir('admin_red', {}, ip);
  const lista = async () => (await dir('admin_config')).config.oficinas[0].redes.map(r => r.ip);
  assert.deepEqual(await lista(), ips);
  const antes = JSON.stringify(guardada());
  const r = await pedir('dir', { accion: 'admin_red' }, { ip: '189.50.1.77' });
  assert.deepEqual([r.status, r.c.motivo], [400, 'muchas_redes']);
  assert.match(r.c.error, /ya tiene 6 wifis guardados/);
  assert.deepEqual(await lista(), ips, 'no se borró ni se cambió ninguno');
  assert.equal(JSON.stringify(guardada()), antes, 'no se escribió nada');
  // Volver a registrar uno que ya está guardado no cuenta como nuevo
  assert.equal((await pedir('dir', { accion: 'admin_red' }, { ip: ips[0] })).status, 200);
  assert.deepEqual(await lista(), ips);
  // Quitando uno ya cabe el nuevo
  await dir('admin_red', { quitar: ips[2] }, IP1);
  assert.equal((await pedir('dir', { accion: 'admin_red' }, { ip: '189.50.1.77' })).status, 200);
  assert.equal((await lista()).length, 6);
  // Sin exigirlo en ningún momento
  assert.equal(guardada().requiere.red, false);
});

test('marcar la computadora fija tampoco exige el wifi', async () => {
  await configurar();
  const pc = telefono();
  const r = await marcar(pc, 'principal', '189.200.77.1');
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.deepEqual(await redesDe(), [['189.200.77.1*']]);
  assert.equal(r.c.config.requiere.red, false, 'la computadora guarda el wifi, pero no lo vuelve obligatorio');
  assert.equal(guardada().requiere.red, false);
  assert.equal((await checar('ana', telefono(), 'entrada', {}, { ip: IPX })).status, 200, 'con la ubicación basta, desde otro internet');
  // Si Dirección lo exige a propósito, entonces sí
  await exigirWifi();
  assert.equal((await checar('beto', telefono(), 'entrada', {}, { ip: IPX })).c.motivo, 'red');
  assert.equal((await checar('beto', telefono(), 'entrada', {}, { ip: '189.200.77.1' })).status, 200);
});

// ── Tarjeta NFC (candado opcional) ──
const HOST = { 'x-forwarded-host': 'maya.example.mx' };
const nfcDe = (hacer, extra, uid = 'dir') => pedir(uid, Object.assign({ accion: 'admin_nfc', hacer }, extra), { ip: IP1, headers: HOST });
const tokenDe = r => r.c.enlaceNfc.split('?nfc=')[1];
const claveDe = (id = 'principal') => guardada().nfc[id].clave;
const conToken = tok => ({ cambiar: d => { d.nfc = tok; } });
const NFC_PIDE = 'Acerca tu celular a la tarjeta NFC de la oficina para checar.';
const NFC_MALA = 'La tarjeta no es válida o ya fue cambiada. Avisa a Dirección.';
const activarNfc = (extra = {}) => cambiar('dir', Object.assign({ requiere: { ubicacion: true, qr: false, telefono: true, red: false, nfc: true } }, extra));
async function conNfc() {
  await configurar();
  const r = await nfcDe('crear');
  assert.equal(r.status, 200, JSON.stringify(r.c));
  const a = await activarNfc();
  assert.equal(a.status, 200, JSON.stringify(a.c));
  return tokenDe(r);
}

test('tarjeta NFC: crear, ver, cambiar y quitar; la clave solo sale ahí y queda en la bitácora sin clave', async () => {
  assert.equal((await nfcDe('crear')).c.motivo, 'sin_configurar');
  await configurar();
  assert.equal((await nfcDe('volar')).status, 400);
  assert.equal((await nfcDe('crear', { oficina: 'nada' })).status, 400);
  assert.equal((await nfcDe('ver')).c.motivo, 'nfc_sin_tarjeta');
  assert.equal((await nfcDe('cambiar')).c.motivo, 'nfc_sin_tarjeta');
  let r = await nfcDe('crear');
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.match(r.c.enlaceNfc, /^https:\/\/maya\.example\.mx\/\?nfc=principal\.[A-Za-z0-9_-]{32}$/);
  assert.equal(r.c.config.oficinas[0].nfc.activo, true);
  assert.equal(typeof r.c.config.oficinas[0].nfc.desde, 'number');
  assert.deepEqual(Object.keys(r.c.config.oficinas[0].nfc).sort(), ['activo', 'desde']);
  const claves = [claveDe()];
  assert.equal(tokenDe(r), 'principal.' + claves[0]);
  assert.equal((await nfcDe('crear')).c.motivo, 'nfc_existe');
  // Ver: el mismo enlace; siempre https
  const v = await nfcDe('ver');
  assert.equal(tokenDe(v), tokenDe(r));
  const sinHost = await pedir('dir', { accion: 'admin_nfc', hacer: 'ver' }, { ip: IP1 });
  assert.match(sinHost.c.enlaceNfc, /^https:\/\/[a-z0-9.-]+\/\?nfc=principal\./);
  const raro = await pedir('dir', { accion: 'admin_nfc', hacer: 'ver' }, { ip: IP1, headers: { 'x-forwarded-host': 'a.mx/evil?x=<' } });
  assert.match(raro.c.enlaceNfc, /^https:\/\/[a-z0-9.-]+\/\?nfc=principal\./);
  // Cambiar: clave distinta
  const n = await nfcDe('cambiar');
  assert.equal(n.status, 200);
  claves.push(claveDe());
  assert.notEqual(claves[0], claves[1]);
  assert.equal(tokenDe(n), 'principal.' + claves[1]);
  // Quitar: se borra y ya no hay enlace
  const q = await nfcDe('quitar');
  assert.equal(q.status, 200);
  assert.equal(q.c.enlaceNfc, undefined);
  assert.equal(q.c.config.oficinas[0].nfc.activo, false);
  assert.equal(q.c.config.oficinas[0].nfc.desde, null);
  assert.equal(guardada().nfc.principal, undefined);
  assert.equal((await nfcDe('quitar')).status, 200, 'quitar otra vez no truena ni cambia nada');
  assert.equal((await nfcDe('ver')).c.motivo, 'nfc_sin_tarjeta');
  // Ninguna clave aparece en la configuración que ve Dirección, ni en el historial, ni en el estado de nadie
  const todo = JSON.stringify([(await dir('admin_config')), (await pedir('ana', { accion: 'estado' })).c, (await pedir('dir', { accion: 'estado' })).c, (await reporte()), guardada().bitacora]);
  claves.forEach(k => assert.ok(!todo.includes(k), 'la clave no debe aparecer'));
  const bit = guardada().bitacora.map(b => b.que).join('\n');
  assert.match(bit, /Creó la tarjeta NFC de Oficina principal/);
  assert.match(bit, /Vio el enlace de la tarjeta NFC/);
  assert.match(bit, /Cambió la clave de la tarjeta NFC de Oficina principal \(las tarjetas anteriores ya no sirven\)/);
  assert.match(bit, /Quitó la tarjeta NFC de Oficina principal/);
});

test('tarjeta NFC: la clave vista en las respuestas de crear, cambiar y ver no se copia a ninguna otra respuesta ni al historial', async () => {
  await configurar();
  const vistas = [];
  vistas.push(tokenDe(await nfcDe('crear')).split('.')[1]);
  vistas.push(tokenDe(await nfcDe('cambiar')).split('.')[1]);
  const resp = [await nfcDe('ver'), await pide('dir', 'admin_config'), await pide('dir', 'admin_kiosco', { nombre: 'x' }), await pide('dir', 'estado'), await activarNfc()];
  resp.forEach((x, i) => { if (i !== 0) vistas.forEach(k => assert.ok(!JSON.stringify(x.c).includes(k), 'respuesta ' + i)); });
  vistas.forEach(k => assert.ok(!JSON.stringify(guardada().bitacora).includes(k) && !JSON.stringify(guardada().marcas).includes(k)));
});

test('tarjeta NFC: solo administradores; nadie más puede crear, cambiar, quitar ni ver', async () => {
  await configurar();
  await nfcDe('crear');
  const antes = JSON.stringify(guardada());
  for (const hacer of ['crear', 'cambiar', 'quitar', 'ver']) for (const uid of ['ana', 'beto', 'cho']) {
    const r = await nfcDe(hacer, {}, uid);
    assert.equal(r.status, 403, hacer + ' ' + uid);
    assert.equal(r.c.enlaceNfc, undefined);
  }
  assert.equal((await pedir(null, { accion: 'admin_nfc', hacer: 'ver' })).status, 401);
  // Una cuenta con rol admin que no está en la lista de quién administra tampoco
  segundoAdmin();
  assert.equal((await nfcDe('ver', {}, 'eli')).status, 403);
  assert.equal(JSON.stringify(guardada()), antes, 'nada se tocó');
});

test('tarjeta NFC: no se puede activar sin tarjeta creada; por defecto está apagada; quien no manda el campo no lo cambia', async () => {
  let c = await configurar();
  assert.equal(c.config.requiere.nfc, false);
  assert.equal((await pide('ana', 'estado')).c.requiere.nfc, false);
  let r = await activarNfc();
  assert.equal(r.status, 400);
  assert.match(r.c.error, /Primero crea la tarjeta NFC/);
  assert.equal(guardada().requiere.nfc, false);
  await nfcDe('crear');
  r = await activarNfc();
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.equal(r.c.config.requiere.nfc, true);
  assert.deepEqual(r.c.faltaNfc, []);
  assert.equal((await pide('ana', 'estado')).c.requiere.nfc, true);
  // Una pantalla que guarda "qué se exige" sin mandar nfc no lo apaga por accidente
  assert.equal((await cambiar('dir', { requiere: { ubicacion: true, qr: false, telefono: true, red: false } })).c.config.requiere.nfc, true);
  // Apagarlo a propósito sí se puede (y queda en el historial)
  r = await cambiar('dir', { requiere: { ubicacion: true, qr: false, telefono: true, red: false, nfc: false } });
  assert.equal(r.c.config.requiere.nfc, false);
  assert.equal(r.c.faltaNfc, undefined);
  assert.match(guardada().bitacora.map(b => b.que).join('\n'), /Cambió: qué se exige para checar/);
  // Ni en la primera configuración
  db.col('checador_ajustes').delete('general');
  db.col('checador_meses').clear();
  const nuevo = await activarNfc({ oficina: OFICINA });
  assert.equal(nuevo.status, 400);
});

test('tarjeta NFC: quitar la única tarjeta apaga el candado (como el wifi) y queda dicho', async () => {
  await conNfc();
  assert.equal(guardada().requiere.nfc, true);
  const r = await nfcDe('quitar');
  assert.equal(r.status, 200);
  assert.equal(r.c.config.requiere.nfc, false);
  assert.equal(guardada().requiere.nfc, false);
  assert.match(guardada().bitacora.map(b => b.que).join('\n'), /Se apagó el candado de tarjeta NFC/);
  assert.equal((await checar('ana', telefono(), 'entrada')).status, 200, 'ya nadie necesita la tarjeta');
});

test('tarjeta NFC: sin tarjeta no se checa; tarjeta mala, de otra oficina o ya cambiada tampoco; la buena sí (entrada y salida)', async () => {
  const tok = await conNfc();
  const ana = telefono(), beto = telefono();
  // Sin token, vacío o raro
  for (const t of [undefined, '', null]) {
    const r = await checar('ana', ana, 'entrada', conToken(t));
    assert.deepEqual([r.status, r.c.motivo, r.c.error], [403, 'nfc', NFC_PIDE], String(t));
  }
  // Incorrecto: clave cambiada, oficina inventada, formato raro, objeto
  const clave = tok.split('.')[1];
  const casi = clave.slice(0, -1) + (clave.slice(-1) === 'A' ? 'B' : 'A');
  for (const t of ['principal.' + casi, 'zzz.' + clave, clave, 'principal.', 'principal.corta', { a: 1 }, ['principal.' + clave], 'principal.' + clave + 'x', '__proto__.' + clave, 'constructor.' + clave]) {
    const r = await checar('ana', ana, 'entrada', conToken(t));
    assert.deepEqual([r.status, r.c.motivo, r.c.error], [403, 'nfc', NFC_MALA], JSON.stringify(t));
    assert.ok(!JSON.stringify(r.c).includes(clave), 'el error no repite la clave');
  }
  assert.equal(db.col('checador_dias').get('2026-12-03'), undefined, 'nada se registró');
  // La buena pasa; la foto y el teléfono se siguen pidiendo igual
  let r = await checar('ana', ana, 'entrada', conToken(tok));
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.ok(registros()[0].pruebas.includes('nfc'));
  assert.ok(!JSON.stringify(registros()).includes(clave), 'la clave no se guarda en el registro');
  // Con espacios alrededor (lo que a veces pega el teléfono) también
  assert.equal((await checar('beto', beto, 'entrada', conToken('  ' + tok + '\n'))).status, 200);
  // La salida también la exige
  aLas('18:00');
  r = await checar('ana', ana, 'salida', conToken(undefined));
  assert.deepEqual([r.status, r.c.motivo], [403, 'nfc']);
  assert.equal((await checar('ana', ana, 'salida', conToken(tok))).status, 200);
  // Los rechazos se ven en "Hoy" con su motivo y sin la clave
  const rep = await reporte();
  const nfc = rep.rechazos.filter(x => x.motivo === 'nfc');
  assert.ok(nfc.length >= 3);
  assert.ok(nfc.every(x => x.uid === 'ana' && x.nombre));
  assert.ok(!JSON.stringify(rep).includes(clave));
  assert.ok(!JSON.stringify(db.col('checador_personas').get('ana')).includes(clave));
});

test('tarjeta NFC: cambiar o quitar la clave anula de inmediato la tarjeta que estaba pegada', async () => {
  const viejo = await conNfc();
  assert.equal((await checar('ana', telefono(), 'entrada', conToken(viejo))).status, 200);
  const nuevo = tokenDe(await nfcDe('cambiar'));
  assert.notEqual(nuevo, viejo);
  let r = await checar('beto', telefono(), 'entrada', conToken(viejo));
  assert.deepEqual([r.status, r.c.motivo, r.c.error], [403, 'nfc', NFC_MALA]);
  assert.equal((await checar('beto', telefono(), 'entrada', conToken(nuevo))).status, 200);
  // Quitar la tarjeta (era la única en una oficina con gente) apaga el candado; si se vuelve a crear, la de antes no sirve
  await nfcDe('quitar');
  assert.equal(guardada().nfc.principal, undefined);
  assert.equal(guardada().requiere.nfc, false);
  await nfcDe('crear');
  await activarNfc();
  for (const t of [viejo, nuevo]) {
    r = await checar('cho', telefono(), 'entrada', conToken(t));
    assert.deepEqual([r.status, r.c.motivo], [403, 'nfc']);
  }
});

test('tarjeta NFC: la tarjeta de una oficina que no es de la persona no sirve; con varias oficinas cada quien usa la suya', async () => {
  const { id } = await dosOficinas({ wifi: false });
  const principal = tokenDe(await nfcDe('crear'));
  const eli = tokenDe(await nfcDe('crear', { oficina: id }));
  assert.equal((await activarNfc()).status, 200);
  assert.equal(eli.split('.')[0], id);
  const ana = telefono(), cho = telefono();
  // Ana es de la principal, Eli (cho) de la otra
  let r = await checar('ana', ana, 'entrada', conToken(eli));
  assert.deepEqual([r.status, r.c.motivo, r.c.error], [403, 'nfc', NFC_MALA]);
  r = await checar('cho', cho, 'entrada', Object.assign({ ubicacion: enNorte() }, conToken(principal)));
  assert.deepEqual([r.status, r.c.motivo, r.c.error], [403, 'nfc', NFC_MALA]);
  assert.equal((await checar('cho', cho, 'entrada', Object.assign({ ubicacion: enNorte() }, conToken(eli)))).status, 200);
  assert.equal((await checar('ana', ana, 'entrada', conToken(principal))).status, 200);
  // Quien visita ambas puede con cualquiera de las dos
  await dir('admin_guardar', { cambios: { asignadas: { beto: '*' } } });
  assert.equal((await checar('beto', telefono(), 'entrada', conToken(principal))).status, 200);
  // Si la clave de la otra oficina cambia, la de Eli sigue sirviendo a Eli
  await nfcDe('cambiar');
  const hoy = await reporte();
  assert.ok(hoy.rechazos.some(x => x.motivo === 'nfc' && x.uid === 'ana'));
});

test('tarjeta NFC: una oficina con gente y sin tarjeta avisa claro (sin_nfc); quitar la oficina quita su tarjeta', async () => {
  const { id } = await dosOficinas({ wifi: false });
  await nfcDe('crear');
  const a = await activarNfc();
  assert.equal(a.status, 200, JSON.stringify(a.c));
  assert.deepEqual(a.c.faltaNfc, ['Oficina de Eli']);
  const e = (await pide('cho', 'estado')).c;
  assert.deepEqual([e.requiere.nfc, e.faltaNfc], [true, true]);
  assert.equal((await pide('ana', 'estado')).c.faltaNfc, false);
  let r = await checar('cho', telefono(), 'entrada', Object.assign({ ubicacion: enNorte() }, conToken('principal.' + claveDe())));
  assert.deepEqual([r.status, r.c.motivo], [409, 'sin_nfc']);
  assert.match(r.c.error, /Dirección todavía no crea la tarjeta NFC de Oficina de Eli/);
  // Al crearla, ya puede
  const eli = tokenDe(await nfcDe('crear', { oficina: id }));
  assert.equal((await checar('cho', telefono(), 'entrada', Object.assign({ ubicacion: enNorte() }, conToken(eli)))).status, 200);
  // Quitar la oficina de Eli se lleva su tarjeta; con la de la principal el candado sigue
  const q = await dir('admin_oficina', { quitar: id });
  assert.equal(guardada().nfc[id], undefined);
  assert.equal(q.config.requiere.nfc, true);
  // Y si era la única tarjeta, el candado se apaga
  await nfcDe('quitar', { oficina: 'principal' });
  assert.equal(guardada().requiere.nfc, false);
});

test('tarjeta NFC: "probar mi conexión" tiene su candado, sin números ni claves y sin escribir; apagado, la lista no cambia', async () => {
  await configurar();
  const tel = telefono();
  assert.deepEqual(Object.keys(estados(await probar('ana', tel, { nfc: 'basura' }))), ['ubicacion', 'wifi', 'telefono']);
  const tok = tokenDe(await nfcDe('crear'));
  await activarNfc();
  const clave = tok.split('.')[1];
  const antes = JSON.stringify([guardada(), [...db.col('checador_dias')], [...db.col('checador_fotos')]]);
  let r = await probar('ana', tel);
  assert.deepEqual(estados(r), { ubicacion: true, wifi: null, telefono: true, nfc: false });
  let n = r.c.candados.find(x => x.id === 'nfc');
  assert.match(n.texto, /Todavía no se lee la tarjeta NFC/);
  assert.match(n.hacer, /Acerca tu celular a la tarjeta NFC/);
  r = await probar('ana', tel, { nfc: 'principal.' + clave.slice(0, -1) + (clave.slice(-1) === 'A' ? 'B' : 'A') });
  n = r.c.candados.find(x => x.id === 'nfc');
  assert.deepEqual([n.ok, n.texto], [false, NFC_MALA]);
  assert.ok(n.hacer);
  r = await probar('ana', tel, { nfc: tok });
  n = r.c.candados.find(x => x.id === 'nfc');
  assert.deepEqual([n.ok, n.texto, n.hacer], [true, 'Se leyó la tarjeta NFC de Oficina principal.', '']);
  assert.ok(!JSON.stringify(r.c).includes(clave));
  assert.equal(JSON.stringify([guardada(), [...db.col('checador_dias')], [...db.col('checador_fotos')]]).replace(/"prob":\{[^}]*\}/g, ''), antes.replace(/"prob":\{[^}]*\}/g, ''));
  assert.deepEqual((await reporte()).rechazos, [], 'probar no anota rechazos');
});

test('tarjeta NFC apagada: se checa igual que siempre aunque llegue un valor; nada de nfc en los registros', async () => {
  await configurar();
  await nfcDe('crear'); // creada pero sin exigir
  const r = await checar('ana', telefono(), 'entrada', conToken('cualquier cosa'));
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.ok(!registros()[0].pruebas.includes('nfc'));
  assert.equal((await checar('beto', telefono(), 'entrada')).status, 200);
  const e = (await pide('beto', 'estado')).c;
  assert.deepEqual([e.requiere.nfc, e.faltaNfc], [false, false]);
});

test('tarjeta NFC: una configuración guardada antes de que existiera sigue valiendo', async () => {
  await configurar();
  await checar('ana', telefono(), 'entrada');
  const cfg = comoFirestore(guardada());
  delete cfg.nfc;
  delete cfg.requiere.nfc;
  delete cfg.firma;
  db.col('checador_ajustes').set('general', F.sellar('checador_ajustes/general', cfg));
  const e = (await pide('beto', 'estado')).c;
  assert.equal(e.configurado, true);
  assert.deepEqual([e.requiere.nfc, e.faltaNfc], [false, false]);
  assert.equal((await checar('beto', telefono(), 'entrada')).status, 200, 'se checa sin tarjeta');
  // Guardar algo sin relación no deja huellas raras en el historial
  const bitAntes = guardada().bitacora.length;
  assert.equal((await cambiar('dir', { requiere: { ubicacion: true, qr: false, telefono: true, red: false } })).status, 200);
  assert.equal(guardada().bitacora.length, bitAntes, 'no cambió nada: no se anota nada');
  assert.equal((await cambiar('dir', { tolerancia: 15 })).status, 200);
  assert.ok(!/qué se exige/.test(guardada().bitacora.slice(bitAntes).map(b => b.que).join()));
  assert.equal(guardada().requiere.nfc, false);
  // Y se puede estrenar la tarjeta
  assert.equal((await nfcDe('crear')).status, 200);
  assert.equal((await activarNfc()).status, 200);
  assert.deepEqual((await reporte()).alertas, []);
});

test('tarjeta NFC: la comparación es en tiempo constante y la clave se genera con crypto', () => {
  const fuente = fs.readFileSync(require.resolve('./checador'), 'utf8');
  assert.match(fuente, /crypto\.timingSafeEqual/);
  assert.match(fuente, /crypto\.randomBytes\(24\)\.toString\('base64url'\)/);
});

test('tarjeta NFC: quien visita varias oficinas necesita la tarjeta de la oficina donde está, no la de cualquiera', async () => {
  const { id } = await dosOficinas({ wifi: false });
  const principal = tokenDe(await nfcDe('crear'));
  const norte = tokenDe(await nfcDe('crear', { oficina: id }));
  assert.equal((await activarNfc()).status, 200);
  await dir('admin_guardar', { cambios: { asignadas: { beto: '*' } } });
  const tel = telefono();
  // Beto está en la oficina Norte pero enseña la tarjeta de la principal: no pasa
  let r = await checar('beto', tel, 'entrada', Object.assign({ ubicacion: enNorte() }, conToken(principal)));
  assert.deepEqual([r.status, r.c.motivo, r.c.error], [403, 'nfc', NFC_MALA]);
  // Con la de su oficina sí
  assert.equal((await checar('beto', tel, 'entrada', Object.assign({ ubicacion: enNorte() }, conToken(norte)))).status, 200);
});

// ── Modo «Basta con uno» (modoPresencia): ubicación, wifi o tarjeta NFC ──
const NOM_P = { u: 'ubicacion', r: 'red', n: 'nfc' };
const PRES_ORDEN = ['u', 'r', 'n'];
const FRASE_P = { u: 'estar en la ubicación de la oficina', r: 'estar en su wifi', n: 'acercar tu celular a la tarjeta NFC' };
const textoEsperado = S => {
  const l = PRES_ORDEN.filter(k => S.includes(k)).map(k => FRASE_P[k]);
  return 'Para checar necesitas ' + (l.length > 1 ? l.slice(0, -1).join(', ') + ' o ' + l[l.length - 1] : l[0]) + '. Prueba cualquiera de las ' + (l.length === 2 ? 'dos' : 'tres') + '.';
};
function reiniciar() { db = crearBase(); usar(db); aLas('08:55'); }
// Configura el checador con esos candados de presencia (u = ubicación, r = wifi, n = tarjeta) y ese modo. Devuelve la respuesta y la tarjeta
async function prepararPresencia(S, modo, extra = {}) {
  await configurar();
  await dir('admin_red', {}, IP1);
  const tok = tokenDe(await nfcDe('crear'));
  const r = await cambiar('dir', Object.assign({ modoPresencia: modo, requiere: { ubicacion: S.includes('u'), qr: !!extra.qr, telefono: true, red: S.includes('r'), nfc: S.includes('n') } }, extra.cambios || {}));
  return { r, tok };
}
// Qué cumple esta persona: M = lista de candados que sí coinciden
const cumple = (M, tok) => ({ ubicacion: M.includes('u') ? enOficina() : enOficina({ lat: NORTE.lat }), cambiar: d => { if (M.includes('n')) d.nfc = tok; } });
const ipDeM = M => ({ ip: M.includes('r') ? IP1 : IPX });
const presenciaEn = r => r.pruebas.filter(k => ['ubicacion', 'red', 'nfc'].includes(k)).sort();
const subconjuntos = l => l.reduce((a, x) => a.concat(a.map(y => y.concat(x))), [[]]);
const claveMala = tok => { const k = tok.split('.')[1]; return tok.split('.')[0] + '.' + k.slice(0, -1) + (k.slice(-1) === 'A' ? 'B' : 'A'); };

test('basta con uno: por defecto es «todos» (idéntico a antes) y se ve en la configuración y en el estado', async () => {
  const c = await configurar();
  assert.equal(c.config.modoPresencia, 'todos');
  assert.equal(guardada().modoPresencia, 'todos');
  const e = (await pide('ana', 'estado')).c;
  assert.equal(e.modoPresencia, 'todos');
  assert.deepEqual(e.candadosPresencia, ['ubicacion']);
  // Todos los candados a la vez, como siempre: con la ubicación mala no se checa aunque la tarjeta esté bien
  await dir('admin_red', {}, IP1);
  const tok = tokenDe(await nfcDe('crear'));
  assert.equal((await cambiar('dir', { requiere: { ubicacion: true, qr: false, telefono: true, red: true, nfc: true } })).status, 200);
  const r = await checar('ana', telefono(), 'entrada', cumple(['r', 'n'], tok), ipDeM(['r', 'n']));
  assert.equal(r.status, 403);
  assert.notEqual(r.c.motivo, 'presencia');
  assert.equal(db.col('checador_dias').get('2026-12-03'), undefined);
  const b = await checar('ana', telefono(), 'entrada', cumple(['u', 'r', 'n'], tok), ipDeM(['u', 'r', 'n']));
  assert.equal(b.status, 200, JSON.stringify(b.c));
  assert.deepEqual(presenciaEn(registros()[0]), ['nfc', 'red', 'ubicacion']);
  assert.equal(registros()[0].modo, undefined, 'en «todos» el registro queda como siempre');
  assert.equal(registros()[0].presencia, undefined);
});

test('basta con uno: solo se cambia con admin_guardar, se valida, entra en el historial y quien no lo manda lo conserva', async () => {
  await configurar();
  for (const malo of ['cualquiera', '', 'ALGUNO', 1, true, null, { a: 1 }, ['alguno']]) {
    const r = await cambiar('dir', { modoPresencia: malo });
    assert.deepEqual([r.status, r.c.motivo], [400, 'modo_presencia'], JSON.stringify(malo));
  }
  assert.equal(guardada().modoPresencia, 'todos');
  for (const uid of ['ana', 'beto']) assert.equal((await cambiar(uid, { modoPresencia: 'alguno' })).status, 403);
  assert.equal(guardada().modoPresencia, 'todos');
  const bit = guardada().bitacora.length;
  const r = await cambiar('dir', { modoPresencia: 'alguno' });
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.equal(r.c.config.modoPresencia, 'alguno');
  assert.equal((await pide('ana', 'estado')).c.modoPresencia, 'alguno');
  assert.match(guardada().bitacora.slice(bit).map(b => b.que).join('\n'), /Cambió: cómo se comprueba que está en la oficina \(basta con uno\)/);
  assert.ok(guardada().marcas.some(m => /cambió a «basta con uno»/.test(m.que)), 'aflojar le conviene a quien también checa: se marca');
  // Una pantalla que guarda «qué se exige» sin mandar el modo no lo cambia
  assert.equal((await cambiar('dir', { requiere: { ubicacion: true, qr: false, telefono: true, red: false } })).c.config.modoPresencia, 'alguno');
  assert.equal(guardada().modoPresencia, 'alguno');
  // Volver a «todos» también queda dicho
  const v = await cambiar('dir', { modoPresencia: 'todos' });
  assert.equal(v.c.config.modoPresencia, 'todos');
  assert.match(guardada().bitacora.map(b => b.que).join('\n'), /cómo se comprueba que está en la oficina \(todos a la vez\)/);
  // Guardar lo mismo no anota nada
  const n = guardada().bitacora.length;
  assert.equal((await cambiar('dir', { modoPresencia: 'todos' })).status, 200);
  assert.equal(guardada().bitacora.length, n);
});

test('basta con uno: matriz completa, cada combinación de candados prendidos por cuáles coinciden, en los dos modos', async () => {
  const combos = subconjuntos(PRES_ORDEN).filter(S => S.length);
  let celdas = 0;
  for (const modo of ['todos', 'alguno']) {
    for (const S of combos) {
      for (const M of subconjuntos(PRES_ORDEN)) {
        reiniciar();
        const { r, tok } = await prepararPresencia(S, modo);
        const etiqueta = modo + ' S=' + S.join('') + ' M=' + M.join('');
        if (modo === 'todos' && S.join('') === 'n') { assert.equal(r.status, 400, etiqueta); continue; } // solo tarjeta no cuenta como antes
        assert.equal(r.status, 200, etiqueta + JSON.stringify(r.c));
        const inter = S.filter(k => M.includes(k));
        const pasa = modo === 'alguno' ? inter.length > 0 : inter.length === S.length;
        const alguno2 = modo === 'alguno' && S.length >= 2;
        const x = await checar('ana', telefono(), 'entrada', cumple(M, tok), ipDeM(M));
        celdas++;
        if (pasa) {
          assert.equal(x.status, 200, etiqueta + ' ' + JSON.stringify(x.c));
          const reg = registros()[0];
          assert.deepEqual(presenciaEn(reg), (alguno2 ? inter : S).map(k => NOM_P[k]).sort(), etiqueta);
          assert.deepEqual([reg.modo, reg.presencia], alguno2 ? ['alguno', inter.map(k => NOM_P[k]).sort()] : [undefined, undefined], etiqueta);
          assert.equal(reg.ofi, 'principal');
          assert.ok(!JSON.stringify(reg).includes(tok.split('.')[1]), 'la clave no se guarda');
        } else {
          assert.equal(x.status, 403, etiqueta + ' ' + JSON.stringify(x.c));
          if (alguno2) assert.deepEqual([x.c.motivo, x.c.error], ['presencia', textoEsperado(S)], etiqueta);
          else assert.notEqual(x.c.motivo, 'presencia', etiqueta);
          assert.equal(db.col('checador_dias').get('2026-12-03'), undefined, etiqueta + ': nada se registró');
        }
      }
    }
  }
  assert.ok(celdas >= 100, 'se revisaron ' + celdas + ' combinaciones');
});

test('basta con uno: con un solo candado prendido se comporta igual que «todos» (mismos motivos y mensajes)', async () => {
  const casos = [['u', 'lejos', /a 8\.\d km/], ['r', 'red', /wifi/]];
  for (const [S, motivo, texto] of casos) {
    const res = {};
    for (const modo of ['todos', 'alguno']) {
      reiniciar();
      const { tok } = await prepararPresencia([S], modo);
      const x = await checar('ana', telefono(), 'entrada', cumple([], tok), ipDeM([]));
      res[modo] = [x.status, x.c.motivo, x.c.error];
      assert.equal(x.c.motivo, motivo);
      assert.match(x.c.error, texto);
    }
    assert.deepEqual(res.alguno, res.todos, S);
  }
  reiniciar();
  const { tok } = await prepararPresencia(['n'], 'alguno');
  assert.equal((await checar('ana', telefono(), 'entrada', { cambiar: d => { d.nfc = claveMala(tok); } })).c.error, NFC_MALA);
  assert.equal((await checar('beto', telefono(), 'entrada', cumple(['u'], ''))).c.error, NFC_PIDE);
  assert.equal((await checar('cho', telefono(), 'entrada', cumple(['u', 'r'], ''))).c.motivo, 'nfc');
  // Sin ningún candado de presencia prendido: no se puede guardar (como antes)
  assert.equal((await cambiar('dir', { requiere: { ubicacion: false, qr: false, telefono: true, red: false, nfc: false } })).c.motivo, 'sin_presencia');
});

test('basta con uno: una tarjeta falsa, vieja, de otra oficina o vacía nunca cuenta; la buena sí y manda la oficina', async () => {
  const { id } = await dosOficinas({ wifi: false });
  const principal = tokenDe(await nfcDe('crear'));
  const norte = tokenDe(await nfcDe('crear', { oficina: id }));
  assert.equal((await cambiar('dir', { modoPresencia: 'alguno', requiere: { ubicacion: true, qr: false, telefono: true, red: false, nfc: true } })).status, 200);
  const clave = principal.split('.')[1];
  const malas = [undefined, null, '', claveMala(principal), 'zzz.' + clave, clave, 'principal.', { a: 1 }, ['principal.' + clave], '__proto__.' + clave, 'constructor.' + clave, norte];
  const cho = telefono(), ana = telefono();
  // Lejos de todo: ninguna tarjeta mala sirve (ana es de la principal; la tarjeta del Norte no es de su oficina)
  for (const t of malas) {
    aLas('08:55');
    const x = await checar('ana', ana, 'entrada', { ubicacion: enOficina({ lat: 20 }), cambiar: d => { d.nfc = t; } });
    assert.deepEqual([x.status, x.c.motivo, x.c.error], [403, 'presencia', textoEsperado(['u', 'n'])], JSON.stringify(t));
    assert.ok(!JSON.stringify(x.c).includes(clave));
  }
  assert.equal(db.col('checador_dias').get('2026-12-03'), undefined);
  // La de la principal no sirve para cho (que es solo del Norte)
  const x = await checar('cho', cho, 'entrada', { ubicacion: enOficina({ lat: 20 }), cambiar: d => { d.nfc = principal; } });
  assert.equal(x.c.motivo, 'presencia');
  // La buena pasa aun con la ubicación mala, y la oficina es la de la tarjeta
  const b = await checar('ana', ana, 'entrada', { ubicacion: enOficina({ lat: 20 }), cambiar: d => { d.nfc = principal; } });
  assert.equal(b.status, 200, JSON.stringify(b.c));
  const c2 = await checar('cho', cho, 'entrada', { ubicacion: enOficina({ lat: 20 }), cambiar: d => { d.nfc = norte; } });
  assert.equal(c2.status, 200, JSON.stringify(c2.c));
  assert.deepEqual(registros().map(r => [r.uid, r.ofi, r.presencia]), [['ana', 'principal', ['nfc']], ['cho', id, ['nfc']]]);
  // Cambiar la clave anula la tarjeta vieja
  const nueva = tokenDe(await nfcDe('cambiar'));
  aLas('18:00');
  assert.equal((await checar('ana', ana, 'salida', { ubicacion: enOficina({ lat: 20 }), cambiar: d => { d.nfc = principal; } })).c.motivo, 'presencia');
  assert.equal((await checar('ana', ana, 'salida', { ubicacion: enOficina({ lat: 20 }), cambiar: d => { d.nfc = nueva; } })).status, 200);
});

test('basta con uno: la ubicación sigue pidiendo precisión y radio; un GPS impreciso o lejano no cuenta, pero la tarjeta o el wifi sí valen', async () => {
  const { tok } = await prepararPresencia(['u', 'r', 'n'], 'alguno');
  const imprecisa = enOficina({ precision: 500 }), lejos = enOficina({ lat: NORTE.lat });
  // Solo GPS: impreciso, lejos, viejo o ausente no pasa
  for (const u of [imprecisa, lejos, enOficina({ precision: 100.5 }), enOficina({ edad: 120000 }), null]) {
    aLas('08:55');
    const x = await checar('ana', telefono(), 'entrada', { ubicacion: u }, { ip: IPX });
    assert.deepEqual([x.status, x.c.motivo], [403, 'presencia'], JSON.stringify(u));
  }
  // El GPS impreciso con la tarjeta: pasa por la tarjeta, no por la ubicación
  let x = await checar('ana', telefono(), 'entrada', { ubicacion: imprecisa, cambiar: d => { d.nfc = tok; } }, { ip: IPX });
  assert.equal(x.status, 200, JSON.stringify(x.c));
  assert.deepEqual(registros()[0].presencia, ['nfc']);
  // Impreciso con el wifi de la oficina: pasa por el wifi
  x = await checar('beto', telefono(), 'entrada', { ubicacion: imprecisa }, { ip: IP1 });
  assert.equal(x.status, 200, JSON.stringify(x.c));
  assert.deepEqual(registros().find(r => r.uid === 'beto').presencia, ['red']);
  // Lejos del todo pero con la tarjeta: queda como señal para Dirección
  x = await checar('cho', telefono(), 'entrada', { ubicacion: lejos, cambiar: d => { d.nfc = tok; } }, { ip: IPX });
  assert.equal(x.status, 200, JSON.stringify(x.c));
  const fc = registros().find(r => r.uid === 'cho');
  assert.ok(fc.sosp.some(s => /Checó con la tarjeta NFC, pero su ubicación quedó a 8\.\d km/.test(s)), JSON.stringify(fc.sosp));
  assert.ok(fc.dist > 8000);
});

test('basta con uno: el wifi por Relay o VPN no cuenta; la ubicación buena sí aunque el wifi esté escondido', async () => {
  await prepararPresencia(['u', 'r'], 'alguno');
  for (const ip of OCULTAS) {
    aLas('08:55');
    const x = await checar('ana', telefono(), 'entrada', { ubicacion: enOficina({ lat: NORTE.lat }) }, { ip });
    assert.deepEqual([x.status, x.c.motivo], [403, 'presencia'], ip);
  }
  const b = await checar('beto', telefono(), 'entrada', { ubicacion: enOficina() }, { ip: OCULTAS[0] });
  assert.equal(b.status, 200, JSON.stringify(b.c));
  assert.deepEqual(registros()[0].presencia, ['ubicacion']);
  assert.ok(!registros()[0].pruebas.includes('red'));
  assert.equal((await checar('cho', telefono(), 'entrada', { ubicacion: enOficina({ lat: NORTE.lat }) }, { ip: IP1 })).status, 200, 'el wifi bueno sí');
});

test('basta con uno: una configuración rota (wifi exigido sin wifi, tarjeta prendida sin tarjeta) no bloquea si otro candado pasa; en «todos» sigue igual', async () => {
  const sellar = f => { const cfg = comoFirestore(guardada()); delete cfg.firma; f(cfg); db.col('checador_ajustes').set('general', F.sellar('checador_ajustes/general', cfg)); };
  for (const [k, S] of [['red', ['u', 'r']], ['nfc', ['u', 'n']]]) {
    reiniciar();
    await prepararPresencia(['u'], 'alguno');
    sellar(cfg => {
      if (k === 'red') { cfg.redes = []; cfg.requiere.red = true; }
      if (k === 'nfc') { cfg.nfc = {}; cfg.requiere.nfc = true; }
    });
    const ok = await checar('ana', telefono(), 'entrada', cumple(['u'], ''), { ip: IPX });
    assert.equal(ok.status, 200, k + JSON.stringify(ok.c));
    assert.deepEqual(registros()[0].presencia, ['ubicacion'], k);
    const mal = await checar('beto', telefono(), 'entrada', cumple([], ''), { ip: IPX });
    assert.deepEqual([mal.status, mal.c.motivo, mal.c.error], [403, 'presencia', textoEsperado(S)], k);
    // En «todos» sigue como antes: hay que avisarle a Dirección
    sellar(cfg => { cfg.modoPresencia = 'todos'; });
    const t = await checar('cho', telefono(), 'entrada', cumple(['u'], ''), { ip: IPX });
    assert.deepEqual([t.status, t.c.motivo], [409, k === 'red' ? 'sin_red' : 'sin_nfc'], k);
  }
});

test('basta con uno: sin ubicación en el cuerpo se puede checar si otro candado pasa; sin ninguno, no', async () => {
  const { tok } = await prepararPresencia(['u', 'r', 'n'], 'alguno');
  const sinGps = t => ({ ubicacion: null, cambiar: d => { delete d.ubicacion; if (t) d.nfc = t; } });
  assert.equal((await checar('ana', telefono(), 'entrada', sinGps(tok), { ip: IPX })).status, 200);
  assert.equal(registros()[0].ubic, null);
  assert.equal(registros()[0].dist, null);
  assert.deepEqual(registros()[0].presencia, ['nfc']);
  assert.equal((await checar('beto', telefono(), 'entrada', sinGps(''), { ip: IP1 })).status, 200, 'solo con el wifi');
  const x = await checar('cho', telefono(), 'entrada', sinGps(''), { ip: IPX });
  assert.deepEqual([x.status, x.c.motivo], [403, 'presencia']);
  // Una ubicación mal formada o en 0,0 tampoco cuenta
  for (const raro of [{ lat: 0, lng: 0, precision: 5, edad: 1 }, { lat: 'a', lng: 1, precision: 1, edad: 1 }, { lat: 19.43, lng: -99.13 }]) {
    aLas('08:55');
    assert.equal((await checar('cho', telefono(), 'entrada', { ubicacion: null, cambiar: d => { d.ubicacion = raro; } }, { ip: IPX })).c.motivo, 'presencia', JSON.stringify(raro));
  }
});

test('basta con uno: cuenta, teléfono ligado, foto y código se piden siempre', async () => {
  const { tok } = await prepararPresencia(['u', 'n'], 'alguno');
  assert.equal((await pedir(null, { accion: 'checar', tipo: 'entrada' })).status, 401);
  // Sin teléfono identificable aunque la tarjeta esté bien
  let x = await checar('ana', null, 'entrada', cumple(['u', 'n'], tok));
  assert.deepEqual([x.status, x.c.motivo], [400, 'sin_telefono']);
  // Sin foto (o con una que no sirve)
  for (const foto of ['', 'no-es-foto', null]) {
    aLas('08:55');
    x = await checar('ana', telefono(), 'entrada', Object.assign(cumple(['u', 'n'], tok), { foto }));
    assert.equal(x.status, 400, JSON.stringify(foto));
    assert.notEqual(x.c.motivo, 'presencia');
  }
  assert.equal(db.col('checador_dias').get('2026-12-03'), undefined);
  // Bien: queda ligado el teléfono; otro aparato no pasa ni con tarjeta buena
  const ana = telefono();
  assert.equal((await checar('ana', ana, 'entrada', cumple(['n'], tok))).status, 200);
  aLas('18:00');
  x = await checar('ana', telefono(), 'salida', cumple(['u', 'n'], tok));
  assert.deepEqual([x.status, x.c.motivo], [403, 'otro_telefono']);
  // Un teléfono que ya es de otra persona
  x = await checar('beto', ana, 'entrada', cumple(['u', 'n'], tok));
  assert.deepEqual([x.status, x.c.motivo], [403, 'telefono_ajeno']);
  assert.equal((await checar('ana', ana, 'salida', cumple(['u'], tok))).status, 200);
  // Código de pantalla: se pide a la entrada aunque la tarjeta esté bien
  reiniciar();
  const q = await prepararPresencia(['u', 'n'], 'alguno', { qr: true });
  assert.equal(q.r.status, 200, JSON.stringify(q.r.c));
  x = await checar('ana', telefono(), 'entrada', cumple(['u', 'n'], q.tok));
  assert.deepEqual([x.status, x.c.motivo], [400, 'sin_codigo']);
  x = await checar('ana', telefono(), 'entrada', Object.assign(cumple(['u', 'n'], q.tok), { codigo: '000000' }));
  assert.deepEqual([x.status, x.c.motivo], [403, 'codigo']);
});

test('basta con uno: quien no checa no puede aunque tenga la tarjeta; la oficina sale de lo permitido a esa persona', async () => {
  const { tok } = await prepararPresencia(['u', 'n'], 'alguno');
  assert.equal((await cambiar('dir', { excluidos: ['cho'] })).status, 200);
  const x = await checar('cho', telefono(), 'entrada', cumple(['u', 'n'], tok));
  assert.deepEqual([x.status, x.c.motivo], [403, 'excluido']);
  assert.equal((await pide('cho', 'probar', { ubicacion: enOficina() })).c.excluido, true);
  // Con dos oficinas, la tarjeta solo vale en las oficinas de esa persona
  reiniciar();
  const { id } = await dosOficinas({ wifi: false });
  const principal = tokenDe(await nfcDe('crear'));
  const norte = tokenDe(await nfcDe('crear', { oficina: id }));
  await cambiar('dir', { modoPresencia: 'alguno', requiere: { ubicacion: true, qr: false, telefono: true, red: false, nfc: true } });
  assert.equal((await checar('beto', telefono(), 'entrada', { ubicacion: enOficina({ lat: 20 }), cambiar: d => { d.nfc = norte; } })).c.motivo, 'presencia', 'beto es de la principal');
  assert.equal((await cambiar('dir', { asignadas: { beto: '*' } })).status, 200);
  // Con las dos oficinas: si pasan varias, gana la tarjeta (principal) y no la ubicación (Norte)
  const beto = telefono();
  const x2 = await checar('beto', beto, 'entrada', { ubicacion: enNorte(), cambiar: d => { d.nfc = principal; } });
  assert.equal(x2.status, 200, JSON.stringify(x2.c));
  assert.deepEqual([registros()[0].ofi, registros()[0].presencia], ['principal', ['nfc', 'ubicacion']]);
  assert.ok(registros()[0].dist > 8000, 'la distancia es a la oficina de la tarjeta');
  aLas('18:00');
  assert.equal((await checar('beto', beto, 'salida', { ubicacion: enNorte(), cambiar: d => { d.nfc = 'x'; } })).status, 200);
  assert.equal(registros().find(r => r.tipo === 'salida').ofi, id, 'solo ubicación: la oficina Norte');
});

test('basta con uno: con ubicación y wifi de oficinas distintas se registra la oficina del candado que pasó (no se exige la misma)', async () => {
  const { id } = await dosOficinas();
  await cambiar('dir', { modoPresencia: 'alguno', asignadas: { beto: '*' } });
  const beto = telefono();
  // En la principal por GPS y en el wifi de la Norte: antes se rechazaba; ahora pasa por la ubicación
  const x = await checar('beto', beto, 'entrada', { ubicacion: enOficina() }, { ip: IP2 });
  assert.equal(x.status, 200, JSON.stringify(x.c));
  assert.deepEqual([registros()[0].ofi, registros()[0].presencia], ['principal', ['red', 'ubicacion']]);
  // Lejos de todo y solo en el wifi de la Norte
  aLas('18:00');
  const s = await checar('beto', beto, 'salida', { ubicacion: enOficina({ lat: 20 }) }, { ip: IP2 });
  assert.equal(s.status, 200, JSON.stringify(s.c));
  assert.deepEqual([registros()[1].ofi, registros()[1].presencia], [id, ['red']]);
  // Cho es solo de la Norte: el wifi de la principal no le sirve
  const c = await checar('cho', telefono(), 'entrada', { ubicacion: enOficina({ lat: 20 }) }, { ip: IP1 });
  assert.deepEqual([c.status, c.c.motivo], [403, 'presencia']);
});

test('basta con uno: salida y comida usan las mismas reglas', async () => {
  const { tok } = await prepararPresencia(['u', 'n'], 'alguno', { cambios: { comida: true } });
  const ana = telefono();
  assert.equal((await checar('ana', ana, 'entrada', cumple(['n'], tok))).status, 200);
  aLas('12:00');
  assert.equal((await checar('ana', ana, 'comida_sale', cumple(['u'], tok))).status, 200);
  aLas('12:40');
  let x = await checar('ana', ana, 'comida_regresa', cumple([], tok));
  assert.deepEqual([x.status, x.c.motivo, x.c.error], [403, 'presencia', textoEsperado(['u', 'n'])]);
  assert.equal((await checar('ana', ana, 'comida_regresa', cumple(['n'], tok))).status, 200);
  aLas('18:00');
  x = await checar('ana', ana, 'salida', cumple([], tok));
  assert.equal(x.c.motivo, 'presencia');
  assert.equal((await checar('ana', ana, 'salida', cumple(['u'], tok))).status, 200);
  assert.deepEqual(registros().map(r => [r.tipo, r.modo, r.presencia]), [['entrada', 'alguno', ['nfc']], ['comida_sale', 'alguno', ['ubicacion']], ['comida_regresa', 'alguno', ['nfc']], ['salida', 'alguno', ['ubicacion']]]);
});

test('basta con uno: «probar» marca cada candado y da el resumen; en «todos» no hay resumen', async () => {
  const { tok } = await prepararPresencia(['u', 'r', 'n'], 'alguno');
  const nada = (await probar('ana', telefono(), { ubic: enOficina({ lat: NORTE.lat }), ip: IPX })).c;
  assert.equal(nada.modoPresencia, 'alguno');
  assert.deepEqual(nada.candados.map(x => [x.id, x.ok]), [['ubicacion', false], ['wifi', false], ['telefono', true], ['nfc', false]]);
  assert.deepEqual(nada.resumen, { modo: 'alguno', candados: ['ubicacion', 'wifi', 'nfc'], pasan: [], puedes: false, texto: 'Pasas si cumples cualquiera de las tres: ubicación, wifi o tarjeta NFC.', resultado: 'Todavía no cumples ninguno.' });
  const wifi = (await probar('beto', telefono(), { ubic: enOficina({ lat: NORTE.lat }), ip: IP1 })).c;
  assert.deepEqual([wifi.resumen.puedes, wifi.resumen.pasan, wifi.resumen.resultado], [true, ['wifi'], 'Ya puedes checar: cumples wifi.']);
  const tres = (await probar('cho', telefono(), { ubic: enOficina(), ip: IP1, nfc: tok })).c;
  assert.deepEqual([tres.resumen.puedes, tres.resumen.pasan], [true, ['ubicacion', 'wifi', 'nfc']]);
  assert.ok(!JSON.stringify([nada, wifi, tres]).includes(tok.split('.')[1]));
  assert.deepEqual((await reporte()).rechazos, [], 'probar no anota rechazos');
  // Dos candados: «las dos»
  reiniciar();
  await prepararPresencia(['u', 'r'], 'alguno');
  const p2 = (await probar('ana', telefono(), { ubic: enOficina({ lat: 20 }), ip: IPX })).c;
  assert.equal(p2.resumen.texto, 'Pasas si cumples cualquiera de las dos: ubicación o wifi.');
  // En «todos»: sin resumen y con la revisión de siempre
  reiniciar();
  await prepararPresencia(['u', 'r'], 'todos');
  const t = (await probar('ana', telefono(), { ubic: enOficina(), ip: IP1 })).c;
  assert.equal(t.modoPresencia, 'todos');
  assert.equal(t.resumen, undefined);
  // Con un solo candado en «alguno» tampoco hay resumen
  reiniciar();
  await prepararPresencia(['u'], 'alguno');
  assert.equal((await probar('ana', telefono())).c.resumen, undefined);
});

test('basta con uno: quien checa sin candado de wifi no cuenta el wifi en su pantalla ni en su revisión', async () => {
  const { tok } = await prepararPresencia(['u', 'r', 'n'], 'alguno');
  assert.equal((await cambiar('dir', { sinWifi: ['ana'] })).status, 200);
  const e = (await pide('ana', 'estado')).c;
  assert.deepEqual([e.modoPresencia, e.candadosPresencia, e.requiere.red], ['alguno', ['ubicacion', 'nfc'], false]);
  assert.deepEqual((await pide('beto', 'estado')).c.candadosPresencia, ['ubicacion', 'red', 'nfc']);
  assert.equal((await probar('ana', telefono(), { ubic: enOficina(), ip: IPX })).c.resumen.texto, 'Pasas si cumples cualquiera de las dos: ubicación o tarjeta NFC.');
  assert.equal((await checar('ana', telefono(), 'entrada', cumple([], tok), { ip: IP1 })).c.motivo, 'presencia', 'su wifi no cuenta, ni para pasar');
  aLas('08:55');
  assert.equal((await checar('ana', telefono(), 'entrada', cumple(['u'], tok), { ip: IPX })).status, 200);
});

test('basta con uno: validaciones al guardar (al menos un candado que sirva; lo que falte no estorba si otro sirve)', async () => {
  await configurar();
  const req = (u, r, n) => ({ ubicacion: u, qr: false, telefono: true, red: r, nfc: n });
  // Ninguno prendido
  let r = await cambiar('dir', { modoPresencia: 'alguno', requiere: req(false, false, false) });
  assert.deepEqual([r.status, r.c.motivo], [400, 'sin_presencia']);
  // Solo wifi, pero no hay wifi registrado; solo tarjeta, pero no hay tarjeta
  assert.equal((await cambiar('dir', { modoPresencia: 'alguno', requiere: req(false, true, false) })).c.motivo, 'sin_presencia');
  assert.equal((await cambiar('dir', { modoPresencia: 'alguno', requiere: req(false, false, true) })).c.motivo, 'sin_presencia');
  assert.equal(guardada().modoPresencia, 'todos');
  // Con la ubicación prendida, no estorba que falte el wifi o la tarjeta (en «todos» sí estorbaba)
  assert.equal((await cambiar('dir', { requiere: req(true, true, false) })).status, 400, 'en «todos» sin wifi registrado no se puede');
  r = await cambiar('dir', { modoPresencia: 'alguno', requiere: req(true, true, true) });
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.deepEqual(r.c.faltaNfc, ['Oficina principal']);
  // Volver a «todos» con eso prendido y sin wifi ni tarjeta: no se deja (nadie podría checar)
  r = await cambiar('dir', { modoPresencia: 'todos' });
  assert.equal(r.status, 400);
  assert.equal(guardada().modoPresencia, 'alguno');
  // Solo tarjeta sí vale en «alguno» cuando ya hay tarjeta; en «todos» no (como antes)
  await nfcDe('crear');
  r = await cambiar('dir', { requiere: req(false, false, true) });
  assert.equal(r.status, 200, JSON.stringify(r.c));
  assert.equal((await cambiar('dir', { modoPresencia: 'todos' })).status, 400);
  // Quitar la única tarjeta cuando era el único candado no deja el checador sin pruebas
  assert.equal((await nfcDe('quitar')).status, 400);
  assert.ok(guardada().nfc.principal);
  // Una oficina con gente y sin wifi: en «alguno» con ubicación no estorba exigir el wifi
  reiniciar();
  await dosOficinas({ wifi: false, exigir: false });
  await dir('admin_red', {}, IP1);
  assert.equal((await cambiar('dir', { requiere: req(true, true, false) })).status, 400, 'en «todos» falta el wifi de la otra oficina');
  assert.equal((await cambiar('dir', { modoPresencia: 'alguno', requiere: req(true, true, false) })).status, 200);
  assert.equal((await cambiar('dir', { modoPresencia: 'todos' })).status, 400, 'al volver a «todos» se revisa el wifi de cada oficina');
});

test('basta con uno: «Hoy» y los registros dicen qué candado pasó o por qué ningún candado coincidió, sin secretos', async () => {
  const { tok } = await prepararPresencia(['u', 'r', 'n'], 'alguno');
  const clave = tok.split('.')[1];
  assert.equal((await checar('ana', telefono(), 'entrada', cumple(['n'], claveMala(tok)), { ip: IPX })).c.motivo, 'presencia');
  assert.equal((await checar('beto', telefono(), 'entrada', cumple(['n'], tok), { ip: IPX })).status, 200);
  const rep = await reporte();
  const rc = rep.rechazos.find(x => x.motivo === 'presencia');
  assert.equal(rc.uid, 'ana');
  assert.equal(rc.det, 'ubicacion=lejos, red=red, nfc=nfc');
  assert.ok(rc.dist > 8000);
  assert.deepEqual(fila(rep, 'beto').registros[0].presencia, ['nfc']);
  assert.ok(!JSON.stringify([rep, guardada().bitacora, db.col('checador_personas').get('ana')]).includes(clave));
  // Un rechazo en «todos» no trae el campo
  reiniciar();
  await prepararPresencia(['u', 'r'], 'todos');
  await checar('ana', telefono(), 'entrada', cumple([], ''), { ip: IPX });
  assert.equal((await reporte()).rechazos[0].det, undefined);
});

test('basta con uno: la configuración guardada antes sin el campo vale igual y leerla no ensucia la bitácora ni la firma', async () => {
  await configurar();
  const cfg = comoFirestore(guardada());
  delete cfg.modoPresencia;
  delete cfg.firma;
  db.col('checador_ajustes').set('general', F.sellar('checador_ajustes/general', cfg));
  assert.equal(guardada().modoPresencia, undefined);
  const bit = guardada().bitacora.length;
  const a = await dir('admin_config');
  assert.equal(a.estadoConfig, 'ok');
  assert.equal(a.config.modoPresencia, 'todos');
  assert.equal((await pide('ana', 'estado')).c.modoPresencia, 'todos');
  assert.equal((await probar('ana', telefono())).c.modoPresencia, 'todos');
  assert.equal(guardada().modoPresencia, undefined, 'leer no escribe');
  assert.equal((await checar('ana', telefono(), 'entrada')).status, 200);
  // Al guardar otra cosa se completa, sin anotar un cambio de modo
  assert.equal((await cambiar('dir', { tolerancia: 15 })).status, 200);
  assert.equal(guardada().modoPresencia, 'todos');
  const nuevas = guardada().bitacora.slice(bit).map(b => b.que).join('\n');
  assert.ok(!/cómo se comprueba/.test(nuevas), nuevas);
  assert.ok(!guardada().marcas.some(m => /basta con uno/.test(m.que)));
  assert.deepEqual((await reporte()).alertas, []);
  // Un valor raro guardado por fuera (firmado) se trata como «todos»
  const raro = comoFirestore(guardada());
  delete raro.firma;
  raro.modoPresencia = 'cualquiera';
  db.col('checador_ajustes').set('general', F.sellar('checador_ajustes/general', raro));
  assert.equal((await dir('admin_config')).config.modoPresencia, 'todos');
});

test('basta con uno: nunca queda registrada una checada sin ningún candado válido (intento de atacante con todo tipo de basura)', async () => {
  const { tok } = await prepararPresencia(['u', 'r', 'n'], 'alguno');
  const basura = [undefined, null, '', ' ', 0, 1, true, false, [], {}, 'principal', 'principal.', '.x', 'x'.repeat(5000), { id: 'principal', clave: 'x' }, 'principal.' + 'A'.repeat(24), 'PRINCIPAL.' + tok.split('.')[1]];
  const ubics = [undefined, null, {}, { lat: 19.4326, lng: -99.1332 }, { lat: OFICINA.lat, lng: OFICINA.lng, precision: -1, edad: 0 }, { lat: OFICINA.lat, lng: OFICINA.lng, precision: 5000, edad: 0 }, { lat: NaN, lng: 1, precision: 1, edad: 1 }, { lat: OFICINA.lat, lng: OFICINA.lng, precision: 10, edad: 999999 }, { lat: 90, lng: 180, precision: 5, edad: 1 }];
  const ips = [IPX, OCULTAS[0], OCULTAS[2], '1.2.3.4', IP2];
  let n = 0;
  for (const t of basura) for (const u of ubics) {
    aLas('08:55');
    const ip = ips[n++ % ips.length];
    const x = await checar('ana', telefono(), 'entrada', { ubicacion: u, cambiar: d => { d.nfc = t; d.ubicacion = u; } }, { ip });
    assert.notEqual(x.status, 200, JSON.stringify([t, u, ip]));
  }
  assert.equal(db.col('checador_dias').get('2026-12-03'), undefined, 'nada se registró');
  // Un encabezado de IP falso o raro no hace pasar el wifi
  for (const h of [{ 'x-forwarded-for': IP1 }, { 'x-real-ip': IP1 + ', ' + IPX }]) {
    aLas('08:55');
    const x = await checar('ana', telefono(), 'entrada', cumple([], ''), { ip: IPX, headers: h });
    assert.notEqual(x.status, 200, JSON.stringify(h));
  }
});

test('basta con uno: checar solo con la tarjeta o el wifi, sin una ubicación válida, deja una señal para Dirección', async () => {
  const { tok } = await prepararPresencia(['u', 'r', 'n'], 'alguno');
  aLas('08:55');
  // Sin ubicación y con la tarjeta (por ejemplo, negó el permiso del GPS)
  let x = await checar('ana', telefono(), 'entrada', { ubicacion: null, cambiar: d => { d.nfc = tok; } }, { ip: IPX });
  assert.equal(x.status, 200, JSON.stringify(x.c));
  const fa = registros().find(r => r.uid === 'ana');
  assert.ok(fa.sosp.some(s => /Checó con la tarjeta NFC sin una ubicación válida/.test(s)), JSON.stringify(fa.sosp));
  // Solo con el wifi y sin ubicación
  x = await checar('beto', telefono(), 'entrada', { ubicacion: null }, { ip: IP1 });
  assert.equal(x.status, 200, JSON.stringify(x.c));
  const fb = registros().find(r => r.uid === 'beto');
  assert.ok(fb.sosp.some(s => /Checó con el wifi sin una ubicación válida/.test(s)), JSON.stringify(fb.sosp));
});


// ── Maya Check: niveles, folio, recibo, WhatsApp, resumen y alertas a Dirección ──
const MAYA = { horaEntrada: '08:00', tolerancia: 15, limiteGrave: 40, foto: false };
test('Maya Check: puntual, tolerancia, retardo y grave; folio MC y recibo', async () => {
  await configurar(MAYA);
  const tels = {};
  const llegar = async (uid, hora) => { aLas(hora); const r = await checar(uid, tels[uid] = telefono(), 'entrada', { tarda: 0 }); assert.equal(r.status, 200, JSON.stringify(r.c)); return r.c.recibo; };
  const a = await llegar('ana', '08:00'), b = await llegar('beto', '08:15'), c = await llegar('cho', '08:16'), d = await llegar('dir', '08:41');
  assert.deepEqual([a.nivel, b.nivel, c.nivel, d.nivel], ['puntual', 'tolerancia', 'retardo', 'grave']);
  assert.match(a.folio, /^MC-20261203-[A-Z0-9]{4}$/);
  assert.equal(checador.textoRecibo(a), 'Entrada registrada 08:00 | Puntual | Folio ' + a.folio);
  assert.match(checador.textoRecibo(d), /^Entrada registrada 08:41 \| Retardo grave \| Folio MC-/);
  const rep = await reporte();
  assert.equal(fila(rep, 'cho').nivel, 'retardo');
  assert.equal(fila(rep, 'cho').folio, c.folio);
  const res = Object.fromEntries(rep.resumen.map(r => [r.uid, r]));
  assert.equal(res.ana.cumpleBono, true);
  assert.equal(res.beto.cumpleBono, true, 'la tolerancia no es retardo');
  assert.equal(res.cho.cumpleBono, false);
  assert.deepEqual([res.dir.grave, res.dir.minutosRetardo, res.dir.puntualidad], [1, 41, 0]);
  // Se puede apagar: entonces la persona solo ve su hora y su folio
  assert.equal((await cambiar('dir', { decirNivel: false })).status, 200);
  aLas('18:00');
  const s = (await checar('ana', tels.ana, 'salida')).c.recibo;
  assert.equal(s.nivel, undefined);
  assert.match(checador.textoRecibo(s), /^Salida registrada 18:0\d \| Folio MC-/);
});

test('Maya Check: comandos de WhatsApp y MI ASISTENCIA', async () => {
  const k = checador.comandoWhatsApp;
  assert.deepEqual(['ENTRADA', 'entrada.', 'Checar salida', 'Mi asistencia', 'MI ASISTENCIA!', 'salida de almacén', 'hola'].map(k), ['entrada', 'entrada', 'salida', 'asistencia', 'asistencia', '', '']);
  await configurar(MAYA);
  assert.match(await checador.miAsistencia('ana'), /No tienes registros/);
  aLas('08:20');
  assert.equal((await checar('ana', telefono(), 'entrada', { tarda: 0 })).status, 200);
  assert.match(await checador.miAsistencia('ana'), /3 dic\.?: entrada 08:20 \(retardo\)/);
});

test('Maya Check: alertas a Dirección al acabarse la tolerancia, en el grave y el resumen del sábado (una sola vez)', async () => {
  await configurar(MAYA);
  aLas('08:05');
  assert.equal((await checar('ana', telefono(), 'entrada', { tarda: 0 })).status, 200);
  aLas('08:10');
  assert.deepEqual(await checador.alertasDireccion(), []);
  aLas('08:16');
  let a = await checador.alertasDireccion();
  assert.equal(a.length, 1);
  assert.equal(a[0].clave, 'tolerancia');
  assert.match(a[0].texto, /Sin registro de entrada: .*Beto Almacén/);
  assert.doesNotMatch(a[0].texto, /Ana Ventas/);
  aLas('08:21');
  assert.deepEqual(await checador.alertasDireccion(), [], 'no se repite');
  aLas('08:30');
  assert.equal((await checar('beto', telefono(), 'entrada', { tarda: 0 })).status, 200);
  aLas('08:41');
  a = await checador.alertasDireccion();
  assert.equal(a[0].clave, 'grave');
  assert.match(a[0].texto, /Con retardo: Beto Almacén 08:30/);
  assert.deepEqual((await checador.destinatariosAlertas()).map(u => u.uid), ['dir']);
  aLas('14:05', '2026-12-05');
  a = await checador.alertasDireccion();
  const sem = a.find(x => x.clave === 'semanal');
  assert.ok(sem, JSON.stringify(a));
  assert.match(sem.texto, /Beto Almacén: 1\/\d+ asistencias · 1 retardo \(30 min\)/);
  assert.deepEqual((await checador.alertasDireccion()).filter(x => x.clave === 'semanal'), []);
});
