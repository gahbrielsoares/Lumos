"""Laboratório, aba Trechos: registro traz trechos (sem duplicar), categorias, favoritos, leitura formatada e revisão espaçada."""
import asyncio, os, sys, json, datetime
sys.path.insert(0, os.path.dirname(__file__))
from playwright.async_api import async_playwright
from base_laboratorio import abrir, sem_esperados
ADMIN = "{ user: { id: 'u1' } }"
hoje = datetime.date.today()
d = lambda n: (hoje + datetime.timedelta(days=n)).isoformat()
DB = { "lab_itens": [], "lab_sessoes": [], "lab_pacientes": [{ "id": "p1", "nome": "Senhor Dark Gray", "anamnese": [], "created_at": "2026-12-18T10:00:00Z" }],
  "lab_trechos": [{ "id": "t1", "categoria": "Teologia", "titulo": "A semente de mostarda", "texto": "O pequeno é o começo do grande.", "revisoes": 1, "proxima_revisao": d(-1), "favorito": False, "created_at": "2026-12-01T10:00:00Z" }] }
REG = json.dumps({ "paciente": "Senhor Dark Gray", "trechos": [
  { "categoria": "Hábitos", "titulo": "O laço invisível no cérebro", "livro": "Hábitos Atômicos", "autor": "James Clear", "data": "2026-12-18", "texto": "Guardem estas **quatro palavras**.\n\n*(pausa)*\n\nQuem acendeu a luz fui eu.<script>x</script>" },
  { "categoria": "Hábitos", "titulo": "Torne óbvio", "livro": "Hábitos Atômicos", "texto": "Depois de me trocar, eu como a fruta." },
  { "categoria": "Hábitos", "titulo": "sem texto" } ] }, ensure_ascii=False)
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(executable_path=os.environ.get("LUMOS_CHROMIUM") or None)
    ok = lambda c, m: print(("ok: " if c else "FALHOU: ") + m)
    pg, erros = await abrir(b, ADMIN, "admin", DB, aba="trechos")
    ok(await pg.locator("#painel-trechos .item").count() == 1 and "1" in await pg.inner_text("#t-revisar"), "abre na aba Trechos com 1 trecho para revisar")
    await pg.click("#t-colar"); await pg.fill("#r-texto", REG); await pg.click("#r-salvar"); await pg.wait_for_timeout(500)
    db = await pg.evaluate("window.__DB")
    ok(len(db["lab_trechos"]) == 3 and len(db["lab_pacientes"]) == 1 and len(db["lab_sessoes"]) == 0, "registro salva 2 trechos válidos, sem criar paciente nem sessão")
    novo = [t for t in db["lab_trechos"] if t["titulo"] == "Torne óbvio"][0]
    ok(novo["proxima_revisao"] == d(1) and novo["categoria"] == "Hábitos", "trecho novo volta para revisão amanhã")
    ok(await pg.locator("#painel-trechos .item").count() == 3, "trechos aparecem na grade")
    await pg.click("#t-colar"); await pg.fill("#r-texto", REG); await pg.click("#r-salvar"); await pg.wait_for_timeout(400)
    db = await pg.evaluate("window.__DB")
    ok(len(db["lab_trechos"]) == 3, "colar o mesmo registro de novo não duplica")
    await pg.click('[data-c="Hábitos"]'); ok(await pg.locator("#painel-trechos .item").count() == 2, "filtro por categoria")
    await pg.click('[data-c=""]'); await pg.fill("#t-busca", "mostarda"); ok(await pg.locator("#painel-trechos .item").count() == 1, "busca nos trechos")
    await pg.fill("#t-busca", "")
    await pg.click('#painel-trechos .item:has-text("laço invisível")')
    corpo = await pg.inner_html(".leitor .corpo")
    ok("<b>quatro palavras</b>" in corpo and "<i>(pausa)</i>" in corpo and "<script" not in corpo, "leitura formatada (negrito, itálico) e sem código perigoso")
    await pg.screenshot(path="tests/saida/laboratorio_trecho.png")
    await pg.click("#l-fav"); await pg.click("[data-fechar]")
    await pg.click('[data-c="★"]'); ok(await pg.locator("#painel-trechos .item").count() == 1, "favoritar e filtrar favoritos")
    await pg.click('[data-c=""]'); await pg.click("#t-revisar"); await pg.wait_for_timeout(200)
    ok("mostarda" in await pg.inner_text(".leitor"), "Revisar agora abre o trecho do dia")
    await pg.click("#l-revisei"); await pg.wait_for_timeout(300)
    db = await pg.evaluate("window.__DB")
    t1 = [t for t in db["lab_trechos"] if t["id"] == "t1"][0]
    ok(t1["revisoes"] == 2 and t1["proxima_revisao"] == d(3), "Revisei agenda a próxima revisão (segunda vez: 3 dias)")
    ok(await pg.locator("#t-revisar").is_disabled(), "sem mais trechos para hoje")
    m, e2 = await abrir(b, ADMIN, "admin", db, 390, aba="trechos")
    await m.click("#painel-trechos .item >> nth=0"); await m.wait_for_timeout(200)
    ok(not await m.evaluate("document.documentElement.scrollWidth > innerWidth + 1"), "celular sem rolagem lateral")
    erros = sem_esperados(erros + e2)
    ok(not erros, "sem erros na página " + str(erros))
    await b.close()
asyncio.run(main())
