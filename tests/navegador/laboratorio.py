"""Laboratório: área restrita para quem não é administrador; administrador cria, filtra, busca e edita itens."""
import asyncio, os
from playwright.async_api import async_playwright
def stub(sessao, role):
  return """
const DB = { lab_itens: [{ id: "a", titulo: "Estudar three.js", tipo: "ideia", conteudo: "Miniaturas 3D procedurais", tags: ["3d"], fixado: true, updated_at: "2026-12-10T10:00:00Z" },
  { id: "b", titulo: "Artigo sobre proporção áurea", tipo: "link", link: "https://exemplo.com", tags: [], fixado: false, updated_at: "2026-12-12T10:00:00Z" }] };
window.__gravou = [];
function q(t) { let rows = [...(DB[t] || [])], single = false, op = null, dados = null; const o = { select() { return o; }, order() { return o; }, eq(k, v) { if (!op) rows = rows.filter((r) => r[k] === v); return o; },
  maybeSingle() { single = true; return o; }, insert(x) { op = "insert"; dados = x; return o; }, update(x) { op = "update"; dados = x; return o; }, delete() { op = "delete"; return o; },
  then(res) { if (op === "insert") { DB.lab_itens.push({ id: "n" + DB.lab_itens.length, ...dados }); window.__gravou.push(["insert", dados]); }
    if (t === "profiles") return Promise.resolve({ data: { role: "%s" }, error: null }).then(res);
    return Promise.resolve({ data: single ? rows[0] || null : rows, error: null }).then(res); } }; return o; }
export const supabase = { from: q, auth: { getSession: async () => ({ data: { session: %s } }), signOut: async () => {} } };""" % (role, sessao)
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(executable_path=os.environ.get("LUMOS_CHROMIUM") or None)
    ok = lambda c, m: print(("ok: " if c else "FALHOU: ") + m)
    async def abrir(sessao, role, w=1280):
      pg = await b.new_page(viewport={"width": w, "height": 860}); erros = []; pg.on("pageerror", lambda e: erros.append(str(e)))
      corpo = stub(sessao, role)
      async def route(r): await r.fulfill(body=corpo, content_type="application/javascript")
      await pg.route("**/js/supabaseClient.js*", route)
      await pg.goto("http://localhost:8765/laboratorio.html"); await pg.wait_for_timeout(700)
      return pg, [e for e in erros if "sem sessão" not in e and "sem permissão" not in e]
    pg, erros = await abrir("null", "")
    ok("Área restrita" in await pg.inner_text("#area") and await pg.locator("#entrar").count() == 1, "sem login: área restrita com botão Entrar")
    await pg.click("#entrar"); await pg.wait_for_timeout(300)
    ok(pg.url.endswith("login.html"), "Entrar leva ao login (e o login volta para o laboratório)")
    pg, erros = await abrir("{ user: { id: 'u1' } }", "cliente")
    ok("Área restrita" in await pg.inner_text("#area") and await pg.locator(".item").count() == 0, "cliente logado: área restrita, sem itens")
    pg, erros = await abrir("{ user: { id: 'u1' } }", "admin")
    ok(await pg.locator(".item").count() == 2 and "fixado" in await pg.inner_text(".item >> nth=0"), "administrador: vê os itens, com o fixado primeiro")
    await pg.screenshot(path="tests/saida/laboratorio.png")
    await pg.click('[data-t="link"]'); ok(await pg.locator(".item").count() == 1, "filtro por tipo (Links)")
    await pg.click('[data-t=""]'); await pg.fill("#busca", "three"); ok(await pg.locator(".item").count() == 1, "busca pelo texto")
    await pg.fill("#busca", ""); await pg.click("#novo"); await pg.click("#m-salvar")
    ok("título" in await pg.inner_text("#m-msg"), "não salva sem título")
    await pg.fill("#m-titulo", "Curso de psicanálise"); await pg.fill("#m-link", "javascript:alert(1)"); await pg.click("#m-salvar")
    ok("http" in await pg.inner_text("#m-msg"), "recusa link que não seja http ou https")
    await pg.fill("#m-link", "https://curso.exemplo"); await pg.fill("#m-tags", "estudo, psicanálise"); await pg.click("#m-salvar"); await pg.wait_for_timeout(300)
    g = await pg.evaluate("window.__gravou")
    ok(g and g[0][1]["titulo"] == "Curso de psicanálise" and g[0][1]["tags"] == ["estudo", "psicanálise"], "novo item gravado com título, link e tags")
    m, _ = await abrir("{ user: { id: 'u1' } }", "admin", 390)
    ok(not await m.evaluate("document.documentElement.scrollWidth > innerWidth + 1"), "celular sem rolagem lateral")
    ok(not erros, "sem erros na página " + str(erros))
    await b.close()
asyncio.run(main())
