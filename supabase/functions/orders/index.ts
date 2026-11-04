// Edge Function: orders
// Ciclo do pedido de venda depois que a IA fecha com o cliente:
//   approve      -> vendedor (ou aprovação automática) confere; cliente recebe resumo + link de pagamento
//   mark_paid    -> vendedor confirma que recebeu (Pix manual, maquininha...)
//   cancel       -> encerra o pedido
//   get_public   -> página de pagamento (simulado) lê o resumo do pedido pelo token do link
//   pay_simulated-> página de pagamento simulado "paga" o pedido
// Ao ser pago: pedido vira "pago", lead vai pra "Fechado"/cliente e o cliente recebe
// confirmação, número do pedido, nota fiscal, entrega/retirada e o agradecimento.
//
// Deploy com "Enforce JWT verification" DESLIGADO: a página de pagamento é pública.
// A função confere sozinha quem pode fazer o quê (login do dono, chave interna ou token do link).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SITE_URL = (Deno.env.get("SITE_URL") || "https://gahbrielsoares.github.io/Lumos").replace(/\/$/, "");
const supabase = createClient(SUPABASE_URL, SERVICE_KEY);
const ORIGEM_LOG = "orders";
// ---------- Histórico do sistema (Painel Admin): o essencial de cada passo, nunca chaves ou conversas ----------
// deno-lint-ignore no-explicit-any
async function registrarEvento(e: { owner?: string | null; tipo?: "info" | "aviso" | "erro"; acao: string; msg?: string; dados?: any; ref?: string | null }) {
  try {
    await supabase.from("eventos_sistema").insert({ owner_id: e.owner || null, origem: ORIGEM_LOG, tipo: e.tipo || "info", acao: e.acao,
      mensagem: e.msg ? String(e.msg).slice(0, 500) : null, dados: e.dados ?? null, ref_id: e.ref ? String(e.ref) : null });
  } catch (_) { /* o histórico nunca pode derrubar o fluxo principal */ }
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const onlyDigits = (s: unknown) => String(s || "").replace(/\D/g, "");
const brl = (n: number) => Number(n || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const qtyTxt = (n: number) => String(Math.round(n * 1000) / 1000).replace(".", ",");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UNIT: Record<string, string> = { m2: "m²", saco: "saco(s)", unidade: "un.", caixa: "cx", metro: "m", kg: "kg", litro: "L", rolo: "rolo(s)" };
const METODO: Record<string, string> = {
  pix: "Pix", cartao: "Cartão de crédito", boleto: "Boleto", manual: "Pagamento confirmado pela loja",
  credito: "Cartão de crédito", debito: "Cartão de débito", dinheiro: "Dinheiro",
};

const SIM_PAGAMENTO = { provider: "simulado", config: { metodos: ["pix", "cartao", "boleto"], max_parcelas: 10, parcelas_sem_juros: 3, validade_link_horas: 24 } };
const SIM_OBS_ENTREGA = "A descarga é feita no térreo, na calçada ou na garagem. Em condomínio, deixe a portaria avisada e confira se o caminhão tem acesso.";
const JUROS_MES = 0.0199; // mesma regra da página de pagamento simulado

// Valor cobrado no cartão (com juros acima das parcelas sem juros)
function valorCartao(total: number, parcelas: number, semJuros: number) {
  const t = parcelas > semJuros ? total * (1 + JUROS_MES * parcelas) : total;
  return Math.round(t * 100) / 100;
}

const maskDoc = (doc: string) => {
  const d = onlyDigits(doc);
  if (d.length === 11) return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
  if (d.length === 14) return `${d.slice(0, 2)}.***.***/${d.slice(8, 12)}-**`;
  return ""; // documento incompleto: não exibe
};
const validEmail = (v: unknown) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v || "").trim());
const docLabel = (doc: string) => {
  const m = maskDoc(doc);
  return m ? `${onlyDigits(doc).length === 14 ? "CNPJ" : "CPF"} ${m}` : "";
};

// "2 dias úteis" -> data prevista (dias úteis, fuso de Brasília)
function previsao(prazo: string | null): string | null {
  if (!prazo) return null;
  const m = String(prazo).match(/(\d+)\s*dias?\s*(úteis|uteis|útil|util)?/i);
  if (!m) return null;
  const n = Number(m[1]);
  const uteis = !!m[2];
  const d = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  let left = n;
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    const wd = d.getDay();
    if (!uteis || (wd !== 0 && wd !== 6)) left--;
  }
  const dia = d.toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", "");
  return `${dia}, ${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}`;
}

// deno-lint-ignore no-explicit-any
function enderecoTxt(e: any): string {
  const a = e?.endereco;
  if (!a) return e?.local || "";
  const linha1 = [a.rua, a.numero].filter(Boolean).join(", ");
  const partes = [
    [linha1, a.complemento].filter(Boolean).join(", "),
    [a.bairro, a.cidade].filter(Boolean).join(", "),
    a.cep ? `CEP ${String(a.cep).replace(/^(\d{5})(\d{3})$/, "$1-$2")}` : "",
  ].filter(Boolean);
  const extras = [
    a.tipo_imovel ? `Imóvel: ${a.tipo_imovel}` : "",
    a.referencia ? `Referência: ${a.referencia}` : "",
    a.recebedor ? `Quem recebe: ${a.recebedor}` : "",
    e?.janela ? `Período: ${e.janela}` : "",
  ].filter(Boolean);
  return [partes.join("\n"), extras.join("\n")].filter(Boolean).join("\n") || e?.local || "";
}

// ---------- ERP: venda paga -> receita no Financeiro e baixa no Estoque ----------
// deno-lint-ignore no-explicit-any
async function registrarVendaNoErp(order: any, metodo: string, valorRecebido: number) {
  try {
    const { data: ja } = await supabase.from("fin_lancamentos").select("id").eq("origem", "venda").eq("ref_id", order.id).maybeSingle();
    if (!ja) {
      const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
      const onde = order.entrega?.tipo === "mesa" ? `, ${order.entrega.local || "Mesa"}` : "";
      await supabase.from("fin_lancamentos").insert({
        owner_id: order.owner_id, tipo: "receita", descricao: `Venda #${order.numero}${onde}${order.cliente?.nome ? `, ${order.cliente.nome}` : ""}`,
        categoria: "Vendas", valor: Math.round(Number(valorRecebido || order.total) * 100) / 100,
        vencimento: hoje, pago_em: hoje, forma: METODO[metodo] || metodo, origem: "venda", ref_id: order.id,
      });
    }
    // Baixa no estoque. Prato com ficha técnica: baixa os insumos (com a perda do preparo).
    // Sem ficha: baixa o próprio produto, se o estoque dele for controlado.
    const { data: jaBaixou } = await supabase.from("estoque_mov").select("id").eq("origem", "venda").eq("ref_id", order.id).limit(1);
    if (jaBaixou?.length) return;
    const baixar = async (productId: string, quantidade: number, motivo: string, insumo: boolean) => {
      const { data: prod } = await supabase.from("products").select("id, estoque").eq("id", productId).maybeSingle();
      if (!prod || (prod.estoque == null && !insumo)) return;
      const q = Math.round(quantidade * 10000) / 10000;
      if (!(q > 0)) return;
      const saldo = Math.round((Number(prod.estoque || 0) - q) * 1000) / 1000;
      await supabase.from("products").update({ estoque: saldo }).eq("id", prod.id);
      await supabase.from("estoque_mov").insert({
        owner_id: order.owner_id, product_id: prod.id, tipo: "saida", quantidade: q,
        saldo_apos: saldo, motivo, origem: "venda", ref_id: order.id,
      });
    };
    for (const it of (order.itens || []) as { product_id?: string; quantidade: number; taxa?: boolean; nome?: string }[]) {
      if (!it.product_id || it.taxa) continue;
      const { data: ficha } = await supabase.from("product_recipes").select("insumo_id, quantidade, perda_pct").eq("product_id", it.product_id);
      if (ficha?.length) {
        for (const r of ficha) {
          const porUnidade = Number(r.quantidade) / (1 - Number(r.perda_pct || 0) / 100);
          await baixar(r.insumo_id, porUnidade * Number(it.quantidade), `Venda #${order.numero}: ${it.nome || "prato"}`, true);
        }
        continue;
      }
      await baixar(it.product_id, Number(it.quantidade), `Venda #${order.numero}`, false);
    }
  } catch (err) {
    console.error("Falha ao registrar venda no ERP:", err);
  }
}

// ---------- NFC-e automática depois do pagamento ----------
// Se a loja conectou o emissor em "Notas fiscais" com "emitir após o pagamento", pede a nota para a função fiscal.
// Nunca trava a venda: se a nota falhar, ela fica com erro na tela de Notas fiscais para emitir de novo.
// deno-lint-ignore no-explicit-any
async function emitirNfceAutomatica(order: any) {
  try {
    if (!order?.id || order.simulado) return;
    const { data: nf } = await supabase.from("integrations").select("enabled, provider, config").eq("owner_id", order.owner_id).eq("kind", "nota_fiscal").maybeSingle();
    if (!nf?.enabled || nf.provider !== "focusnfe" || (nf.config?.emitir_quando || "apos_pagamento") !== "apos_pagamento") return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    const res = await fetch(`${SUPABASE_URL}/functions/v1/fiscal`, {
      method: "POST", signal: ctrl.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY },
      body: JSON.stringify({ action: "emitir", owner_id: order.owner_id, sales_order_id: order.id }),
    });
    clearTimeout(timer);
    if (!res.ok) {
      const txt = (await res.text()).slice(0, 300);
      console.error("NFC-e automática não emitida:", res.status, txt);
      await registrarEvento({ owner: order.owner_id, tipo: "erro", acao: "nota_automatica_falhou", msg: `Venda #${order.numero}: ${txt}`, ref: order.id });
    }
  } catch (err) {
    console.error("Falha na NFC-e automática:", err);
    await registrarEvento({ owner: order?.owner_id, tipo: "erro", acao: "nota_automatica_falhou", msg: `Venda #${order?.numero}: ${String(err)}`, ref: order?.id });
  }
}

