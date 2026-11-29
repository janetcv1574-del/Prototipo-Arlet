
/* ================= cuentas reales con Supabase (solo en la versión web) =================
   La página usa la llave pública (publishable). La seguridad la ponen las reglas de la base
   de datos (RLS): cada persona solo puede leer y escribir lo suyo. La llave secreta nunca
   está aquí ni en el repositorio. */
const NUBE = (() => {
  const c = window.ARLET_SUPABASE;
  if (!window.ARLET_WEB || !c || !c.url || !c.key || !window.supabase) return null;
  // acepta la dirección aunque venga con /rest/v1/ (como la muestra la página "Data API" de Supabase)
  const url = String(c.url).trim().replace(/\/(rest|auth)\/v1\/?$/, "").replace(/\/+$/, "");
  try { return window.supabase.createClient(url, String(c.key).trim(), { auth:{ persistSession:true, autoRefreshToken:true, detectSessionInUrl:false } }); }
  catch(e) { return null; }
})();
const enNube = () => S.mode === "cloud";
const origenApp = () => location.origin;
const enlaceRetorno = () => origenApp() + "/auth/confirmar";

/* ---------- perfil: columnas de la tabla profiles + el resto en "extra" ---------- */
const PERFIL_COLS = ["nombre","apodo","zona_horaria","ocupacion","areas","rutina","tono","autonomia","onboarding_completo","ultimo_acceso"];
const PERFIL_FIJOS = ["id","k","rol","estado","creado"];
function perfilDeFila(f){
  return { ...(f.extra || {}), id:"perfil", k:"perfil", nombre:f.nombre || "", apodo:f.apodo || "", zona_horaria:f.zona_horaria || "America/Lima",
    ocupacion:f.ocupacion || "", areas:f.areas || [], rutina:f.rutina || {}, tono:f.tono || "cercano", autonomia:f.autonomia || 1,
    onboarding_completo:!!f.onboarding_completo, creado:f.creado, ultimo_acceso:f.ultimo_acceso, rol:f.rol };
}
function filaDePerfil(p){
  const fila = {}, extra = {};
  for (const [k, v] of Object.entries(p)) {
    if (PERFIL_FIJOS.includes(k)) continue;
    if (PERFIL_COLS.includes(k)) fila[k] = v; else extra[k] = v;
  }
  if (fila.tono && !["cercano","directo"].includes(fila.tono)) fila.tono = "cercano";
  if (fila.autonomia != null) fila.autonomia = Math.min(3, Math.max(1, parseInt(fila.autonomia) || 1));
  fila.extra = extra;
  return fila;
}

/* ---------- guardar ---------- */
async function nubePersist(op, id, data){
  const antes = S.docs.get(id);
  // primero en pantalla, luego en la nube
  if (op === "delete") S.docs.delete(id);
  else if (op === "set") S.docs.set(id, { id, ...data });
  else S.docs.set(id, deepMerge({ ...(antes || { id }) }, data));
  S.sync = "saving"; renderSync();
  try {
    let r;
    if (id === "perfil") {
      if (op === "delete") return true;
      r = await NUBE.from("profiles").update(filaDePerfil(S.docs.get("perfil"))).eq("id", S.uid);
    } else if (op === "delete") {
      r = await NUBE.from("documentos").delete().eq("user_id", S.uid).eq("id", id);
    } else {
      const doc = S.docs.get(id), { id:_i, k, ...resto } = doc;
      r = await NUBE.from("documentos").upsert({ user_id:S.uid, id, k:k || "registro", data:{ ...resto, k:k || "registro" }, actualizado:new Date().toISOString() });
    }
    if (r && r.error) throw r.error;
    S.sync = "saved"; renderSync(); afterWrite();
    return true;
  } catch(e) {
    if (antes) S.docs.set(id, antes); else S.docs.delete(id);
    S.sync = navigator.onLine === false ? "offline" : "error"; renderSync();
    toast(navigator.onLine === false ? "No hay conexión. Revisa tu internet y lo intentamos de nuevo." : say("No pude guardar eso. Intenta de nuevo en unos minutos.", "No se guardó. Intenta de nuevo."), "err");
    return false;
  }
}

