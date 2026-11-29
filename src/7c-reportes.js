
/* ================= agente de métricas: reporte semanal =================
   Ciclo del agente:
   1. Disparador: cada lunes 8:00 a. m. (Lima) una tarea programada de Claude, o el botón "Generar reporte ahora".
   2. Percibir: lee las cuentas (solo conteos, nunca contenido privado) y el último reporte.
   3. Razonar: calcula las métricas, las compara con la semana anterior y pide a Claude un análisis breve.
   4. Actuar: guarda el reporte en la colección "reportes" y Admin muestra el aviso de reporte nuevo.
   5. Si algo falla: guarda igual un reporte con el motivo en palabras simples. */
const REPORTE_FALLO = "Esta semana no pude preparar tu reporte";

function calcularMetricas(cuentas, hoy){
  const ini = addDays(hoy, -7), fin = addDays(hoy, -1), mes = hoy.slice(0, 7);
  const sumaDias = (c, desde, hasta) => Object.entries(c.capturas_dia || {}).reduce((a, [d, n]) => a + (d >= desde && d <= hasta ? n : 0), 0);
  const porPlan = { gratis:0, prueba:0, plus:0, estudiante:0, fundadora:0 };
  cuentas.forEach(c => { const k = c.plan_estado === "prueba" && c.plan_id !== "gratis" ? "prueba" : c.fundadora && c.plan_id !== "gratis" ? "fundadora" : (porPlan[c.plan_id] != null ? c.plan_id : "gratis"); porPlan[k]++; });
  const conf = cuentas.reduce((a, c) => a + (c.confirmadas || 0), 0), sin = cuentas.reduce((a, c) => a + (c.sin_cambios || 0), 0);
  const prueba = cuentas.filter(c => c.tuvo_prueba), pago = prueba.filter(c => c.pagado);
  return {
    semana:{ inicio:ini, fin },
    usuarias:cuentas.length,
    nuevas:cuentas.filter(c => isoDay(c.creado) >= ini && isoDay(c.creado) <= fin).length,
    activas:cuentas.filter(c => isoDay(c.ultimo_acceso) >= ini).length,
    capturas_semana:cuentas.reduce((a, c) => a + sumaDias(c, ini, fin), 0),
    capturas_semana_anterior:cuentas.reduce((a, c) => a + sumaDias(c, addDays(ini, -7), addDays(ini, -1)), 0),
    sin_cambios_pct:conf ? Math.round(sin / conf * 100) : null,
    errores_ia:cuentas.reduce((a, c) => a + (c.errores_ia || 0), 0),
    por_plan:porPlan,
    ingresos_mes:Math.round(cuentas.reduce((a, c) => a + (c.mensual_eq || 0), 0) * 100) / 100,
    conversion_pct:prueba.length ? Math.round(pago.length / prueba.length * 100) : null,
    cancelaciones_mes:cuentas.filter(c => (c.cancelada_en || "").slice(0, 7) === mes).length,
    cupos_fundadora:S.cupos ?? cuentas.filter(c => c.fundadora).length
  };
}
function analisisPrompt(m, anterior){
  return `Eres el agente de métricas de Arlet, una app de organización personal para jóvenes en Perú. Escribe el reporte semanal para la administradora, con la voz de Arlet: cálida, clara, frases cortas, tuteando, sin emojis y como máximo un signo de exclamación. No inventes cifras: usa solo estos datos (los ingresos son simulados, porque Arlet aún no cobra).
Métricas de esta semana (${m.semana.inicio} a ${m.semana.fin}): ${JSON.stringify(m)}
${anterior ? `Métricas del reporte anterior: ${JSON.stringify(anterior)}` : "No hay un reporte anterior para comparar."}
Responde SOLO con un objeto JSON:
{"titulo": título breve de la semana (máx. 60 caracteres),
 "resumen": 2 o 3 frases con lo más importante,
 "destacados": hasta 3 cosas que fueron bien, cada una una frase,
 "alertas": hasta 3 cosas a vigilar (si no hay, un arreglo vacío),
 "sugerencia": una acción concreta para la próxima semana}`;
}
function limpiarAnalisis(o){
  if (!o || typeof o !== "object" || typeof o.resumen !== "string" || !o.resumen.trim()) return null;
  const lista = a => (Array.isArray(a) ? a : []).filter(x => typeof x === "string" && x.trim()).slice(0, 3).map(x => x.trim().slice(0, 200));
  return { titulo:typeof o.titulo === "string" && o.titulo.trim() ? o.titulo.trim().slice(0, 60) : "Tu semana en Arlet",
    resumen:o.resumen.trim().slice(0, 500), destacados:lista(o.destacados), alertas:lista(o.alertas),
    sugerencia:typeof o.sugerencia === "string" ? o.sugerencia.trim().slice(0, 300) : "" };
}
let generando = false;
async function generarReporte(origen = "manual"){
  if (generando) return; generando = true; render();
  const hoy = today(), ahora = new Date().toISOString(), id = `r-${hoy}-${origen}-${Math.random().toString(36).slice(2, 6)}`;
  let doc;
  try {
    if (!db || !S.canEdit) throw { simple:"No pude leer los datos de las cuentas. Solo una administradora puede generar el reporte." };
    const snap = await db.collection("cuentas").get().catch(() => null);
    if (!snap) throw { simple:"No pude leer los datos de las cuentas. Puede ser un problema de conexión: inténtalo de nuevo en unos minutos." };
    const cuentas = snap.docs.map(x => ({ id:x.id, ...x.data() }));
    const m = calcularMetricas(cuentas, hoy);
    const previo = (S.admin.reportes || []).find(r => r.estado === "ok" && r.metricas);
    const fn = await getSample();
    if (!fn) throw { simple:"No pude conectarme con la IA para escribir el análisis. Revisa que Arlet tenga permiso para usar a Claude.", metricas:m };
    let crudo;
    try { crudo = await fn.json(analisisPrompt(m, previo && previo.metricas), { modelTier:"default" }); }
    catch(e) { throw { simple: e && e.code === "rate_limited" ? "La IA estaba ocupada o llegaste a tu límite de uso por ahora. Vuelve a intentarlo más tarde." : "No pude conectarme con la IA para escribir el análisis.", metricas:m }; }
    const a = limpiarAnalisis(crudo);
    if (!a) throw { simple:"La IA respondió algo que no pude entender, así que no quise inventar el análisis.", metricas:m };
    doc = { fecha:ahora, semana:m.semana, origen, estado:"ok", titulo:a.titulo, analisis:a, metricas:m, visto:false, generado_por: origen === "programado" ? "Agente programado (lunes 8:00 a. m.)" : "Botón Generar reporte ahora" };
  } catch(e) {
    doc = { fecha:ahora, semana:{ inicio:addDays(hoy, -7), fin:addDays(hoy, -1) }, origen, estado:"fallo", titulo:REPORTE_FALLO,
      motivo:(e && e.simple) || "Algo inesperado falló mientras preparaba el reporte.", metricas:(e && e.metricas) || null, visto:false,
      generado_por: origen === "programado" ? "Agente programado (lunes 8:00 a. m.)" : "Botón Generar reporte ahora" };
  }
  try {
    if (!db) throw new Error("sin base de datos");
    await db.collection("reportes").doc(id).set(doc);
    S.admin.abierto = id;
    toast(doc.estado === "ok" ? "Listo, tu reporte está arriba de la lista." : "No pude preparar el reporte, pero guardé el motivo.", doc.estado === "ok" ? "ok" : "err");
  } catch(e) { toast("No pude guardar el reporte. Revisa tu conexión e inténtalo de nuevo.", "err"); }
  generando = false; render();
}

