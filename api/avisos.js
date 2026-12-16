// Avisos del equipo (campanita del gestor + WhatsApp). Tres formas de llamarlo:
//  1. Resumen diario por rol: el cron de Vercel (vercel.json) cada mañana manda "Authorization: Bearer <CRON_SECRET>".
//     A mano: /api/avisos?clave=<CRON_SECRET>[&solo=<10 dígitos>]  (con "solo" se manda aunque ya haya salido hoy)
//  2. Tick cada 5 minutos (cron-job.org, gratis): /api/avisos?tarea=tick con el mismo encabezado Authorization.
//     Manda las alarmas que ya tocan y, después de las AVISOS_HORA (8 por defecto), el resumen del día si no ha salido.
//  3. Avisos al momento desde el gestor: POST { evento, ... } con el token de Firebase de quien hizo el cambio.
//     También el grupo Entregas y cobranza: evento grupo_ver, grupo_mensaje { texto } y grupo_miembros { miembros } (admin).
// Si alguien no le ha escrito a Pepito en 24 h, WhatsApp solo deja usar una plantilla aprobada
// (WHATSAPP_PLANTILLA_REPORTE para el resumen, WHATSAPP_PLANTILLA_AVISO para lo demás); si no hay, queda guardado
// y se le entrega cuando escriba. En la campanita del gestor siempre llega.
process.env.TZ = 'America/Mexico_City';
const { fb } = require('../mcp/firebase');
const avisos = require('../mcp/avisos');
const reporte = require('../mcp/reporte');
const acceso = require('../mcp/acceso');
const grupo = require('../mcp/grupo');
const mercadolibre = require('../mcp/mercadolibre');
const { soloChecador } = require('../public/diseno/roles.js');

const EVENTOS = ['nota_nueva', 'etapa', 'factura', 'pago'];
const hoyCDMX = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const horaCDMX = () => Number(new Date().toLocaleString('en-US', { timeZone: 'America/Mexico_City', hour: 'numeric', hour12: false })) % 24;

function cuerpo(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body || '{}'); } catch (e) { return {}; }
}

async function resumenDiario(solo) {
  const equipo = (await fb().leerColeccion('usuarios')).filter(u => (!solo || u.whatsapp10 === solo) && !soloChecador(u.rol) && avisos.prefs(u).resumen);
  if (!equipo.length) return { enviados: 0, motivo: solo ? 'Ese número no está registrado o tiene el resumen apagado' : 'Nadie con el resumen prendido' };
  const ctx = await avisos.contextoDiario();
  const plantilla = String(process.env.WHATSAPP_PLANTILLA_REPORTE || '').trim();
  const resultados = [];
  for (const u of equipo) {
    const meta = plantilla && ['admin', 'facturacion'].includes(u.rol)
      ? { plantilla: { nombre: plantilla, idioma: process.env.WHATSAPP_PLANTILLA_IDIOMA || 'es_MX', params: [String(u.nombre || '').split(' ')[0], reporte.corto(ctx.rep, u)] } }
      : {};
    try { resultados.push(await avisos.avisar(u, { tipo: 'resumen', titulo: 'Resumen del día', texto: avisos.resumenDe(u, ctx) }, meta)); }
    catch (e) { resultados.push({ para: u.nombre || u.email, error: e.message }); }
  }
  await fb().guardar('config', 'avisos_ultimo', { ts: new Date().toISOString(), dia: ctx.ayer, resultados }).catch(() => {});
  return { dia: ctx.ayer, resultados };
}

async function alertasChecador() {
  const checador = require('../mcp/checador');
  const alertas = await checador.alertas();
  if (!alertas.length) return [];
  const para = await checador.destinatarios();
  const enviados = [];
  for (const a of alertas) for (const p of para.filter(u => !a.soloDireccion || u.rol === 'admin')) enviados.push(Object.assign({ alerta: a.clave }, await avisos.avisar(p, { tipo: 'momento', titulo: a.titulo, texto: a.texto })));
  return enviados;
}

