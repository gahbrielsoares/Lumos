"""Apoio dos testes do Laboratório: banco falso em memória (lab_itens, lab_pacientes, lab_sessoes) e abertura da página."""
import json

def stub(sessao, role, db):
  return """
const DB = %s;
window.__DB = DB; window.__gravou = [];
let seq = 0;
function q(t) {
  let rows = null, filtros = [], single = false, op = null, dados = null, devolve = false;
  const o = {
    select() { if (op) devolve = true; return o; }, order() { return o; },
    eq(k, v) { filtros.push([k, v]); return o; },
    maybeSingle() { single = true; return o; }, single() { single = true; return o; },
    insert(x) { op = "insert"; dados = x; return o; }, update(x) { op = "update"; dados = x; return o; }, delete() { op = "delete"; return o; },
    then(res, rej) {
      if (t === "profiles") return Promise.resolve({ data: { role: "%s" }, error: null }).then(res, rej);
      const tab = (DB[t] ||= []); const casa = (r) => filtros.every(([k, v]) => r[k] === v);
      let data = null;
      if (op === "insert") { const novos = [].concat(dados).map((x) => ({ id: t + "-" + (++seq), created_at: new Date(Date.now() + seq).toISOString(), ...x })); tab.push(...novos); window.__gravou.push(["insert", t, dados]); data = single ? novos[0] : novos; }
      else if (op === "update") { tab.filter(casa).forEach((r) => Object.assign(r, dados)); window.__gravou.push(["update", t, dados]); }
      else if (op === "delete") { DB[t] = tab.filter((r) => !casa(r)); window.__gravou.push(["delete", t]); }
      else { const rs = tab.filter(casa); data = single ? rs[0] || null : rs; }
      return Promise.resolve({ data: JSON.parse(JSON.stringify(data)), error: null }).then(res, rej);
    } };
  return o;
}
export const supabase = { from: q, auth: { getSession: async () => ({ data: { session: %s } }), signOut: async () => {} } };""" % (json.dumps(db), role, sessao)

async def abrir(b, sessao, role, db, w=1280, aba=None):
  pg = await b.new_page(viewport={"width": w, "height": 860}); erros = []; pg.on("pageerror", lambda e: erros.append(str(e)))
  corpo = stub(sessao, role, db)
  async def route(r): await r.fulfill(body=corpo, content_type="application/javascript")
  await pg.route("**/js/supabaseClient.js*", route)
  if aba: await pg.add_init_script("localStorage.setItem('lumos:lab-aba', %s)" % json.dumps(aba))
  await pg.goto("http://localhost:8765/laboratorio.html"); await pg.wait_for_timeout(700)
  return pg, erros

def sem_esperados(erros): return [e for e in erros if "sem sessão" not in e and "sem permissão" not in e]
