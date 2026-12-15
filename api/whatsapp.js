// WhatsApp de Pepito Junior (WhatsApp Cloud API de Meta). Variables en Vercel:
//   WHATSAPP_TOKEN (token permanente), WHATSAPP_PHONE_ID (id del número), WHATSAPP_VERIFY_TOKEN (lo inventas tú),
//   WHATSAPP_APP_SECRET (secreto de la app de Meta, para comprobar que el mensaje viene de Meta), opcional WHATSAPP_GRAPH_VERSION.
// Solo contesta a números dados de alta en el perfil de un usuario del gestor (Pepito → WhatsApp del equipo).
process.env.TZ = 'America/Mexico_City';
const crypto = require('crypto');
const pepito = require('../mcp/pepito');
const grupo = require('../mcp/grupo');
const facturacion = require('../mcp/facturacion');
const esXml = d => !!d && (/xml/i.test(d.mime_type || '') || /\.xml$/i.test(d.filename || ''));
const acceso = require('../mcp/acceso');
const { soloChecador } = require('../public/diseno/roles.js');
const documentos = require('../mcp/documentos');
const voz = require('../mcp/voz');
const avisos = require('../mcp/avisos');
const recepcion = require('../mcp/recepcion');
const { fb } = require('../mcp/firebase');

const wa = require('../mcp/whatsapp');
const checador = require('../mcp/checador');
const { BASE: GESTOR } = require('../mcp/enlaces');
const VERSION = wa.VERSION;
// Respuestas cortas a una propuesta ("sí", "sí, guárdala", "dale", "no", "cancela"); en notas de voz llegan con puntuación
// (\b de JavaScript no reconoce letras con acento como "í", por eso se usa FIN)
const FIN = '(?=$|[\\s,.;:!¡])';
const NO = new RegExp('^(no' + FIN + '(?!\\s+s[eé])|cancel|mejor no|ni modo|olv[ií]dalo)', 'i');
const SI = new RegExp('^(s[ií]+' + FIN + '|sim[oó]n|confirm|dale' + FIN + '|va' + FIN + '|ok' + FIN + '|okay|adelante|gu[aá]rd|correcto|perfecto|as[ií] est[aá] bien)', 'i');
const esNo = t => t.length <= 40 && NO.test(t);
const esSi = t => t.length <= 40 && !esNo(t) && SI.test(t);
// Con una pieza pendiente, "no, es gris", "sí pero es C" u "ok, B" son correcciones: ni se cancela ni se guarda.
// Para guardarla, todo el mensaje tiene que ser un sí ("sí", "sí, así está bien", "dale, guárdala porfa")
const NO_DE_PIEZA = /^(no+|cancel\S*|mejor no|ni modo|olv[ií]dalo)([\s,.]+(no|gracias|l[ao]|guardes|cancel\S*))*$/i;
const SI_DE_PIEZA = /^(?:(?:s[ií]+|sip|sim[oó]n|claro|confirm\p{L}*|dale|va|vale|ok|okay|sale|adelante|gu[aá]rd(?:a|ar|e|al[ao]|el[ao])|correcto|perfecto|as[ií]|est[aá]|es|bien|todo|ya|pues|por|favor|porfa\p{L}*|gracias|l[ao]|pieza)(?:[^\p{L}\p{N}]+|$))+$/iu;
const dePieza = p => recepcion.PROPUESTAS.has(p.herramienta);
const confirma = (p, t) => esSi(t) && (!dePieza(p) || SI_DE_PIEZA.test(t));
const cancela = (p, t) => esNo(t) && (!dePieza(p) || NO_DE_PIEZA.test(t));
// Quien puede recibir piezas suele mandar varias fotos seguidas: se espera un momento y se atienden juntas
const esperaFotos = () => new Promise(r => setTimeout(r, process.env.PEPITO_ESPERA_FOTOS ? Number(process.env.PEPITO_ESPERA_FOTOS) : 7000));

async function crudo(req) {
  const partes = [];
  for await (const p of req) partes.push(p);
  return Buffer.concat(partes);
}

