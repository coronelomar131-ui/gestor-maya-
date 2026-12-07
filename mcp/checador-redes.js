// Checador: reconoce las salidas a internet que "esconden" desde dónde está el aparato (Relay privado de iCloud y VPN
// montadas sobre las mismas empresas). Una dirección así la comparte mucha gente y cambia sola: nunca sirve como wifi de
// una oficina. La lista es corta a propósito: son bloques de empresas que reparten contenido (Akamai, Cloudflare, Fastly),
// no de proveedores de internet de casa o de celular, así que no bloquea internet mexicano normal.
// Cómo se revisó (dic 2026): quién es dueño de cada bloque, en los registros de ARIN y RIPE; que Apple los use como
// salida, en una copia de terceros de su lista (https://mask-api.icloud.com/egress-ip-ranges.csv). No cubre otras VPN.
const RANGOS = [
  '172.224.0.0/12', // Akamai
  '104.28.0.0/16', // Cloudflare (Relay privado y WARP / 1.1.1.1)
  '140.248.0.0/17', // Fastly
  '146.75.128.0/17', // Fastly
  '2a02:26f7::/32', // Akamai
  '2606:54c0::/28', // Cloudflare
  '2a09:bac0::/32', '2a09:bac2::/32', '2a09:bac3::/32', // Cloudflare WARP
  '2a04:4e41::/32' // Fastly
];

// La dirección como número (null si no se entiende)
function numeroDe(ip) {
  const s = String(ip || '').trim().toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '').replace(/%.*$/, '');
  if (!s.includes(':')) {
    const p = s.split('.');
    if (p.length !== 4 || !p.every(x => /^\d{1,3}$/.test(x) && Number(x) < 256)) return null;
    return { bits: 32, n: p.reduce((a, x) => (a << 8n) | BigInt(x), 0n) };
  }
  const partes = s.split('::');
  if (partes.length > 2) return null;
  const ini = partes[0] ? partes[0].split(':') : [], fin = partes[1] ? partes[1].split(':') : [];
  const faltan = 8 - ini.length - fin.length;
  if (partes.length === 2 ? faltan < 1 : faltan !== 0) return null;
  const todo = ini.concat(Array(partes.length === 2 ? faltan : 0).fill('0'), fin);
  if (!todo.every(x => /^[0-9a-f]{1,4}$/.test(x))) return null;
  return { bits: 128, n: todo.reduce((a, x) => (a << 16n) | BigInt('0x' + x), 0n) };
}
const BLOQUES = RANGOS.map(r => {
  const [ip, largo] = r.split('/'), x = numeroDe(ip), corre = BigInt(x.bits - Number(largo));
  return { bits: x.bits, corre, n: x.n >> corre };
});
function esRetransmision(ip) {
  const x = numeroDe(ip);
  return !!x && BLOQUES.some(b => b.bits === x.bits && (x.n >> b.corre) === b.n);
}

module.exports = { RANGOS, esRetransmision };