/* ---------- abrir sesión ---------- */
async function initNube(){
  S.mode = "cloud"; S.sync = "loading"; S.isOwner = false; S.canEdit = false; S.estadoLoaded = true;
  NUBE.auth.onAuthStateChange((evento) => { if (evento === "SIGNED_OUT" && S.auth === "ok") cerrarLocal(); });
  const q = new URLSearchParams(location.search);
  if (q.get("token_hash")) return confirmarEnlace(q.get("token_hash"), q.get("type") || "email");
  // Correos por defecto de Supabase: el enlace pasa por Supabase y vuelve con la sesión en la dirección
  const hh = new URLSearchParams(location.hash.slice(1));
  if (hh.get("access_token") && hh.get("refresh_token")) return confirmarSesionDeEnlace(hh.get("access_token"), hh.get("refresh_token"), hh.get("type") || "signup");
  if (q.get("code")) return confirmarCodigo(q.get("code"));
  if (/^\/auth\/confirmar\/?$/.test(location.pathname) || hh.get("error_code")) {
    // enlace incompleto o viejo: Supabase manda el error en la dirección
    const h = new URLSearchParams(location.hash.slice(1));
    history.replaceState(null, "", "/#ingresar");
    S.auth = "none"; S.loaded = true;
    S.authFlash = { tipo:"err", texto: h.get("error_code") === "otp_expired" ? "Ese enlace ya venció o ya se usó. Ingresa con tu correo y te envío uno nuevo si lo necesitas." : "No pude abrir ese enlace. Ingresa con tu correo o pide uno nuevo." };
    route(); return;
  }
  const { data } = await NUBE.auth.getSession();
  if (!data || !data.session) { S.auth = "none"; S.loaded = true; render(); return; }
  await cargarCuenta(data.session.user);
}
async function cargarCuenta(user){
  S.uid = user.id; S.email = user.email || ""; S.sync = "loading";
  const [pf, dc] = await Promise.all([
    NUBE.from("profiles").select("*").eq("id", user.id).maybeSingle(),
    NUBE.from("documentos").select("id,k,data")
  ]);
  if (pf.error || !pf.data) {
    S.auth = "ok"; S.loaded = true; S.sync = "error"; S.denied = true;
    toast("No encontré tu perfil. Si acabas de configurar Arlet, revisa que el archivo SQL se haya ejecutado completo.", "err");
    render(); return;
  }
  const fila = pf.data;
  S.cuentaEstado = fila.estado || "activa";
  S.canEdit = fila.rol === "admin"; S.isOwner = S.canEdit;
  S.userName = (fila.apodo || fila.nombre || "").split(" ")[0];
  const docs = (dc.data || []).map(d => [d.id, { ...(d.data || {}), id:d.id, k:d.k }]);
  S.docs = new Map([...docs, ["perfil", perfilDeFila(fila)]]);
  S.auth = "ok"; S.loaded = true; S.sync = "saved"; S.denied = false;
  try { const c = await NUBE.rpc("cupos_fundadora"); if (!c.error) S.cupos = c.data; } catch(e){}
  await ensurePerfil();
  render();
  ofrecerImportar(docs.length);
}
function cerrarLocal(){
  S.auth = "none"; S.uid = null; S.email = ""; S.docs = new Map(); S.loaded = true; S.canEdit = false; S.isOwner = false;
  S.cuentaEstado = "activa"; S.ob = null; S.admin = { tab:"resumen", cuentas:[], estados:{}, log:[], profiles:{}, q:"", loaded:false }; adminSubs = null;
}
async function cerrarSesion(){
  await NUBE.auth.signOut();
  cerrarLocal();
  toast(say("Cerraste sesión. Aquí estaré cuando vuelvas.", "Sesión cerrada."), "ok");
  go("portada");
}

