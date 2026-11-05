// Banco em memória que imita o cliente do Supabase usado pelas Edge Functions (para simulações de ponta a ponta)
export function criarBanco(inicial = {}, usuarios = {}) {
  const DB = structuredClone(inicial);
  const seq = {};
  const valor = (r, k) => (k.includes("->>") ? (() => { const [a, b] = k.split("->>"); return r[a]?.[b] != null ? String(r[a][b]) : null; })() : r[k]);
  function tabela(t) {
    DB[t] ||= [];
    let filtros = [], modo = "select", dados = null, single = false, ordem = null, limite = null, upsertConf = null, contar = false;
    const aplicar = () => DB[t].filter((r) => filtros.every((f) => f(r)));
    const q = {
      select(_c, op) { if (op?.count) contar = true; if (modo === "select") modo = "select"; return q; },
      eq(k, v) { filtros.push((r) => valor(r, k) === v || (valor(r, k) != null && v != null && String(valor(r, k)) === String(v) && typeof v !== "boolean")); return q; },
      neq(k, v) { filtros.push((r) => valor(r, k) !== v); return q; },
      in(k, vs) { filtros.push((r) => vs.includes(valor(r, k))); return q; },
      gt(k, v) { filtros.push((r) => valor(r, k) != null && valor(r, k) > v); return q; },
      gte(k, v) { filtros.push((r) => valor(r, k) != null && valor(r, k) >= v); return q; },
      lt(k, v) { filtros.push((r) => valor(r, k) != null && valor(r, k) < v); return q; },
      lte(k, v) { filtros.push((r) => valor(r, k) != null && valor(r, k) <= v); return q; },
      is(k, v) { filtros.push((r) => (v === null ? valor(r, k) == null : valor(r, k) === v)); return q; },
      not(k, op, v) { filtros.push((r) => !(op === "is" && v === null ? valor(r, k) == null : valor(r, k) === v)); return q; },
      order(k, o) { ordem = [k, o?.ascending !== false]; return q; },
      limit(n) { limite = n; return q; }, range(a, b) { limite = b - a + 1; return q; },
      maybeSingle() { single = true; return q; }, single() { single = true; return q; },
      insert(x) { modo = "insert"; dados = x; return q; },
      update(x) { modo = "update"; dados = x; return q; },
      upsert(x, op) { modo = "upsert"; dados = x; upsertConf = op?.onConflict || "id"; return q; },
      delete() { modo = "delete"; return q; },
      then(ok, falha) {
        try {
          let rows;
          if (modo === "insert") {
            rows = (Array.isArray(dados) ? dados : [dados]).map((x) => {
              const n = { id: `${t}-${(seq[t] = (seq[t] || 0) + 1)}`, created_at: new Date().toISOString(), ...structuredClone(x) };
              if (["sales_orders", "orders"].includes(t) && n.numero == null) n.numero = (t === "sales_orders" ? 1000 : 0) + DB[t].filter((y) => y.owner_id === n.owner_id).length + 1;
              DB[t].push(n); return n;
            });
          } else if (modo === "update") { rows = aplicar(); rows.forEach((r) => Object.assign(r, structuredClone(dados))); }
          else if (modo === "upsert") {
            rows = (Array.isArray(dados) ? dados : [dados]).map((x) => {
              const chaves = upsertConf.split(","); let r = DB[t].find((y) => chaves.every((c) => y[c] === x[c]));
              if (r) Object.assign(r, structuredClone(x)); else { r = { id: `${t}-${(seq[t] = (seq[t] || 0) + 1)}`, created_at: new Date().toISOString(), ...structuredClone(x) }; DB[t].push(r); }
              return r;
            });
          } else if (modo === "delete") { rows = aplicar(); DB[t] = DB[t].filter((r) => !rows.includes(r)); }
          else {
            rows = aplicar();
            if (ordem) rows = [...rows].sort((a, b) => (String(a[ordem[0]] ?? "") < String(b[ordem[0]] ?? "") ? -1 : 1) * (ordem[1] ? 1 : -1));
            if (limite != null) rows = rows.slice(0, limite);
          }
          const data = single ? (rows[0] || null) : rows;
          return Promise.resolve({ data, error: null, count: contar ? rows.length : null }).then(ok, falha);
        } catch (e) { return Promise.resolve({ data: null, error: { message: String(e) } }).then(ok, falha); }
      },
    };
    return q;
  }
  const sb = {
    from: tabela,
    rpc: async () => ({ data: null, error: null }),
    auth: {
      getUser: async (jwt) => ({ data: { user: usuarios[jwt] || null } }),
      admin: { getUserById: async (id) => ({ data: { user: Object.values(usuarios).find((u) => u.id === id) || null } }) },
    },
  };
  return { DB, sb };
}
