"""Laboratório, aba Pacientes: colar registro cria a ficha, sessões somam, estado da semana, jornada, áreas, livros, anamnese e edição."""
import asyncio, os, sys, json, datetime
sys.path.insert(0, os.path.dirname(__file__))
from playwright.async_api import async_playwright
from base_laboratorio import abrir, sem_esperados
ADMIN = "{ user: { id: 'u1' } }"
hoje = datetime.date.today()
d = lambda n: (hoje - datetime.timedelta(days=n)).isoformat()
REG1 = "Aqui está o seu registro:\n" + json.dumps({ "lumos": "registro", "paciente": "Senhor Dark Gray",
  "anamnese": [{ "g": "Gostos", "p": "Que música te acalma?", "r": "MPB e jazz" }, { "g": "Sono", "p": "Quantas horas dorme?", "r": "6" }],
  "observacoes": "Paciente curioso, reage com frustração à falta de reciprocidade.",
  "sessao": { "data": d(10), "tema": "Psicologia", "titulo": "Por que dói ficar sem resposta", "livro": "Nação Dopamina", "autor": "Anna Lembke",
    "resumo": "Expectativa e recompensa.", "avaliacao": "Boa entrega.", "humor": 2, "estado": "melancólico", "dominios": { "regulacao": 30, "recompensa": 25, "inventado": 99 } } }, ensure_ascii=False) + "\nBoa sessão!"