/* ---------- datos que ya estaban en este navegador ---------- */
function ofrecerImportar(enNubeYa){
  if (enNubeYa) return;
  let locales = [];
  try { locales = JSON.parse(localStorage.getItem(LS_KEY) || "[]").filter(d => d && d.id && d.id !== "perfil" && d.k); } catch(e){}
  if (!locales.length || P_().importado) return;
  modal(`<div class="modal-h"><h2 id="md-h">Tienes cosas guardadas en este navegador</h2></div>
    <p style="color:var(--color-gray-700)">Encontré ${plural(locales.length, "registro", "registros")} de cuando usabas Arlet sin cuenta. ¿Los paso a tu cuenta para que los veas en todos tus dispositivos?</p>
    <div class="form-foot"><button class="btn btn-secondary" data-act="imp-no">No, gracias</button><button class="btn btn-primary" data-act="imp-si">Sí, pasarlos</button></div>`, true);
}
async function importarLocales(){
  closeLayer();
  let locales = [];
  try { locales = JSON.parse(localStorage.getItem(LS_KEY) || "[]").filter(d => d && d.id && d.id !== "perfil" && d.k); } catch(e){}
  const filas = locales.map(d => { const { id, k, ...resto } = d; return { user_id:S.uid, id, k, data:{ ...resto, k }, actualizado:new Date().toISOString() }; });
  const r = await NUBE.from("documentos").upsert(filas);
  if (r.error) { toast("No pude pasar tus datos. Intenta de nuevo en unos minutos.", "err"); return; }
  filas.forEach(f => S.docs.set(f.id, { ...f.data, id:f.id, k:f.k }));
  await upd("perfil", { importado:true });
  render(); toast(say(`Listo, pasé ${plural(filas.length, "registro", "registros")} a tu cuenta.`, "Datos pasados a tu cuenta."), "ok");
}

/* ---------- mensajes de error con la voz de Arlet ---------- */
function msgAuth(error){
  const c = (error && (error.code || error.error_code)) || "";
  const m = norm((error && error.message) || "");
  if (c === "invalid_credentials" || /invalid login credentials/.test(m)) return "El correo o la contraseña no coinciden. Revísalos e intenta de nuevo.";
  if (c === "email_not_confirmed" || /email not confirmed/.test(m)) return "Aún no confirmas tu correo. Revisa tu bandeja de entrada (y la de spam) o te reenvío el enlace.";
  if (c === "otp_expired" || /expired|invalid.*(token|otp)/.test(m)) return "Ese enlace ya venció o ya se usó. Te envío uno nuevo cuando quieras.";
  if (c === "user_already_exists" || c === "email_exists" || /already registered/.test(m)) return "Ese correo ya tiene una cuenta. ¿Quieres ingresar o recuperar tu contraseña?";
  if (c === "same_password" || /different from the old/.test(m)) return "Esa es tu contraseña de siempre. Elige una nueva.";
  if (c === "weak_password" || /password should be/.test(m)) return "Usa al menos 8 caracteres para tu contraseña.";
  if (c === "email_address_invalid" || /invalid.*email|email.*invalid/.test(m)) return "Revisa el correo; parece que falta algo (ej. nombre@correo.com).";
  if (c === "over_email_send_rate_limit" || c === "over_request_rate_limit" || /rate limit|security purposes/.test(m)) return "Ya te enviamos varios correos seguidos. Espera unos minutos e intenta de nuevo.";
  if (c === "signup_disabled") return "Por ahora no estamos abriendo cuentas nuevas. Escríbenos si quieres entrar.";
  if (c === "email_address_not_authorized" || /not authorized/.test(m)) return "Por ahora solo puedo enviar correos a las personas del equipo de Supabase de Arlet. Usa el correo con el que creaste la cuenta de Supabase.";
  if (/error sending .*email|sending.*(confirmation|recovery)/.test(m)) return "No pude enviarte el correo. Puede ser el límite de correos por hora: intenta de nuevo en unos minutos.";
  if (/database error/.test(m)) return "No pude crear tu cuenta por un problema en la base de datos. Revisa que el archivo SQL de Arlet se haya ejecutado completo.";
  if (navigator.onLine === false || /fetch|network/.test(m)) return "No hay conexión. Revisa tu internet y lo intentamos de nuevo.";
  return "Algo falló de nuestro lado. Intenta de nuevo en unos minutos.";
}
/* detalle técnico para revisar juntas qué pasó (sin datos privados) */
const detalleAuth = error => error ? [error.code || error.error_code, error.status, error.message].filter(Boolean).join(" · ").slice(0, 200) : "";
const correoValido = s => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || "").trim());