// Horário previsto (Brasília) daqui a N minutos
function horaPrevista(min: number) {
  const d = new Date(Date.now() + min * 60000);
  return d.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
}

// Pedido de restaurante (delivery/retirada) vai pra tela da Cozinha
// deno-lint-ignore no-explicit-any
async function sendToKitchen(ctx: any) {
  const { order } = ctx;
  const { data: exists } = await supabase.from("orders").select("id").eq("sales_order_id", order.id).maybeSingle();
  if (exists) return exists.id;
  const tipo = order.entrega?.tipo === "retirada" ? "retirada" : "delivery";
  const itens = (order.itens || []).filter((i: { taxa?: boolean }) => !i.taxa);
  const { data: ticket, error } = await supabase.from("orders").insert({
    owner_id: order.owner_id, lead_id: order.lead_id, table_session_id: null, tipo, sales_order_id: order.id,
    status: "novo_pedido", total: order.subtotal,
    observacao: [order.cliente?.nome, tipo === "delivery" ? order.entrega?.endereco?.bairro || order.entrega?.local : "Retirada"].filter(Boolean).join(" · "),
  }).select().single();
  if (error) { console.error("Erro ao mandar pra cozinha:", error.message); return null; }
  await supabase.from("order_items").insert(itens.map((i: { product_id: string | null; nome: string; quantidade: number; preco_unitario: number; observacao?: string }) => ({
    order_id: ticket.id, product_id: i.product_id, product_name: i.nome, quantity: Math.round(Number(i.quantidade)),
    unit_price: i.preco_unitario ?? 0, observacao: i.observacao || null,
  })));
  return ticket.id;
}

// Delivery: a equipe escolhe se o pedido pago vai sozinho para a cozinha ou só quando ela mandar
async function cozinhaManual(ownerId: string) {
  const { data } = await supabase.from("delivery_config").select("cozinha").eq("owner_id", ownerId).maybeSingle().then((r) => r, () => ({ data: null }));
  return data?.cozinha === "manual";
}

// deno-lint-ignore no-explicit-any
function previsaoCozinha(order: any) {
  const e = order.entrega || {};
  const total = Number(e.tempo_preparo || 25) + (e.tipo === "retirada" ? 0 : Number(e.tempo_entrega || 40));
  return e.tipo === "retirada"
    ? `🥡 Fica pronto por volta das *${horaPrevista(total)}*, é só retirar no balcão informando o pedido *#${order.numero}*.`
    : `🛵 Previsão de entrega: por volta das *${horaPrevista(total)}*. Te aviso por aqui quando sair!`;
}

const DEFAULT_THANKS = "Obrigado pela preferência! 💛 Qualquer dúvida sobre o pedido ou a instalação, é só chamar aqui. Boa obra!";

// ---------- WhatsApp ----------
// deno-lint-ignore no-explicit-any
async function sendText(wa: any, to: string, text: string) {
  if (!wa?.base_url || !wa?.api_key) { console.error("Agente sem provedor de WhatsApp configurado"); return false; }
  const res = wa.vendor === "evolution"
    ? await fetch(`${wa.base_url}/message/sendText/${wa.instance_id}`, {
        method: "POST", headers: { "Content-Type": "application/json", apikey: wa.api_key }, body: JSON.stringify({ number: to, text }),
      })
    : await fetch(`${wa.base_url}/send/text`, {
        method: "POST", headers: { "Content-Type": "application/json", token: wa.api_key }, body: JSON.stringify({ number: to, text }),
      });
  if (!res.ok) console.error("Falha ao enviar:", res.status, await res.text());
  return res.ok;
}

// Salva no histórico (antes de enviar, pro eco do webhook não duplicar) e envia
// deno-lint-ignore no-explicit-any
async function sendToCustomer(ctx: any, text: string) {
  await supabase.from("messages").insert({ lead_id: ctx.lead.id, direction: "out", sender: "sistema", text });
  await sendText(ctx.wa, onlyDigits(ctx.lead.phone), text);
}

// ---------- Contexto do pedido ----------
async function loadContext(orderId: string) {
  const { data: order } = await supabase.from("sales_orders").select("*").eq("id", orderId).maybeSingle();
  if (!order) return null;
  let [{ data: lead }, { data: agent }, { data: wa }, { data: integrations }] = await Promise.all([
    supabase.from("leads").select("*").eq("id", order.lead_id).maybeSingle(),
    supabase.from("agents").select("*").eq("id", order.agent_id).maybeSingle(),
    supabase.from("whatsapp_provider_config").select("*").eq("agent_id", order.agent_id).maybeSingle(),
    supabase.from("integrations").select("kind, provider, enabled, config").eq("owner_id", order.owner_id),
  ]);
  // Pedido sem agente (lançado pela equipe): usa o WhatsApp conectado da loja, se houver, para avisar o cliente
  if (!wa?.base_url && !order.agent_id) {
    const { data: ags } = await supabase.from("agents").select("id, is_simulator").eq("owner_id", order.owner_id);
    for (const a of (ags || []).sort((x, y) => Number(!!x.is_simulator) - Number(!!y.is_simulator))) {
      const { data: w } = await supabase.from("whatsapp_provider_config").select("*").eq("agent_id", a.id).maybeSingle();
      if (w?.base_url && w?.api_key) { wa = w; break; }
    }
  }
  // deno-lint-ignore no-explicit-any
  const get = (k: string) => (integrations || []).find((i: any) => i.kind === k && i.enabled);
  const simulated = !!(order.simulado || agent?.is_simulator);
  // Simulador: usa o pagamento de mentira, a não ser que a loja tenha Mercado Pago ou Asaas ativo em ambiente de TESTE
  // (sem dinheiro de verdade). Assim dá para testar o link real pelo simulador. Em produção, continua o de mentira.
  const pagLoja = get("pagamento");
  const pagTeste = pagLoja && ["mercadopago", "asaas"].includes(pagLoja.provider) && (pagLoja.config?.ambiente || "teste") === "teste" ? pagLoja : null;
  return {
    order, lead, agent, wa, simulated,
    vendas: get("vendas")?.config || {},
    pagamento: simulated ? (pagTeste || SIM_PAGAMENTO) : pagLoja || null,
    notaFiscal: simulated ? { provider: "simulado" } : get("nota_fiscal") || null,
    obsEntrega: get("frete")?.config?.observacao_entrega || (simulated ? SIM_OBS_ENTREGA : ""),
  };
}

// deno-lint-ignore no-explicit-any
function orderSummary(order: any) {
  const linhas = (order.itens || []).map((i: any) => {
    if (i.taxa) return `• ${i.nome}, ${brl(i.subtotal)}`;
    const qtd = i.caixas ? `${i.caixas} cx (${qtyTxt(i.quantidade)} m²)` : `${qtyTxt(i.quantidade)} ${UNIT[i.unidade] || i.unidade}`;
    return `• ${qtd}, ${i.nome}, ${brl(i.subtotal)}${i.observacao ? `\n   _obs.: ${i.observacao}_` : ""}`;
  });
  const e = order.entrega || {};
  if (e.tipo === "mesa") {
    // Conta da mesa: consumo primeiro, depois taxa de serviço e couvert
    const consumo = (order.itens || []).filter((i: { taxa?: boolean }) => !i.taxa);
    const extras = (order.itens || []).filter((i: { taxa?: boolean }) => i.taxa);
    const fmt = (i: { nome: string; quantidade: number; subtotal: number; taxa?: boolean }) =>
      i.taxa ? `${i.nome}: ${brl(i.subtotal)}` : `• ${qtyTxt(i.quantidade)}x ${i.nome}, ${brl(i.subtotal)}`;
    const soma = consumo.reduce((t: number, i: { subtotal: number }) => t + Number(i.subtotal), 0);
    return `${consumo.map(fmt).join("\n")}\n\nConsumo: ${brl(soma)}${extras.length ? `\n${extras.map(fmt).join("\n")}` : ""}\n*Total: ${brl(order.total)}*`;
  }
  const freteLinha = e.tipo === "retirada"
    ? (e.cozinha ? "Retirada no balcão: sem taxa" : "Retirada na loja: sem custo")
    : e.cozinha ? `Taxa de entrega${e.local ? ` (${e.local})` : ""}: ${Number(order.frete) === 0 ? "grátis 🎉" : brl(order.frete)}`
    : `Frete${e.local ? ` (${e.local})` : ""}: ${Number(order.frete) === 0 ? "grátis 🎉" : brl(order.frete)}${e.prazo ? `, ${e.prazo}` : ""}`;
  const end = e.tipo === "retirada" ? "" : enderecoTxt(e);
  const c = order.cliente || {};
  const cli = c.nome || c.razao_social
    ? `\n\n👤 ${c.razao_social ? `${c.razao_social} (contato: ${c.nome || "-"})` : c.nome}${docLabel(c.cpf || "") ? ` · ${docLabel(c.cpf)}` : ""}${c.ie ? ` · IE ${c.ie}` : ""}`
    : "";
  return `${linhas.join("\n")}\n\nSubtotal: ${brl(order.subtotal)}\n${freteLinha}\n*Total: ${brl(order.total)}*${cli}${end ? `\n\n📍 *Entrega em:*\n${end}` : ""}\n\nSe algo estiver errado, é só me avisar antes de pagar. 😉`;
}