REG2 = json.dumps({ "paciente": "senhor dark gray", "anamnese": [{ "g": "Sono", "p": "Quantas horas dorme?", "r": "7" }],
  "sessao": { "data": d(1), "tema": "Filosofia", "titulo": "Estoicismo na prática", "livro": "Meditações", "autor": "Marco Aurélio", "humor": 4, "estado": "sereno", "dominios": { "regulacao": 45, "sabedoria": 50, "corpo": 140 } } })
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(executable_path=os.environ.get("LUMOS_CHROMIUM") or None)
    ok = lambda c, m: print(("ok: " if c else "FALHOU: ") + m)
    pg, erros = await abrir(b, ADMIN, "admin", { "lab_itens": [], "lab_pacientes": [], "lab_sessoes": [] }, aba="pacientes")
    ok("Nenhum paciente" in await pg.inner_text("#painel-pacientes"), "sem pacientes: explica como começar")
    await pg.click("#p-colar"); await pg.fill("#r-texto", "texto qualquer"); await pg.click("#r-salvar")
    ok("Não encontrei" in await pg.inner_text("#r-msg"), "avisa quando o texto colado não tem registro")
    await pg.fill("#r-texto", '{ "paciente": "X", "sessao": {'); await pg.click("#r-salvar")
    ok("incompleto" in await pg.inner_text("#r-msg") or "Não encontrei" in await pg.inner_text("#r-msg"), "avisa quando o registro está cortado")
    await pg.fill("#r-texto", REG1); await pg.click("#r-salvar"); await pg.wait_for_timeout(400)
    db = await pg.evaluate("window.__DB")
    ok(len(db["lab_pacientes"]) == 1 and db["lab_pacientes"][0]["nome"] == "Senhor Dark Gray" and len(db["lab_pacientes"][0]["anamnese"]) == 2, "registro cria o paciente com a anamnese")
    s = db["lab_sessoes"][0] if db["lab_sessoes"] else {}
    ok(s.get("paciente_id") == db["lab_pacientes"][0]["id"] and s.get("dominios") == { "regulacao": 30, "recompensa": 25 } and s.get("humor") == 2, "sessão gravada, só com áreas conhecidas")
    texto = await pg.inner_text("#painel-pacientes")
    ok("Senhor Dark Gray" in texto and "leitura do caso" in texto.lower() and "reciprocidade" in texto, "abre a ficha do paciente depois de colar")
    dica = await pg.get_attribute(".bloco >> nth=0 >> .info", "data-info")
    ok("Nenhuma sessão nos últimos 7 dias" in dica and "Melancólico" in texto, "estado: sem sessão na semana mostra o último estado (explicação no ⓘ)")
    await pg.click("#f-colar"); await pg.fill("#r-texto", REG2); await pg.click("#r-salvar"); await pg.wait_for_timeout(400)
    db = await pg.evaluate("window.__DB")
    ok(len(db["lab_pacientes"]) == 1 and len(db["lab_sessoes"]) == 2, "segundo registro soma na mesma ficha (nome sem diferenciar maiúsculas)")
    an = db["lab_pacientes"][0]["anamnese"]
    ok(len(an) == 2 and [x["r"] for x in an if x["p"] == "Quantas horas dorme?"] == ["7"], "anamnese atualiza a resposta sem duplicar a pergunta")
    ok(db["lab_sessoes"][1]["dominios"].get("corpo") == 100, "nota acima de 100 fica em 100")
    texto = await pg.inner_text("#painel-pacientes")
    dica = await pg.get_attribute(".bloco >> nth=0 >> .info", "data-info")
    ok("Bem" in texto and "últimos 7 dias" in dica, "estado desta semana pela sessão recente")
    await pg.click(".bloco >> nth=0 >> .info"); await pg.wait_for_timeout(100)
    ok(await pg.locator(".dica").count() == 1 and "últimos 7 dias" in await pg.inner_text(".dica"), "tocar no ⓘ abre a explicação")
    await pg.click("h2"); await pg.wait_for_timeout(100)
    ok(await pg.locator(".dica").count() == 0, "tocar fora fecha a explicação")
    ok("de 100" not in texto and "córtex pré-frontal" not in texto, "explicações não ficam espalhadas na tela")
    ok("Domínio" in await pg.inner_text(".bloco >> nth=1"), "jornada pela média do valor mais recente de cada área (55: Domínio)")
    ok("▲ 15" in texto, "mostra quanto a área subiu desde a sessão anterior")
    ok("Nação Dopamina" in texto and "Meditações" in texto and "2 livros estudados" in texto, "livros estudados")
    ok(await pg.locator(".grafico polyline").count() == 1, "gráfico de humor com duas sessões")
    ok(await pg.locator(".sessao").count() == 2 and "Estoicismo" in await pg.inner_text(".sessao >> nth=0"), "sessões da mais recente para a mais antiga")
    await pg.screenshot(path="tests/saida/laboratorio_ficha.png", full_page=True)
    await pg.click(".sessao >> nth=1")
    ok("Expectativa e recompensa" in await pg.inner_text(".modal") and "Anna Lembke" in await pg.inner_text(".modal"), "abre os detalhes da sessão")
    await pg.click("#v-editar"); await pg.fill("#s-titulo", "Sem resposta: a química da espera"); await pg.click("#s-salvar"); await pg.wait_for_timeout(300)
    db = await pg.evaluate("window.__DB")
    ok(any(x["titulo"] == "Sem resposta: a química da espera" for x in db["lab_sessoes"]), "edita a sessão")
    await pg.click("#f-sessao"); await pg.click("#s-salvar")
    ok("título" in await pg.inner_text("#s-msg"), "sessão manual exige título")
    await pg.fill("#s-titulo", "Conversa livre"); await pg.select_option("#s-humor", "3"); await pg.fill('[data-dom="foco"]', "40"); await pg.click("#s-salvar"); await pg.wait_for_timeout(300)
    db = await pg.evaluate("window.__DB")
    nova = [x for x in db["lab_sessoes"] if x["titulo"] == "Conversa livre"]
    ok(nova and nova[0]["humor"] == 3 and nova[0]["dominios"] == { "foco": 40 }, "cria sessão manual com humor e área")
    await pg.click("#f-voltar")
    ok(await pg.locator(".paciente").count() == 1 and "3 sessões" in await pg.inner_text(".paciente"), "lista de pacientes com o resumo")
    await pg.click("#p-novo"); await pg.fill("#e-nome", "SENHOR DARK GRAY"); await pg.click("#e-salvar")
    ok("Já existe" in await pg.inner_text("#e-msg"), "não deixa criar paciente com nome repetido")
    m, e2 = await abrir(b, ADMIN, "admin", db, 390, aba="pacientes")
    await m.click(".paciente"); await m.wait_for_timeout(200)
    ok(not await m.evaluate("document.documentElement.scrollWidth > innerWidth + 1"), "ficha no celular sem rolagem lateral")
    await m.screenshot(path="tests/saida/laboratorio_ficha_celular.png", full_page=True)
    erros = sem_esperados(erros + e2)
    ok(not erros, "sem erros na página " + str(erros))
    await b.close()
asyncio.run(main())