/* ---------- pantallas de acceso ---------- */
function authShell(icono, titulo, sub, cuerpo){
  const f = S.authFlash; S.authFlash = null;
  return `<div class="lp-wrap"><a class="brand auth-brand" href="#portada">${brand()}</a><section class="card auth" aria-labelledby="h-auth">
    <span class="lock">${ic(icono,"icon-24")}</span><h1 id="h-auth">${titulo}</h1>${sub ? `<p>${sub}</p>` : ""}
    ${f ? `<div class="banner ${f.tipo === "ok" ? "info" : "err"}" role="${f.tipo === "ok" ? "status" : "alert"}">${ic(f.tipo === "ok" ? "check" : "alert")}<div>${esc(f.texto)}${f.detalle ? `<span class="caption" style="display:block;margin-top:4px">Detalle técnico: ${esc(f.detalle)}</span>` : ""}${f.reenviar ? ` <button class="btn btn-text" data-act="auth-reenviar" data-email="${esc(f.reenviar)}" style="height:auto;padding:0">Reenviar enlace</button>` : ""}</div></div>` : ""}
    ${cuerpo}</section></div>`;
}
const campo = (id, label, tipo, extra = "") => `<div class="field" id="f-${id}"><label for="${id}">${label}</label><input class="input" id="${id}" type="${tipo}" ${extra}><span class="err" id="${id}-err" hidden></span></div>`;
function viewRegistro(){
  if (S.auth === "checking") return authShell("lock", "Un momento…", "", loadingRows());
  return authShell("heart", "Crea tu cuenta", "Así tus tareas, metas y diario te acompañan en todos tus dispositivos. Solo tú puedes verlos.",
    `<form id="form-registro" class="stack-sm" novalidate>
      ${campo("rg-nombre", "¿Cómo te gusta que te llamen?", "text", 'autocomplete="given-name" maxlength="40"')}
      ${campo("rg-email", "Tu correo", "email", 'autocomplete="email" inputmode="email"')}
      ${campo("rg-clave", "Crea una contraseña", "password", 'autocomplete="new-password" minlength="8" aria-describedby="rg-clave-help"')}
      <span class="caption" id="rg-clave-help">Mínimo 8 caracteres.</span>
      <p class="caption">Al crear tu cuenta aceptas los <a href="#terminos">Términos</a> y la <a href="#privacidad">Privacidad</a> de Arlet.</p>
      <div class="acts"><button class="btn btn-primary" type="submit" style="min-width:160px">Crear cuenta</button></div>
      <p class="caption">¿Ya tienes cuenta? <a href="#ingresar">Ingresar</a></p>
    </form>`);
}
function viewIngresarNube(){
  if (S.auth === "checking") return authShell("lock", "Un momento…", "", loadingRows());
  return authShell("lock", "Qué bueno verte", "Ingresa con tu correo y tu contraseña.",
    `<form id="form-ingresar" class="stack-sm" novalidate>
      ${campo("in-email", "Tu correo", "email", `autocomplete="email" inputmode="email" value="${esc(S.ultimoEmail || "")}"`)}
      ${campo("in-clave", "Tu contraseña", "password", 'autocomplete="current-password"')}
      <div class="acts"><button class="btn btn-primary" type="submit" style="min-width:160px">Ingresar</button><a class="btn btn-text" href="#recuperar">Olvidé mi contraseña</a></div>
      <p class="caption">¿Aún no tienes cuenta? <a href="#registro">Crear cuenta</a></p>
    </form>`);
}
function viewRecuperar(){
  return authShell("mail", "Recupera tu contraseña", "Escribe el correo de tu cuenta y te envío un enlace para crear una nueva.",
    `<form id="form-recuperar" class="stack-sm" novalidate>
      ${campo("rc-email", "Tu correo", "email", `autocomplete="email" inputmode="email" value="${esc(S.ultimoEmail || "")}"`)}
      <div class="acts"><button class="btn btn-primary" type="submit" style="min-width:160px">Enviar enlace</button><a class="btn btn-secondary" href="#ingresar">Volver</a></div>
    </form>`);
}
function viewNuevaClave(){
  if (!signedIn()) return authShell("alert", "Ese enlace ya no funciona", "Pide uno nuevo y te lo envío.", `<div class="acts"><a class="btn btn-primary" href="#recuperar">Pedir un enlace nuevo</a></div>`);
  return authShell("lock", "Elige tu nueva contraseña", "Todo lo tuyo sigue donde lo dejaste.",
    `<form id="form-nueva" class="stack-sm" novalidate>
      ${campo("nc-clave", "Nueva contraseña", "password", 'autocomplete="new-password" minlength="8"')}
      ${campo("nc-clave2", "Escríbela otra vez", "password", 'autocomplete="new-password" minlength="8"')}
      <span class="caption">Mínimo 8 caracteres.</span>
      <div class="acts"><button class="btn btn-primary" type="submit" style="min-width:160px">Guardar contraseña</button></div>
    </form>`);
}
function viewRevisaCorreo(){
  const e = S.ultimoEmail || "tu correo";
  return authShell("mail", "Revisa tu correo", `Te envié un enlace a <b>${esc(e)}</b>. Ábrelo para confirmar tu cuenta y empezamos.`,
    `<p class="caption">¿No te llega? Revisa la carpeta de spam o promociones. Puede tardar unos minutos.</p>
     <div class="acts"><button class="btn btn-secondary" data-act="auth-reenviar" data-email="${esc(S.ultimoEmail || "")}">Reenviar enlace</button><a class="btn btn-text" href="#ingresar">Ya confirmé, quiero ingresar</a></div>`);
}
function viewConfirmando(){ return authShell("check", "Confirmando tu enlace…", "", loadingRows()); }
function errCampo(id, texto){
  const f = document.getElementById("f-" + id), e = document.getElementById(id + "-err"), i = document.getElementById(id);
  if (!f || !e) return;
  if (texto) { f.classList.add("has-error"); e.hidden = false; e.innerHTML = `${ic("alert","icon-16")}${esc(texto)}`; i.setAttribute("aria-invalid", "true"); i.setAttribute("aria-describedby", id + "-err"); }
  else { f.classList.remove("has-error"); e.hidden = true; i.removeAttribute("aria-invalid"); }
}
function botonOcupado(form, texto){ const b = form.querySelector("button[type=submit]"); if (b) { b.dataset.t = b.textContent; b.disabled = true; b.innerHTML = `<span class="spinner"></span>${texto}`; } return () => { if (b) { b.disabled = false; b.textContent = b.dataset.t; } }; }

