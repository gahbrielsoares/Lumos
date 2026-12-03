-- =====================================================================
-- Conta de demonstração: CLÍNICA DE ESTÉTICA
-- Para mostrar o Lumos a um cliente em negociação, com dados de exemplo e as simulações ligadas.
--
-- ANTES: Supabase > Authentication > Users > Add user > Create new user
--   E-mail: demo.estetica@lumos.tec.br     Senha: a que você quiser (ex.: Estetica@2026)
--   Marque "Auto Confirm User".
-- DEPOIS: rode este SQL inteiro no SQL Editor.
--
-- Pode rodar de novo quando quiser: ele APAGA tudo o que existe nesta conta (só nela)
-- e recria os dados de exemplo. Útil para entregar a conta limpa ao próximo cliente.
-- Lembre de trocar a senha a cada novo cliente (Authentication > Users > a conta > Reset password).
-- =====================================================================
do $$
declare
  conta constant text := 'demo.estetica@lumos.tec.br';
  dono uuid;
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  t record; passada int; restantes int;
  c_facial uuid; c_corporal uuid; c_depil uuid; c_sobr uuid; c_home uuid;
  p_limpeza uuid; p_peeling uuid; p_micro uuid; p_hidrat uuid; p_dren uuid; p_pacote uuid; p_massagem uuid; p_laser uuid; p_sobr uuid;
  p_protetor uuid; p_serum uuid; p_hidratante uuid;
  l uuid[] := '{}'; novo uuid; so_id uuid; i int;
  nomes text[] := array['Mariana Alves','Renata Dias','Juliana Prado','Camila Rocha','Beatriz Lima','Patrícia Gomes','Fernanda Costa','Larissa Martins','Aline Souza','Tatiane Ribeiro','Gabriela Nunes','Vanessa Freitas','Cristina Melo','Priscila Teixeira'];
  etapas text[] := array['consulta_agendada','compareceu','novo_contato','conversando','consulta_agendada','compareceu','follow_up','conversando','novo_contato','compareceu','consulta_agendada','perdido','conversando','novo_contato'];
  motivos text[] := array['Limpeza de pele profunda','Pacote de drenagem linfática','Preço da depilação a laser','Dúvida sobre microagulhamento','Peeling químico','Massagem modeladora','Pacote de drenagem linfática','Hidratação facial','Design de sobrancelhas','Limpeza de pele profunda','Microagulhamento','Depilação a laser','Protetor solar para pele oleosa','Horários de sábado'];
  -- vendas pagas dos últimos 30 dias: [produto, quantidade, forma, dias atrás]
  vendas text[][] := array[
    array['limpeza','1','pix','1'], array['dren_pacote','1','credito','2'], array['micro','1','credito','3'], array['limpeza','1','debito','4'],
    array['sobr','1','pix','4'], array['laser','1','pix','5'], array['peeling','1','credito','6'], array['protetor','2','pix','6'],
    array['massagem','1','dinheiro','7'], array['hidrat','1','pix','8'], array['limpeza','1','credito','9'], array['serum','1','credito','10'],
    array['dren','1','pix','11'], array['micro','1','pix','12'], array['sobr','1','dinheiro','13'], array['limpeza','1','pix','14'],
    array['dren_pacote','1','credito','15'], array['laser','1','debito','16'], array['protetor','1','dinheiro','17'], array['peeling','1','pix','18'],
    array['limpeza','1','credito','20'], array['massagem','1','pix','21'], array['hidratante','1','pix','22'], array['micro','1','credito','24'],
    array['limpeza','1','pix','26'], array['sobr','1','debito','27'], array['hidrat','1','credito','28'], array['laser','1','pix','29']];
  prod_id uuid; prod_nome text; prod_preco numeric; qtd numeric; metodo text; quando timestamptz; nomef text;
