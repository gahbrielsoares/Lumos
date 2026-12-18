"""Laboratório: área restrita para quem não é administrador; administrador cria, filtra, busca e edita itens (aba Anotações)."""
import asyncio, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from playwright.async_api import async_playwright
from base_laboratorio import abrir, sem_esperados
DB = { "lab_itens": [{ "id": "a", "titulo": "Estudar three.js", "tipo": "ideia", "conteudo": "Miniaturas 3D procedurais", "tags": ["3d"], "fixado": True, "updated_at": "2026-12-10T10:00:00Z" },
  { "id": "b", "titulo": "Artigo sobre proporção áurea", "tipo": "link", "link": "https://exemplo.com", "tags": [], "fixado": False, "updated_at": "2026-12-12T10:00:00Z" }],
  "lab_pacientes": [], "lab_sessoes": [], "lab_tarefas": [], "lab_trechos": [] }
ADMIN = "{ user: { id: 'u1' } }"
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(executable_path=os.environ.get("LUMOS_CHROMIUM") or None)
    ok = lambda c, m: print(("ok: " if c else "FALHOU: ") + m)
    pg, erros = await abrir(b, "null", "", DB)
    ok("Área restrita" in await pg.inner_text("#area") and await pg.locator("#entrar").count() == 1, "sem login: área restrita com botão Entrar")
    await pg.click("#entrar"); await pg.wait_for_timeout(300)
    ok(pg.url.endswith("login.html"), "Entrar leva ao login (e o login volta para o laboratório)")
    pg, erros = await abrir(b, ADMIN, "cliente", DB)
    ok("Área restrita" in await pg.inner_text("#area") and await pg.locator(".item, .aba").count() == 0, "cliente logado: área restrita, sem abas nem itens")
    pg, erros = await abrir(b, ADMIN, "admin", DB)
    ok(await pg.locator('[data-aba="tarefas"][aria-selected="true"]').count() == 1, "abre na aba Tarefas")
    await pg.click('[data-aba="itens"]')
    ok(await pg.locator(".item").count() == 2 and "fixado" in await pg.inner_text(".item >> nth=0"), "administrador: vê os itens, com o fixado primeiro")
    await pg.screenshot(path="tests/saida/laboratorio.png")
    await pg.click('[data-t="link"]'); ok(await pg.locator(".item").count() == 1, "filtro por tipo (Links)")
    await pg.click('[data-t=""]'); await pg.fill("#busca", "three"); ok(await pg.locator(".item").count() == 1, "busca pelo texto")
    await pg.fill("#busca", ""); await pg.click("#novo"); await pg.click("#m-salvar")
    ok("título" in await pg.inner_text("#m-msg"), "não salva sem título")
    await pg.fill("#m-titulo", "Curso de psicanálise"); await pg.fill("#m-link", "javascript:alert(1)"); await pg.click("#m-salvar")
    ok("http" in await pg.inner_text("#m-msg"), "recusa link que não seja http ou https")
    await pg.fill("#m-link", "https://curso.exemplo"); await pg.fill("#m-tags", "estudo, psicanálise"); await pg.click("#m-salvar"); await pg.wait_for_timeout(300)
    g = [x for x in await pg.evaluate("window.__gravou") if x[1] == "lab_itens"]
    ok(g and g[0][2]["titulo"] == "Curso de psicanálise" and g[0][2]["tags"] == ["estudo", "psicanálise"], "novo item gravado com título, link e tags")
    m, e2 = await abrir(b, ADMIN, "admin", DB, 390, aba="itens")
    ok(await m.locator('[data-aba="itens"][aria-selected="true"]').count() == 1, "lembra a última aba aberta")
    ok(not await m.evaluate("document.documentElement.scrollWidth > innerWidth + 1"), "celular sem rolagem lateral")
    erros = sem_esperados(erros + e2)
    ok(not erros, "sem erros na página " + str(erros))
    await b.close()
asyncio.run(main())