/* ---------- acciones de acceso ---------- */
async function registrarse(form){
  const nombre = $("#rg-nombre").value.trim(), email = $("#rg-email").value.trim().toLowerCase(), clave = $("#rg-clave").value;
  errCampo("rg-nombre", nombre ? "" : "Dime cómo te gusta que te llamen.");
  errCampo("rg-email", correoValido(email) ? "" : "Revisa el correo; parece que falta algo (ej. nombre@correo.com).");
  errCampo("rg-clave", clave.length >= 8 ? "" : "Usa al menos 8 caracteres para tu contraseña.");
  if (!nombre || !correoValido(email) || clave.length < 8) { form.querySelector("[aria-invalid=true]")?.focus(); return; }
  const listo = botonOcupado(form, "Creando tu cuenta…");
  const { data, error } = await NUBE.auth.signUp({ email, password:clave, options:{ data:{ nombre }, emailRedirectTo:enlaceRetorno() } });
  listo();
  S.ultimoEmail = email;
  if (error) { console.warn("Arlet registro:", error); S.authFlash = { tipo:"err", texto:msgAuth(error), detalle:detalleAuth(error) }; render(); return; }
  if (data && data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    S.authFlash = { tipo:"err", texto:"Ese correo ya tiene una cuenta. Ingresa con tu contraseña o recupérala si no la recuerdas." };
    go("ingresar"); return;
  }
  if (data && data.session) { await cargarCuenta(data.session.user); go("bienvenida"); return; }
  go("revisa-correo");
}
async function ingresar(form){
  const email = $("#in-email").value.trim().toLowerCase(), clave = $("#in-clave").value;
  errCampo("in-email", correoValido(email) ? "" : "Revisa el correo; parece que falta algo (ej. nombre@correo.com).");
  errCampo("in-clave", clave ? "" : "Escribe tu contraseña.");
  if (!correoValido(email) || !clave) { form.querySelector("[aria-invalid=true]")?.focus(); return; }
  const listo = botonOcupado(form, "Ingresando…");
  const { data, error } = await NUBE.auth.signInWithPassword({ email, password:clave });
  listo(); S.ultimoEmail = email;
  if (error) {
    const sinConfirmar = (error.code === "email_not_confirmed") || /email not confirmed/i.test(error.message || "");
    S.authFlash = { tipo:"err", texto:msgAuth(error), reenviar: sinConfirmar ? email : null, detalle: /invalid_credentials|email_not_confirmed/.test(error.code || "") ? "" : detalleAuth(error) };
    render(); $("#in-clave")?.focus(); return;
  }
  await cargarCuenta(data.user);
  const destino = S.next && S.next !== "ingresar" ? S.next : "inicio"; S.next = null;
  toast(say(`Hola de nuevo${nombre() ? ", " + nombre() : ""}.`, "Sesión iniciada."), "ok");
  go(destino);
}
async function pedirRecuperacion(form){
  const email = $("#rc-email").value.trim().toLowerCase();
  errCampo("rc-email", correoValido(email) ? "" : "Revisa el correo; parece que falta algo (ej. nombre@correo.com).");
  if (!correoValido(email)) { $("#rc-email").focus(); return; }
  const listo = botonOcupado(form, "Enviando…");
  const { error } = await NUBE.auth.resetPasswordForEmail(email, { redirectTo:enlaceRetorno() });
  listo(); S.ultimoEmail = email;
  S.authFlash = error && (error.code === "over_email_send_rate_limit" || /rate limit|security purposes/i.test(error.message || ""))
    ? { tipo:"err", texto:msgAuth(error) }
    : { tipo:"ok", texto:`Si hay una cuenta con ${email}, te llegará un enlace en unos minutos. Revisa también la carpeta de spam.` };
  render();
}
async function guardarNuevaClave(form){
  const a = $("#nc-clave").value, b = $("#nc-clave2").value;
  errCampo("nc-clave", a.length >= 8 ? "" : "Usa al menos 8 caracteres para tu contraseña.");
  errCampo("nc-clave2", a === b ? "" : "Las dos contraseñas no coinciden. Escríbela otra vez.");
  if (a.length < 8 || a !== b) return;
  const listo = botonOcupado(form, "Guardando…");
  const { error } = await NUBE.auth.updateUser({ password:a });
  listo();
  if (error) { S.authFlash = { tipo:"err", texto:msgAuth(error) }; render(); return; }
  toast(say("Listo, tu contraseña cambió. Ya puedes seguir.", "Contraseña actualizada."), "ok");
  go(P_().onboarding_completo ? "inicio" : "bienvenida");
}
async function reenviarConfirmacion(email){
  if (!correoValido(email)) { toast("Escribe tu correo para reenviarte el enlace.", "err"); return; }
  const { error } = await NUBE.auth.resend({ type:"signup", email, options:{ emailRedirectTo:enlaceRetorno() } });
  if (error) toast(msgAuth(error), "err"); else toast(say("Listo, te reenvié el enlace. Revisa tu correo.", "Enlace reenviado."), "ok");
}
async function cambiarCorreo(form){
  const email = $("#cc-email").value.trim().toLowerCase();
  errCampo("cc-email", correoValido(email) ? "" : "Revisa el correo; parece que falta algo (ej. nombre@correo.com).");
  if (!correoValido(email)) return;
  const listo = botonOcupado(form, "Enviando…");
  const { error } = await NUBE.auth.updateUser({ email }, { emailRedirectTo:enlaceRetorno() });
  listo();
  if (error) { toast(msgAuth(error), "err"); return; }
  form.reset();
  toast(`Te envié un enlace a ${email} para confirmar el cambio. Revisa también tu correo actual.`, "ok");
}