function firmaValida(raw, firma) {
  const secreto = String(process.env.WHATSAPP_APP_SECRET || '').trim();
  if (!secreto) return true;
  if (!raw.length || !firma) return false;
  const esperada = 'sha256=' + crypto.createHmac('sha256', secreto).update(raw).digest('hex');
  const a = Buffer.from(esperada), b = Buffer.from(String(firma));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}


// Lo último que pasó con el webhook (para diagnosticar sin ver los logs de Vercel): config/whatsapp_estado
async function anotar(paso, detalle) {
  try {
    const previo = (await fb().obtener('config', 'whatsapp_estado')) || {};
    const evento = { ts: new Date().toISOString(), paso, detalle: detalle ? String(detalle).slice(0, 400) : '' };
    await fb().guardar('config', 'whatsapp_estado', { ultimo: evento, historial: [evento].concat(previo.historial || []).slice(0, 8) });
  } catch (e) { console.error('whatsapp: no se pudo anotar', e.message); }
}

// El diagnóstico se abre sin cuenta: de estos pasos no sale el detalle (lo que se dijo, facturas, nombres de archivo)
const CON_DATOS = ['nota de voz transcrita', 'factura XML recibida', 'no se pudo leer el XML', 'factura PDF recibida', 'PDF enviado'];
const sinDatos = e => (e && CON_DATOS.includes(e.paso) ? Object.assign({}, e, { detalle: '' }) : e);

async function enviar(para, texto) {
  const r = await wa.enviarTexto(para, texto);
  if (r.ok) { await anotar('respuesta enviada', 'a ...' + String(para).slice(-4)); return; }
  console.error('whatsapp: no se pudo enviar', r.status, r.crudo);
  await anotar('Meta rechazó la respuesta (' + r.status + ')', r.crudo);
}

