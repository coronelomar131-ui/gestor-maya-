// Etiquetas de piezas: SKU grande, descripción, carro, lado, color, estado, fecha y un QR que abre la ficha.
// Se imprimen con el diálogo del navegador (impresora normal o térmica conectada a la computadora).
// El QR usa una librería que solo se descarga al abrir esta ventana; si no carga, la etiqueta sale sin QR.
import { icono } from './iconos.js';

const URL_QR = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
const CLAVE_TAMANO = 'maya.etiqueta.tamano';
// ancho y alto = papel en milímetros. "carta" lleva varias por hoja
export const TAMANOS = [
  { id: '100x50', nombre: '100 × 50 mm', ayuda: 'Térmica, etiqueta mediana', ancho: 100, alto: 50, porHoja: 1 },
  { id: '50x30', nombre: '50 × 30 mm', ayuda: 'Térmica, etiqueta chica', ancho: 50, alto: 30, porHoja: 1 },
  { id: '4x6', nombre: '4 × 6 pulgadas', ayuda: 'Térmica de guías de envío', ancho: 101.6, alto: 152.4, porHoja: 1 },
  { id: 'carta', nombre: 'Hoja carta', ayuda: 'Impresora normal, 10 por hoja', ancho: 215.9, alto: 279.4, porHoja: 10 }
];
export const tamanoDe = id => TAMANOS.find(t => t.id === id) || TAMANOS[0];

const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// "k" (el id de la pieza, aleatorio) deja ver sus datos públicos sin cuenta: api/pieza.js. Con solo el SKU se pide sesión
const ID_PUBLICO = /^(?!__)[A-Za-z0-9_-]{20,64}$/; // el mismo formato que revisa api/pieza.js
export const enlaceDe = (sku, origen, k) => origen + '/?pieza=' + encodeURIComponent(sku) + (k ? '&k=' + encodeURIComponent(k) : '');

export function datosEtiqueta(p, P) {
  const t = P.tipoDe(p.tipoPieza);
  const a = (Array.isArray(p.aplicaciones) && p.aplicaciones[0]) || {};
  const anios = a.anioDesde && a.anioHasta && a.anioDesde !== a.anioHasta ? a.anioDesde + ' al ' + a.anioHasta : (a.anioDesde || a.anioHasta || '');
  const fecha = new Date(p.recibidoEn || Date.now());
  return {
    sku: p.sku || p.codigo || '',
    k: p.sku && ID_PUBLICO.test(p.id || '') ? p.id : '',
    pieza: p.tipoPieza === 'OTR' ? (p.nombreOtra || 'Otra pieza') : (t ? t.nombre : ''),
    descripcion: p.descripcion || '',
    carro: [a.marca || p.marca, a.modelo, anios].filter(Boolean).join(' '),
    anios: String(anios),
    lado: p.lado || '',
    color: p.color || '',
    estado: (P.estadoDe(p.estadoPieza) || {}).clave || '',
    fecha: isNaN(fecha) ? '' : fecha.toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric' })
  };
}

// qr = svg ya generado (o '' si no hay librería)
export function htmlEtiqueta(d, tamano, qr) {
  const clase = tamano === 'carta' ? '100x50' : tamano;
  const estado = d.estado ? '<div class="et-estado"><small>ESTADO</small><b>' + esc(d.estado) + '</b></div>' : '';
  const dato = (n, v) => (v ? '<p class="et-dato"><i>' + n + '</i> ' + esc(v) + '</p>' : '');
  const codigoQr = qr ? '<div class="et-qr">' + qr + '</div>' : '';
  const sku = '<div class="et-sku">' + esc(d.sku) + '</div>';
  // Si el nombre del carro no cabe se recorta el nombre, nunca el año
  const auto = d.anios && d.carro.endsWith(d.anios) ? d.carro.slice(0, -d.anios.length).trim() : d.carro;
  const carro = '<span>' + esc(auto) + '</span>' + (auto === d.carro ? '' : ' <b>' + esc(d.anios) + '</b>');
  if (clase === '50x30') {
    return '<div class="et et-50x30">' + sku +
      '<div class="et-fila"><div class="et-texto"><p class="et-desc' + (d.lado ? ' una' : '') + '">' + esc(d.pieza) + '</p>' + (d.lado ? '<p class="et-posicion">' + esc(d.lado) + '</p>' : '') +
      '<p class="et-carro et-auto">' + carro + '</p><p class="et-dato">' + esc([d.color, d.fecha].filter(Boolean).join(' · ')) + '</p>' + estado + '</div>' + codigoQr + '</div></div>';
  }
  if (clase === '4x6') {
    return '<div class="et et-4x6">' + sku + '<p class="et-desc">' + esc(d.descripcion) + '</p>' +
      dato('Carro', d.carro) + dato('Lado', d.lado) + dato('Color', d.color) +
      '<div class="et-fila">' + estado + codigoQr + '</div><p class="et-fecha">Recibida ' + esc(d.fecha) + ' · Maya Autopartes</p></div>';
  }
  return '<div class="et et-100x50"><div class="et-texto">' + sku + '<p class="et-desc">' + esc(d.descripcion) + '</p>' +
    (d.carro ? '<p class="et-dato et-auto"><i>Carro</i> ' + carro + '</p>' : '') + dato('Lado', d.lado) + dato('Color', d.color) + '<p class="et-fecha">Recibida ' + esc(d.fecha) + '</p></div>' +
    '<div class="et-lado">' + estado + codigoQr + '</div></div>';
}