module.exports = async (req, res) => {
  const d = req.method === 'POST' ? cuerpo(req) : {};

  // 3. Aviso al momento desde el gestor
  if (req.method === 'POST' && d.evento) {
    const usuario = await acceso.porToken(req);
    if (!usuario) return res.status(401).json({ ok: false, error: 'Inicia sesión de nuevo' });
    if (soloChecador(usuario.rol)) return res.status(403).json({ ok: false, error: 'Tu cuenta es solo para el Checador' });
    // Facturación en el gestor: revisión con IA de las notas que eligió el emparejador (no guarda nada)
    if (d.evento === 'factura_revisar') {
      const facturacion = require('../mcp/facturacion');
      if (!facturacion.puedeFacturar(usuario)) return res.status(403).json({ ok: false, error: 'Solo facturación y dirección' });
      try {
        const p = await facturacion.proponer(Object.assign({}, d.cfdi || {}, { textoCompleto: String((d.cfdi && d.cfdi.textoCompleto) || '').slice(0, 60000) }), { ia: true });
        return res.status(200).json({ ok: true, ia: p.ia, notas: p.elegidas.map(e => e.clave), suma: p.suma, cuadra: p.cuadra });
      } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
    }
    // Mercado Libre: importar ahora las ventas pagadas (botón del módulo Mercado Libre)
    if (d.evento === 'ml_importar') {
      if (!['admin', 'almacen'].includes(usuario.rol)) return res.status(403).json({ ok: false, error: 'Solo dirección o almacén importan ventas de ML' });
      try { return res.status(200).json(Object.assign({ ok: true }, await mercadolibre.importar())); }
      catch (e) { return res.status(e.sinConexion ? 409 : 400).json({ ok: false, error: e.message }); }
    }
    // Grupo Entregas y cobranza desde la campanita: ver, escribir y (admin) elegir quiénes están
    if (d.evento === 'grupo_ver' || d.evento === 'grupo_mensaje' || d.evento === 'grupo_miembros') {
      try {
        if (d.evento === 'grupo_mensaje') await grupo.mandar(usuario, d.texto, { canal: 'gestor' });
        if (d.evento === 'grupo_miembros') await grupo.guardarMiembros(usuario, d.miembros);
        return res.status(200).json(Object.assign({ ok: true }, await grupo.verGrupo(usuario)));
      } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
    }
    if (!EVENTOS.includes(d.evento)) return res.status(400).json({ ok: false, error: 'Evento desconocido' });
    try { return res.status(200).json({ ok: true, avisos: await avisos.porEvento(d.evento, d, usuario) }); }
    catch (e) { console.error('avisos/evento:', e); return res.status(400).json({ ok: false, error: e.message }); }
  }

  const secreto = String(process.env.CRON_SECRET || '').trim();
  const q = new URL(req.url, 'http://x').searchParams;
  const dado = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '') || q.get('clave') || '';
  if (!secreto) return res.status(503).json({ ok: false, motivo: 'Falta CRON_SECRET en Vercel' });
  if (dado !== secreto) return res.status(401).json({ ok: false, motivo: 'Clave incorrecta' });

  try {
    const solo = String(q.get('solo') || '').replace(/\D/g, '').slice(-10);
    if (solo) return res.status(200).json(Object.assign({ ok: true }, await resumenDiario(solo)));
    const salida = { ok: true };
    if (q.get('tarea') === 'tick') {
      salida.alarmas = await avisos.alarmasVencidas();
      // Maya Check: alertas de entrada (08:01, 08:16, 08:41) a Dirección y encargados, y resumen del sábado
      salida.checador = await alertasChecador().catch(e => ({ error: e.message }));
      // Ventas de Mercado Libre: si ML está conectado, lo pagado que falte entra al gestor
      salida.mercadolibre = await mercadolibre.importar().then(r => ({ importadas: r.importadas.length, revisadas: r.revisadas })).catch(e => ({ error: e.sinConexion ? 'ML no conectado' : e.message }));
    }
    // El resumen sale una vez al día: con el cron de Vercel, o con el primer tick después de la hora
    const toca = q.get('tarea') !== 'tick' || horaCDMX() >= (Number(process.env.AVISOS_HORA) || 8);
    if (toca && await fb().reservar('config', 'avisos_turno', 'dia', hoyCDMX())) salida.resumen = await resumenDiario('');
    return res.status(200).json(salida);
  } catch (e) {
    console.error('avisos:', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
};