module.exports = async (req, res) => {
  // Meta verifica el webhook con un GET al darlo de alta
  if (req.method === 'GET') {
    const q = new URL(req.url, 'http://x').searchParams;
    const esperado = String(process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
    if (q.get('hub.mode') === 'subscribe') {
      if (esperado && String(q.get('hub.verify_token') || '').trim() === esperado) {
        res.setHeader('Content-Type', 'text/plain');
        return res.status(200).send(String(q.get('hub.challenge') || ''));
      }
      console.error('whatsapp: verificación rechazada', esperado ? '(el token no coincide)' : '(falta WHATSAPP_VERIFY_TOKEN)');
      return res.status(403).send(esperado ? 'El token de verificación no coincide con WHATSAPP_VERIFY_TOKEN' : 'Falta WHATSAPP_VERIFY_TOKEN en Vercel');
    }
    // ?suscribir=<id de la cuenta de WhatsApp Business>: suscribe esa cuenta a esta app para que Meta mande los mensajes aquí.
    // Usa el token de Vercel; solo afecta a cuentas a las que ese token ya tiene acceso. Muestra cómo quedó.
    const waba = String(q.get('suscribir') || '').replace(/\D/g, '');
    if (waba) {
      const token = String(process.env.WHATSAPP_TOKEN || '').trim();
      if (!token) return res.status(200).json({ ok: false, motivo: 'Falta WHATSAPP_TOKEN en Vercel' });
      const url = `https://graph.facebook.com/${VERSION}/${waba}/subscribed_apps`;
      const h = { Authorization: 'Bearer ' + token };
      const alta = await fetch(url, { method: 'POST', headers: h }).then(async r => ({ status: r.status, respuesta: await r.json().catch(() => null) }));
      const lista = await fetch(url, { headers: h }).then(async r => ({ status: r.status, respuesta: await r.json().catch(() => null) }));
      await anotar('suscripción de la cuenta ' + waba, 'alta ' + alta.status + ' · ' + JSON.stringify(alta.respuesta).slice(0, 200));
      return res.status(200).json({ suscribir: alta, apps_suscritas: lista });
    }
    // Abierta en el navegador: dice qué variables ve el servidor (sin mostrar sus valores) y qué pasó con el último mensaje
    const estado = await fb().obtener('config', 'whatsapp_estado').catch(() => null);
    return res.status(200).json({
      ultimo_evento: estado ? sinDatos(estado.ultimo) : 'Todavía no ha llegado ningún mensaje de Meta',
      historial: estado ? (estado.historial || []).map(sinDatos) : [],
      webhook: 'ok',
      variables: {
        WHATSAPP_VERIFY_TOKEN: !!esperado,
        WHATSAPP_TOKEN: !!process.env.WHATSAPP_TOKEN,
        WHATSAPP_PHONE_ID: !!process.env.WHATSAPP_PHONE_ID,
        WHATSAPP_APP_SECRET: !!process.env.WHATSAPP_APP_SECRET,
        ANTHROPIC_API_KEY: !!process.env.ANTHROPIC_API_KEY,
        'GROQ_API_KEY u OPENAI_API_KEY (notas de voz)': voz.configurada(),
        // Plantillas de Meta para escribir fuera de las 24 h (solo si están puestas, sin mostrar su valor)
        WHATSAPP_PLANTILLA_AVISO: !!String(process.env.WHATSAPP_PLANTILLA_AVISO || '').trim(),
        WHATSAPP_PLANTILLA_REPORTE: !!String(process.env.WHATSAPP_PLANTILLA_REPORTE || '').trim(),
        CRON_SECRET: !!String(process.env.CRON_SECRET || '').trim()
      }
    });
  }
  if (req.method !== 'POST') return res.status(405).send('no');
  if (!process.env.WHATSAPP_TOKEN || !process.env.WHATSAPP_PHONE_ID) { await anotar('llegó un mensaje pero faltan WHATSAPP_TOKEN o WHATSAPP_PHONE_ID'); return res.status(200).json({ ok: false, motivo: 'WhatsApp sin configurar' }); }

  const raw = await crudo(req);
  if (!firmaValida(raw, req.headers['x-hub-signature-256'])) {
    console.error('whatsapp: firma inválida o cuerpo vacío');
    await anotar(raw.length ? 'firma inválida: revisa que WHATSAPP_APP_SECRET sea la clave secreta de esta app' : 'cuerpo vacío al leer el mensaje');
    return res.status(401).send('firma');
  }
  let datos;
  try { datos = JSON.parse(raw.toString('utf8') || '{}'); } catch (e) { return res.status(400).send('json'); }
  const valor = datos.entry && datos.entry[0] && datos.entry[0].changes && datos.entry[0].changes[0] && datos.entry[0].changes[0].value;
  const msg = valor && valor.messages && valor.messages[0];
  if (!msg) {
    // Avisos de Meta sobre lo que mandamos: entregado, leído o fallido (p. ej. fuera de las 24 horas)
    const estados = valor && valor.statuses;
    if (estados && estados.length) {
      try { for (const n of await avisos.procesarEstados(estados)) await anotar(n.paso, n.detalle); }
      catch (e) { console.error('whatsapp: estados', e); await anotar('no se pudo revisar un aviso de entrega', e.message); }
    }
    return res.status(200).json({ ok: true });
  }
  await anotar('llegó mensaje de WhatsApp', 'de ...' + String(msg.from).slice(-4) + ' · tipo ' + msg.type);

  // Meta reintenta si tardamos: no procesar dos veces el mismo mensaje (aunque el reintento llegue al mismo tiempo).
  // crear() solo gana una vez. Los ids de Meta pueden traer "/", que Firestore tomaría como ruta
  if (!(await fb().crear('whatsapp_vistos', String(msg.id).replace(/\//g, '_'), { de: acceso.diez(msg.from), ts: Date.now() }))) return res.status(200).json({ ok: true, repetido: true });

  const usuario = await acceso.porWhatsApp(msg.from);
  if (!usuario) {
    await anotar('número no registrado en el gestor', '...' + String(msg.from).slice(-4) + ' (Pepito → WhatsApp del equipo)');
    await enviar(msg.from, 'Hola, soy Pepito Junior de Maya Autopartes. Este número no está dado de alta en el gestor; pídele a un administrador que lo registre.');
    return res.status(200).json({ ok: true });
  }
  // Checador (Maya Check): ENTRADA, SALIDA y MI ASISTENCIA son comandos fijos, sin IA, para cualquiera del equipo.
  // La hora y la ubicación las revisa el servidor en la página del checador; al terminar le llega aquí su recibo.
  const comando = msg.type === 'text' ? checador.comandoWhatsApp(msg.text && msg.text.body) : '';
  if (comando) {
    await anotar('checador por WhatsApp: ' + comando, '...' + String(msg.from).slice(-4));
    try {
      if (comando === 'asistencia') await enviar(msg.from, await checador.miAsistencia(usuario.uid));
      else await enviar(msg.from, 'Para registrar tu *' + comando + '* abre el checador con tu cuenta y toca el botón:\n' + GESTOR + '/?checar=wa\n\nAl terminar te llega aquí tu recibo con la hora y el folio.');
    } catch (e) {
      console.error('whatsapp: checador', e);
      await enviar(msg.from, 'No pude revisar el checador en este momento. Inténtalo de nuevo en un minuto.');
    }
    return res.status(200).json({ ok: true, checador: comando });
  }
  // "Solo checador": Pepito no le contesta nada del negocio (tampoco lo que hubiera quedado guardado para entregarle)
  if (soloChecador(usuario.rol)) {
    await anotar('número de una cuenta Solo checador', '...' + String(msg.from).slice(-4));
    await enviar(msg.from, 'Hola, soy Pepito Junior de Maya Autopartes. Tu cuenta es solo para el Checador. Escribe *ENTRADA*, *SALIDA* o *MI ASISTENCIA*.');
    return res.status(200).json({ ok: true });
  }
  // Al escribir se abre su ventana de 24 horas: primero se le entrega lo que tenía guardado
  try {
    const n = await avisos.entregarPendientes(acceso.diez(msg.from));
    if (n) await anotar('pendientes entregados', n + ' a ...' + String(msg.from).slice(-4));
  } catch (e) { console.error('whatsapp: pendientes', e); }
  try {
    let texto;
    let adjunto = null;
    let t = null;
    let encabezado = '';
    let imagenes = null;
    let pdfs = null; // PDF que manda la persona (no confundir con el módulo documentos, que arma el PDF de la nota)
    let propuestaDirecta = null;
    let soloFotos = false; // fotos sin ningún texto
    if (msg.type === 'text') {
      t = String(msg.text && msg.text.body || '').trim();
    } else if (msg.type === 'audio' && voz.configurada()) {
      try {
        const dicho = await voz.transcribir(msg.audio && msg.audio.id);
        await anotar('nota de voz transcrita', dicho.slice(0, 120));
        t = dicho;
        encabezado = '🎙️ Entendí: "' + dicho + '"\n\n';
      } catch (e) {
        await anotar('no se pudo transcribir la nota de voz', e.message);
        texto = 'No pude escuchar bien tu nota de voz. ¿Me la mandas otra vez o me lo escribes?';
      }
    } else if (msg.type === 'document' && esXml(msg.document)) {
      // Geraldine Bot: el XML de CONTPAQi se lee aquí mismo y se propone a qué notas ligarlo (sin gastar tokens)
      try {
        if (!facturacion.puedeFacturar(usuario)) throw Object.assign(new Error('Tu rol no puede subir facturas. Pídele a facturación o a dirección que la suban.'), { paraPersona: true });
        const { datos } = await wa.bajarMedia(msg.document.id);
        if (datos.length > 2 * 1024 * 1024) throw new Error('El XML pesa más de 2 MB');
        const cfdi = facturacion.leerCFDI(datos.toString('utf8'), msg.document.filename || 'factura.xml');
        const p = await facturacion.proponer(cfdi, { ia: true });
        await anotar('factura XML recibida', cfdi.serieFolio + ' ' + cfdi.total);
        if (p.repetida) texto = facturacion.textoPropuesta(p);
        else propuestaDirecta = { herramienta: 'ligar_factura', titulo: 'Factura ' + cfdi.serieFolio, args: facturacion.argsDe(p), mensaje: '(factura XML) ' + cfdi.serieFolio + (msg.document.caption ? ' · ' + msg.document.caption : ''), texto: facturacion.textoPropuesta(p) };
      } catch (e) {
        await anotar('no se pudo leer el XML', e.message);
        texto = e.paraPersona ? e.message : 'No pude leer esa factura: ' + e.message + '. Mándame el XML que genera CONTPAQi al timbrar.';
      }
    } else if (msg.type === 'document' && /pdf/i.test((msg.document && msg.document.mime_type) || '') ) {
      // PDF de una factura: Claude lo lee (bloque document) y propone ligarla
      try {
        if (!facturacion.puedeFacturar(usuario)) throw Object.assign(new Error('Tu rol no puede subir facturas. Pídele a facturación o a dirección que la suban.'), { paraPersona: true });
        const { datos } = await wa.bajarMedia(msg.document.id);
        if (datos.length > 4.5 * 1024 * 1024) throw new Error('El PDF pesa más de 4.5 MB');
        pdfs = [{ mime: 'application/pdf', base64: datos.toString('base64'), nombre: msg.document.filename || 'factura.pdf' }];
        t = String(msg.document.caption || '').trim() || 'Te mandé la factura en PDF.';
        await anotar('factura PDF recibida', (msg.document.filename || '') + ' · ' + Math.round(datos.length / 1024) + ' KB');
      } catch (e) {
        await anotar('no se pudo leer el PDF', e.message);
        texto = e.paraPersona ? e.message : 'No pude abrir el PDF: ' + e.message + '. Si puedes, mándame mejor el XML de CONTPAQi.';
      }
    } else if (msg.type === 'image' || (msg.type === 'document' && /^image\//.test((msg.document && msg.document.mime_type) || ''))) {
      // Foto de una nota, lista o factura: Claude la lee y propone la nota (se confirma como siempre)
      const media = msg.image || msg.document;
      try {
        const { datos, mime } = await wa.bajarMedia(media.id);
        if (!/^image\/(jpeg|png|webp|gif)$/.test(mime)) throw new Error('Formato no soportado: ' + mime);
        if (datos.length > 4.5 * 1024 * 1024) throw new Error('La foto pesa más de 4.5 MB');
        imagenes = [{ mime, base64: datos.toString('base64') }];
        const pie = String(media.caption || '').trim();
        soloFotos = !pie;
        t = pie || 'Te mandé esta foto.';
        await anotar('foto recibida', mime + ' · ' + Math.round(datos.length / 1024) + ' KB');
        if (recepcion.puede(usuario)) {
          // Se conserva un rato por si es de una pieza que va a recibir
          let guardada = null;
          let lote = null;
          try {
            guardada = await recepcion.guardarTemporal(usuario, { bytes: datos, mime, texto: pie, enviada: msg.timestamp });
            // La misma foto de la pieza que está esperando el SÍ: se avisa sin volver a revisar todo
            if (guardada.repetida && !pie) {
              const enEspera = ((await fb().obtener('pepito_conversacion', usuario.uid)) || {}).propuesta;
              if (enEspera && recepcion.CON_FOTOS.has(enEspera.herramienta) && (enEspera.args.fotos || []).includes(guardada.clave)) {
                await anotar('foto repetida', 'no se pegó dos veces');
                await enviar(msg.from, '*Nenuquito:* esa foto ya está en la pieza pendiente; no la pego dos veces. Responde *SÍ* para guardarla o manda la foto de la otra unidad.');
                return res.status(200).json({ ok: true, repetida: true });
              }
            }
            if (guardada.clave) {
              await esperaFotos();
              lote = await recepcion.tomarLote(usuario, guardada.clave);
              // Otra foto más nueva (o un texto) ya se encarga de esta: no se contesta dos veces
              if (!lote) return res.status(200).json({ ok: true, agrupada: true });
            }
          } catch (e) { await anotar('no se pudo guardar la foto para la pieza', e.message); }
          if (lote) {
            imagenes = lote.slice(-10).map(pepito.imagenDe);
            const textos = lote.map(f => f.texto).filter(Boolean);
            soloFotos = !textos.length;
            t = textos.join(' · ') || (lote.length > 1 ? 'Te mandé ' + lote.length + ' fotos.' : 'Te mandé esta foto.');
          } else if (guardada && guardada.grande) {
            t += ' (Sistema: esta foto pesa demasiado para guardarla en una pieza. Si es de una pieza, pide que la mande como foto, no como archivo.)';
          }
        }
      } catch (e) {
        await anotar('no se pudo leer la foto', e.message);
        texto = 'No pude abrir tu foto. ¿Me la mandas otra vez como foto, no como archivo (que no pese tanto), o me escribes lo que necesitas?';
      }
    } else {
      texto = msg.type === 'audio' ? 'Todavía no puedo escuchar notas de voz. Escríbeme tu pedido, porfa.' : 'Por ahora entiendo texto, notas de voz, fotos y facturas (XML o PDF).';
    }
    if (propuestaDirecta) {
      const r = await pepito.proponerDirecto(usuario, propuestaDirecta, 'whatsapp');
      texto = r.texto + '\n\nResponde *SÍ* para guardarla o *NO* para cancelar.';
    } else if (t !== null) {
      const conv = await fb().obtener('pepito_conversacion', usuario.uid);
      const corto = t.replace(/[.,!¡¿?\s]+$/g, '').trim();
      const alGrupo = !imagenes && !pdfs && !encabezado ? grupo.textoParaGrupo(t) : null;
      if (alGrupo) {
        // "grupo: ya salió la guía": se reparte tal cual a los demás del grupo, sin pasar por Claude
        try {
          const r = await grupo.mandar(usuario, alGrupo, { canal: 'whatsapp' });
          texto = r.enviado_a.length ? '👥 Listo, se lo mandé al grupo ' + grupo.NOMBRE + ': ' + r.enviado_a.join(', ') + '.' : '👥 Lo guardé en el grupo, pero todavía no hay nadie más en él.';
        } catch (e) { texto = e.noMiembro ? e.message : 'No pude mandarlo al grupo: ' + e.message; }
      } else if (!imagenes && !pdfs && conv && conv.propuesta && (confirma(conv.propuesta, corto) || cancela(conv.propuesta, corto))) {
        const r = await pepito.resolverPropuesta(usuario, conv.propuesta.id, confirma(conv.propuesta, corto), 'whatsapp');
        texto = r.texto + (r.propuesta ? '\n\nResponde *SÍ* para guardarlo o *NO* para cancelar.' : '');
        adjunto = documentos.deCreacion(r.herramienta, r.resultado);
      } else {
        const r = await pepito.conversar(usuario, (encabezado ? '(nota de voz) ' : imagenes ? '(foto) ' : pdfs ? '(factura PDF) ' : '') + t, 'whatsapp', { imagenes, documentos: pdfs, soloFotos: !!imagenes && soloFotos });
        texto = r.texto + (r.propuesta ? '\n\nResponde *SÍ* para guardarlo o *NO* para cancelar.' : '');
      }
      texto = encabezado + texto;
    }
    await enviar(msg.from, texto);
    // Lo que se acaba de guardar llega como PDF adjunto, con el mismo diseño de la app
    if (adjunto) {
      const r = await documentos.mandar(msg.from, adjunto.tipo, adjunto.id, adjunto.folio ? '📄 ' + adjunto.folio : '');
      await anotar(r.ok ? 'PDF enviado' : 'no se pudo adjuntar el PDF', r.ok ? r.archivo : r.error);
    }
  } catch (e) {
    console.error('whatsapp/pepito:', e);
    await anotar('Pepito falló al contestar', e.message);
    await enviar(msg.from, e.limite ? e.message : 'Uy, no pude contestar ahorita. Intenta otra vez en un momento.');
  }
  return res.status(200).json({ ok: true });
};
