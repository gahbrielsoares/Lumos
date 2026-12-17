import { supabase } from "./supabaseClient.js?v=100";
import { getWorkspaceOwnerId } from "./workspace.js?v=100";

// Dono dos dados: o próprio usuário ou, se for da equipe, o dono do estabelecimento
async function getUserId() {
  return getWorkspaceOwnerId();
}

export async function listOrders() {
  const { data } = await supabase
    .from("orders")
    .select("*, order_items(*), leads(name, phone, dados_cliente), sales_orders(numero, entrega, pagamento, total), table_sessions(restaurant_tables(label))")
    .order("created_at", { ascending: true });
  return data || [];
}

export async function listOrdersBySession(table_session_id) {
  const { data } = await supabase
    .from("orders")
    .select("*, order_items(*)")
    .eq("table_session_id", table_session_id)
    .order("created_at");
  return data || [];
}

export async function updateOrderStatus(id, status) {
  return supabase.from("orders").update({ status, updated_at: new Date().toISOString() }).eq("id", id);
}

// Cria um pedido manual (usado no teste manual e, futuramente, pela Edge Function)
export async function createOrder({ table_session_id, lead_id, items }) {
  const owner_id = await getUserId();
  const total = items.reduce((sum, it) => sum + it.unit_price * it.quantity, 0);

  const { data: order, error } = await supabase
    .from("orders")
    .insert({ owner_id, table_session_id, lead_id, total, tipo: "mesa" })
    .select()
    .single();

  if (error) return { error };

  await supabase.from("order_items").insert(
    items.map((it) => ({
      order_id: order.id,
      product_id: it.product_id || null,
      product_name: it.product_name,
      quantity: it.quantity,
      unit_price: it.unit_price,
      observacao: it.observacao || null,
    }))
  );

  return { data: order };
}

export const ORDER_STATUS_LABELS = {
  novo_pedido: "Novo pedido",
  em_preparo: "Em preparo",
  pronto: "Pronto",
  saiu_entrega: "Saiu p/ entrega",
  entregue: "Entregue",
};

// Muda o status pela função de pedidos: no delivery/retirada o cliente é avisado no WhatsApp
export async function setKitchenStatus(ticket_id, status) {
  const { data, error } = await supabase.functions.invoke("orders", { body: { action: "kitchen_status", ticket_id, status } });
  if (error || data?.error) {
    // Função indisponível: ao menos atualiza o status no painel
    if (!data?.error) return updateOrderStatus(ticket_id, status);
    return { error: new Error(data.error) };
  }
  return { data };
}
