// Simulação de ponta a ponta, com o código real das funções orders e entregas e um banco em memória.
// Conta SEM WhatsApp conectado: pedidos lançados pela equipe (entrega e retirada), cozinha, motoboy pelo link (QR Code).
import { criarBanco } from "../apoio/banco_memoria.mjs";
const { DB, sb } = criarBanco({
  products: [
    { id: "burger", owner_id: "dono", name: "Burger Lumos", price: 39.9, unit: "unidade", active: true, is_insumo: false, estoque: null, custo: 16.47 },
    { id: "refri", owner_id: "dono", name: "Refrigerante Lata", price: 7.9, unit: "unidade", active: true, is_insumo: false, estoque: 10, custo: 3.2 },
    { id: "pao", owner_id: "dono", name: "Pão brioche", unit: "unidade", active: true, is_insumo: true, estoque: 40, custo: 1.8 },
    { id: "carne", owner_id: "dono", name: "Blend bovino", unit: "kg", active: true, is_insumo: true, estoque: 5, custo: 42 },
  ],
  product_recipes: [{ id: "r1", owner_id: "dono", product_id: "burger", insumo_id: "pao", quantidade: 1, perda_pct: 0 }, { id: "r2", owner_id: "dono", product_id: "burger", insumo_id: "carne", quantidade: 0.18, perda_pct: 15 }],
  delivery_config: [{ owner_id: "dono", aprovacao: "manual", cozinha: "automatica", tempo_estimado: 50, pedido_minimo: 0, aberto: true }],
  entregadores: [{ id: "joao", owner_id: "dono", nome: "João Moto", telefone: "16999990000", taxa_entrega: 7, ativo: true }],
  leads: [], sales_orders: [], orders: [], order_items: [], entregas: [], entregador_links: [], fin_lancamentos: [], estoque_mov: [], messages: [],
  integrations: [], agents: [], whatsapp_provider_config: [], team_members: [], eventos_sistema: [], fiscal_docs: [],
}, { "JWT-DONO": { id: "dono", email: "lumostec@gmail.com" } });
globalThis.__sb = sb;
const ENV = { SUPABASE_URL: "https://proj.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "SRV", SITE_URL: "https://www.lumos.tec.br" };
const handlers = {};
globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => { handlers.ultimo = h; } };
const fetchReal = globalThis.fetch, saidas = { whatsapp: 0, fiscal: 0 };
globalThis.fetch = async (url, o = {}) => {
  const u = String(url);
  const fn = u.match(/\/functions\/v1\/([a-z-]+)/)?.[1];
  if (fn && handlers[fn]) return handlers[fn](new Request(u, { method: o.method || "POST", headers: o.headers, body: o.body }));
  if (fn === "fiscal") { saidas.fiscal++; return new Response("{}", { status: 200 }); }
  saidas.whatsapp++; return new Response("{}", { status: 200 });
};
await import(new URL("../.build/orders_full.mjs", import.meta.url).href); handlers.orders = handlers.ultimo;
await import(new URL("../.build/entregas_t.mjs", import.meta.url).href); handlers.entregas = handlers.ultimo;
const falhas = [];
const chamar = async (fn, body, jwt = "JWT-DONO") => {
  const r = await handlers[fn](new Request(`https://proj.supabase.co/functions/v1/${fn}`, { method: "POST", body: JSON.stringify(body), headers: jwt ? { Authorization: `Bearer ${jwt}` } : {} }));
  const d = await r.json().catch(() => ({}));
  if (r.status >= 500) falhas.push(`${fn}/${body.action}: HTTP ${r.status} ${JSON.stringify(d)}`);
  return { s: r.status, d };
};
const ok = (c, m) => console.log(c ? "ok:" : "FALHOU:", m);
const ticket = (soId) => DB.orders.find((t) => t.sales_order_id === soId);
const prod = (id) => DB.products.find((p) => p.id === id);