// ---------- Ações ----------
// ---------- Link de pagamento real (Mercado Pago ou Asaas) ----------
// A loja cola a chave em Integrações > Pagamento. O link sai com o valor exato do pedido e o pagamento é
// confirmado sozinho pela função "pagamentos" (que confere direto no provedor antes de dar baixa).
// deno-lint-ignore no-explicit-any
async function criarLinkPagamento(order: any, total: number, pag: any): Promise<{ link: string; ref: Record<string, unknown> } | { erro: string }> {
  const { data: integ } = await supabase.from("integrations").select("config, secrets").eq("owner_id", order.owner_id).eq("kind", "pagamento").maybeSingle();
  const chave = String(integ?.secrets?.access_token || "").trim();
  if (!chave) return { erro: "A chave de API do pagamento não foi informada em Integrações > Pagamento." };
  const c = { ...(pag.config || {}), ...(integ?.config || {}) };
  const teste = (c.ambiente || "teste") !== "producao";
  const horas = Math.max(1, Number(c.validade_link_horas || 24));
  const metodos: string[] = Array.isArray(c.metodos) && c.metodos.length ? c.metodos : ["pix", "cartao"];
  const parcelas = Math.max(1, Math.min(12, Number(c.max_parcelas || 1)));
  const titulo = `Pedido #${order.numero}`.slice(0, 120);
  const avisoUrl = `${SUPABASE_URL}/functions/v1/pagamentos`;
  try {
    if (pag.provider === "mercadopago") {
      const excluir = [!metodos.includes("cartao") && "credit_card", !metodos.includes("boleto") && "ticket"].filter(Boolean).map((id) => ({ id }));
      const r = await fetch("https://api.mercadopago.com/checkout/preferences", {
        method: "POST", headers: { Authorization: `Bearer ${chave}`, "Content-Type": "application/json", "X-Idempotency-Key": `pref-${order.id}-${Math.round(total * 100)}` },
        body: JSON.stringify({
          items: [{ id: String(order.numero), title: titulo, quantity: 1, currency_id: "BRL", unit_price: Math.round(total * 100) / 100 }],
          external_reference: order.id,
          notification_url: `${avisoUrl}?p=mercadopago&o=${order.id}`,
          expires: true, expiration_date_to: new Date(Date.now() + horas * 3600000).toISOString(),
          payment_methods: { installments: parcelas, excluded_payment_types: excluir },
          statement_descriptor: String(c.nome_fatura || "").slice(0, 22) || undefined,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { await registrarEvento({ owner: order.owner_id, tipo: "erro", acao: "link_falhou", msg: `Mercado Pago recusou o link do pedido #${order.numero}: ${d.message || r.status}`, dados: { status: r.status }, ref: order.id }); return { erro: `Mercado Pago recusou o link: ${d.message || r.status}.` }; }
      // Chave antiga de teste ("TEST-...") abre o link de sandbox. As credenciais atuais (inclusive as da conta de
      // teste vendedor, que têm formato de produção) usam o link normal, como pede o teste do Mercado Pago.
      const link = (chave.startsWith("TEST-") ? d.sandbox_init_point : d.init_point) || d.init_point || d.sandbox_init_point;
      if (!link) return { erro: "O Mercado Pago não devolveu o link." };
      await registrarEvento({ owner: order.owner_id, acao: "link_criado", msg: `Link do Mercado Pago para o pedido #${order.numero}: R$ ${total.toFixed(2)}`, dados: { provedor: "mercadopago", valor: total, ambiente: teste ? "teste" : "producao" }, ref: order.id });
      return { link, ref: { preference_id: d.id, ambiente: teste ? "teste" : "producao" } };
    }
    if (pag.provider === "asaas") {
      const base = teste ? "https://api-sandbox.asaas.com/v3" : "https://api.asaas.com/v3";
      const h = { access_token: chave, "Content-Type": "application/json", "User-Agent": "Lumos" };
      const tipo = metodos.length === 1 ? ({ pix: "PIX", cartao: "CREDIT_CARD", boleto: "BOLETO" } as Record<string, string>)[metodos[0]] || "UNDEFINED" : "UNDEFINED";
      const r = await fetch(`${base}/paymentLinks`, {
        method: "POST", headers: h,
        body: JSON.stringify({
          name: titulo, description: `${titulo}. Pagamento único.`, value: Math.round(total * 100) / 100,
          billingType: tipo, chargeType: parcelas > 1 && (tipo === "UNDEFINED" || tipo === "CREDIT_CARD") ? "INSTALLMENT" : "DETACHED",
          ...(parcelas > 1 ? { maxInstallmentCount: parcelas } : {}),
          dueDateLimitDays: 1, notificationEnabled: false,
          endDate: new Date(Date.now() + Math.max(horas, 24) * 3600000).toISOString().slice(0, 10),
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { await registrarEvento({ owner: order.owner_id, tipo: "erro", acao: "link_falhou", msg: `Asaas recusou o link do pedido #${order.numero}: ${d.errors?.[0]?.description || r.status}`, ref: order.id }); return { erro: `Asaas recusou o link: ${d.errors?.[0]?.description || r.status}.` }; }
      // Na primeira vez, registra sozinho o aviso de pagamento (webhook) na conta Asaas da loja
      if (!c.webhook_registrado) {
        const tokenAviso = crypto.randomUUID().replace(/-/g, "");
        const { data: dono } = await supabase.auth.admin.getUserById(order.owner_id).catch(() => ({ data: null }));
        const w = await fetch(`${base}/webhooks`, { method: "POST", headers: h, body: JSON.stringify({
          name: "Lumos", url: `${avisoUrl}?p=asaas&owner=${order.owner_id}`, email: dono?.user?.email || undefined, enabled: true, interrupted: false,
          apiVersion: 3, authToken: tokenAviso, sendType: "SEQUENTIALLY", events: ["PAYMENT_RECEIVED", "PAYMENT_CONFIRMED"],
        }) }).catch(() => null);
        if (w?.ok) await supabase.from("integrations").update({ config: { ...(integ?.config || {}), webhook_registrado: true }, secrets: { ...(integ?.secrets || {}), webhook_token: tokenAviso } }).eq("owner_id", order.owner_id).eq("kind", "pagamento");
        else console.error("Asaas: não foi possível registrar o aviso de pagamento automaticamente", w?.status);
      }
      await registrarEvento({ owner: order.owner_id, acao: "link_criado", msg: `Link do Asaas para o pedido #${order.numero}: R$ ${total.toFixed(2)}`, dados: { provedor: "asaas", valor: total, ambiente: teste ? "teste" : "producao" }, ref: order.id });
      return { link: d.url, ref: { link_id: d.id, ambiente: teste ? "teste" : "producao" } };
    }
  } catch (e) {
    console.error("Link de pagamento:", e);
    await registrarEvento({ owner: order.owner_id, tipo: "erro", acao: "link_falhou", msg: `Sem resposta do provedor (${pag.provider}) no pedido #${order.numero}: ${String(e)}`, ref: order.id });
    return { erro: "Não foi possível falar com o provedor de pagamento agora. Tente de novo em instantes." };
  }
  return { erro: "Provedor de pagamento não suportado." };
}

// deno-lint-ignore no-explicit-any
async function approve(ctx: any, freteManual: number | null) {
  const { order } = ctx;
  if (order.status !== "aguardando_aprovacao") return json({ error: "Este pedido já foi aprovado ou encerrado." }, 409);

  let frete = order.frete;
  if (freteManual != null && !isNaN(freteManual)) frete = Math.max(0, Number(freteManual));
  if (frete == null) {
    if (order.entrega?.tipo === "retirada") frete = 0;
    else return json({ error: "Informe o valor do frete antes de aprovar." }, 400);
  }
  const total = Math.round((Number(order.subtotal) + Number(frete)) * 100) / 100;

  const pag = ctx.pagamento;
  const token = crypto.randomUUID().replace(/-/g, "");
  const pref = order.pagamento?.preferencia;
  let pagamento: Record<string, unknown> = { ...(order.pagamento || {}), provider: pag?.provider || null };
  let payText = "";
  const isMesa = order.entrega?.tipo === "mesa";

  if (order.entrega?.cozinha && pref === "na_entrega") {
    // Restaurante, pagamento na entrega: sem link; o pedido já vai pra cozinha
    pagamento = { ...pagamento, provider: "na_entrega" };
    const det = order.pagamento?.detalhe ? ` (${order.pagamento.detalhe})` : "";
    const troco = order.pagamento?.troco && !/sem/i.test(order.pagamento.troco) ? `\nTroco para: *${/^\d/.test(order.pagamento.troco) ? brl(Number(String(order.pagamento.troco).replace(",", "."))) : order.pagamento.troco}*` : "";
    payText = `💵 Pagamento na ${order.entrega?.tipo === "retirada" ? "retirada" : "entrega"}${det}.${troco}`;
  } else if (pag?.provider === "simulado") {
    const link = `${SITE_URL}/pagamento-simulado.html?p=${order.id}&t=${token}`;
    const c = pag.config;
    pagamento = { provider: "simulado", token, link };
    pagamento = { ...(order.pagamento || {}), ...pagamento };
    payText = isMesa
      ? `💳 Pague por Pix ou cartão pelo link:\n${link}\n\nSe preferir, é só pedir a maquininha ao garçom. 😉`
      : order.entrega?.cozinha
        ? `💳 Pague com Pix ou cartão pelo link:\n${link}\n\nAssim que o pagamento cair, seu pedido vai direto pra cozinha. 👨‍🍳`
        : `💳 Pague com Pix, cartão (até ${c.max_parcelas}x, ${c.parcelas_sem_juros}x sem juros) ou boleto:\n${link}\n\nO link vale ${c.validade_link_horas} horas.`;
  } else if (pag?.provider === "presencial") {
    // Sem link (segurança contra golpes): paga na entrega/na obra ou na retirada, na maquininha, Pix ou dinheiro
    const c = pag.config || {};
    const nomes: Record<string, string> = { credito: "cartão de crédito", debito: "cartão de débito", pix: "Pix", dinheiro: "dinheiro" };
    const formas = (c.formas_presencial?.length ? c.formas_presencial : ["credito", "debito", "pix", "dinheiro"]).map((f: string) => nomes[f] || f);
    const parc = Number(c.parcelas_maquininha || 1) > 1 && formas.includes("cartão de crédito") ? ` (crédito em até ${c.parcelas_maquininha}x)` : "";
    const onde = order.entrega?.tipo === "retirada" ? "na retirada, aqui na loja" : "na entrega, no local combinado";
    pagamento = { ...(order.pagamento || {}), provider: "presencial", preferencia: order.entrega?.tipo === "retirada" ? "na_retirada" : "na_entrega" };
    payText = `💳 *Pagamento ${onde}*: ${formas.join(", ").replace(/, ([^,]*)$/, " ou $1")}${parc}.\nPor segurança, não enviamos links de pagamento. 🔒\n\nJá vamos separar seus produtos. 📦`;
  } else if (pag?.provider === "pix_manual") {
    pagamento = { provider: "pix_manual" };
    payText = `💠 Pagamento via Pix:\nChave: *${pag.config?.pix_chave || "-"}*${pag.config?.pix_titular ? `\nTitular: ${pag.config.pix_titular}` : ""}\n\nAssim que fizer o Pix, é só mandar o comprovante aqui que a gente confirma. 😉`;
  } else if (pag?.provider === "mercadopago" || pag?.provider === "asaas") {
    const r = await criarLinkPagamento({ ...order, total }, total, pag);
    if ("erro" in r) return json({ error: r.erro }, 502);
    const c = pag.config || {};
    pagamento = { ...(order.pagamento || {}), provider: pag.provider, token, link: r.link, ...r.ref };
    payText = isMesa
      ? `💳 Pague por Pix ou cartão pelo link:\n${r.link}\n\nSe preferir, é só pedir a maquininha ao garçom. 😉`
      : order.entrega?.cozinha
        ? `💳 Pague com Pix ou cartão pelo link:\n${r.link}\n\nAssim que o pagamento cair, seu pedido vai direto pra cozinha. 👨‍🍳`
        : `💳 Pague com Pix ou cartão${Number(c.max_parcelas || 1) > 1 ? ` (até ${c.max_parcelas}x)` : ""} pelo link:\n${r.link}\n\nO link vale ${c.validade_link_horas || 24} horas.`;
  } else if (pag?.provider) {
    return json({ error: `O envio automático de link pelo ${pag.provider} não é suportado. Escolha Mercado Pago, Asaas, Pix manual ou pagamento presencial em Integrações.` }, 501);
  } else {
    payText = "Em seguida nossa equipe te envia a forma de pagamento. 😉";
  }

  await supabase.from("sales_orders").update({
    frete, total, status: "aguardando_pagamento", approved_at: new Date().toISOString(), pagamento,
  }).eq("id", order.id);
  const updated = { ...order, frete, total };

  const head = isMesa
    ? `🧾 *Conta, ${order.entrega?.local || "Mesa"}*`
    : order.entrega?.cozinha ? `🧾 *Pedido #${order.numero}* registrado!` : `🧾 *Pedido #${order.numero}* conferido e aprovado!`;
  await sendToCustomer(ctx, `${head}\n\n${orderSummary(updated)}\n\n${payText}`);

  // Pagamento na entrega: o pedido vai pra cozinha agora (ou espera a equipe mandar, se o delivery estiver no manual)
  if (order.entrega?.cozinha && pref === "na_entrega") {
    await sleep(1000);
    if (await cozinhaManual(order.owner_id)) {
      await sendToCustomer(ctx, `✅ Pedido confirmado! Aguarde o início do preparo, te aviso por aqui. 👨‍🍳`);
    } else {
      await sendToKitchen({ ...ctx, order: updated });
      await sendToCustomer(ctx, `👨‍🍳 Seu pedido já foi pra cozinha!\n${previsaoCozinha(updated)}`);
    }
  }
  await supabase.from("leads").update({
    last_message_at: new Date().toISOString(),
    orcamento: { ...(ctx.lead.orcamento || {}), frete, aprovado_em: new Date().toISOString(), status: "aguardando_pagamento" },
  }).eq("id", ctx.lead.id);

  return json({ ok: true, status: "aguardando_pagamento", link: pagamento.link || null });
}

// deno-lint-ignore no-explicit-any
async function finalizePaid(ctx: any, metodo: string, parcelas: number | null) {
  const { order } = ctx;
  if (order.status === "pago") return json({ ok: true, already: true, numero: order.numero });
  await registrarEvento({ owner: order.owner_id, acao: "pagamento_confirmado", msg: `Pedido #${order.numero} pago: R$ ${Number(order.total).toFixed(2)} (${metodo}${parcelas && parcelas > 1 ? ` em ${parcelas}x` : ""})${ctx.simulated ? " [simulação]" : ""}`, dados: { metodo, parcelas, valor: Number(order.total) }, ref: order.id });
  if (order.status !== "aguardando_pagamento") return json({ error: "Este pedido não está aguardando pagamento." }, 409);

  const nf = ctx.notaFiscal?.provider && ctx.notaFiscal.provider !== "nenhum"
    ? String(order.numero).padStart(6, "0").replace(/(\d{3})(\d{3})$/, "$1.$2")
    : null;
  const paidAt = new Date().toISOString();

  await supabase.from("sales_orders").update({
    status: "pago", paid_at: paidAt, nf_numero: ctx.simulated ? nf : null,
    pagamento: { ...(order.pagamento || {}), metodo, parcelas },
  }).eq("id", order.id);

  await supabase.from("leads").update({
    stage: "fechado", is_client: true, last_message_at: paidAt,
    orcamento: { ...(ctx.lead.orcamento || {}), status: "pago", pago_em: paidAt },
  }).eq("id", ctx.lead.id);

  const semJuros = Number(ctx.pagamento?.config?.parcelas_sem_juros || 1);
  const cobrado = metodo === "cartao" && parcelas ? valorCartao(Number(order.total), parcelas, semJuros) : Number(order.total);
  // ERP: receita no Financeiro e baixa no Estoque (vale pra todos os tipos de venda)
  {
    const semJurosErp = Number(ctx.pagamento?.config?.parcelas_sem_juros || 1);
    const recebido = metodo === "cartao" && parcelas ? valorCartao(Number(order.total), parcelas, semJurosErp) : Number(order.total);
    await registrarVendaNoErp(order, metodo, recebido);
    await emitirNfceAutomatica({ ...order, status: "pago" });
  }

  // Conta da mesa: agradece e libera a mesa
  if (order.entrega?.tipo === "mesa") {
    const forma = METODO[metodo] || metodo;
    await supabase.from("sales_orders").update({ pagamento: { ...(order.pagamento || {}), metodo, parcelas, valor_cobrado: order.total } }).eq("id", order.id);
    await sendToCustomer(ctx, `✅ *Pagamento confirmado!*\n${order.entrega.local || "Mesa"}, *${brl(order.total)}* (${forma})${nf && ctx.simulated ? `\n🧾 Cupom fiscal (NFC-e) nº ${nf} _(demonstração)_` : ""}\n\nObrigado pela visita! Foi um prazer receber você. 🍻 Volte sempre!`);
    await releaseTable(order, ctx.lead.id);
    const seller = onlyDigits(ctx.vendas?.telefone_aprovacao);
    if (seller) await sendText(ctx.wa, seller, `💰 Conta paga, ${order.entrega.local}: ${brl(order.total)} (${forma})`);
    return json({ ok: true, numero: order.numero });
  }

  // Pagamento presencial (loja/entrega): o pedido já foi separado/entregue, só confirma o recebimento
  if (order.pagamento?.provider === "presencial") {
    const forma = METODO[metodo] || metodo;
    await sendToCustomer(ctx, `✅ Pagamento do pedido *#${order.numero}* recebido (${brl(order.total)}). Obrigado pela preferência!`);
    await sleep(1200);
    await sendToCustomer(ctx, ctx.vendas?.mensagem_pos_pagamento || DEFAULT_THANKS);
    const seller = onlyDigits(ctx.vendas?.telefone_aprovacao);
    if (seller) await sendText(ctx.wa, seller, `💰 Pedido #${order.numero} pago na ${order.pagamento?.preferencia === "na_retirada" ? "retirada" : "entrega"}: ${brl(order.total)} (${forma})`);
    return json({ ok: true, numero: order.numero });
  }

  // Restaurante com pagamento na entrega: o pedido já estava na cozinha, só confirma o recebimento
  if (order.entrega?.cozinha && order.pagamento?.preferencia === "na_entrega") {
    await sendToCustomer(ctx, `✅ Pagamento do pedido *#${order.numero}* recebido. Obrigado!`);
    await sleep(1000);
    await sendToCustomer(ctx, ctx.vendas?.mensagem_pos_pagamento || DEFAULT_THANKS);
    return json({ ok: true, numero: order.numero });
  }

  const formaTxt = metodo === "cartao" && parcelas
    ? `${METODO.cartao} em ${parcelas}x de ${brl(cobrado / parcelas)}${cobrado > Number(order.total) ? " (com juros do cartão)" : " sem juros"}`
    : METODO[metodo] || metodo;
  await supabase.from("sales_orders").update({ pagamento: { ...(order.pagamento || {}), metodo, parcelas, valor_cobrado: cobrado } }).eq("id", order.id);
  await sendToCustomer(ctx, `✅ *Pagamento confirmado!*\n\nPedido *#${order.numero}*\nValor: *${brl(cobrado)}*\nForma: ${formaTxt}\n\n${order.entrega?.cozinha ? "Aguarde o início do preparo do seu pedido. 👨‍🍳" : "Já estamos separando seus produtos. 📦"}`);

  // Delivery no manual: o pedido pago espera a equipe mandar para a cozinha (aba Delivery)
  if (order.entrega?.cozinha && (await cozinhaManual(order.owner_id))) return json({ ok: true, numero: order.numero });
  if (order.entrega?.cozinha) {
    await sendToKitchen(ctx);
    if (ctx.simulated && nf) {
      await sleep(1200);
      await sendToCustomer(ctx, `🧾 Cupom fiscal (NFC-e) nº *${nf}* emitido. _(demonstração)_`);
    }
    await sleep(1200);
    await sendToCustomer(ctx, `👨‍🍳 Seu pedido já está na cozinha!\n${previsaoCozinha(order)}`);
    await sleep(1200);
    await sendToCustomer(ctx, ctx.vendas?.mensagem_pos_pagamento || DEFAULT_THANKS);
    const seller = onlyDigits(ctx.vendas?.telefone_aprovacao);
    if (seller) await sendText(ctx.wa, seller, `💰 Pedido #${order.numero} pago (${formaTxt}), já na cozinha.`);
    return json({ ok: true, numero: order.numero, nf });
  }

  if (ctx.simulated && nf) {
    await sleep(1200);
    const c = order.cliente || {};
    const emNome = c.razao_social
      ? `\nEm nome de: ${c.razao_social}${docLabel(c.cpf || "") ? ` (${docLabel(c.cpf)}` : " ("}${c.ie ? `${docLabel(c.cpf || "") ? " · " : ""}IE ${c.ie}` : ""})`.replace(" ()", "")
      : c.nome ? `\nEm nome de: ${c.nome}${docLabel(c.cpf || "") ? ` (${docLabel(c.cpf)})` : " (consumidor final, sem CPF)"}` : "";
    const envio = validEmail(c.email) ? `Enviamos o PDF para *${c.email}*.` : "Se quiser o PDF, é só pedir que eu te mando por aqui.";
    await sendToCustomer(ctx, `🧾 Nota fiscal emitida: *NF-e nº ${nf}*${emNome}\n${envio}\n_(ambiente de demonstração, nota sem valor fiscal)_`);
  }

  await sleep(1200);
  const e = order.entrega || {};
  const quando = previsao(e.prazo);
  const entregaTxt = e.tipo === "retirada"
    ? `📍 *Retirada na loja*${e.local ? `\n${e.local}` : ""}\nAvisamos por aqui assim que o pedido estiver separado. É só informar o número *#${order.numero}* no balcão${order.cliente?.nome ? ` e o nome ${order.cliente.nome}` : ""}.`
    : `🚚 *Entrega agendada*\n${enderecoTxt(e)}${e.prazo ? `\n\nPrevisão: ${quando ? `*${quando}*` : e.prazo}${quando ? ` (${e.prazo})` : ""}` : ""}\nAvisamos por aqui quando o pedido sair para entrega.${ctx.obsEntrega ? `\n\nℹ️ ${ctx.obsEntrega}` : ""}`;
  await sendToCustomer(ctx, entregaTxt);

  await sleep(1200);
  await sendToCustomer(ctx, ctx.vendas?.mensagem_pos_pagamento || DEFAULT_THANKS);

  const seller = onlyDigits(ctx.vendas?.telefone_aprovacao);
  if (seller) await sendText(ctx.wa, seller, `💰 *Pagamento confirmado*, pedido #${order.numero}\nCliente: ${ctx.lead.name || ctx.lead.phone}\nValor: ${brl(cobrado)} (${formaTxt})`);

  return json({ ok: true, numero: order.numero, nf });
}

// Conta paga: desvincula o cliente da mesa; se ninguém mais estiver nela, fecha a sessão e libera a mesa
// deno-lint-ignore no-explicit-any
async function releaseTable(order: any, leadId: string) {
  const sessionId = order.table_session_id;
  await supabase.from("leads").update({ table_session_id: null, visit_status: "iniciado" }).eq("id", leadId);
  if (!sessionId) return;
  const { data: others } = await supabase.from("leads").select("id").eq("table_session_id", sessionId);
  if (!others?.length) {
    const { data: sess } = await supabase.from("table_sessions").update({ status: "fechada", closed_at: new Date().toISOString() })
      .eq("id", sessionId).select("table_id").maybeSingle();
    if (sess?.table_id) await supabase.from("restaurant_tables").update({ status: "livre" }).eq("id", sess.table_id);
  }
}

// Estabelecimento de quem está logado: o próprio usuário ou, se for da equipe, o dono
async function workspaceOf(userId: string | null) {
  if (!userId) return null;
  const { data: m } = await supabase.from("team_members").select("owner_id, ativo").eq("user_id", userId).maybeSingle();
  return m ? (m.ativo ? m.owner_id : null) : userId;
}

// ---------- PDV: venda no balcão ----------
// O preço vem sempre do cadastro do produto (nunca da tela). A venda segue o mesmo caminho das outras:
// financeiro, baixa no estoque (inclusive insumos pela ficha técnica), caixa, cozinha (opcional) e NFC-e automática.
// deno-lint-ignore no-explicit-any
async function pdvVenda(ownerId: string, userId: string, body: any) {
  // Cada venda vem com um código único da tela: se ela chegar duas vezes (internet caiu no meio), não duplica
  const idCliente = /^[0-9a-f-]{36}$/i.test(String(body.id_cliente || "")) ? String(body.id_cliente) : null;
  if (idCliente) {
    const { data: ja } = await supabase.from("sales_orders").select("numero, total, pagamento").eq("owner_id", ownerId).eq("pagamento->>id_cliente", idCliente).maybeSingle();
    if (ja) return json({ ok: true, repetida: true, numero: ja.numero, total: ja.total, troco: ja.pagamento?.troco || 0, nota: null });
  }
  const pedidos = (Array.isArray(body.itens) ? body.itens : [])
    .map((i: { product_id?: string; quantidade?: number; observacao?: string }) => ({ id: String(i.product_id || ""), q: Math.round(Number(i.quantidade || 0) * 1000) / 1000, obs: String(i.observacao || "").slice(0, 140) }))
    .filter((i: { id: string; q: number }) => i.id && i.q > 0);
  if (!pedidos.length) return json({ error: "Adicione ao menos um produto." }, 400);
  if (pedidos.length > 200) return json({ error: "Venda grande demais para o balcão." }, 400);
  const { data: prods } = await supabase.from("products").select("id, name, price, unit, active, is_insumo")
    .eq("owner_id", ownerId).in("id", [...new Set(pedidos.map((p: { id: string }) => p.id))]);
  const mapa = Object.fromEntries((prods || []).map((p) => [p.id, p]));
  const itens = [];
  for (const p of pedidos) {
    const prod = mapa[p.id];
    if (!prod || prod.is_insumo || prod.active === false || prod.price == null) return json({ error: "Um dos produtos não está disponível para venda. Atualize a tela." }, 400);
    const unit = Number(prod.price);
    itens.push({ product_id: prod.id, nome: prod.name, quantidade: p.q, unidade: prod.unit || "unidade", preco_unitario: unit, subtotal: Math.round(unit * p.q * 100) / 100, ...(p.obs ? { observacao: p.obs } : {}) });
  }
  const subtotal = Math.round(itens.reduce((t, i) => t + i.subtotal, 0) * 100) / 100;
  const desconto = Math.max(0, Math.round(Number(body.desconto || 0) * 100) / 100);
  if (desconto >= subtotal) return json({ error: "O desconto não pode ser igual ou maior que o valor da venda." }, 400);
  const total = Math.round((subtotal - desconto) * 100) / 100;
  const metodo = ["pix", "credito", "debito", "dinheiro"].includes(body.metodo) ? body.metodo : "dinheiro";
  const recebido = metodo === "dinheiro" ? Math.max(total, Math.round(Number(body.recebido || total) * 100) / 100) : total;
  const cpf = String(body.cpf || "").replace(/\D/g, "");
  // Venda feita sem internet: vale o horário em que foi feita (até 3 dias atrás), não o do envio
  const feita = Date.parse(String(body.feita_em || ""));
  const agora = !isNaN(feita) && feita <= Date.now() + 60000 && feita >= Date.now() - 3 * 86400000 ? new Date(feita).toISOString() : new Date().toISOString();
  const { data: so, error } = await supabase.from("sales_orders").insert({
    owner_id: ownerId, agent_id: null, lead_id: null,
    itens, subtotal, frete: 0, total, status: "pago", approved_at: agora, paid_at: agora,
    pagamento: { metodo, valor_cobrado: total, registrado_por: userId, pdv: true, desconto, ...(idCliente ? { id_cliente: idCliente } : {}), ...(body.sem_internet ? { feita_sem_internet: true } : {}), ...(metodo === "dinheiro" ? { recebido, troco: Math.round((recebido - total) * 100) / 100 } : {}) },
    entrega: { tipo: "balcao", local: "Balcão", valor: 0 },
    cliente: { nome: String(body.nome || "").trim().slice(0, 80) || null, ...(cpf.length === 11 || cpf.length === 14 ? { cpf } : {}) },
  }).select().single();
  if (error) return json({ error: error.message }, 500);
  await registrarVendaNoErp(so, metodo, total);
  // Cozinha: só quando pedido (ex.: lanche para preparar). Bebida de geladeira não precisa.
  if (body.cozinha) {
    const { data: t } = await supabase.from("orders").insert({
      owner_id: ownerId, lead_id: null, table_session_id: null, tipo: "balcao", sales_order_id: so.id, status: "novo_pedido", total: subtotal,
      observacao: so.cliente?.nome ? `Balcão · ${so.cliente.nome}` : "Balcão",
    }).select().single();
    if (t) await supabase.from("order_items").insert(itens.map((i) => ({ order_id: t.id, product_id: i.product_id, product_name: i.nome, quantity: Math.max(1, Math.round(i.quantidade)), unit_price: i.preco_unitario, observacao: i.observacao || null })));
  }
  await registrarEvento({ owner: ownerId, acao: "venda_pdv", msg: `Venda #${so.numero} no balcão: R$ ${total.toFixed(2)} (${metodo})${body.sem_internet ? ", feita sem internet" : ""}`, dados: { valor: total, metodo, itens: itens.length, sem_internet: !!body.sem_internet }, ref: so.id });
  await emitirNfceAutomatica(so);
  const { data: nota } = await supabase.from("fiscal_docs").select("status, numero, danfe_url, mensagem").eq("sales_order_id", so.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
  return json({ ok: true, numero: so.numero, total, desconto, troco: so.pagamento?.troco || 0, nota: nota || null });
}

// ---------- Delivery: pedido lançado pela equipe ----------
// deno-lint-ignore no-explicit-any
async function deliveryManual(ownerId: string, userId: string, body: any) {
  const nome = String(body.cliente?.nome || "").trim().slice(0, 80);
  let fone = String(body.cliente?.telefone || "").replace(/\D/g, "");
  if (!nome) return json({ error: "Informe o nome do cliente." }, 400);
  if (fone.length < 10) return json({ error: "Informe o telefone do cliente com DDD." }, 400);
  if (fone.length <= 11) fone = `55${fone}`;
  const retirada = body.tipo === "retirada";
  const end = body.endereco || {};
  if (!retirada && (!String(end.rua || "").trim() || !String(end.bairro || "").trim())) return json({ error: "Informe a rua e o bairro da entrega." }, 400);
  const pedidos = (Array.isArray(body.itens) ? body.itens : []).map((i: any) => ({ id: String(i.product_id || ""), q: Math.round(Number(i.quantidade || 0) * 1000) / 1000, obs: String(i.observacao || "").slice(0, 140) })).filter((i: any) => i.id && i.q > 0);
  if (!pedidos.length) return json({ error: "Adicione ao menos um item." }, 400);
  const { data: prods } = await supabase.from("products").select("id, name, price, unit, active, is_insumo").eq("owner_id", ownerId).in("id", [...new Set(pedidos.map((p: any) => p.id))]);
  const mapa = Object.fromEntries((prods || []).map((p) => [p.id, p]));
  const itens = [];
  for (const p of pedidos) {
    const prod = mapa[p.id];
    if (!prod || prod.is_insumo || prod.active === false || prod.price == null) return json({ error: "Um dos itens não está disponível. Atualize a tela." }, 400);
    itens.push({ product_id: prod.id, nome: prod.name, quantidade: p.q, unidade: prod.unit || "unidade", preco_unitario: Number(prod.price), subtotal: Math.round(Number(prod.price) * p.q * 100) / 100, ...(p.obs ? { observacao: p.obs } : {}) });
  }
  const subtotal = Math.round(itens.reduce((t, i) => t + i.subtotal, 0) * 100) / 100;
  const frete = retirada ? 0 : Math.max(0, Math.round(Number(body.taxa_entrega || 0) * 100) / 100);
  const total = Math.round((subtotal + frete) * 100) / 100;
  const jaPago = body.pagamento?.modo === "pago";
  const forma = ["dinheiro", "pix", "cartao", "debito"].includes(body.pagamento?.forma) ? body.pagamento.forma : "dinheiro";
  const FORMA_TXT: Record<string, string> = { dinheiro: "Dinheiro", pix: "Pix", cartao: "Cartão de crédito", debito: "Cartão de débito" };
  // Cliente: encontra pelo telefone (com ou sem o 55) ou cria, para ele entrar nos Clientes e receber os avisos
  const variantes = [fone, fone.slice(2)];
  const { data: achado } = await supabase.from("leads").select("*").eq("owner_id", ownerId).in("phone", variantes).limit(1).maybeSingle();
  let lead = achado;
  if (!lead) ({ data: lead } = await supabase.from("leads").insert({ owner_id: ownerId, phone: fone, name: nome, stage: "novo_contato" }).select().single());
  const agora = new Date().toISOString();
  const { data: so, error } = await supabase.from("sales_orders").insert({
    owner_id: ownerId, lead_id: lead?.id || null, agent_id: lead?.agent_id || null,
    itens, subtotal, frete, total, status: jaPago ? "pago" : "aguardando_pagamento", approved_at: agora, ...(jaPago ? { paid_at: agora } : {}),
    pagamento: { metodo: forma, preferencia: jaPago ? "pago_na_loja" : "na_entrega", detalhe: FORMA_TXT[forma], manual: true, registrado_por: userId,
      ...(jaPago ? { valor_cobrado: total } : {}), ...(!jaPago && body.pagamento?.troco ? { troco: String(body.pagamento.troco).slice(0, 20) } : {}) },
    entrega: { tipo: retirada ? "retirada" : "delivery", cozinha: true, valor: frete, local: retirada ? "Balcão" : String(end.bairro || "").trim(),
      ...(retirada ? {} : { endereco: { rua: String(end.rua || "").trim(), numero: String(end.numero || "").trim(), complemento: String(end.complemento || "").trim() || undefined, bairro: String(end.bairro || "").trim(), cidade: String(end.cidade || "").trim() || undefined, referencia: String(end.referencia || "").trim() || undefined } }) },
    cliente: { nome, telefone: fone },
  }).select().single();
  if (error) return json({ error: error.message }, 500);
  if (jaPago) { await registrarVendaNoErp(so, forma, total); await emitirNfceAutomatica(so); }
  let naCozinha = false;
  if (!(await cozinhaManual(ownerId))) { const ctx = await loadContext(so.id); if (ctx) naCozinha = !!(await sendToKitchen(ctx)); }
  await registrarEvento({ owner: ownerId, acao: "pedido_manual", msg: `Pedido #${so.numero} lançado pela equipe (${retirada ? "retirada" : "entrega"}): R$ ${total.toFixed(2)}, ${jaPago ? "já pago" : "pagar na entrega"}`, ref: so.id });
  return json({ ok: true, numero: so.numero, total, na_cozinha: naCozinha });
}

// ---------- Mesa: conta e fechamento pelo garçom (salão) ----------
// Couvert só nos dias/horário configurados (madrugada conta como a noite anterior)
// deno-lint-ignore no-explicit-any
function couvertAgora(cfg: any): boolean {
  const dias: number[] = Array.isArray(cfg?.couvert_dias) && cfg.couvert_dias.length ? cfg.couvert_dias.map(Number) : [];
  const inicio = String(cfg?.couvert_a_partir || "").trim();
  if (!dias.length && !inicio) return true;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "";
  let dia = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  const min = Number(get("hour").replace("24", "00")) * 60 + Number(get("minute"));
  const [h, m] = (inicio || "00:00").split(":").map(Number);
  const start = (h || 0) * 60 + (m || 0);
  if (min < 6 * 60 && start >= 12 * 60) dia = (dia + 6) % 7;
  return (!dias.length || dias.includes(dia)) && (!inicio || min >= start || (min < 6 * 60 && start >= 12 * 60));
}

// Consumo ainda não pago da mesa (ou de uma pessoa da mesa)
async function mesaConta(sessionId: string, leadId: string | null) {
  const { data: sess } = await supabase.from("table_sessions").select("id, owner_id, table_id, status").eq("id", sessionId).maybeSingle();
  if (!sess) return null;
  const { data: tbl } = await supabase.from("restaurant_tables").select("label").eq("id", sess.table_id).maybeSingle();
  let q = supabase.from("orders").select("id, lead_id, status, sales_order_id, order_items(product_id, product_name, quantity, unit_price)")
    .eq("table_session_id", sessionId).neq("status", "cancelado").is("sales_order_id", null);
  if (leadId) q = q.eq("lead_id", leadId);
  const { data: tickets } = await q;
  const agg: Record<string, { product_id: string | null; nome: string; quantidade: number; preco_unitario: number }> = {};
  for (const t of tickets || []) for (const it of t.order_items || []) {
    const k = `${it.product_name}|${it.unit_price}`;
    agg[k] = agg[k] || { product_id: it.product_id, nome: it.product_name, quantidade: 0, preco_unitario: Number(it.unit_price) };
    agg[k].quantidade += Number(it.quantity);
  }
  const itens = Object.values(agg).map((i) => ({ ...i, unidade: "unidade", subtotal: Math.round(i.preco_unitario * i.quantidade * 100) / 100 }));
  const consumo = Math.round(itens.reduce((t, i) => t + i.subtotal, 0) * 100) / 100;
  const { data: leadsMesa } = await supabase.from("leads").select("id, name, phone, agent_id, dados_cliente").eq("table_session_id", sessionId);
  const pessoas = leadId ? (leadsMesa || []).filter((l) => l.id === leadId) : (leadsMesa || []);
  const { data: integ } = await supabase.from("integrations").select("config, enabled").eq("owner_id", sess.owner_id).eq("kind", "restaurante").maybeSingle();
  const cfg = integ?.enabled ? integ.config || {} : {};
  return {
    sess, mesa: tbl?.label || "Mesa", itens, consumo, pessoas, tickets: (tickets || []).map((t) => t.id),
    taxa_pct: Number(cfg.taxa_servico || 0), couvert: Number(cfg.couvert || 0), couvert_agora: couvertAgora(cfg),
    couvert_info: cfg.couvert_info || "",
  };
}

// Fecha a conta: registra o pagamento, lança no Financeiro, libera a mesa e agradece no WhatsApp
// deno-lint-ignore no-explicit-any
async function mesaFechar(c: any, metodo: string, cobrarTaxa: boolean, cobrarCouvert: boolean, userId: string | null) {
  const itens: Record<string, unknown>[] = [...c.itens];
  const taxa = cobrarTaxa && c.taxa_pct > 0 ? Math.round(c.consumo * c.taxa_pct) / 100 : 0;
  if (taxa > 0) itens.push({ product_id: null, taxa: true, nome: `Taxa de serviço (${c.taxa_pct}%)`, quantidade: 1, unidade: "unidade", preco_unitario: taxa, subtotal: taxa });
  const qtdCouvert = Math.max(1, c.pessoas.length);
  const couvert = cobrarCouvert && c.couvert > 0 ? Math.round(c.couvert * qtdCouvert * 100) / 100 : 0;
  if (couvert > 0) itens.push({ product_id: null, taxa: true, nome: qtdCouvert > 1 ? `Couvert artístico (${qtdCouvert}x)` : "Couvert artístico", quantidade: 1, unidade: "unidade", preco_unitario: couvert, subtotal: couvert });
  const total = Math.round((c.consumo + taxa + couvert) * 100) / 100;
  const principal = c.pessoas[0] || null;
  const agora = new Date().toISOString();

  let so = null;
  if (total > 0 && principal) {
    const nome = c.pessoas.length > 1 ? `${c.mesa} (${c.pessoas.length} pessoas)` : (principal.dados_cliente?.nome || principal.name || null);
    const { data, error } = await supabase.from("sales_orders").insert({
      owner_id: c.sess.owner_id, agent_id: principal.agent_id || null, lead_id: principal.id, table_session_id: c.sess.id,
      itens, subtotal: total, frete: 0, total, status: "pago", approved_at: agora, paid_at: agora,
      pagamento: { metodo, valor_cobrado: total, registrado_por: userId, no_salao: true },
      entrega: { tipo: "mesa", local: c.mesa, valor: 0 }, cliente: { nome, telefone: principal.phone || null },
    }).select().single();
    if (error) return json({ error: error.message }, 500);
    so = data;
    // Reserva os pedidos para esta conta: só reserva os que ainda não foram pagos.
    // Se outra pessoa fechou a mesma conta ao mesmo tempo, esta tentativa é desfeita (sem cobrança em dobro).
    if (c.tickets.length) {
      const { data: reservados } = await supabase.from("orders").update({ sales_order_id: so.id })
        .in("id", c.tickets).is("sales_order_id", null).select("id");
      if ((reservados || []).length < c.tickets.length) {
        if (reservados?.length) await supabase.from("orders").update({ sales_order_id: null }).in("id", reservados.map((r) => r.id));
        await supabase.from("sales_orders").delete().eq("id", so.id);
        return json({ error: "Esta conta já foi fechada por outra pessoa agora há pouco. Atualize a tela." }, 409);
      }
    }
    await registrarVendaNoErp(so, metodo, total);
    await emitirNfceAutomatica(so);
  }

  // Libera as pessoas da conta; se a mesa ficou vazia, ela fica livre
  for (const p of c.pessoas) {
    await supabase.from("leads").update({ table_session_id: null, visit_status: "iniciado", stage: total > 0 ? "fechado" : undefined, orcamento: null })
      .eq("id", p.id);
  }
  const { data: resta } = await supabase.from("leads").select("id").eq("table_session_id", c.sess.id).limit(1);
  if (!resta?.length) {
    await supabase.from("table_sessions").update({ status: "fechada", closed_at: agora }).eq("id", c.sess.id);
    await supabase.from("restaurant_tables").update({ status: "livre" }).eq("id", c.sess.table_id);
  }

  // Agradecimento no WhatsApp de quem fechou a conta
  if (so) {
    for (const p of c.pessoas) {
      if (!p.phone || !p.agent_id) continue;
      const { data: wa } = await supabase.from("whatsapp_provider_config").select("*").eq("agent_id", p.agent_id).maybeSingle();
      const primeiro = String(p.dados_cliente?.nome || p.name || "").split(" ")[0];
      const txt = `✅ *Conta paga!* ${c.mesa} · ${brl(total)} (${METODO[metodo] || metodo})\nObrigado pela visita${primeiro ? `, ${primeiro}` : ""}! 🍽️ Volte sempre!`;
      await supabase.from("messages").insert({ lead_id: p.id, direction: "out", sender: "sistema", text: txt });
      if (wa) await sendText(wa, String(p.phone).replace(/\D/g, ""), txt);
    }
  }
  return json({ ok: true, total, sales_order_id: so?.id || null, mesa_livre: !resta?.length });
}

// Cozinha mudou o status do pedido: avisa o cliente (delivery e retirada)
async function kitchenStatus(ticketId: string, status: string, userId: string | null, trusted: boolean, textoProprio: string | null = null) {
  const valid = ["novo_pedido", "em_preparo", "pronto", "saiu_entrega", "entregue", "cancelado"];
  if (!valid.includes(status)) return json({ error: "Status inválido." }, 400);
  const { data: t } = await supabase.from("orders").select("*").eq("id", ticketId).maybeSingle();
  if (!t) return json({ error: "Pedido da cozinha não encontrado." }, 404);
  if (!trusted && t.owner_id !== (await workspaceOf(userId))) return json({ error: "Sem permissão." }, 403);
  if (t.status === status) return json({ ok: true });

  await supabase.from("orders").update({ status, updated_at: new Date().toISOString() }).eq("id", ticketId);
  if (t.tipo === "mesa" || !t.lead_id) return json({ ok: true });

  const { data: lead } = await supabase.from("leads").select("*").eq("id", t.lead_id).maybeSingle();
  if (!lead) return json({ ok: true });
  const { data: wa } = await supabase.from("whatsapp_provider_config").select("*").eq("agent_id", lead.agent_id).maybeSingle();
  const { data: so } = t.sales_order_id ? await supabase.from("sales_orders").select("numero, entrega, pagamento, total").eq("id", t.sales_order_id).maybeSingle() : { data: null };
  const num = so?.numero ? `#${so.numero}` : "";
  const nome = String(lead.dados_cliente?.nome || lead.name || "").split(" ")[0];
  const aPagar = so?.pagamento?.preferencia === "na_entrega" ? `\n💵 Valor a pagar na ${t.tipo === "retirada" ? "retirada" : "entrega"}: *${brl(so.total)}*` : "";
  const msgs: Record<string, string> = {
    em_preparo: `👨‍🍳 ${nome ? `${nome}, s` : "S"}eu pedido ${num} já está sendo preparado!`,
    pronto: t.tipo === "retirada" ? `✅ Seu pedido ${num} está pronto! Pode retirar no balcão.${aPagar}` : "",
    saiu_entrega: `🛵 Seu pedido ${num} saiu para entrega! Chega em poucos minutos.${aPagar}`,
    entregue: `😋 Pedido ${num} ${t.tipo === "retirada" ? "retirado" : "entregue"}. Bom apetite${nome ? `, ${nome}` : ""}! Se puder, conta pra gente depois o que achou. 💛`,
    cancelado: `Seu pedido ${num} foi cancelado. Se tiver alguma dúvida, é só chamar aqui.`,
  };
  const text = textoProprio != null ? textoProprio : msgs[status];
  if (text) {
    await supabase.from("messages").insert({ lead_id: lead.id, direction: "out", sender: "sistema", text });
    await sendText(wa, onlyDigits(lead.phone), text);
  }
  if (so && t.sales_order_id) {
    const log = { em_preparo: "em_preparo", pronto: "pronto_para_retirada", saiu_entrega: "saiu_para_entrega", entregue: "entregue" }[status];
    if (log) await supabase.from("sales_orders").update({ logistica: { status: log, em: new Date().toISOString() } }).eq("id", t.sales_order_id);
  }
  return json({ ok: true, notified: !!text });
}

// ---------- Pós-venda: separação, saída para entrega, retirada e entrega ----------
// deno-lint-ignore no-explicit-any
async function logistics(ctx: any, step: "dispatch" | "ready_pickup" | "delivered") {
  const { order } = ctx;
  if (order.status !== "pago") return json({ error: "O pedido precisa estar pago." }, 409);
  const e = order.entrega || {};
  const now = new Date().toISOString();
  const log = { ...(order.logistica || {}) };
  const nome = (order.cliente?.nome || ctx.lead.name || "").split(" ")[0];

  if (step === "dispatch") {
    if (e.tipo === "retirada") return json({ error: "Este pedido é para retirada na loja." }, 400);
    log.status = "saiu_para_entrega"; log.saiu_em = now;
    await sendToCustomer(ctx, `🚚 ${nome ? `${nome}, s` : "S"}eu pedido *#${order.numero}* saiu para entrega!${e.janela ? `\nChegada prevista: ${e.janela} de hoje.` : "\nChega ainda hoje."}${e.endereco?.recebedor ? `\nQuem recebe: ${e.endereco.recebedor}.` : ""}\n\nNosso motorista pode te ligar se precisar de alguma orientação para chegar. ${ctx.obsEntrega ? `\n\nℹ️ ${ctx.obsEntrega}` : ""}`);
  } else if (step === "ready_pickup") {
    if (e.tipo !== "retirada") return json({ error: "Este pedido é para entrega." }, 400);
    log.status = "pronto_para_retirada"; log.pronto_em = now;
    await sendToCustomer(ctx, `📦 ${nome ? `${nome}, s` : "S"}eu pedido *#${order.numero}* está separado e pronto para retirada!${e.local ? `\n📍 ${e.local}` : ""}\nÉ só informar o número *#${order.numero}* no balcão. Se for pesado, venha de carro ou com alguém pra ajudar. 😉`);
  } else {
    log.status = "entregue"; log.entregue_em = now;
    await sendToCustomer(ctx, `✅ Pedido *#${order.numero}* ${e.tipo === "retirada" ? "retirado" : "entregue"}! Obrigado pela confiança${nome ? `, ${nome}` : ""}. 💛\n\nConfere se chegou tudo certinho? Se precisar de algo na instalação ou faltar alguma peça, é só chamar aqui.`);
  }
  await supabase.from("sales_orders").update({ logistica: log }).eq("id", order.id);
  await supabase.from("leads").update({
    last_message_at: now, orcamento: { ...(ctx.lead.orcamento || {}), logistica: log.status },
  }).eq("id", ctx.lead.id);
  return json({ ok: true, logistica: log });
}

// ---------- Entrada ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método não permitido" }, 405);

  try {
    const body = await req.json();
    const { action, order_id } = body;

    if (action === "kitchen_status") {
      const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const trusted = jwt === SERVICE_KEY;
      const { data } = trusted ? { data: null } : await supabase.auth.getUser(jwt);
      if (!trusted && !data?.user) return json({ error: "Sessão expirada." }, 401);
      return await kitchenStatus(body.ticket_id, body.status, data?.user?.id || null, trusted, trusted && typeof body.texto === "string" ? body.texto : null);
    }

    // Delivery: pedido lançado pela equipe (cliente ligou ou pediu no balcão para entrega ou retirada)
    if (action === "delivery_manual") {
      const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data } = await supabase.auth.getUser(jwt);
      if (!data?.user) return json({ error: "Sessão expirada." }, 401);
      const dono = await workspaceOf(data.user.id);
      if (!dono) return json({ error: "Sem permissão." }, 403);
      if (dono !== data.user.id) {
        const { data: m } = await supabase.from("team_members").select("allowed_tabs").eq("user_id", data.user.id).maybeSingle();
        if (!(m?.allowed_tabs || []).includes("delivery")) return json({ error: "Sem permissão." }, 403);
      }
      return await deliveryManual(dono, data.user.id, body);
    }

    // Delivery: a equipe manda o pedido pago para a cozinha
    if (action === "send_kitchen") {
      const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data } = await supabase.auth.getUser(jwt);
      if (!data?.user) return json({ error: "Sessão expirada." }, 401);
      const ctxK = await loadContext(String(order_id || ""));
      if (!ctxK) return json({ error: "Pedido não encontrado." }, 404);
      const dono = await workspaceOf(data.user.id);
      if (ctxK.order.owner_id !== dono) return json({ error: "Sem permissão." }, 403);
      if (dono !== data.user.id) {
        const { data: m } = await supabase.from("team_members").select("allowed_tabs").eq("user_id", data.user.id).maybeSingle();
        if (!(m?.allowed_tabs || []).some((t: string) => ["delivery", "cozinha"].includes(t))) return json({ error: "Sem permissão." }, 403);
      }
      const id = await sendToKitchen(ctxK);
      await registrarEvento({ owner: dono, acao: "enviado_cozinha", msg: `Pedido #${ctxK.order.numero} enviado para a cozinha`, ref: ctxK.order.id });
      return json({ ok: !!id, ticket_id: id });
    }

    // Mensagem ao cliente do pedido (usada pela função de entregas, com a chave de serviço)
    if (action === "notify_customer") {
      const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      if (jwt !== SERVICE_KEY) return json({ error: "Sem permissão." }, 403);
      const ctxN = await loadContext(String(order_id || ""));
      if (!ctxN?.lead) return json({ ok: false });
      await sendToCustomer(ctxN, String(body.texto || "").slice(0, 3000));
      return json({ ok: true });
    }

    // PDV (balcão): quem tem a aba PDV ou Caixa, ou o dono
    if (action === "pdv_venda") {
      const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data } = await supabase.auth.getUser(jwt);
      if (!data?.user) return json({ error: "Sessão expirada." }, 401);
      const ownerId = await workspaceOf(data.user.id);
      if (!ownerId) return json({ error: "Sem permissão." }, 403);
      if (ownerId !== data.user.id) {
        const { data: m } = await supabase.from("team_members").select("allowed_tabs").eq("user_id", data.user.id).maybeSingle();
        const tabs: string[] = m?.allowed_tabs || [];
        if (!tabs.includes("pdv") && !tabs.includes("caixa")) return json({ error: "Sem permissão para vender no balcão." }, 403);
      }
      return await pdvVenda(ownerId, data.user.id, body);
    }

    // Mesa (garçom): ver a conta e fechar com o pagamento recebido no salão
    if (action === "mesa_conta" || action === "mesa_fechar") {
      const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data } = await supabase.auth.getUser(jwt);
      if (!data?.user) return json({ error: "Sessão expirada." }, 401);
      const c = await mesaConta(String(body.session_id || ""), body.lead_id ? String(body.lead_id) : null);
      if (!c) return json({ error: "Mesa não encontrada." }, 404);
      if ((await workspaceOf(data.user.id)) !== c.sess.owner_id) return json({ error: "Sem permissão para esta mesa." }, 403);
      if (action === "mesa_conta") {
        return json({
          mesa: c.mesa, itens: c.itens, consumo: c.consumo, pessoas: c.pessoas.map((p) => ({ id: p.id, nome: p.dados_cliente?.nome || p.name || p.phone })),
          taxa_pct: c.taxa_pct, couvert: c.couvert, couvert_agora: c.couvert_agora, couvert_info: c.couvert_info,
        });
      }
      const metodo = ["pix", "credito", "debito", "dinheiro"].includes(body.metodo) ? body.metodo : "dinheiro";
      return await mesaFechar(c, metodo, body.cobrar_taxa !== false, !!body.cobrar_couvert, data.user.id);
    }

    // Pagamento confirmado pelo provedor (chamado só pela função "pagamentos", com a chave de serviço)
    if (action === "provider_paid") {
      const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      if (jwt !== SERVICE_KEY) return json({ error: "Sem permissão." }, 403);
      const ctxP = await loadContext(String(order_id || ""));
      if (!ctxP) return json({ error: "Pedido não encontrado." }, 404);
      const metodo = ["pix", "cartao", "boleto", "debito", "dinheiro"].includes(body.metodo) ? body.metodo : "pix";
      return await finalizePaid(ctxP, metodo, metodo === "cartao" ? Math.max(1, Number(body.parcelas) || 1) : null);
    }

    if (!order_id) return json({ error: "Pedido não informado." }, 400);

    const ctx = await loadContext(order_id);
    if (!ctx || !ctx.lead) return json({ error: "Pedido não encontrado." }, 404);

    // Ações públicas (página de pagamento): exigem o token do link
    if (action === "get_public" || action === "pay_simulated") {
      if (!body.token || body.token !== ctx.order.pagamento?.token) return json({ error: "Link inválido ou expirado." }, 403);

      if (action === "get_public") {
        const o = ctx.order;
        return json({
          numero: o.numero, status: o.status, itens: o.itens, subtotal: o.subtotal, frete: o.frete, total: o.total,
          entrega: { ...o.entrega, endereco_txt: o.entrega?.tipo === "retirada" ? "" : enderecoTxt(o.entrega) },
          loja: ctx.agent?.name || "Loja", cliente: o.cliente?.nome || ctx.lead.name || "",
          pagamento: ctx.pagamento?.config || {}, simulado: ctx.simulated,
        });
      }
      if (!ctx.simulated) return json({ error: "Este pedido não é de demonstração." }, 400);
      const metodo = ["pix", "cartao", "boleto"].includes(body.metodo) ? body.metodo : "pix";
      return await finalizePaid(ctx, metodo, metodo === "cartao" ? Math.max(1, Number(body.parcelas) || 1) : null);
    }

    // Ações internas: chave de serviço (aprovação automática) ou o dono logado
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    let allowed = jwt === SERVICE_KEY;
    if (!allowed) {
      const { data } = await supabase.auth.getUser(jwt);
      allowed = !!data?.user && (await workspaceOf(data.user.id)) === ctx.order.owner_id;
    }
    if (!allowed) return json({ error: "Sem permissão para este pedido." }, 403);

    if (action === "approve") return await approve(ctx, body.frete != null && body.frete !== "" ? Number(body.frete) : null);
    if (action === "mark_paid") return await finalizePaid(ctx, "manual", null);
    if (action === "dispatch" || action === "ready_pickup" || action === "delivered") return await logistics(ctx, action);
    if (action === "cancel") {
      await supabase.from("sales_orders").update({ status: "cancelado" }).eq("id", ctx.order.id);
      await supabase.from("leads").update({ stage: "perdido", orcamento: { ...(ctx.lead.orcamento || {}), status: "cancelado" } }).eq("id", ctx.lead.id);
      return json({ ok: true });
    }
    return json({ error: "Ação desconhecida." }, 400);
  } catch (err) {
    console.error(err);
    await registrarEvento({ tipo: "erro", acao: "erro_inesperado", msg: String((err as Error)?.stack || err).slice(0, 500) });
    return json({ error: "Erro inesperado." }, 500);
  }
});
