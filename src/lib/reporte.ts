/* La forma de un reporte, sin decidir todavía cómo se dibuja.
 *
 * Antes cada pantalla armaba su propio HTML a mano y se lo pasaba a expo-print.
 * En celular funciona bien, pero en el navegador expo-print no devuelve ningún
 * archivo: solo abre el diálogo de impresión. Por eso en la PWA —y sobre todo
 * en iOS— no había nada que compartir, y el usuario quedaba atorado eligiendo
 * "Guardar como PDF" en un menú de impresora.
 *
 * Con los datos separados del dibujo, el mismo reporte se puede sacar de dos
 * formas: en celular como HTML para expo-print, que ya se ve bien y ya
 * comparte; en navegador como PDF de verdad, armado con jsPDF, que sí se puede
 * mandar por WhatsApp.
 */

import { membreteAbajo, membreteArriba, membreteCss, type ClaveEmpresa } from './membreteHtml';

/** Una cifra del encabezado: "Saldo pendiente: $4,673.00". */
export type CifraDeResumen = {
  etiqueta: string;
  valor: string;
  /** Para que un saldo en rojo se lea en rojo. Opcional. */
  color?: string;
};

/* Un bloque con su propio encabezado y su subtotal.
 *
 * Destajo se lee por semana: el renglon suelto no dice nada, lo que se revisa
 * es cuanto se le debe al maestro de esa semana. Sin grupos habria que leer
 * toda la tabla sumando de memoria.
 */
export type GrupoDeReporte = {
  titulo: string;
  filas: (string | number)[][];
  /** El renglon de cierre del grupo, con el mismo numero de celdas. */
  subtotal?: (string | number)[];
};

/* Quién autorizó el documento, para estamparlo al pie.
 *
 * El nombre y el rol vienen congelados de la base, no del perfil de quien
 * imprime: el papel tiene que decir quién firmó ese día aunque hoy esa persona
 * ya no trabaje aquí.
 */
export type FirmaDeReporte = {
  /** El trazo. Ya firmada: el bucket es privado y una url pelona no carga. */
  url?: string | null;
  nombre: string;
  rol?: string | null;
  /** Ya formateada por la pantalla; aquí no se interpreta. */
  fecha: string;
  /** Folio de auditoría, para poder referirse a esta firma en papel. */
  token?: string | null;
  /** "Autorizó", "Recibió de conformidad". */
  concepto?: string;
};

export type Reporte = {
  /** Siempre la constructora. Encabeza la hoja. */
  titulo: string;
  /** Qué es y de qué obra: "Control de maquinaria - Ampliación C2 SPM". */
  subtitulo: string;
  resumen?: CifraDeResumen[];
  columnas: string[];
  /** Tabla plana. Se ignora si vienen grupos. */
  filas: (string | number)[][];
  /** Tabla por bloques. Manda sobre 'filas' cuando existe. */
  grupos?: GrupoDeReporte[];
  /** El renglón de totales, ya armado, con el mismo número de celdas. */
  totales?: (string | number)[];
  /** Con muchas columnas la hoja vertical aprieta las cifras hasta encimarlas. */
  horizontal?: boolean;
  /** Qué columnas son cifras, para alinearlas a la derecha. */
  columnasNumericas?: number[];
  /* En hoja de qué empresa se imprime. Se elige al generarlo, no se guarda
   * con los datos: la misma obra factura por ROCAL o por JD segun de quien
   * sea el contrato. Sin empresa sale la hoja pelona de antes. */
  empresa?: ClaveEmpresa | null;
  /* Sin firma el documento sale igual que siempre: es un pie opcional y los
   * otros reportes no se enteran. */
  firma?: FirmaDeReporte | null;
};

const AZUL = '#2563eb';