/* ---------- pantalla Admin → Reportes ---------- */
const sinLeer = () => (S.admin.reportes || []).filter(r => !r.visto);
/* El reporte que se muestra abierto: primero el nuevo sin leer; si no hay, el que elegiste o el más reciente */
function reporteAbiertoId(){ const u = sinLeer()[0]; if (u && S.admin.abierto !== "__ninguno") return u.id; return S.admin.abierto || ((S.admin.reportes || [])[0] || {}).id; }
function avisoReporteNuevo(){
  const n = sinLeer(); if (!n.length || S.admin.tab === "reportes") return "";
  const r = n[0];
  return `<div class="banner info" role="status">${ic("bell")}<div><b>${n.length === 1 ? "Tienes un reporte nuevo" : `Tienes ${n.length} reportes nuevos`}:</b> ${esc(r.titulo)} (${esc(fmtDate(isoDay(r.fecha)))}). <button class="btn btn-text" data-atab="reportes" style="height:auto;padding:0">Ver reporte</button></div></div>`;
}
const cifra = v => v == null ? "—" : nf(v);
function reporteHTML(r, abierto){
  const m = r.metricas, a = r.analisis || {};
  const head = `<button class="rp-head" data-act="rp-abrir" data-rid="${esc(r.id)}" aria-expanded="${abierto}">
      <span class="rp-tit"><span class="overline">${esc(r.semana ? `Semana del ${fmtDate(r.semana.inicio)} al ${fmtDate(r.semana.fin)}` : fmtDate(isoDay(r.fecha)))}</span><b>${esc(r.titulo)}</b></span>
      ${!r.visto ? `<span class="chip st-info">${ic("bell")}Nuevo</span>` : ""}${r.estado === "fallo" ? `<span class="chip st-vencida">${ic("alert")}No se pudo preparar</span>` : ""}
      ${ic(abierto ? "left" : "right", "rp-flecha")}</button>`;
  if (!abierto) return `<article class="card rp">${head}</article>`;
  const cuerpo = r.estado === "fallo"
    ? `<div class="banner err">${ic("alert")}<div><b>Motivo:</b> ${esc(r.motivo || "")}</div></div>
       <p class="caption">Puedes volver a intentarlo con "Generar reporte ahora". Si vuelve a pasar, revisa tu conexión o el permiso de la IA.</p>`
    : `<p class="rp-resumen">${esc(a.resumen || "")}</p>
       ${a.destacados && a.destacados.length ? `<div class="stack-sm"><span class="overline">Lo que fue bien</span><ul class="rp-list">${a.destacados.map(x => `<li>${ic("check","icon-16")}<span>${esc(x)}</span></li>`).join("")}</ul></div>` : ""}
       ${a.alertas && a.alertas.length ? `<div class="stack-sm"><span class="overline">Para vigilar</span><ul class="rp-list alerta">${a.alertas.map(x => `<li>${ic("alert","icon-16")}<span>${esc(x)}</span></li>`).join("")}</ul></div>` : ""}
       ${a.sugerencia ? `<div class="acard amber" style="margin:0"><span class="ic">${ic("flag")}</span><div class="tx"><div><h3>Sugerencia para esta semana</h3><p class="caption">${esc(a.sugerencia)}</p></div></div></div>` : ""}`;
  const tabla = m ? `<div class="rp-kpis">${[["Usuarias", cifra(m.usuarias)], ["Nuevas", cifra(m.nuevas)], ["Activas", cifra(m.activas)], ["Capturas", cifra(m.capturas_semana)], ["Sin cambios", m.sin_cambios_pct == null ? "—" : m.sin_cambios_pct + " %"], ["Conversión", m.conversion_pct == null ? "—" : m.conversion_pct + " %"], ["Ingresos (simulados)", soles(m.ingresos_mes || 0)], ["Cancelaciones del mes", cifra(m.cancelaciones_mes)], ["Cupos de fundadora", cifra(m.cupos_fundadora)]].map(([k, v]) => `<div><span class="caption">${k}</span><b class="num">${v}</b></div>`).join("")}</div>` : "";
  return `<article class="card rp abierto">${head}<div class="rp-body">${cuerpo}${tabla ? `<div class="stack-sm"><span class="overline">${r.estado === "fallo" ? "Datos que alcancé a reunir" : "Las cifras"}</span>${tabla}</div>` : ""}
    <p class="caption">Generado el ${esc(longDate(isoDay(r.fecha)))} · ${esc(r.generado_por || "")}. Solo conteos: nunca incluye datos privados de nadie.</p></div></article>`;
}
function adminReportes(){
  const R = S.admin.reportes || [];
  const abierto = reporteAbiertoId();
  return `<div class="page-head" style="margin-bottom:var(--space-5)"><div><h2>Reportes semanales</h2><p class="caption">Cada lunes a las 8:00 a. m. (hora de Lima), el agente de métricas prepara un reporte con las cifras de la semana y un análisis de Arlet.</p></div>
    <button class="btn btn-primary" data-act="rp-generar" ${generando ? "disabled" : ""}>${generando ? `<span class="spinner"></span>Preparando…` : `${ic("capture")}Generar reporte ahora`}</button></div>
    ${R.length ? `<div class="stack-sm">${R.map(r => reporteHTML(r, r.id === abierto)).join("")}</div>`
      : `<div class="card">${emptyState("chart", "Aún no hay reportes", "El primero llegará el lunes a las 8:00 a. m. También puedes generarlo ahora para ver cómo se ve.")}</div>`}`;
}
/* Al abrir un reporte nuevo, queda marcado como visto */
let marcando = new Set();
function marcarVisto(){
  if (S.view !== "admin" || S.admin.tab !== "reportes" || !db) return;
  const R = S.admin.reportes || [], id = reporteAbiertoId(), r = R.find(x => x.id === id);
  if (!r || r.visto || marcando.has(id)) return;
  marcando.add(id); S.admin.abierto = id;
  setTimeout(() => db.doc("reportes/" + id).update({ visto:true, visto_en:new Date().toISOString() }).catch(() => {}).finally(() => marcando.delete(id)), 600);
}
