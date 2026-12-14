/* Requisición de materiales: vista de muestra.
 *
 * Esto NO guarda nada. Es la pantalla del boceto, armada con datos inventados
 * para poder verla en el teléfono y decidir qué cambia antes de programarla
 * de verdad: no toca Supabase, no tiene bandeja de salida y no hay tabla
 * detrás.
 *
 * El letrero de arriba lo dice, y cualquier botón que normalmente guardaría
 * avisa en vez de hacerlo. Es a propósito: una pantalla que se ve terminada
 * invita a capturar en ella, y lo capturado aquí se perdería sin dejar rastro.
 *
 * El formato sale de la requisición semanal que ya mandan los jueves: una
 * lista por obra y por proveedor, con semana, fecha de entrega y renglones de
 * descripción, cantidad y unidad.
 */

import { Feather } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { pedirEmpresa } from '../components/SelectorEmpresa';
import { useProject } from '../context/ProjectContext';
import Almacen from '../lib/almacen';
import { Aviso } from '../lib/aviso';
import { EMPRESAS } from '../lib/membretes';
import { regresar } from '../lib/navegar';

/* Los estados por los que pasa una lista. El color es el mismo criterio que
 * en el resto de la app: ámbar lo que espera a alguien, verde lo cerrado. */
const ESTADOS = {
  cotizar: { etiqueta: 'Por cotizar', color: '#B45309', fondo: '#FEF3C7' },
  cotizada: { etiqueta: 'Cotizada', color: '#1D4ED8', fondo: '#DBEAFE' },
  camino: { etiqueta: 'En camino', color: '#1D4ED8', fondo: '#DBEAFE' },
  medias: { etiqueta: 'A medias', color: '#B45309', fondo: '#FEF3C7' },
  cerrada: { etiqueta: 'Cerrada', color: '#047857', fondo: '#D1FAE5' },
} as const;

type Estado = keyof typeof ESTADOS;

type Renglon = {
  descripcion: string;
  cantidad: number;
  unidad: string;
  recibido?: number;
};

type Lista = {
  id: string;
  lista: string;
  semana: string;
  entrega: string;
  solicitante: string;
  estado: Estado;
  renglones: Renglon[];
  cotizaciones?: { proveedor: string; renglones: string; total: string; mejor?: boolean }[];
};

/* Datos de muestra. Salen de la requisición de Ferretería del 7 al 12 de
 * diciembre, para que se reconozca el papel que ya usan. */