const escapar = (valor: string | number) =>
  String(valor ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

/* El reporte dibujado como HTML, que es lo que expo-print imprime en celular.
 *
 * Se escapa todo lo que viene de la base: un concepto con un "<" tecleado por
 * alguien rompía el documento entero, y el PDF salía cortado a la mitad sin
 * ninguna señal de por qué.
 */
export const reporteAHtml = (r: Reporte): string => {
  const fecha = new Date().toLocaleDateString('es-MX', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  /* Mismo trato que en el PDF: con membrete, el titulo es lo que el
   * documento es y no el nombre de la empresa, que ya va arriba. */
  const renglones = r.subtitulo.split('\n');
  const titulo = r.empresa ? renglones.shift() || r.titulo : r.titulo;

  const alaDerecha = new Set(r.columnasNumericas || []);
  const alineacion = (i: number) => (alaDerecha.has(i) ? ' style="text-align:right;"' : '');

  const resumen = (r.resumen || [])
    .map(
      (c) => `
        <div class="col">
          <div class="etiqueta">${escapar(c.etiqueta)}</div>
          <div class="cifra" style="color:${c.color || '#1e293b'}">${escapar(c.valor)}</div>
        </div>`
    )
    .join('');

  const encabezados = r.columnas.map((c) => `<th>${escapar(c)}</th>`).join('');

  const comoFila = (fila: (string | number)[], clase = '') =>
    `<tr${clase ? ` class="${clase}"` : ''}>${fila
      .map((celda, i) => `<td${alineacion(i)}>${escapar(celda)}</td>`)
      .join('')}</tr>`;

  const filas = r.grupos
    ? r.grupos
        .map(
          (g) =>
            `<tr><td class="grupo" colspan="${r.columnas.length}">${escapar(g.titulo)}</td></tr>` +
            g.filas.map((f) => comoFila(f)).join('') +
            (g.subtotal ? comoFila(g.subtotal, 'subtotal') : '')
        )
        .join('')
    : r.filas.map((f) => comoFila(f)).join('');

  /* El pie firmado. La imagen va con 'object-fit: contain' porque el trazo
   * llega recortado y con proporción propia: estirarlo lo deforma, y una firma
   * deformada es justo lo que un papel firmado no puede permitirse. */
  const firma = r.firma
    ? `
      <div class="firma">
        <div class="firma-caja">
          ${r.firma.url ? `<img src="${r.firma.url}" class="firma-trazo" />` : ''}
          <div class="firma-raya"></div>
          <div class="firma-nombre">${escapar(r.firma.nombre)}</div>
          ${r.firma.rol ? `<div class="firma-rol">${escapar(r.firma.rol)}</div>` : ''}
          <div class="firma-rol">${escapar(r.firma.concepto || 'Autorizó')} el ${escapar(r.firma.fecha)}</div>
          ${r.firma.token ? `<div class="firma-folio">FOLIO: ${escapar(r.firma.token)}</div>` : ''}
        </div>
      </div>`
    : '';

  const totales = r.totales
    ? `<tr class="totales">${r.totales
        .map((celda, i) => `<td${alineacion(i)}>${escapar(celda)}</td>`)
        .join('')}</tr>`
    : '';

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <style>
        @page { size: A4 ${r.horizontal ? 'landscape' : 'portrait'}; margin: 15mm; }
        body { font-family: 'Helvetica', sans-serif; padding: 20px; color: #1e293b; font-size: ${r.horizontal ? 10 : 11}px; }
        .encabezado { width: 100%; margin-bottom: 25px; border-bottom: 3px solid ${AZUL}; padding-bottom: 15px; }
        .titulo { color: ${AZUL}; font-size: 20px; font-weight: bold; }
        .resumen { display: flex; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 20px; }
        .col { flex: 1; padding: 10px; text-align: center; border-right: 1px solid #e2e8f0; }
        .col:last-child { border-right: none; }
        .etiqueta { font-size: 9px; text-transform: uppercase; color: #64748B; font-weight: 800; }
        .cifra { font-size: 14px; font-weight: bold; margin-top: 4px; }
        table { width: 100%; border-collapse: collapse; margin-top: 10px; }
        th { background: #0f172a; color: #fff; padding: 6px; text-align: left; font-size: 9px; text-transform: uppercase; }
        td { border: 1px solid #e2e8f0; padding: 6px; }
        .totales { background: #f1f5f9; font-weight: bold; }
        /* Los espacios del titulo se respetan: separan "ENCARGA", el nombre y el
           importe, y sin esto el navegador los junta en un solo renglon apretado. */
        .grupo { background: #e0e7ff; color: #1e3a8a; font-weight: bold; font-size: 10px; white-space: pre; }
        .subtotal { background: #f8fafc; font-weight: bold; color: #475569; }
        /* El bloque de firma no se parte entre dos hojas: una firma con el
           nombre en otra página no vale nada. */
        .firma { margin-top: 30px; page-break-inside: avoid; text-align: right; }
        .firma-caja { display: inline-block; width: 240px; text-align: center; }
        .firma-trazo { height: 70px; max-width: 100%; object-fit: contain; }
        .firma-raya { border-top: 1px solid #0f172a; margin-top: 2px; }
        .firma-nombre { font-size: 11px; font-weight: bold; margin-top: 4px; text-transform: uppercase; }
        .firma-rol { font-size: 9px; color: #64748B; }
        .firma-folio { font-size: 8px; color: #94a3b8; margin-top: 4px; letter-spacing: 0.5px; }
        ${membreteCss(r.empresa)}
      </style>
    </head>
    <body>
      ${membreteArriba(r.empresa)}
      <table class="encabezado">
        <tr>
          <td>
            <div class="titulo">${escapar(titulo)}</div>
            <div style="font-size:12px; color:#475569;">${renglones.map(escapar).join('<br>')}</div>
          </td>
          <td style="text-align:right;">Fecha: ${fecha}</td>
        </tr>
      </table>
      ${resumen ? `<div class="resumen">${resumen}</div>` : ''}
      <table>
        <thead><tr>${encabezados}</tr></thead>
        <tbody>${filas}${totales}</tbody>
      </table>
      ${firma}
      ${membreteAbajo(r.empresa)}
    </body>
    </html>
  `;
};