// Una "página" por etiqueta; en carta, 10 por hoja
export function htmlPaginas(etiquetas, tamano) {
  const t = tamanoDe(tamano);
  const paginas = [];
  for (let i = 0; i < etiquetas.length; i += t.porHoja) paginas.push('<div class="et-pagina et-p-' + t.id + '">' + etiquetas.slice(i, i + t.porHoja).join('') + '</div>');
  return paginas.join('');
}
export const cssPagina = tamano => { const t = tamanoDe(tamano); return '@page { size: ' + t.ancho + 'mm ' + t.alto + 'mm; margin: 0; }'; };

// ── Librería del QR ──
let pidiendoQr = null;
function cargarQr() {
  if (window.qrcode) return Promise.resolve(true);
  if (pidiendoQr) return pidiendoQr;
  pidiendoQr = new Promise(resolver => {
    const s = document.createElement('script');
    const fin = ok => { clearTimeout(reloj); pidiendoQr = null; if (!ok) s.remove(); resolver(ok); };
    const reloj = setTimeout(() => fin(false), 7000);
    s.src = URL_QR;
    s.onload = () => fin(!!window.qrcode);
    s.onerror = () => fin(false);
    document.head.appendChild(s);
  });
  return pidiendoQr;
}
function svgQr(textoQr) {
  if (!window.qrcode) return '';
  try {
    const q = window.qrcode(0, 'M');
    q.addData(textoQr);
    q.make();
    return q.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
  } catch (e) { console.warn('QR:', e); return ''; }
}

// ── Ventana de impresión ──
let ventana = null;
function crearVentana() {
  const v = document.createElement('div');
  v.className = 'modal-overlay rec-etq';
  v.id = 'rec-m-etiquetas';
  v.innerHTML = '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="rec-etq-t" style="max-width:760px">' +
    '<div class="modal-head"><h3 id="rec-etq-t">Imprimir etiquetas</h3><button type="button" class="modal-close" aria-label="Cerrar">×</button></div>' +
    '<div class="modal-body"></div><div class="modal-footer"></div></div>';
  document.body.appendChild(v);
  v.addEventListener('click', e => { if (e.target === v || e.target.closest('.modal-close, [data-cerrar]')) window.closeModal(v.id); });
  // Al cerrar se quita la hoja de impresión: Ctrl+P en otra pantalla imprime lo de siempre
  new MutationObserver(() => { if (!v.classList.contains('open')) quitarHoja(); }).observe(v, { attributes: true, attributeFilter: ['class'] });
  return v;
}
function quitarHoja() {
  ['rec-impresion', 'rec-impresion-css'].forEach(id => { const e = document.getElementById(id); if (e) e.remove(); });
  document.body.classList.remove('rec-imprimiendo');
}
function ponerHoja(paginas, tamano) {
  quitarHoja();
  const estilo = document.createElement('style');
  estilo.id = 'rec-impresion-css';
  estilo.textContent = cssPagina(tamano);
  document.head.appendChild(estilo);
  const hoja = document.createElement('div');
  hoja.id = 'rec-impresion';
  hoja.innerHTML = paginas;
  document.body.appendChild(hoja);
  document.body.classList.add('rec-imprimiendo');
}