const MUESTRA: Lista[] = [
  {
    id: 'r1',
    lista: 'Ferretería',
    semana: '7 al 12 de diciembre de 2026',
    entrega: '7 de diciembre de 2026',
    solicitante: 'Arq. Gabriel',
    estado: 'cotizar',
    renglones: [
      { descripcion: 'Registro telefónico de 56 × 56 × 13 cm, en lámina calibre 16 USG', cantidad: 2, unidad: 'pza' },
      { descripcion: 'Condulet tipo LB de 1"', cantidad: 6, unidad: 'pza' },
      { descripcion: 'Caja metálica galvanizada para 1"', cantidad: 40, unidad: 'pza' },
      { descripcion: 'Caja metálica galvanizada de 2"', cantidad: 30, unidad: 'pza' },
      { descripcion: 'Conector conduit de 1"', cantidad: 30, unidad: 'pza' },
      { descripcion: 'Conector conduit de 2"', cantidad: 40, unidad: 'pza' },
      { descripcion: 'Cople conduit de 1"', cantidad: 30, unidad: 'pza' },
      { descripcion: 'Cople conduit de 2"', cantidad: 60, unidad: 'pza' },
      { descripcion: 'Centro de carga de 8 ventanas, para empotrar', cantidad: 2, unidad: 'pza' },
    ],
  },
  {
    id: 'r2',
    lista: 'Cemento y agregados',
    semana: '7 al 12 de diciembre de 2026',
    entrega: '8 de diciembre de 2026',
    solicitante: 'Arq. Gabriel',
    estado: 'cotizada',
    renglones: [
      { descripcion: 'Cemento gris CPC 30R, bulto de 50 kg', cantidad: 60, unidad: 'bulto' },
      { descripcion: 'Arena de río cribada', cantidad: 8, unidad: 'm³' },
      { descripcion: 'Grava de 3/4"', cantidad: 6, unidad: 'm³' },
    ],
    cotizaciones: [
      { proveedor: 'Materiales del Centro', renglones: '3 de 3', total: '$18,240.00', mejor: true },
      { proveedor: 'Agregados San Pablo', renglones: '3 de 3', total: '$19,015.00' },
      { proveedor: 'La Bodega', renglones: '2 de 3', total: '$12,870.00' },
    ],
  },
  {
    id: 'r3',
    lista: 'Ferretería',
    semana: '30 de noviembre al 5 de diciembre de 2026',
    entrega: '1 de diciembre de 2026',
    solicitante: 'Arq. Gabriel',
    estado: 'medias',
    renglones: [
      { descripcion: 'Caja metálica galvanizada para 1"', cantidad: 40, unidad: 'pza', recibido: 40 },
      { descripcion: 'Cople conduit de 2"', cantidad: 60, unidad: 'pza', recibido: 36 },
      { descripcion: 'Abrazadera uña de 2"', cantidad: 50, unidad: 'pza', recibido: 50 },
    ],
    cotizaciones: [{ proveedor: 'Ferretería La Central', renglones: '3 de 3', total: '$6,410.00', mejor: true }],
  },
  {
    id: 'r4',
    lista: 'Eléctrico',
    semana: '23 al 28 de noviembre de 2026',
    entrega: '24 de noviembre de 2026',
    solicitante: 'Ing. Santiago',
    estado: 'cerrada',
    renglones: [
      { descripcion: 'Cable THW calibre 12, rollo de 100 m', cantidad: 4, unidad: 'rollo', recibido: 4 },
      { descripcion: 'Apagador sencillo', cantidad: 25, unidad: 'pza', recibido: 25 },
    ],
    cotizaciones: [{ proveedor: 'Electro Industrial', renglones: '2 de 2', total: '$12,410.00', mejor: true }],
  },
];

const FILTROS = [
  { clave: 'todas', etiqueta: 'Todas' },
  { clave: 'cotizar', etiqueta: 'Por cotizar' },
  { clave: 'camino', etiqueta: 'En camino' },
  { clave: 'cerrada', etiqueta: 'Cerradas' },
] as const;

/* Con las que se arranca. Las que agregue el usuario se suman a estas y se
 * quedan guardadas en el telefono, para no volver a escribirlas cada vez.
 * Son solo nombres: no es informacion de obra, asi que vivir aqui basta. */
const LISTAS_DE_FABRICA = ['Ferretería', 'Cemento y agregados', 'Acero', 'Eléctrico'];
const LLAVE_LISTAS = '@listas_requisicion';