/* ---------- el enlace del correo vuelve aquí ---------- */
async function confirmarEnlace(token_hash, type){
  S.auth = "checking"; S.view = "confirmando"; render();
  const { data, error } = await NUBE.auth.verifyOtp({ token_hash, type });
  history.replaceState(null, "", "/");
  if (error) {
    S.auth = "none"; S.loaded = true;
    S.authFlash = { tipo:"err", texto: type === "recovery" ? "Ese enlace para cambiar tu contraseña ya venció o ya se usó. Pide uno nuevo." : msgAuth(error) };
    go(type === "recovery" ? "recuperar" : "ingresar"); return;
  }
  const user = (data && (data.user || (data.session && data.session.user))) || (await NUBE.auth.getUser()).data.user;
  await despuesDeConfirmar(user, type);
}

async function despuesDeConfirmar(user, type){
  await cargarCuenta(user);
  if (type === "recovery") { go("nueva-clave"); return; }
  if (type === "email_change") { toast("Listo, tu correo quedó actualizado.", "ok"); go("cuenta"); return; }
  toast(say("¡Listo! Tu correo está confirmado.", "Correo confirmado."), "ok");
  go(P_().onboarding_completo ? "inicio" : "bienvenida");
}
async function confirmarSesionDeEnlace(access_token, refresh_token, type){
  S.auth = "checking"; S.view = "confirmando"; render();
  const { data, error } = await NUBE.auth.setSession({ access_token, refresh_token });
  history.replaceState(null, "", "/");
  if (error || !data || !data.user) { S.auth = "none"; S.loaded = true; S.authFlash = { tipo:"err", texto:"Ese enlace ya venció o ya se usó. Te envío uno nuevo cuando quieras." }; go("ingresar"); return; }
  await despuesDeConfirmar(data.user, type);
}
async function confirmarCodigo(code){
  S.auth = "checking"; S.view = "confirmando"; render();
  const { data, error } = await NUBE.auth.exchangeCodeForSession(code);
  history.replaceState(null, "", "/");
  if (error || !data || !data.user) { S.auth = "none"; S.loaded = true; S.authFlash = { tipo:"err", texto:"No pude abrir ese enlace desde aquí. Si lo pediste en otro navegador o dispositivo, ábrelo allí, o ingresa con tu correo y te envío uno nuevo." }; go("ingresar"); return; }
  await despuesDeConfirmar(data.user, "signup");
}