begin
  select id into dono from auth.users where lower(email) = conta;
  if dono is null then raise exception 'Crie antes o usuário % em Authentication > Users (marque Auto Confirm User).', conta; end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sales_orders' and column_name = 'lead_id' and is_nullable = 'NO') then
    raise exception 'Aplique antes a seção 57 do guia de instalação (vendas de balcão sem contato vinculado).';
  end if;

  -- ---------- 1. Zera tudo desta conta (só desta) ----------
  for passada in 1..6 loop
    restantes := 0;
    for t in select c.table_name from information_schema.columns c join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name
             where c.table_schema = 'public' and c.column_name = 'owner_id' and tb.table_type = 'BASE TABLE' and c.table_name not in ('profiles') loop
      begin
        execute format('delete from public.%I where owner_id = $1', t.table_name) using dono;
      exception when foreign_key_violation then restantes := restantes + 1;
      end;
    end loop;
    exit when restantes = 0;
  end loop;

  -- ---------- 2. Conta: cliente ativo, todas as abas, simulações ligadas ----------
  update public.profiles set role = 'cliente', status = 'ativo', allowed_tabs = null, plano = 'demonstracao', demo = false where id = dono;
  insert into public.business_config (owner_id, business_name, business_type, disabled_tabs, disabled_stages, disabled_dashboard_cards)
  values (dono, 'Clínica Essência', 'clinica',
          -- Contabilidade e Notas fiscais ficam ocultas: o cálculo de impostos e a NFC-e ainda são de comércio, não de serviço
          array['mesas','cozinha','ficha_tecnica','delivery','contabilidade','fiscal'], array['aguardando_link','fechado'], '{}');
  insert into public.business_hours (owner_id, weekday, is_open, hora_inicio, hora_fim) values
    (dono, 0, false, '09:00', '13:00'), (dono, 1, true, '09:00', '19:00'), (dono, 2, true, '09:00', '19:00'), (dono, 3, true, '09:00', '19:00'),
    (dono, 4, true, '09:00', '19:00'), (dono, 5, true, '09:00', '19:00'), (dono, 6, true, '09:00', '14:00');

  -- ---------- 3. Serviços e produtos ----------
  insert into public.categories (owner_id, name) values (dono, 'Facial') returning id into c_facial;
  insert into public.categories (owner_id, name) values (dono, 'Corporal') returning id into c_corporal;
  insert into public.categories (owner_id, name) values (dono, 'Depilação') returning id into c_depil;
  insert into public.categories (owner_id, name) values (dono, 'Sobrancelhas') returning id into c_sobr;
  insert into public.categories (owner_id, name) values (dono, 'Produtos home care') returning id into c_home;

  insert into public.products (owner_id, name, description, price, unit, active) values (dono, 'Limpeza de pele profunda', 'Higienização, esfoliação, extração, máscara calmante e proteção solar. Cerca de 1h20.', 180, 'unidade', true) returning id into p_limpeza;
  insert into public.products (owner_id, name, description, price, unit, active) values (dono, 'Peeling químico', 'Renovação da pele com ácidos, indicado após avaliação da profissional. Cerca de 50 minutos.', 250, 'unidade', true) returning id into p_peeling;
  insert into public.products (owner_id, name, description, price, unit, active) values (dono, 'Microagulhamento', 'Estímulo de colágeno com microagulhas. Inclui avaliação e orientações de cuidados. Cerca de 1h.', 350, 'unidade', true) returning id into p_micro;
  insert into public.products (owner_id, name, description, price, unit, active) values (dono, 'Hidratação facial', 'Máscaras e ativos hidratantes para recuperar o viço da pele. Cerca de 50 minutos.', 150, 'unidade', true) returning id into p_hidrat;
  insert into public.products (owner_id, name, description, price, unit, active) values (dono, 'Drenagem linfática', 'Massagem com movimentos suaves e ritmados. Sessão de 50 minutos.', 120, 'unidade', true) returning id into p_dren;
  insert into public.products (owner_id, name, description, price, unit, active) values (dono, 'Pacote 10 sessões de drenagem', '10 sessões de drenagem linfática para usar em até 3 meses.', 1000, 'unidade', true) returning id into p_pacote;
  insert into public.products (owner_id, name, description, price, unit, active) values (dono, 'Massagem modeladora', 'Massagem com movimentos firmes e rápidos. Sessão de 50 minutos.', 140, 'unidade', true) returning id into p_massagem;
  insert into public.products (owner_id, name, description, price, unit, active) values (dono, 'Depilação a laser (axilas)', 'Sessão de depilação a laser na região das axilas.', 90, 'unidade', true) returning id into p_laser;
  insert into public.products (owner_id, name, description, price, unit, active) values (dono, 'Design de sobrancelhas', 'Design com pinça e linha, respeitando o formato do rosto.', 60, 'unidade', true) returning id into p_sobr;
  insert into public.products (owner_id, name, description, price, unit, active, estoque, estoque_minimo, custo) values (dono, 'Protetor solar FPS 50', 'Toque seco, para uso diário. 50 g.', 89.90, 'unidade', true, 3, 6, 42) returning id into p_protetor;
  insert into public.products (owner_id, name, description, price, unit, active, estoque, estoque_minimo, custo) values (dono, 'Sérum vitamina C', 'Sérum antioxidante para uso diurno. 30 ml.', 129.90, 'unidade', true, 9, 4, 58) returning id into p_serum;
  insert into public.products (owner_id, name, description, price, unit, active, estoque, estoque_minimo, custo) values (dono, 'Hidratante facial', 'Hidratação leve para todos os tipos de pele. 50 g.', 79.90, 'unidade', true, 12, 4, 35) returning id into p_hidratante;
  -- Insumos dos procedimentos (não aparecem para a cliente nem no PDV)
  insert into public.products (owner_id, name, unit, active, is_insumo, estoque, estoque_minimo, custo) values
    (dono, 'Gel condutor', 'litro', true, true, 2.5, 1, 28), (dono, 'Óleo de massagem', 'litro', true, true, 3, 1, 45),
    (dono, 'Máscara de argila', 'kg', true, true, 0.8, 1, 60), (dono, 'Luvas descartáveis', 'caixa', true, true, 6, 2, 32);
  insert into public.product_categories (product_id, category_id) values
    (p_limpeza, c_facial), (p_peeling, c_facial), (p_micro, c_facial), (p_hidrat, c_facial), (p_dren, c_corporal), (p_pacote, c_corporal),
    (p_massagem, c_corporal), (p_laser, c_depil), (p_sobr, c_sobr), (p_protetor, c_home), (p_serum, c_home), (p_hidratante, c_home);

  -- ---------- 4. Contatos (Kanban e Clientes) ----------
  for i in 1..array_length(nomes, 1) loop
    insert into public.leads (owner_id, name, phone, stage, motivo_contato, created_at, last_message_at, is_client, marketing_optin, aniversario, resumo_conversa)
    values (dono, nomes[i], '551690000' || lpad((1000 + i)::text, 4, '0'), etapas[i], motivos[i],
            now() - make_interval(days => (i * 2) % 27 + 1, hours => i), now() - make_interval(hours => i * 5),
            etapas[i] = 'compareceu', i % 3 <> 0,
            case when etapas[i] = 'compareceu' then make_date(1988 + i, ((i * 5) % 12) + 1, ((i * 7) % 27) + 1) end,
            'Contato de demonstração: ' || lower(motivos[i]) || '.')
    returning id into novo;
    l := l || novo;
  end loop;

  -- Conversa da Mariana (abre no painel do contato)
  insert into public.messages (lead_id, direction, sender, text, created_at) values
    (l[1], 'in',  'cliente', 'Oi! Vi o Instagram de vocês. Quanto custa a limpeza de pele?', now() - interval '26 hours'),
    (l[1], 'out', 'ia', 'Oi! Que bom que você chamou 😊 A limpeza de pele profunda leva cerca de 1h20 e custa R$ 180,00. Quer marcar um horário?', now() - interval '26 hours' + interval '20 seconds'),
    (l[1], 'in',  'cliente', 'Quero, de preferência amanhã à tarde', now() - interval '25 hours'),
    (l[1], 'out', 'ia', 'Amanhã atendemos das 9h às 19h. Qual horário fica melhor para você?', now() - interval '25 hours' + interval '15 seconds'),
    (l[1], 'in',  'cliente', '14h', now() - interval '25 hours' + interval '2 minutes'),
    (l[1], 'out', 'ia', 'Prontinho, Mariana! ✅ Sua limpeza de pele ficou marcada para amanhã, às 14h. Qualquer dúvida sobre o procedimento, a nossa equipe te responde por aqui.', now() - interval '25 hours' + interval '2 minutes 20 seconds');
  -- Conversa da Renata (cliente que voltou)
  insert into public.messages (lead_id, direction, sender, text, created_at) values
    (l[2], 'in',  'cliente', 'Oi! Vocês têm pacote de drenagem?', now() - interval '9 days'),
    (l[2], 'out', 'ia', 'Temos sim! 😊 O pacote de 10 sessões de drenagem linfática sai por R$ 1.000,00, para usar em até 3 meses. Cada sessão avulsa custa R$ 120,00.', now() - interval '9 days' + interval '20 seconds'),
    (l[2], 'in',  'cliente', 'Vou fechar o pacote!', now() - interval '9 days' + interval '3 minutes');

  -- ---------- 5. Agenda ----------
  insert into public.agendamentos (owner_id, lead_id, data_hora_inicio, status, observacao) values
    (dono, l[1],  ((hoje + 1) + time '14:00') at time zone 'America/Sao_Paulo', 'agendado',   'Limpeza de pele profunda'),
    (dono, l[5],  ((hoje + 2) + time '10:00') at time zone 'America/Sao_Paulo', 'confirmado', 'Peeling químico'),
    (dono, l[11], ((hoje + 3) + time '16:30') at time zone 'America/Sao_Paulo', 'agendado',   'Microagulhamento'),
    (dono, l[2],  (hoje + time '17:00') at time zone 'America/Sao_Paulo',       'confirmado', 'Drenagem linfática, sessão 3 de 10'),
    (dono, l[6],  (hoje + time '18:00') at time zone 'America/Sao_Paulo',       'agendado',   'Massagem modeladora'),
    (dono, l[2],  ((hoje - 7) + time '17:00') at time zone 'America/Sao_Paulo', 'compareceu', 'Drenagem linfática, sessão 2 de 10'),
    (dono, l[6],  ((hoje - 5) + time '11:00') at time zone 'America/Sao_Paulo', 'compareceu', 'Massagem modeladora'),
    (dono, l[10], ((hoje - 3) + time '15:00') at time zone 'America/Sao_Paulo', 'compareceu', 'Limpeza de pele profunda'),
    (dono, l[12], ((hoje - 2) + time '09:30') at time zone 'America/Sao_Paulo', 'faltou',     'Depilação a laser');

  -- ---------- 6. Vendas pagas dos últimos 30 dias (Relatórios, Financeiro e caixa) ----------
  for i in 1..array_length(vendas, 1) loop
    select id, name, price into prod_id, prod_nome, prod_preco from public.products where owner_id = dono and id = case vendas[i][1]
      when 'limpeza' then p_limpeza when 'peeling' then p_peeling when 'micro' then p_micro when 'hidrat' then p_hidrat when 'dren' then p_dren
      when 'dren_pacote' then p_pacote when 'massagem' then p_massagem when 'laser' then p_laser when 'sobr' then p_sobr
      when 'protetor' then p_protetor when 'serum' then p_serum else p_hidratante end;
    qtd := vendas[i][2]::numeric; metodo := vendas[i][3];
    quando := ((hoje - vendas[i][4]::int) + time '10:00' + make_interval(hours => (i * 3) % 8)) at time zone 'America/Sao_Paulo';
    nomef := nomes[1 + (i % array_length(nomes, 1))];
    insert into public.sales_orders (owner_id, itens, subtotal, frete, total, status, approved_at, paid_at, created_at, pagamento, entrega, cliente)
    values (dono, jsonb_build_array(jsonb_build_object('product_id', prod_id, 'nome', prod_nome, 'quantidade', qtd, 'unidade', 'unidade', 'preco_unitario', prod_preco, 'subtotal', prod_preco * qtd)),
            prod_preco * qtd, 0, prod_preco * qtd, 'pago', quando, quando, quando,
            jsonb_build_object('metodo', metodo, 'valor_cobrado', prod_preco * qtd, 'pdv', true),
            jsonb_build_object('tipo', 'balcao', 'local', 'Balcão', 'valor', 0), jsonb_build_object('nome', nomef))
    returning id into so_id;
    insert into public.fin_lancamentos (owner_id, tipo, descricao, categoria, valor, vencimento, pago_em, forma, origem, ref_id, created_at)
    values (dono, 'receita', 'Venda: ' || prod_nome || ', ' || nomef, 'Serviços', prod_preco * qtd, (quando at time zone 'America/Sao_Paulo')::date, (quando at time zone 'America/Sao_Paulo')::date,
            case metodo when 'pix' then 'Pix' when 'credito' then 'Cartão de crédito' when 'debito' then 'Cartão de débito' else 'Dinheiro' end, 'venda', so_id, quando);
  end loop;

  -- ---------- 7. Despesas da clínica ----------
  insert into public.fin_lancamentos (owner_id, tipo, descricao, categoria, valor, vencimento, pago_em, forma, origem) values
    (dono, 'despesa', 'Aluguel da sala', 'Aluguel', 2800, hoje - 25, hoje - 25, 'Transferência', 'manual'),
    (dono, 'despesa', 'Salários da equipe', 'Salários', 5200, hoje - 20, hoje - 20, 'Transferência', 'manual'),
    (dono, 'despesa', 'Compra #19, Descartáveis Brasil (luvas e lençóis)', 'Fornecedores', 240, hoje - 12, hoje - 12, 'Boleto', 'manual'),
    (dono, 'despesa', 'Internet e telefone', 'Internet e telefone', 180, hoje - 8, hoje - 8, 'Boleto', 'manual'),
    (dono, 'despesa', 'Anúncios no Instagram', 'Marketing', 450, hoje - 6, hoje - 6, 'Cartão de crédito', 'manual'),
    (dono, 'despesa', 'Conta de energia', 'Energia', 420, hoje - 3, null, 'Boleto', 'manual'),
    (dono, 'despesa', 'Aluguel da sala', 'Aluguel', 2800, hoje + 5, null, 'Transferência', 'manual'),
    (dono, 'despesa', 'Compra #21, Distribuidora Dermo (séruns e protetores)', 'Fornecedores', 860, hoje + 15, null, 'Boleto', 'manual');

  -- ---------- 8. Agente de IA (sem WhatsApp conectado: aparece em Agentes para conhecer) ----------
  insert into public.agents (owner_id, name, enabled, system_prompt) values (dono, 'Atendente da Clínica Essência', false,
    'Você é a assistente de atendimento via WhatsApp da Clínica Essência. Ajude a cliente a entender os procedimentos oferecidos, informe valores e duração, e agende horários dentro do funcionamento da clínica, com clareza (dia, horário e procedimento). Trate cada contato com cuidado e profissionalismo. Nunca dê orientações médicas, diagnósticos ou recomendações de tratamento: direcione qualquer dúvida clínica para a equipe.');

  raise notice 'Conta de demonstração pronta: %', conta;
end $$;

-- Confere: deve mostrar cliente / ativo / demonstracao, e os números dos dados de exemplo
select p.email, p.role, p.status, p.plano,
       (select count(*) from public.leads x where x.owner_id = p.id) as contatos,
       (select count(*) from public.agendamentos x where x.owner_id = p.id) as agendamentos,
       (select count(*) from public.products x where x.owner_id = p.id) as servicos_e_produtos,
       (select count(*) from public.sales_orders x where x.owner_id = p.id) as vendas,
       (select to_char(sum(total), 'FM999G990D00') from public.sales_orders x where x.owner_id = p.id) as faturamento
  from public.profiles p where lower(p.email) = 'demo.estetica@lumos.tec.br';