// ===== 1. O motoboy chega: o atendente gera o link (é o mesmo do QR Code) e ele abre no celular =====
let r = await chamar("entregas", { action: "link_entregador", entregador_id: "joao" });
const token = r.d.link?.split("t=")[1];
ok(/^[a-f0-9]{40}$/.test(token || ""), "1. link do motoboy gerado (o QR Code abre este mesmo link)");
r = await chamar("entregas", { action: "motoboy_estado", t: token }, null);
ok(r.s === 200 && r.d.entregas.length === 0 && r.d.entregador.nome === "João Moto", "1. João abre o link: tela dele, ainda sem entregas");
r = await chamar("entregas", { action: "motoboy_posicao", t: token, lat: -22.41, lng: -47.56, precisao: 10 }, null);
ok(r.d.ok && DB.entregador_links[0].autorizado_em, "1. João permite a localização: aparece no mapa do restaurante");

// ===== 2. Pedido A: cliente liga, entrega, cobrar na entrega em dinheiro (troco para 100) =====
r = await chamar("orders", { action: "delivery_manual", tipo: "entrega", cliente: { nome: "Alessandro Lima", telefone: "(19) 98888-7777" },
  endereco: { rua: "Rua das Flores", numero: "120", bairro: "Centro" }, taxa_entrega: 5.9,
  itens: [{ product_id: "burger", quantidade: 2, observacao: "sem cebola" }, { product_id: "refri", quantidade: 2 }],
  pagamento: { modo: "na_entrega", forma: "dinheiro", troco: "100" } });
const A = DB.sales_orders.find((s) => s.numero === r.d.numero);
ok(r.s === 200 && r.d.total === 101.5 && A.status === "aguardando_pagamento", `2. pedido A criado: #${r.d.numero}, R$ 101,50 (2 burgers + 2 refris + R$ 5,90), a receber na entrega`);
ok(ticket(A.id)?.status === "novo_pedido" && ticket(A.id)?.tipo === "delivery", "2. pedido A foi sozinho para a cozinha, como Delivery");
ok(DB.leads.some((l) => l.phone === "5519988887777" && l.name === "Alessandro Lima"), "2. cliente Alessandro criado nos Clientes");
ok(DB.fin_lancamentos.length === 0 && prod("pao").estoque === 40, "2. ainda não pago: sem lançamento no financeiro e sem baixa no estoque");

// ===== 3. Pedido B: cliente no balcão, retirada, cobrar na retirada =====
r = await chamar("orders", { action: "delivery_manual", tipo: "retirada", cliente: { nome: "Beatriz", telefone: "19977776666" }, itens: [{ product_id: "burger", quantidade: 1 }], pagamento: { modo: "na_entrega", forma: "pix" } });
const B = DB.sales_orders.find((s) => s.numero === r.d.numero);
ok(r.s === 200 && B.frete === 0 && B.entrega.tipo === "retirada" && ticket(B.id)?.tipo === "retirada", `3. pedido B (retirada) criado: #${r.d.numero}, R$ 39,90 sem taxa, já na cozinha`);

// ===== 4. Cozinha: começar preparo e pronto (os dois pedidos) =====
for (const so of [A, B]) {
  r = await chamar("orders", { action: "kitchen_status", ticket_id: ticket(so.id).id, status: "em_preparo" });
  const r2 = await chamar("orders", { action: "kitchen_status", ticket_id: ticket(so.id).id, status: "pronto" });
  ok(r.s === 200 && r2.s === 200 && ticket(so.id).status === "pronto", `4. cozinha: pedido #${so.numero} em preparo e depois pronto`);
}

