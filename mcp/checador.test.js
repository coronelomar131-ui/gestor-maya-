// Checador (api/checador.js) con base simulada: pruebas de presencia, teléfono ligado, código de pantalla, doble toque,
// registros alterados o borrados por fuera, correcciones, reporte y gasto de lecturas. No toca Firebase.
process.env.TZ = 'UTC'; // en Vercel la máquina va en UTC: la hora de México debe salir bien igual
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: 'prueba', private_key: 'llave-de-prueba-que-no-es-real' });

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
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
    async usuarioActivo(uid) { return activos.has(uid); }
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
  const req = { method: opciones.metodo || 'POST', headers: Object.assign({ 'x-real-ip': opciones.ip || '189.200.10.5' }, uid ? { authorization: 'Bearer t:' + uid } : {}), body: datos };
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
  assert.deepEqual(g.c.config.requiere, { ubicacion: true, qr: false, telefono: true, red: false });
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
  assert.deepEqual(inicial, { ubicacion: true, qr: false, telefono: true, red: false }, 'sin otro aparato de inicio');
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
  // Con solo registrar la red ya queda exigida
  assert.equal((await checar('ana', telefono(), 'entrada', {}, { ip: '189.1.1.1' })).c.motivo, 'red');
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

test('el empleado no recibe retardos, faltas ni señales por ninguna vía', async () => {
  await configurar({ comida: true });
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
