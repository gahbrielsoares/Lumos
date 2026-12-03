"""Simulações no nicho clínica: rodam do começo ao fim, nada é gravado e nenhum termo de outro nicho aparece."""
import asyncio, sys, re, os
from playwright.async_api import async_playwright
_src = open('tests/navegador/base_paginas.py').read().split("async def run(page):")[0]
_src = _src.replace("document.body.dataset.nicho='restaurante'", "document.body.dataset.nicho='clinica'")
exec(_src)
PROIBIDOS = re.compile(r"\b(mesa|mesas|garçom|garçons|cardápio|restaurante|burger|picanha|pizza|cerveja|cozinha|cimento|porcelanato|showroom|prato|pratos|delivery|Adalberto)\b", re.I)
PAGINAS = sys.argv[1:] or ["dashboard", "kanban", "agendamentos", "products", "financeiro", "relatorios", "agents", "pdv", "settings", "equipe", "compras", "estoque", "integracoes"]
falhas = []
async def run(page):
  async with async_playwright() as p:
    b = await p.chromium.launch(executable_path=os.environ.get("LUMOS_CHROMIUM") or None)
    pg = await b.new_page(viewport={"width": 1366, "height": 820}); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)[:150]))
    async def route(r):
      name = r.request.url.split("/js/")[-1].split("?")[0]
      if name in STUBS: await r.fulfill(body=STUBS[name], content_type="application/javascript")
      else: await r.continue_()
    await pg.route("**/js/*.js*", route); await pg.route("**/cdn.jsdelivr.net/**", lambda r: r.fulfill(body="window.Chart=function(){return {destroy(){},update(){}}};", content_type="application/javascript"))
    await pg.goto(f"http://localhost:8765/{page}.html")
    try: await pg.wait_for_selector('[data-tool="simular"]', timeout=8000)
    except Exception: falhas.append(f"{page}: sem o botão Simular {errs}"); await b.close(); return
    await pg.click('[data-tool="simular"]'); await pg.wait_for_selector(".sim-intro")
    intro = await pg.inner_text(".sim-intro")
    await pg.click('[data-s="go"]')
    textos = [intro]; i = 0
    while True:
      await pg.wait_for_selector("#sim-painel"); await pg.wait_for_timeout(300); i += 1
      textos.append(await pg.inner_text("#sim-painel"))
      textos.append(" ".join(await pg.eval_on_selector_all("[data-sim-tmp]", "e=>e.map(x=>x.innerText)")))
      if i == 2: await pg.screenshot(path=f"tests/saida/clinica_{page}.png")
      last = (await pg.inner_text('#sim-painel [data-s="ok"]')) == "Concluir"
      await pg.click('#sim-painel [data-s="ok"]')
      if last: break
    await pg.wait_for_timeout(300)
    restos = await pg.evaluate('document.querySelectorAll("[data-sim-tmp],.sim-mark").length')
    gravou = await pg.evaluate('window.__w||0')
    achados = sorted({m.group(0).lower() for t in textos for m in PROIBIDOS.finditer(t)})
    ok = not achados and not restos and not gravou and not errs
    if not ok: falhas.append(f"{page}: termos={achados} restos={restos} gravações={gravou} erros={errs}")
    print(("ok: " if ok else "FALHOU: ") + f"{page} ({i} passos)" + (f" termos de outro nicho: {achados}" if achados else ""))
    await b.close()
for pagina in PAGINAS: asyncio.run(run(pagina))
print("FALHOU: " + " | ".join(falhas) if falhas else "ok: todas as simulações de clínica")