// ===== 5. Pedido A: atendente seleciona o João e envia; ele aceita, chega e entrega recebendo em dinheiro =====
r = await chamar("entregas", { action: "atribuir", order_id: A.id, entregador_id: "joao" });
const enA = DB.entregas.find((e) => e.sales_order_id === A.id);
ok(r.s === 200 && enA?.etapa === "oferecida", "5. pedido A oferecido ao João (sem WhatsApp, ele vê pela tela do link)");
r = await chamar("entregas", { action: "motoboy_estado", t: token }, null);
const naTela = r.d.entregas.find((e) => e.numero === A.numero);
ok(naTela && naTela.cobrar === 101.5 && naTela.troco === "100" && /Rua das Flores, 120/.test(naTela.endereco) && naTela.itens.includes("2x Burger Lumos"), "5. na tela do João: endereço, itens, R$ 101,50 a cobrar e troco para 100");
r = await chamar("entregas", { action: "motoboy_aceitar", t: token, entrega_id: enA.id }, null);
ok(enA.etapa === "em_rota" && ticket(A.id).status === "saiu_entrega", "5. João aceitou: saiu para entrega (cozinha e quadro do Delivery atualizados)");
r = await chamar("entregas", { action: "rastreio", r: enA.rastreio_token }, null);
ok(r.s === 200 && r.d.etapa === "em_rota" && r.d.posicao?.lat === -22.41, "5. o link de rastreio do cliente mostra o João no mapa");
r = await chamar("entregas", { action: "motoboy_cheguei", t: token, entrega_id: enA.id }, null);
ok(enA.etapa === "chegou", "5. João tocou em Cheguei");
r = await chamar("entregas", { action: "motoboy_entregue", t: token, entrega_id: enA.id, forma: "dinheiro", recebido: true }, null);
ok(r.s === 200 && enA.etapa === "entregue" && A.status === "pago" && A.pagamento.metodo === "dinheiro", "5. entregue: pagamento em dinheiro registrado, pedido A pago");
ok(ticket(A.id).status === "entregue", "5. cozinha concluída (entregue)");
const finA = DB.fin_lancamentos.filter((f) => JSON.stringify(f).includes(A.id) || f.descricao?.includes(String(A.numero)));
ok(finA.length >= 1 && Math.abs(finA.reduce((t, f) => t + Number(f.valor), 0) - 101.5) < 0.01, "5. venda do pedido A no financeiro: R$ 101,50");
ok(prod("pao").estoque === 38 && Math.abs(prod("carne").estoque - (5 - 2 * 0.18 / 0.85)) < 0.002 && prod("refri").estoque === 8, `5. estoque baixou pela ficha técnica: 2 pães, ${(2 * 0.18 / 0.85).toFixed(3)} kg de carne e 2 refris`);
ok(enA.recebido_na_entrega === 101.5 && enA.taxa_entregador === 7, "5. acerto do dia: João recebeu R$ 101,50 do cliente e tem R$ 7,00 de taxa");

// ===== 6. Pedido B: a cliente retira no balcão e paga no Pix =====
r = await chamar("entregas", { action: "finalizar", order_id: B.id });
ok(r.s === 400, "6. retirada a cobrar: não finaliza sem informar como a cliente pagou");
r = await chamar("entregas", { action: "finalizar", order_id: B.id, forma: "pix" });
ok(r.s === 200 && B.status === "pago" && B.pagamento.metodo === "pix" && ticket(B.id).status === "entregue", "6. Beatriz retirou e pagou no Pix: pedido B pago e concluído");
ok(prod("pao").estoque === 37, "6. estoque baixou mais 1 pão pelo pedido B");

// ===== 7. Pedido C: já pago na hora (entrega) e o Delivery com envio manual para a cozinha =====
DB.delivery_config[0].cozinha = "manual";
r = await chamar("orders", { action: "delivery_manual", tipo: "entrega", cliente: { nome: "Carlos", telefone: "19966665555" }, endereco: { rua: "Rua B", numero: "5", bairro: "Vila Nova" }, taxa_entrega: 0, itens: [{ product_id: "refri", quantidade: 1 }], pagamento: { modo: "pago", forma: "cartao" } });
const C = DB.sales_orders.find((s) => s.numero === r.d.numero);
ok(C.status === "pago" && !ticket(C.id) && r.d.na_cozinha === false, "7. pedido C já pago; com o envio manual, ainda não foi para a cozinha (coluna Pago)");
ok(DB.fin_lancamentos.some((f) => JSON.stringify(f).includes(C.id) || f.descricao?.includes(String(C.numero))), "7. pedido C já pago: entrou no financeiro na hora");
r = await chamar("orders", { action: "send_kitchen", order_id: C.id });
ok(r.s === 200 && ticket(C.id)?.status === "novo_pedido", "7. atendente clicou em Enviar para a cozinha");

// ===== 8. Sem WhatsApp conectado: nada quebra e nada é enviado =====
ok(saidas.whatsapp === 0, "8. nenhuma mensagem tentou sair por WhatsApp (não há agente conectado)");
ok(falhas.length === 0, "8. nenhuma etapa deu erro no servidor" + (falhas.length ? ": " + falhas.join(" | ") : ""));
const erros = DB.eventos_sistema.filter((e) => e.tipo === "erro");
ok(erros.length === 0, "8. o histórico do sistema não registrou erros" + (erros.length ? ": " + erros.map((e) => e.mensagem).join(" | ") : ""));
