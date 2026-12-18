"""Laboratório, aba Tarefas: registro traz desafios, calendário marca e desmarca o X, contagens, alerta de dia em branco,
meta cumprida, concluir, resumo para o Claude e botão de instalar o aplicativo."""
import asyncio, os, sys, json, datetime
sys.path.insert(0, os.path.dirname(__file__))
from playwright.async_api import async_playwright
from base_laboratorio import abrir, sem_esperados
ADMIN = "{ user: { id: 'u1' } }"
hoje = datetime.date.today()
d = lambda n: (hoje + datetime.timedelta(days=n)).isoformat()
DB = { "lab_itens": [], "lab_sessoes": [], "lab_trechos": [], "lab_pacientes": [{ "id": "p1", "nome": "Senhor Dark Gray", "anamnese": [], "created_at": "2026-12-18T10:00:00Z" }],
  "lab_tarefas": [{ "id": "a1", "titulo": "Fruta empilhada", "categoria": "Corpo", "descricao": "Depois de me trocar, como a fruta.", "inicio": d(-3), "duracao_dias": 7, "meta_dias": 7, "dias": [d(-3), d(-2)], "status": "andamento", "created_at": "2026-12-18T10:00:00Z" }] }
REG = json.dumps({ "paciente": "Senhor Dark Gray", "tarefas": [
  { "titulo": "Agradecimento livre", "categoria": "Vínculos", "descricao": "Uma mensagem sem esperar resposta.", "inicio": d(0), "duracao": 3, "meta": 1 },
  { "titulo": "fruta empilhada", "duracao": 7 }, { "descricao": "sem título" } ] }, ensure_ascii=False)
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(executable_path=os.environ.get("LUMOS_CHROMIUM") or None)
    ok = lambda c, m: print(("ok: " if c else "FALHOU: ") + m)
    pg, erros = await abrir(b, ADMIN, "admin", DB)
    await pg.context.grant_permissions(["clipboard-read", "clipboard-write"])
    ok(await pg.locator('[data-aba="tarefas"][aria-selected="true"]').count() == 1, "abre na aba Tarefas")
    card = pg.locator('[data-ta="a1"]')
    ok("dia 4 de 7" in await card.inner_text(), "mostra em que dia do desafio está")
    nums = await card.locator(".numeros b").all_inner_texts()
    ok(nums == ["2", "0", "1"], "contagem: 2 marcados, sequência 0, 1 dia em branco " + str(nums))
    ok(await card.locator(".alerta").count() == 1, "alerta de nunca falhar duas vezes (ontem em branco)")
    ok(await card.locator(f'[data-dia="{d(1)}"]').is_disabled(), "dia futuro não pode ser marcado")
    await card.locator(f'[data-dia="{d(0)}"]').click(); await pg.wait_for_timeout(250)
    db = await pg.evaluate("window.__DB"); t = db["lab_tarefas"][0]
    ok(d(0) in t["dias"] and len(t["dias"]) == 3, "tocar no dia de hoje marca o X e grava")
    ok(await pg.locator('[data-ta="a1"] .alerta').count() == 0 and (await pg.locator('[data-ta="a1"] .numeros b').all_inner_texts())[1] == "1", "alerta some e sequência vira 1")
    await pg.locator(f'[data-ta="a1"] [data-dia="{d(-1)}"]').click(); await pg.wait_for_timeout(250)
    ok((await pg.locator('[data-ta="a1"] .numeros b').all_inner_texts())[1] == "4", "marcar o dia esquecido de ontem completa a sequência (4)")
    await pg.locator(f'[data-ta="a1"] [data-dia="{d(0)}"]').click(); await pg.wait_for_timeout(250)
    db = await pg.evaluate("window.__DB")
    ok(d(0) not in db["lab_tarefas"][0]["dias"], "tocar de novo desmarca")
    await pg.locator(f'[data-ta="a1"] [data-dia="{d(0)}"]').click(); await pg.wait_for_timeout(250)
    await pg.screenshot(path="tests/saida/laboratorio_tarefas.png", full_page=True)
    await pg.click("#ta-colar"); await pg.fill("#r-texto", REG); await pg.click("#r-salvar"); await pg.wait_for_timeout(500)
    db = await pg.evaluate("window.__DB")
    ok(len(db["lab_tarefas"]) == 2 and any(x["titulo"] == "Agradecimento livre" and x["meta_dias"] == 1 and x["duracao_dias"] == 3 for x in db["lab_tarefas"]), "registro cria a tarefa nova e não duplica a que já existe")
    ok(len(db["lab_sessoes"]) == 0 and len(db["lab_pacientes"]) == 1, "registro só com tarefas não mexe na ficha")
    ag = pg.locator('[data-ta]:has-text("Agradecimento livre")')
    await ag.locator(f'[data-dia="{d(0)}"]').click(); await pg.wait_for_timeout(250)
    ok("Meta cumprida" in await ag.inner_text(), "meta de 1 dia cumprida aparece na hora")
    await pg.click("#ta-resumo"); await pg.wait_for_timeout(300)
    resumo = await pg.evaluate("navigator.clipboard.readText()")
    ok("Fruta empilhada: 4 de 7 dias marcados, 4 em sequência, 0 em branco" in resumo and "Agradecimento livre" in resumo and "Meta cumprida" in resumo, "resumo para o Claude copiado com o andamento")
    await ag.locator('[data-acao="concluir"]').click(); await pg.wait_for_timeout(250)
    ok("Concluídas (1)" in await pg.inner_text("#painel-tarefas"), "concluir move para Concluídas")
    await pg.click("#ta-nova"); await pg.click("#ta-salvar")
    ok("título" in await pg.inner_text("#ta-msg"), "tarefa manual exige título")
    await pg.fill("#ta-titulo", "Ler 1 página"); await pg.fill("#ta-dur", "30"); await pg.fill("#ta-meta", "50"); await pg.click("#ta-salvar"); await pg.wait_for_timeout(300)
    db = await pg.evaluate("window.__DB"); nova = [x for x in db["lab_tarefas"] if x["titulo"] == "Ler 1 página"]
    ok(nova and nova[0]["duracao_dias"] == 30 and nova[0]["meta_dias"] == 30, "meta maior que a duração fica igual à duração")
    ok(await pg.evaluate("!!document.querySelector('link[rel=manifest]') && !!document.querySelector('link[rel=apple-touch-icon]')"), "página tem manifesto e ícone de aplicativo")
    man = await pg.evaluate("fetch('laboratorio.webmanifest').then(r => r.json())")
    ok(man["start_url"] == "laboratorio.html" and man["display"] == "standalone" and len(man["icons"]) >= 2, "manifesto abre direto no laboratório, em tela cheia")
    await pg.evaluate("const e = new Event('beforeinstallprompt'); e.prompt = () => { window.__pediu = true }; e.userChoice = Promise.resolve({}); window.dispatchEvent(e)")
    ok(await pg.is_visible("#lk-instalar"), "botão Instalar app aparece quando o navegador permite")
    await pg.click("#lk-instalar"); ok(await pg.evaluate("window.__pediu === true"), "botão chama a instalação do navegador")
    m, e2 = await abrir(b, ADMIN, "admin", db, 390)
    barra = await m.evaluate("(() => { const r = document.querySelector('.abas').getBoundingClientRect(); return [Math.round(r.bottom), innerHeight, getComputedStyle(document.querySelector('.abas')).position]; })()")
    ok(barra[2] == "fixed" and abs(barra[0] - barra[1]) <= 1, "no celular as abas ficam fixas embaixo, como num aplicativo")
    await m.click('[data-ta] .info >> nth=0'); await m.wait_for_timeout(100)
    ok("fruta" in (await m.inner_text(".dica")).lower(), "ⓘ da tarefa mostra como fazer")
    await m.click('[data-aba="trechos"]'); ok(await m.is_visible("#painel-trechos"), "trocar de aba pela barra de baixo")
    await m.click('[data-aba="tarefas"]')
    ok(not await m.evaluate("document.documentElement.scrollWidth > innerWidth + 1"), "celular sem rolagem lateral")
    await m.screenshot(path="tests/saida/laboratorio_tarefas_celular.png", full_page=True)
    erros = sem_esperados(erros + e2)
    ok(not erros, "sem erros na página " + str(erros))
    await b.close()
asyncio.run(main())