// piezas: productos con SKU. alConfirmar(ids): se llama solo si la persona dice que sí salieron.
export function abrirImpresion(piezas, { alConfirmar } = {}) {
  const P = window.mayaPiezas;
  const lista = piezas.filter(p => p && (p.sku || p.codigo));
  if (!lista.length) return window.toast('No hay etiquetas que imprimir', 'info');
  ventana = ventana || crearVentana();
  const cuerpo = ventana.querySelector('.modal-body'), pie = ventana.querySelector('.modal-footer');
  let guardado = null;
  try { guardado = localStorage.getItem(CLAVE_TAMANO); } catch (e) { /* modo privado */ }
  let tamano = tamanoDe(guardado).id;
  let listoQr = false, fallo = false;
  const turno = ventana.turno = (ventana.turno || 0) + 1;
  cuerpo.innerHTML = '<p class="rec-etq-cuantas"></p>' +
    '<div class="rec-tamanos" role="group" aria-label="Tamaño de la etiqueta">' + TAMANOS.map(t => '<button type="button" data-tam="' + t.id + '"><b>' + t.nombre + '</b><small>' + t.ayuda + '</small></button>').join('') + '</div>' +
    '<p class="rec-etq-aviso" role="status" hidden></p>' +
    '<div class="rec-etq-vista" aria-label="Así se va a ver"></div>' +
    '<p class="rec-etq-nota">En la ventana de impresión elige tu impresora, el mismo tamaño de papel, márgenes "Ninguno" y escala 100%.</p>';
  pie.innerHTML = '<div class="rec-etq-confirmar" hidden><p>¿Salieron bien las etiquetas?</p><button type="button" class="btn btn-secondary" data-cerrar>Todavía no</button>' +
    '<button type="button" class="btn btn-primary" data-etq="listas">Sí, ya están impresas</button></div>' +
    '<div class="rec-etq-botones"><button type="button" class="btn btn-secondary" data-cerrar>Cerrar</button><button type="button" class="btn btn-primary" data-etq="imprimir">' + icono('printer', 18) + '<span>Imprimir</span></button></div>';
  const boton = pie.querySelector('[data-etq="imprimir"]'), aviso = cuerpo.querySelector('.rec-etq-aviso'), vista = cuerpo.querySelector('.rec-etq-vista');
  const confirmar = pie.querySelector('.rec-etq-confirmar'), botones = pie.querySelector('.rec-etq-botones');

  function pintar() {
    if (ventana.turno !== turno) return;
    const t = tamanoDe(tamano);
    cuerpo.querySelectorAll('[data-tam]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tam === tamano));
    const hojas = Math.ceil(lista.length / t.porHoja);
    cuerpo.querySelector('.rec-etq-cuantas').textContent = lista.length + (lista.length === 1 ? ' etiqueta' : ' etiquetas') + (t.porHoja > 1 ? ' en ' + hojas + (hojas === 1 ? ' hoja' : ' hojas') : '');
    boton.disabled = !listoQr;
    boton.querySelector('span').textContent = listoQr ? 'Imprimir' : 'Preparando…';
    aviso.hidden = !(listoQr && fallo);
    if (fallo) aviso.textContent = 'No se pudo cargar el código QR (revisa el internet). La etiqueta sale sin QR; el SKU se lee igual. Cierra y vuelve a abrir para intentar otra vez.';
    if (!listoQr) { vista.innerHTML = '<p class="rec-suave">Preparando la etiqueta…</p>'; return quitarHoja(); }
    const paginas = htmlPaginas(lista.map(p => { const d = datosEtiqueta(p, P); return htmlEtiqueta(d, tamano, svgQr(enlaceDe(d.sku, location.origin, d.k))); }), tamano);
    ponerHoja(paginas, tamano);
    vista.innerHTML = '<div class="rec-etq-hojas">' + paginas + '</div>';
    escalar();
  }
  // La vista previa es la etiqueta real, reducida para que quepa en la pantalla
  function escalar() {
    const hojas = vista.querySelector('.rec-etq-hojas');
    if (!hojas || !vista.clientWidth) return;
    const ancho = tamanoDe(tamano).ancho * 96 / 25.4;
    hojas.style.zoom = Math.min(tamano === 'carta' ? 1 : 1.6, (vista.clientWidth - 20) / ancho);
  }
  cuerpo.onclick = e => {
    const b = e.target.closest('[data-tam]');
    if (!b) return;
    tamano = b.dataset.tam;
    try { localStorage.setItem(CLAVE_TAMANO, tamano); } catch (x) { /* modo privado */ }
    confirmar.hidden = true;
    botones.hidden = false;
    pintar();
  };
  pie.onclick = async e => {
    const b = e.target.closest('[data-etq]');
    if (!b) return;
    if (b.dataset.etq === 'imprimir') {
      confirmar.hidden = !alConfirmar;
      b.querySelector('span').textContent = 'Imprimir otra vez';
      window.print();
      return;
    }
    if (b.disabled) return;
    b.disabled = true;
    try {
      await alConfirmar(lista.map(p => p.id));
      window.closeModal(ventana.id);
    } catch (x) {
      console.warn('Etiquetas:', x);
      window.toast(/permission|insufficient/i.test((x.code || '') + x.message) ? 'No tienes permiso para marcarlas como impresas' : 'No se pudo marcar como impresas. Revisa tu internet.', 'error');
    } finally { b.disabled = false; }
  };
  window.openModal(ventana.id);
  pintar();
  requestAnimationFrame(escalar);
  setTimeout(escalar, 350);
  cargarQr().then(ok => { listoQr = true; fallo = !ok; pintar(); });
}
