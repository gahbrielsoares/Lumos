// Delivery: pedido lançado pela equipe (cliente ligou ou pediu no balcão)
const DB = { products: [{ id: "burger", name: "Burger Lumos", price: 39.9, unit: "unidade", active: true, is_insumo: false, owner_id: "o1" }, { id: "carne", name: "Carne", price: null, is_insumo: true, active: true, owner_id: "o1" }],
  leads: [{ id: "L1", owner_id: "o1", phone: "5516977776666", name: "Beatriz" }], sales_orders: [], eventos: [] };
function q(t) { let rows = [...DB[t]]; let single = false; const o = { select() { return o; }, eq(k, v) { rows = rows.filter((r) => r[k] === v); return o; }, in(k, vs) { rows = rows.filter((r) => vs.includes(r[k])); return o; }, limit() { return o; },
  maybeSingle() { single = true; return o; }, single() { single = true; return o; },
  insert(x) { const it = { id: t + (DB[t].length + 1), numero: 1100 + DB[t].length, ...x }; DB[t].push(it); rows = [it]; return o; },
  then(r) { return Promise.resolve({ data: single ? rows[0] || null : rows, error: null }).then(r); } }; return o; }
globalThis.supabase = { from: q }; globalThis.json = (b, s = 200) => ({ status: s, body: b });
const erp = [], nfce = [], cozinha = [];
const src = (await import("fs")).readFileSync(new URL("../.build/manual_fn.mjs", import.meta.url), "utf8")
  .replace(/await registrarVendaNoErp\(/g, "await globalThis.erp(").replace(/await emitirNfceAutomatica\(/g, "await globalThis.nfce(").replace(/await cozinhaManual\(/g, "await globalThis.manual(")
  .replace(/await loadContext\(/g, "await globalThis.ctx(").replace(/await sendToKitchen\(/g, "await globalThis.coz(")
  .replace(/\bsupabase\./g, "globalThis.supabase.").replace(/return json\(/g, "return globalThis.json(");
Object.assign(globalThis, { erp: async (so, m, t) => erp.push([so.numero, m, t]), nfce: async (so) => nfce.push(so.id), manual: async () => false, ctx: async (id) => ({ order: DB.sales_orders.find((s) => s.id === id) }), coz: async (c) => { cozinha.push(c.order.id); return "t1"; } });
const { deliveryManual } = await import("data:text/javascript," + encodeURIComponent(src));
const ok = (c, m) => console.log(c ? "ok:" : "FALHOU:", m);
const base = { cliente: { nome: "Alessandro", telefone: "(16) 98888-7777" }, tipo: "entrega", endereco: { rua: "Rua A", numero: "10", bairro: "Centro" }, taxa_entrega: 5.9, itens: [{ product_id: "burger", quantidade: 2, preco: 1, observacao: "sem cebola" }] };
let r = await deliveryManual("o1", "u1", { ...base, pagamento: { modo: "na_entrega", forma: "dinheiro", troco: "100" } });
let so = DB.sales_orders.at(-1);
ok(r.status === 200 && r.body.total === 85.7, "total pelo preço do cadastro (ignorou o preço 1 da tela): " + r.body.total);
ok(so.status === "aguardando_pagamento" && so.pagamento.preferencia === "na_entrega" && so.pagamento.troco === "100" && so.entrega.tipo === "delivery" && so.entrega.endereco.bairro === "Centro", "cobrar na entrega, com o troco e o endereço");
ok(so.itens[0].observacao === "sem cebola", "observação do item guardada");
ok(DB.leads.length === 2 && DB.leads[1].phone === "5516988887777" && so.lead_id === DB.leads[1].id, "cliente novo criado com o telefone (entra nos Clientes)");
ok(erp.length === 0 && cozinha.includes(so.id), "a pagar na entrega: não lança no financeiro ainda, mas já vai para a cozinha");
r = await deliveryManual("o1", "u1", { ...base, cliente: { nome: "Beatriz", telefone: "16977776666" }, tipo: "retirada", endereco: {}, pagamento: { modo: "pago", forma: "pix" } });
so = DB.sales_orders.at(-1);
ok(so.lead_id === "L1" && DB.leads.length === 2, "cliente que já existe é reaproveitado pelo telefone");
ok(so.status === "pago" && so.frete === 0 && so.entrega.tipo === "retirada" && erp.length === 1 && nfce.length === 1, "já pago na retirada: sem taxa, no financeiro e com nota fiscal");
r = await deliveryManual("o1", "u1", { ...base, endereco: { rua: "" }, pagamento: { modo: "na_entrega" } }); ok(r.status === 400, "entrega sem endereço é recusada");
r = await deliveryManual("o1", "u1", { ...base, itens: [{ product_id: "carne", quantidade: 1 }], pagamento: {} }); ok(r.status === 400, "insumo não pode ser vendido");
r = await deliveryManual("o1", "u1", { ...base, cliente: { nome: "", telefone: "" }, pagamento: {} }); ok(r.status === 400, "sem nome e telefone é recusado");