/* ---------- panel de admin en la nube ---------- */
async function adminCargarNube(){
  const [c, l] = await Promise.all([NUBE.rpc("admin_cuentas"), NUBE.from("admin_log").select("*").order("fecha", { ascending:false }).limit(200)]);
  if (c.error) { S.admin.loaded = true; toast("No pude cargar el panel. Revisa que tu cuenta sea admin.", "err"); softRender(); return; }
  S.admin.cuentas = (c.data || []).map(r => ({ id:r.id, ...(r.resumen || {}), creado:r.creado, ultimo_acceso:r.ultimo_acceso, es_duena:r.rol === "admin", rol:r.rol }));
  S.admin.estados = Object.fromEntries((c.data || []).map(r => [r.id, { estado:r.estado }]));
  S.admin.profiles = Object.fromEntries((c.data || []).map(r => [r.id, { name:r.nombre || "", email:r.email || "" }]));
  S.admin.log = (l.data || []).map(x => ({ ...x, accion:x.accion }));
  S.admin.loaded = true;
  try { const cu = await NUBE.rpc("cupos_fundadora"); if (!cu.error) S.cupos = cu.data; } catch(e){}
  softRender();
}
async function adminCambiarNube(objetivo, campo, valor){
  const r = await NUBE.rpc("admin_cambiar", { objetivo, campo, valor });
  if (r.error) { toast("No pude completar la acción. Intenta de nuevo en unos minutos.", "err"); return false; }
  toast(campo === "rol" ? `Listo, ahora su rol es ${valor === "admin" ? "admin" : "usuaria"}.` : valor === "suspendida" ? "Listo, la cuenta quedó pausada." : "Listo, la cuenta está activa otra vez.", "ok");
  await adminCargarNube();
  return true;
}