export default function RequisicionesScreen() {
  const { activeProject } = useProject();

  const [filtro, setFiltro] = useState<string>('todas');
  const [abierta, setAbierta] = useState<Lista | null>(null);
  const [nueva, setNueva] = useState(false);

  // Campos del formulario nuevo. Viven aquí y se van al cerrar: no se suben.
  const [listas, setListas] = useState<string[]>(LISTAS_DE_FABRICA);
  const [listaElegida, setListaElegida] = useState(LISTAS_DE_FABRICA[0]);
  const [entrega, setEntrega] = useState('');
  const [observaciones, setObservaciones] = useState('');

  // El cuadro para bautizar una lista nueva.
  const [nombrando, setNombrando] = useState(false);
  const [nombreNuevo, setNombreNuevo] = useState('');

  /* Las listas propias se leen al abrir la pantalla. Si no hay nada guardado,
   * quedan las de fábrica. */
  useEffect(() => {
    Almacen.getItem(LLAVE_LISTAS)
      .then((guardado) => {
        if (!guardado) return;
        const propias = JSON.parse(guardado);
        if (Array.isArray(propias) && propias.length) {
          setListas([...LISTAS_DE_FABRICA, ...propias.filter((n: string) => !LISTAS_DE_FABRICA.includes(n))]);
        }
      })
      .catch(() => {});
  }, []);

  const guardarLista = async () => {
    const nombre = nombreNuevo.trim();
    if (!nombre) return;

    // Si ya existe, se elige la que hay en vez de duplicarla.
    const yaEsta = listas.find((n) => n.toLowerCase() === nombre.toLowerCase());
    if (yaEsta) {
      setListaElegida(yaEsta);
      setNombrando(false);
      setNombreNuevo('');
      return;
    }

    const actualizadas = [...listas, nombre];
    setListas(actualizadas);
    setListaElegida(nombre);
    setNombrando(false);
    setNombreNuevo('');

    try {
      const propias = actualizadas.filter((n) => !LISTAS_DE_FABRICA.includes(n));
      await Almacen.setItem(LLAVE_LISTAS, JSON.stringify(propias));
    } catch {
      // Que no se guarde el nombre no debe tumbar la captura.
    }
  };

  const deMuestra = () =>
    Aviso.alert(
      'Vista de muestra',
      'Esta pantalla todavía no guarda nada. Es el boceto del módulo para verlo en el teléfono y decidir qué cambia antes de programarlo.'
    );

  /* El papel sale en hoja de ROCAL o de JD, igual que los otros siete
   * documentos: se usa el mismo cuadro con los dos logos, no uno nuevo. */
  const generarPdf = async () => {
    const empresa = await pedirEmpresa();
    if (!empresa) return;

    Aviso.alert(
      'Vista de muestra',
      `Aquí saldría la requisición en hoja de ${EMPRESAS[empresa].etiqueta}, lista para compartir al grupo. Todavía no se genera el archivo.`
    );
  };

  const visibles = MUESTRA.filter((l) => {
    if (filtro === 'todas') return true;
    if (filtro === 'camino') return l.estado === 'cotizada' || l.estado === 'medias';
    return l.estado === filtro;
  });

  const faltantes = (l: Lista) =>
    l.renglones.filter((r) => (r.recibido ?? 0) < r.cantidad).length;

  return (
    <View style={estilos.contenedor}>
      <View style={estilos.encabezado}>
        <View style={estilos.filaSuperior}>
          <TouchableOpacity onPress={() => regresar()} style={{ padding: 4, marginLeft: -4 }}>
            <Feather name="chevron-left" size={28} color="#FFF" />
          </TouchableOpacity>
          <Text style={estilos.rotulo}>REQUISICIONES</Text>
          <View style={{ width: 28 }} />
        </View>
        <View style={{ alignItems: 'center', marginTop: 5 }}>
          <Text style={estilos.titulo}>Requisición de materiales</Text>
          {activeProject?.name ? <Text style={estilos.obra}>📍 {activeProject.name}</Text> : null}
        </View>
      </View>

      {/* Que quede dicho desde el primer segundo, no hasta que alguien
          intente guardar y pierda lo que escribió. */}
      <View style={estilos.letrero}>
        <Feather name="eye" size={14} color="#B45309" />
        <Text style={estilos.letreroTexto}>
          Vista de muestra con datos inventados. Todavía no guarda nada.
        </Text>
      </View>

      <View style={estilos.filtros}>
        {FILTROS.map((f) => (
          <TouchableOpacity
            key={f.clave}
            style={[estilos.filtro, filtro === f.clave && estilos.filtroActivo]}
            onPress={() => setFiltro(f.clave)}
          >
            <Text style={[estilos.filtroTexto, filtro === f.clave && estilos.filtroTextoActivo]}>
              {f.etiqueta}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 6, paddingBottom: 40 }}>
        {visibles.map((l) => {
          const estado = ESTADOS[l.estado];
          const pendientes = faltantes(l);
          return (
            <TouchableOpacity key={l.id} style={estilos.tarjeta} onPress={() => setAbierta(l)} activeOpacity={0.7}>
              <View style={estilos.tarjetaFila}>
                <Text style={estilos.tarjetaTitulo}>{l.lista}</Text>
                <View style={[estilos.sello, { backgroundColor: estado.fondo }]}>
                  <Text style={[estilos.selloTexto, { color: estado.color }]}>{estado.etiqueta}</Text>
                </View>
              </View>

              <Text style={estilos.tarjetaSemana}>Semana del {l.semana}</Text>

              <View style={estilos.tarjetaPie}>
                <View style={estilos.dato}>
                  <Feather name="list" size={12} color="#64748B" />
                  <Text style={estilos.datoTexto}>{l.renglones.length} renglones</Text>
                </View>

                {l.cotizaciones?.length ? (
                  <View style={estilos.dato}>
                    <Feather name="tag" size={12} color="#64748B" />
                    <Text style={estilos.datoTexto}>
                      {l.cotizaciones.length} cotización{l.cotizaciones.length > 1 ? 'es' : ''}
                    </Text>
                  </View>
                ) : null}

                {l.estado === 'medias' ? (
                  <View style={estilos.dato}>
                    <Feather name="alert-circle" size={12} color="#B45309" />
                    <Text style={[estilos.datoTexto, { color: '#B45309' }]}>
                      faltan {pendientes}
                    </Text>
                  </View>
                ) : null}
              </View>
            </TouchableOpacity>
          );
        })}

        {visibles.length === 0 ? (
          <Text style={estilos.vacio}>No hay listas con ese filtro.</Text>
        ) : null}

        <TouchableOpacity style={estilos.botonNueva} onPress={() => setNueva(true)}>
          <Feather name="plus-circle" size={18} color="#FFF" />
          <Text style={estilos.botonNuevaTexto}>Nueva lista semanal</Text>
        </TouchableOpacity>
      </ScrollView>

      {/* ---------- El detalle de una lista ---------- */}
      <Modal visible={!!abierta} animationType="slide" transparent onRequestClose={() => setAbierta(null)}>
        <View style={estilos.fondo}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setAbierta(null)} />
          <View style={estilos.hoja}>
            <ScrollView showsVerticalScrollIndicator={false}>
              {abierta ? (
                <>
                  <Text style={estilos.hojaTitulo}>{abierta.lista}</Text>
                  <Text style={estilos.hojaSub}>Semana del {abierta.semana}</Text>

                  <View style={estilos.datosCaja}>
                    <Text style={estilos.datoLinea}>
                      <Text style={estilos.datoEtiqueta}>Entregar en obra: </Text>
                      {abierta.entrega}
                    </Text>
                    <Text style={estilos.datoLinea}>
                      <Text style={estilos.datoEtiqueta}>Solicitante: </Text>
                      {abierta.solicitante}
                    </Text>
                  </View>

                  <Text style={estilos.seccion}>Renglones</Text>
                  {abierta.renglones.map((r, i) => {
                    const falta = (r.recibido ?? 0) < r.cantidad;
                    return (
                      <View key={i} style={estilos.renglon}>
                        <Text style={estilos.renglonNo}>{i + 1}</Text>
                        <View style={{ flex: 1 }}>
                          <Text style={estilos.renglonTexto}>{r.descripcion}</Text>
                          {r.recibido !== undefined ? (
                            <Text style={[estilos.renglonRecibido, falta && { color: '#B45309' }]}>
                              {falta
                                ? `Llegaron ${r.recibido} de ${r.cantidad} · faltan ${r.cantidad - r.recibido}`
                                : 'Completo'}
                            </Text>
                          ) : null}
                        </View>
                        <Text style={estilos.renglonCantidad}>
                          {r.cantidad} {r.unidad}
                        </Text>
                      </View>
                    );
                  })}

                  {abierta.cotizaciones?.length ? (
                    <>
                      <Text style={estilos.seccion}>Cotizaciones</Text>
                      {abierta.cotizaciones.map((c, i) => (
                        <View key={i} style={[estilos.cotiza, c.mejor && estilos.cotizaMejor]}>
                          <View style={{ flex: 1 }}>
                            <Text style={estilos.cotizaProveedor}>{c.proveedor}</Text>
                            <Text style={estilos.cotizaRenglones}>{c.renglones} renglones</Text>
                          </View>
                          <View style={{ alignItems: 'flex-end' }}>
                            <Text style={estilos.cotizaTotal}>{c.total}</Text>
                            {c.mejor ? <Text style={estilos.cotizaSello}>ELEGIDA</Text> : null}
                          </View>
                        </View>
                      ))}
                    </>
                  ) : null}

                  <TouchableOpacity style={estilos.accion} onPress={generarPdf}>
                    <Feather name="file-text" size={15} color="#FFF" />
                    <Text style={estilos.accionTexto}>Generar PDF y compartir</Text>
                  </TouchableOpacity>

                  <TouchableOpacity style={[estilos.accion, estilos.accionHueca]} onPress={deMuestra}>
                    <Feather name="tag" size={15} color="#2563EB" />
                    <Text style={[estilos.accionTexto, { color: '#2563EB' }]}>Capturar cotización</Text>
                  </TouchableOpacity>

                  <TouchableOpacity style={[estilos.accion, estilos.accionHueca]} onPress={deMuestra}>
                    <Feather name="package" size={15} color="#2563EB" />
                    <Text style={[estilos.accionTexto, { color: '#2563EB' }]}>Recibir en obra</Text>
                  </TouchableOpacity>

                  <TouchableOpacity style={estilos.cerrar} onPress={() => setAbierta(null)}>
                    <Text style={estilos.cerrarTexto}>Cerrar</Text>
                  </TouchableOpacity>
                </>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* ---------- Bautizar una lista ---------- */}
      <Modal visible={nombrando} transparent animationType="fade" onRequestClose={() => setNombrando(false)}>
        <Pressable style={estilos.fondo} onPress={() => setNombrando(false)}>
          <Pressable style={estilos.cuadrito}>
            <Text style={estilos.hojaTitulo}>Nueva lista</Text>
            <Text style={estilos.hojaSub}>
              Queda guardada en este teléfono y aparece la próxima vez.
            </Text>

            <TextInput
              style={estilos.campo}
              placeholder="Ej. Plomería, Pintura, Herrería"
              placeholderTextColor="#94A3B8"
              value={nombreNuevo}
              onChangeText={setNombreNuevo}
              autoFocus
            />

            <TouchableOpacity style={estilos.accion} onPress={guardarLista}>
              <Text style={estilos.accionTexto}>Agregar</Text>
            </TouchableOpacity>

            <TouchableOpacity style={estilos.cerrar} onPress={() => setNombrando(false)}>
              <Text style={estilos.cerrarTexto}>Cancelar</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>

      {/* ---------- La lista nueva ---------- */}
      <Modal visible={nueva} animationType="slide" transparent onRequestClose={() => setNueva(false)}>
        <View style={estilos.fondo}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setNueva(false)} />
          <View style={estilos.hoja}>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <Text style={estilos.hojaTitulo}>Nueva lista semanal</Text>

              <Text style={estilos.etiqueta}>Lista</Text>
              <View style={estilos.chips}>
                {listas.map((n) => (
                  <TouchableOpacity
                    key={n}
                    style={[estilos.chip, listaElegida === n && estilos.chipActivo]}
                    onPress={() => setListaElegida(n)}
                  >
                    <Text style={[estilos.chipTexto, listaElegida === n && estilos.chipTextoActivo]}>{n}</Text>
                  </TouchableOpacity>
                ))}

                {/* La que falte se agrega aquí y queda para la próxima. */}
                <TouchableOpacity style={estilos.chipOtra} onPress={() => setNombrando(true)}>
                  <Feather name="plus" size={13} color="#2563EB" />
                  <Text style={estilos.chipOtraTexto}>Otra</Text>
                </TouchableOpacity>
              </View>

              <Text style={estilos.etiqueta}>Semana</Text>
              <View style={estilos.campoFijo}>
                <Text style={estilos.campoFijoTexto}>14 al 19 de diciembre de 2026</Text>
                <Feather name="calendar" size={15} color="#64748B" />
              </View>

              <Text style={estilos.etiqueta}>Entregar en obra el</Text>
              <TextInput
                style={estilos.campo}
                placeholder="Ej. 18 de diciembre"
                placeholderTextColor="#94A3B8"
                value={entrega}
                onChangeText={setEntrega}
              />

              <Text style={estilos.etiqueta}>Solicitante</Text>
              <View style={estilos.campoFijo}>
                <Text style={estilos.campoFijoTexto}>Se guarda solo, con tu nombre</Text>
              </View>

              <Text style={estilos.etiqueta}>Renglones</Text>
              <TouchableOpacity style={estilos.agregarRenglon} onPress={deMuestra}>
                <Feather name="plus" size={15} color="#2563EB" />
                <Text style={estilos.agregarRenglonTexto}>Agregar renglón</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={estilos.agregarRenglon}
                onPress={() =>
                  Aviso.alert(
                    'Copiar la semana pasada',
                    `Traería los renglones de la última lista de ${listaElegida} de esta obra, con sus descripciones y unidades, para solo ajustar cantidades. Todavía no lo hace.`
                  )
                }
              >
                <Feather name="copy" size={15} color="#2563EB" />
                <Text style={estilos.agregarRenglonTexto}>Copiar la de la semana pasada</Text>
              </TouchableOpacity>

              <Text style={estilos.etiqueta}>Observaciones</Text>
              <TextInput
                style={[estilos.campo, { height: 80, textAlignVertical: 'top' }]}
                placeholder="Lo que no cabe en los renglones"
                placeholderTextColor="#94A3B8"
                value={observaciones}
                onChangeText={setObservaciones}
                multiline
              />

              <TouchableOpacity style={estilos.accion} onPress={generarPdf}>
                <Feather name="file-text" size={15} color="#FFF" />
                <Text style={estilos.accionTexto}>Generar PDF y compartir</Text>
              </TouchableOpacity>

              <TouchableOpacity style={estilos.cerrar} onPress={() => setNueva(false)}>
                <Text style={estilos.cerrarTexto}>Cerrar</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const estilos = StyleSheet.create({
  contenedor: { flex: 1, backgroundColor: '#F8FAFC' },
  encabezado: {
    backgroundColor: '#2563EB',
    paddingTop: 60,
    paddingBottom: 22,
    paddingHorizontal: 20,
    borderBottomLeftRadius: 20,
    borderBottomRightRadius: 20,
  },
  filaSuperior: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  rotulo: { color: 'rgba(255,255,255,0.8)', fontSize: 13, fontWeight: '700', letterSpacing: 1 },
  titulo: { color: '#FFF', fontSize: 21, fontWeight: 'bold' },
  obra: { color: 'rgba(255,255,255,0.8)', fontSize: 12, marginTop: 4, fontWeight: '600' },

  letrero: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: '#FEF3C7',
    marginHorizontal: 16,
    marginTop: 14,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 10,
  },
  letreroTexto: { color: '#92400E', fontSize: 12, fontWeight: '600', flex: 1 },

  filtros: { flexDirection: 'row', gap: 7, paddingHorizontal: 16, paddingTop: 14, flexWrap: 'wrap' },
  filtro: {
    paddingVertical: 6,
    paddingHorizontal: 13,
    borderRadius: 20,
    backgroundColor: '#FFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  filtroActivo: { backgroundColor: '#2563EB', borderColor: '#2563EB' },
  filtroTexto: { fontSize: 12.5, fontWeight: '700', color: '#64748B' },
  filtroTextoActivo: { color: '#FFF' },

  tarjeta: {
    backgroundColor: '#FFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  tarjetaFila: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  tarjetaTitulo: { flex: 1, fontSize: 16, fontWeight: 'bold', color: '#0F172A' },
  sello: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  selloTexto: { fontSize: 11, fontWeight: 'bold' },
  tarjetaSemana: { fontSize: 13, color: '#475569', marginTop: 5 },
  tarjetaPie: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 10 },
  dato: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  datoTexto: { fontSize: 12, color: '#64748B' },
  vacio: { textAlign: 'center', color: '#94A3B8', fontSize: 13, marginVertical: 24 },

  botonNueva: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#2563EB',
    paddingVertical: 13,
    borderRadius: 12,
    marginTop: 8,
  },
  botonNuevaTexto: { color: '#FFF', fontSize: 14, fontWeight: 'bold' },

  fondo: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)', justifyContent: 'center', padding: 18 },
  hoja: { backgroundColor: '#FFF', borderRadius: 22, padding: 20, maxHeight: '88%' },
  hojaTitulo: { fontSize: 19, fontWeight: 'bold', color: '#0F172A' },
  hojaSub: { fontSize: 13, color: '#64748B', marginTop: 3, marginBottom: 14 },

  datosCaja: { backgroundColor: '#F8FAFC', borderRadius: 12, padding: 12, gap: 4 },
  datoLinea: { fontSize: 13, color: '#334155' },
  datoEtiqueta: { fontWeight: '700', color: '#475569' },

  seccion: { fontSize: 12, fontWeight: '800', color: '#64748B', letterSpacing: 0.8, marginTop: 18, marginBottom: 8 },

  renglon: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  renglonNo: { fontSize: 12, fontWeight: '700', color: '#94A3B8', width: 16 },
  renglonTexto: { fontSize: 13.5, color: '#1E293B', lineHeight: 18 },
  renglonRecibido: { fontSize: 11.5, color: '#047857', marginTop: 3, fontWeight: '600' },
  renglonCantidad: { fontSize: 13, fontWeight: '700', color: '#2563EB', minWidth: 58, textAlign: 'right' },

  cotiza: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
  },
  cotizaMejor: { borderColor: '#A7F3D0', backgroundColor: '#F0FDF4' },
  cotizaProveedor: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  cotizaRenglones: { fontSize: 12, color: '#64748B', marginTop: 2 },
  cotizaTotal: { fontSize: 14, fontWeight: '800', color: '#0F172A' },
  cotizaSello: { fontSize: 10, fontWeight: '800', color: '#047857', marginTop: 2, letterSpacing: 0.5 },

  accion: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#2563EB',
    paddingVertical: 13,
    borderRadius: 12,
    marginTop: 14,
  },
  accionHueca: { backgroundColor: 'transparent', borderWidth: 1, borderColor: '#2563EB', marginTop: 8 },
  accionTexto: { color: '#FFF', fontSize: 14, fontWeight: 'bold' },

  cerrar: { paddingVertical: 12, alignItems: 'center', marginTop: 6 },
  cerrarTexto: { color: '#64748B', fontSize: 13, fontWeight: '600' },

  etiqueta: { fontSize: 13, color: '#475569', fontWeight: '600', marginBottom: 6, marginTop: 14 },
  campo: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    fontSize: 14,
    color: '#0F172A',
  },
  campoFijo: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F1F5F9',
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  campoFijoTexto: { fontSize: 14, color: '#475569' },

  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  chip: {
    paddingVertical: 7,
    paddingHorizontal: 13,
    borderRadius: 20,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  chipActivo: { backgroundColor: '#2563EB', borderColor: '#2563EB' },
  chipTexto: { fontSize: 12.5, fontWeight: '700', color: '#475569' },
  chipTextoActivo: { color: '#FFF' },

  chipOtra: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 20,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#93C5FD',
  },
  chipOtraTexto: { fontSize: 12.5, fontWeight: '700', color: '#2563EB' },
  cuadrito: { backgroundColor: '#FFF', borderRadius: 20, padding: 20 },

  agregarRenglon: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#93C5FD',
    borderRadius: 12,
    paddingVertical: 12,
    marginBottom: 8,
  },
  agregarRenglonTexto: { color: '#2563EB', fontSize: 13, fontWeight: '700' },
});
