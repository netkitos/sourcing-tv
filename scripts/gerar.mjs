// Lê o projeto SOURCING TASK no Teamwork e grava site/dados.json para a página da TV.
// Roda no GitHub Actions. A chave fica no segredo TEAMWORK_API_KEY e nunca vai para a página.
import { readFile, writeFile } from "node:fs/promises";

const BASE = (process.env.TEAMWORK_URL || "https://project.chinalinktrading.com").replace(/\/+$/, "");
const KEY = process.env.TEAMWORK_API_KEY || "";
const PROJETO = 49784, WORKFLOW = 9248;
const STG = { 49271: "Não Iniciado", 49273: "Doing", 100874: "1 cotação", 101000: "2 cotações", 101001: "3 cotações", 49274: "Hot/Doing", 49275: "Review", 96986: "Purchase/Projeto Fechado", 49278: "Visita Feira CF", 88224: "Amostra", 49276: "Cliente", 49277: "Done" };
const FUSO = "America/Sao_Paulo";

const diaSP = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

async function pagina(caminho, params) {
  if (process.env.TW_MOCK) {
    const m = JSON.parse(await readFile(process.env.TW_MOCK, "utf8"));
    if (caminho.includes("latestactivity")) return { activities: m.atividades || [] };
    if (caminho.includes("comments")) return { comments: (m.comentarios || []).filter((c) => !params.searchTerm || String(c.body || "").includes(params.searchTerm)) };
    if (caminho.includes("people")) return { people: m.pessoas || [] };
    return params.completedOnly ? m.concluidas : m.abertas;
  }
  const u = new URL(BASE + caminho);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  const r = await fetch(u, { signal: AbortSignal.timeout(120000), headers: { Authorization: "Basic " + Buffer.from(KEY + ":x").toString("base64"), Accept: "application/json" } });
  if (!r.ok) throw new Error(`Teamwork respondeu ${r.status} em ${caminho}`);
  return r.json();
}

async function todas(params) {
  // Ordem fixa (data de criação) para as páginas não se sobreporem; se a API recusar o parâmetro, segue sem ele.
  // De qualquer forma, cada task conta uma vez só (já vi a API devolver repetidas e inflar as entregas).
  const le = async (extra) => {
    const tasks = [];
    for (let page = 1; page <= 10; page++) {
      const j = await pagina("/projects/api/v3/tasks.json", { projectIds: PROJETO, pageSize: 500, page, ...extra, ...params });
      tasks.push(...(j.tasks || []));
      if (!(j.meta && j.meta.page && j.meta.page.hasMore) || process.env.TW_MOCK) break;
    }
    return tasks;
  };
  let bruto;
  try { bruto = await le({ orderBy: "createdat", orderMode: "asc" }); }
  catch (e) { console.log(`AVISO: ordenação recusada (${e.message}); lendo sem ordem.`); bruto = await le({}); }
  const vistos = new Set(), tasks = bruto.filter((t) => !vistos.has(t.id) && vistos.add(t.id));
  if (tasks.length !== bruto.length) console.log(`AVISO: a API devolveu ${bruto.length - tasks.length} tasks repetidas; contei cada uma só uma vez.`);
  return { tasks };
}

function nomeTask(nm) {
  nm = String(nm || "");
  const ps = nm.split("·").map((x) => x.trim());
  if (/^sourcing$/i.test(ps[0]) && ps.length > 2) return { cli: ps[1], prod: ps.slice(2).join(" · ") };
  const i = nm.indexOf("-");
  const cli = i > 0 ? nm.slice(0, i).trim() : "";
  const prod = i > 0 ? nm.slice(i + 1).replace(/\/[\d\s]*$/, "").replace(/\/\s*$/, "").trim() : nm;
  return { cli, prod: prod || nm };
}

// O formato dos responsáveis muda entre versões da API: aceita os que conheço.
function idsDe(t) {
  if (Array.isArray(t.assignees)) return t.assignees.filter((a) => a && a.type !== "teams" && a.type !== "companies").map((a) => String(a.id));
  if (Array.isArray(t.assigneeUsers)) return t.assigneeUsers.map((a) => String(a.id));
  if (Array.isArray(t.assigneeUserIds)) return t.assigneeUserIds.map(String);
  return [];
}
const data = (s) => (/^\d{4}-\d\d-\d\d/.test(s || "") ? s.slice(0, 10) : "");

// Evidências de entrega nos comentários do projeto, desde o mês anterior. Cinco buscas:
// link de simulação ("app/tasks/"), link de PL ou arquivo ("sharepoint"), "catalogo", e preço ("usd", "preço").
// Devolve m = { idDaTask: { sim, pl, cat, pr } } (ms do mais recente de cada tipo) e
// lista = { idDaTask: [{ ms, autor }] } com todos, para achar o que foi entregue depois de cada reabertura.
// Código de rastreio: sequência com 8 ou mais dígitos, com ou sem letras em volta (ex.: 3406617594, JYM800113254150).
// Recado interno (Kitas, 17/12, caso CITROSUCO 27099713): comentário que marca só a gestão do sourcing (ex.: "@AlanC glifosato - link")
// é repasse dentro do time: sozinho não vale como evidência; a entrega review conta quando a task é fechada depois dele.
const INTERNOS = ["@alanc", "@lucasm"];
const soInterno = (txt) => { const ms = (String(txt || "").toLowerCase().match(/@[a-z0-9à-ú_.]+/g) || []); return ms.length > 0 && ms.every((x) => INTERNOS.includes(x)); };
const COD_RASTREIO = /(^|[^0-9A-Za-z])[A-Za-z]{0,6}\d{8,}[A-Za-z]{0,4}(?![0-9A-Za-z])/;
async function evidencias(desde) {
  const m = {}, lista = {}, amostras = {}, de = Date.parse(desde + "T00:00:00Z") || 0;
  // Entrega parcial (Kitas, 17/12): comentário com a palavra "parcial" (ex.: "segue PL parcial") não vale como evidência; ainda falta entregar.
  const parciais = new Set();
  let internos = 0;
  // Diretriz inicial (Kitas, 22/12, caso SCITEC 27158369): o comentário "Assign & Diretriz Inicial" da gestão, na abertura da task, cita
  // SharePoint, catálogo e links de outras tasks; é orientação, não entrega. Fica de fora do mesmo jeito que o parcial.
  for (const [termo, k] of [["parcial", "parcial"], ["diretriz inicial", "parcial"], ["app/tasks/", "sim"], ["sharepoint", "pl"], ["catalogo", "cat"], ["usd", "pr"], ["preço", "pr"], ["rastreio", "am"]]) {
    let n = 0;
    for (let page = 1; page <= 8; page++) {
      const j = await pagina("/projects/api/v3/comments.json", { searchTerm: termo, updatedAfter: desde + "T00:00:00Z", pageSize: 500, page });
      const cs = j.comments || [];
      if (page === 1 && cs[0] && k === "sim") console.log(`comentários: campos ${Object.keys(cs[0]).join(", ")}`);
      for (const c of cs) {
        const tipo = (c.object && c.object.type) || c.objectType, id = (c.object && c.object.id) || c.objectId;
        const proj = (c.project && c.project.id) || c.projectId;
        if (tipo !== "tasks" && tipo !== "task") continue;
        if (proj != null && Number(proj) !== PROJETO) continue;
        const ms = Date.parse(c.postedDateTime || c.postedAt || c.createdAt || c.dateCreated || "") || 0;
        if (!id || ms < de) continue;
        const pb = c.postedBy != null ? c.postedBy : c.postedByUserId != null ? c.postedByUserId : c.userId;
        const autor = pb && typeof pb === "object" ? String(pb.id || "") : pb != null ? String(pb) : "";
        if (k === "parcial") { parciais.add(id + "|" + ms); n++; continue; }
        if (parciais.has(id + "|" + ms)) continue;
        // repasse interno: fica na lista marcado (int) e só vira entrega quando a task é fechada depois dele (Kitas, 17/12)
        if (k !== "am" && soInterno(c.body)) { internos++; (lista[String(id)] || (lista[String(id)] = [])).push({ ms, autor, k, int: 1 }); continue; }
        if (k === "am") {
          // Amostra (Kitas, 16/12): só vale o comentário que traz o código de rastreio, não o que pede ou cobra o código.
          if (COD_RASTREIO.test(String(c.body || ""))) (amostras[String(id)] || (amostras[String(id)] = [])).push({ ms, autor });
          n++; continue;
        }
        const o = m[String(id)] || (m[String(id)] = {});
        if (!o[k] || ms > o[k]) o[k] = ms;
        (lista[String(id)] || (lista[String(id)] = [])).push({ ms, autor, k });
        n++;
      }
      if (!(j.meta && j.meta.page && j.meta.page.hasMore) || process.env.TW_MOCK) break;
    }
    console.log(`comentários "${termo}" em tasks do projeto: ${n}`);
  }
  console.log(`comentários só para a gestão do sourcing (contam só no fechamento da task): ${internos}`);
  for (const l of Object.values(lista)) l.sort((a, b) => a.ms - b.ms);
  return { m, lista, amostras };
}

// Todos os comentários das tasks do projeto desde o mês anterior, para saber o MOTIVO de cada reabertura (Kitas, 28/12).
// Devolve { idDaTask: [{ ms, autor, causa, agr }] }: causa = letras da "Causa X" do registro de reabertura da gestão (POP-SRC-005);
// agr = comentário curto só de agradecimento. O texto dos comentários não sai daqui (não vai para a página pública).
const SOURCING = new Set(["275662", "276146", "276022", "276050", "276078", "275505", "276026", "276145", "276021", "276148", "274267", "275510", "258350", "274566", "271196", "275222"]);
async function comentarios(desde) {
  const m = {}, de = Date.parse(desde + "T00:00:00Z") || 0, vistos = new Set();
  let n = 0, reg = 0;
  for (let page = 1; page <= 60; page++) {
    const j = await pagina("/projects/api/v3/comments.json", { updatedAfter: desde + "T00:00:00Z", pageSize: 500, page });
    const cs = j.comments || [];
    for (const c of cs) {
      const tipo = (c.object && c.object.type) || c.objectType, id = (c.object && c.object.id) || c.objectId;
      const proj = (c.project && c.project.id) || c.projectId;
      if ((tipo !== "tasks" && tipo !== "task") || !id || vistos.has(c.id)) continue;
      if (proj != null && Number(proj) !== PROJETO) continue;
      vistos.add(c.id);
      const ms = Date.parse(c.postedDateTime || c.postedAt || c.createdAt || c.dateCreated || "") || 0;
      if (ms < de) continue;
      const pb = c.postedBy != null ? c.postedBy : c.postedByUserId != null ? c.postedByUserId : c.userId;
      const autor = pb && typeof pb === "object" ? String(pb.id || "") : pb != null ? String(pb) : "";
      const txt = String(c.body || ""), o = { ms, autor };
      const cm = /POP-SRC-005/i.test(txt) && txt.match(/Causa\s+([A-E](?:\s*(?:\/|\se\s|\sou\s)\s*[A-E](?![A-Za-zÀ-ú]))*)(?![A-Za-zÀ-ú])/);
      if (cm) { o.causa = cm[1].replace(/[^A-E]/g, ""); reg++; }
      const limpo = txt.replace(/@[\wà-úÀ-Ú.]+/g, "").replace(/\s+/g, " ").trim();
      if (limpo.length < 60 && /obrigad|valeu|agrade|perfeito|show|top\b/i.test(limpo) && !limpo.includes("?")) o.agr = 1;
      (m[String(id)] || (m[String(id)] = [])).push(o);
      n++;
    }
    if (!cs.length || !(j.meta && j.meta.page && j.meta.page.hasMore) || process.env.TW_MOCK) break;
  }
  for (const l of Object.values(m)) l.sort((a, b) => a.ms - b.ms);
  console.log(`comentários lidos para o motivo da reabertura: ${n} em ${Object.keys(m).length} tasks; registros de reabertura com causa: ${reg}`);
  if (!n) throw new Error("nenhum comentário lido");
  return m;
}

// Histórico de conclusões e reaberturas das tasks do projeto (atividades), desde o mês anterior.
// Devolve { idDaTask: [{ tipo: "completed" | "reopened", ms }] } em ordem de data.
async function historico(desde) {
  // O Teamwork recusa páginas muito adiante ("maximum offset", perto de 5 mil registros), então a leitura
  // é feita em janelas de 5 dias. Se uma janela falhar, o resto continua valendo.
  const m = {}, vistos = new Set(), de = Date.parse(desde + "T00:00:00Z") || 0;
  let n = 0, falhas = 0;
  const dia = (ms) => new Date(ms).toISOString().slice(0, 10), fimMs = Date.now() + 864e5;
  for (let a0 = de; a0 <= fimMs; a0 += 5 * 864e5) {
    const ini = dia(a0), ate = dia(a0 + 4 * 864e5);
    try {
      for (let page = 1; page <= 8; page++) {
        const j = await pagina(`/projects/api/v3/projects/${PROJETO}/latestactivity.json`, { startDate: ini + "T00:00:00Z", endDate: ate + "T23:59:59Z", logItemTypes: "task", orderBy: "date", orderMode: "desc", pageSize: 500, page });
        const as = j.activities || [];
        for (const a of as) {
          const ms = Date.parse(a.dateTime || a.datetime || a.date || "") || 0;
          const tipo = a.activityType || a.activitytype, it = a.item || {}, id = it.id || a.itemId;
          const ch = a.id != null ? a.id : `${tipo}|${ms}|${id}`;
          if (!ms || ms < de || vistos.has(ch)) continue;
          vistos.add(ch);
          if ((tipo !== "completed" && tipo !== "reopened") || !id) continue;
          if (it.type && it.type !== "tasks" && it.type !== "task") continue;
          (m[String(id)] || (m[String(id)] = [])).push({ tipo, ms });
          n++;
        }
        if (!as.length || !(j.meta && j.meta.page && j.meta.page.hasMore) || process.env.TW_MOCK) break;
      }
    } catch (e) { falhas++; console.log(`AVISO: atividades de ${ini} a ${ate} não lidas (${e.message}).`); }
    if (process.env.TW_MOCK) break;
  }
  if (falhas && !n) throw new Error("nenhuma janela de atividades pôde ser lida");
  for (const l of Object.values(m)) l.sort((a, b) => a.ms - b.ms);
  console.log(`atividades de conclusão e reabertura: ${n} em ${Object.keys(m).length} tasks (${vistos.size} atividades lidas)`);
  return m;
}

async function main() {
  if (!KEY && !process.env.TW_MOCK) throw new Error("Falta o segredo TEAMWORK_API_KEY no repositório.");
  const hoje = new Date();
  const pm = new Date(hoje); pm.setUTCDate(1); pm.setUTCMonth(pm.getUTCMonth() - 1);
  const desde = pm.toISOString().slice(0, 8) + "01";

  const ab = await todas({});
  // showCompletedLists: quando a última task de uma lista é concluída, o Teamwork conclui a lista e esconde as tasks dela.
  const fe = await todas({ includeCompletedTasks: true, completedOnly: true, completedAfter: desde, showCompletedLists: true });

  let semColuna = 0;
  const tasks = ab.tasks.map((t) => {
    const st = (t.workflowStages || []).find((w) => w.workflowId === WORKFLOW) || (t.workflowStages || [])[0];
    const col = (st && STG[st.stageId]) || "";
    if (!col) semColuna++;
    const n = nomeTask(t.name);
    // Só o que a TV mostra vai para o arquivo público.
    return { cli: n.cli, prod: n.prod, col, ids: idsDe(t), prazo: data(t.dueDate), rb: t.status === "reopened" ? 1 : 0, up: Date.parse(t.updatedAt) || 0 };
  }).filter((t) => t.col && t.col !== "Done");

  // Histórico de conclusões e reaberturas, e evidências (comentários com PL, simulação, catálogo ou preço).
  let hist = {}, rbOk = true, ev = {}, lista = {}, amostras = {}, evOk = true;
  try { hist = await historico(desde); }
  catch (e) { rbOk = false; console.log(`AVISO: não li as atividades (${e.message}); sem reabertas nem entregas review.`); }
  try { ({ m: ev, lista, amostras } = await evidencias(desde)); }
  catch (e) { evOk = false; console.log(`AVISO: não li os comentários (${e.message}); entregas contam só as tasks concluídas.`); }
  let coms = null;
  try { coms = await comentarios(desde); }
  catch (e) { console.log(`AVISO: não li os comentários para o motivo da reabertura (${e.message}); review conta pela regra antiga.`); }

  const reab = [], porId = new Map([...ab.tasks, ...fe.tasks].map((t) => [String(t.id), t]));
  for (const [id, l] of Object.entries(hist)) {
    const t = porId.get(id), dias = new Set(l.filter((a) => a.tipo === "reopened").map((a) => diaSP(new Date(a.ms))));
    if (t) for (const dia of dias) reab.push({ ids: idsDe(t), dia });
  }

  // Regra do Kitas (16/12): dois tipos de entrega.
  // NOVA = primeira entrega da task: concluída no Teamwork, ou aberta com PL + simulação, ou aberta só com
  //   catálogo quando já está na coluna Cliente em diante (task que pedia só catálogo).
  // REVIEW (r: 1) = a task foi reaberta e, depois da reabertura, o responsável respondeu com algo novo:
  //   simulação, PL/arquivo, catálogo ou preço. Uma por reabertura. Reabrir e fechar sem nada novo não conta.
  const ent = [], fechadas = new Set(fe.tasks.map((t) => String(t.id)));
  const DEPOIS = new Set(["Cliente", "Amostra", "Purchase/Projeto Fechado", "Done"]);
  const colDe = (t) => { const st = (t.workflowStages || []).find((w) => w.workflowId === WORKFLOW) || (t.workflowStages || [])[0]; return (st && STG[st.stageId]) || ""; };
  let nNova = 0, nRev = 0, nCat = 0, fora = 0, nAm = 0;
  // MOTIVO DA REABERTURA (Kitas, 28/12). Conta como review: alteração de preço (causa C), especificação/produto que ainda não
  // tinha sido informado (A) e erro na entrega (D). Não conta: novo fornecedor (B: quem entregou já cotou com pelo menos 3),
  // dúvida sobre o que já tinha sido passado (E), reabertura só para agradecer ou sem pedido do comercial.
  // A causa vem do registro de reabertura que a gestão escreve na task (POP-SRC-005, "Causa X"). Sem registro, vale ter
  // um pedido de alguém de fora do sourcing entre a reabertura e a resposta. Continuidade (a 1ª entrega foi só catálogo e a
  // resposta traz a primeira PL/simulação) é trabalho novo: conta como entrega NOVA, não como review.
  const CONTA = new Set(["A", "C", "D"]), mot = { A: 0, B: 0, C: 0, D: 0, E: 0, semRegistro: 0, semPedido: 0, continuidade: 0 };
  const motivo = (id, r, fim, ate) => {
    if (!coms) return true;
    const cs = (coms[id] || []), reg = cs.filter((c) => c.causa && c.ms > r.ms - 6e5 && c.ms < fim);
    if (reg.length) {
      const letras = [...new Set(reg[reg.length - 1].causa.split(""))], ok = letras.some((x) => CONTA.has(x));
      for (const x of letras) mot[x]++;
      return ok;
    }
    const pedido = cs.some((c) => c.ms > r.ms - 18e5 && c.ms < ate && c.autor && !SOURCING.has(c.autor) && !c.agr);
    if (pedido) mot.semRegistro++; else mot.semPedido++;
    return pedido;
  };
  // fp (28/12): entrega nova saiu fora do prazo da task? 1 = depois do prazo, 0 = no prazo; task sem prazo fica sem o campo.
  const fpDe = (t, dia) => { const p = data(t.dueDate); return p ? { fp: dia > p ? 1 : 0 } : {}; };
  const nova = (t, ids, ms) => { const dia = diaSP(new Date(ms)); return { ids, dia, ...fpDe(t, dia) }; };
  // Task com mais de um responsável (Kitas, 17/12): a entrega vai para quem postou evidência (PL, simulação, catálogo ou preço) de `de` até `ate`.
  // Caso F2H 27096807: só o Victor postou, a Max não leva. Se os dois postaram (ex.: os dois subiram PL e só um a simulação), conta para os dois.
  // Sem comentário de responsável, vale para todos.
  const quem = (id, ids, ate, de = 0) => {
    if (ids.length < 2) return ids;
    const a = new Set((lista[id] || []).filter((x) => x.autor && ids.includes(x.autor) && x.ms > de && x.ms <= ate + 6e5).map((x) => x.autor));
    return a.size ? ids.filter((i) => a.has(i)) : ids;
  };
  // PL unificada (Kitas, 17/12, caso PFD Loteamentos): task fechada sem evidência própria só conta se outra task do mesmo cliente tem PL
  // no período (a PL foi juntada lá). Fechada sem evidência e sem PL do cliente em lugar nenhum não é entrega.
  const cliDe = (t) => nomeTask(t.name).cli.trim().toLowerCase(), cliPL = new Set();
  for (const t of [...fe.tasks, ...ab.tasks]) { const o = ev[String(t.id)]; if (o && o.pl) { const c = cliDe(t); if (c) cliPL.add(c); } }
  let semEv = 0, unif = 0;
  // Diagnóstico (29/12): de qual task veio cada entrega, só para o log (conferência com o board). Não vai para o dados.json.
  const deQual = new Map(); let marcaId = null, marcaN = 0;
  const marca = (prox) => { for (let i = marcaN; i < ent.length; i++) deQual.set(ent[i], marcaId); marcaId = prox; marcaN = ent.length; };
  for (const t of [...fe.tasks, ...ab.tasks.filter((x) => !fechadas.has(String(x.id)))]) {
    marca(String(t.id));
    const id = String(t.id), ids = idsDe(t), fechada = fechadas.has(id), l = hist[id] || [], o = ev[id];
    // AMOSTRA (a: 1): o responsável registrou o código de rastreio da amostra.
    // Conta no momento em que a task é FECHADA (Kitas, 17/12), uma vez por task; se a task fechada também tem PL/simulação e nunca foi reaberta, vale a entrega nova e a amostra não soma de novo.
    const rs = l.filter((a) => a.tipo === "reopened");
    const temAm = (amostras[id] || []).some((c) => !c.autor || ids.includes(c.autor));
    if (temAm && fechada && t.completedAt && (rs.length || !o)) { ent.push({ ids, dia: diaSP(new Date(t.completedAt)), a: 1 }); nAm++; }
    if (!rs.length) {
      // nunca reaberta no período
      // task de amostra fechada sem PL/simulação/catálogo no período: a entrega é a amostra (já contada acima), fechar não conta de novo (Kitas, 17/12)
      const soAmostra = !o && temAm;
      if (fechada) { if (t.completedAt && !soAmostra) {
        if (!o && evOk && !cliPL.has(cliDe(t))) semEv++;
        else { if (!o && evOk) unif++; ent.push(nova(t, quem(id, ids, Date.parse(t.completedAt)), t.completedAt)); nNova++; }
      } }
      else if (o && o.pl && o.sim) { ent.push(nova(t, quem(id, ids, o.sim), o.sim)); nNova++; }
      else if (o && o.cat && !o.sim && DEPOIS.has(colDe(t))) { ent.push(nova(t, quem(id, ids, o.cat), o.cat)); nNova++; nCat++; }
      continue;
    }
    // reaberta: a entrega nova é a primeira conclusão (se foi dentro do período lido)
    const c1 = l.find((a) => a.tipo === "completed" && a.ms < rs[0].ms);
    if (c1) { ent.push(nova(t, quem(id, ids, c1.ms), c1.ms)); nNova++; } else fora++;
    const cands = (lista[id] || []).filter((c) => !c.autor || ids.includes(c.autor));
    rs.forEach((r, i) => {
      // Caso Athletico 26348406 (Kitas, 18/12): se depois da reabertura houve PL ou simulação (link), a entrega é nesse comentário;
      // uma resposta que só cita "preço"/"usd"/catálogo (ex.: explicação ao comercial na véspera) só vale quando não há link no ciclo.
      const fim = rs[i + 1] ? rs[i + 1].ms : Infinity, noCiclo = (c) => !c.int && c.ms > r.ms && c.ms < fim;
      const e = cands.find((c) => noCiclo(c) && (c.k === "sim" || c.k === "pl")) || cands.find(noCiclo);
      if (e) {
        // continuidade: antes desta reabertura só havia catálogo e agora veio a primeira PL/simulação
        const antes = (lista[id] || []).filter((c) => !c.int && c.ms < r.ms);
        if (coms && (e.k === "sim" || e.k === "pl") && antes.some((c) => c.k === "cat") && !antes.some((c) => c.k === "sim" || c.k === "pl")) {
          ent.push(nova(t, quem(id, ids, e.ms, r.ms), e.ms)); nNova++; mot.continuidade++; return;
        }
        if (motivo(id, r, fim, e.ms)) { ent.push({ ids: quem(id, ids, e.ms, r.ms), dia: diaSP(new Date(e.ms)), r: 1 }); nRev++; }
        return;
      }
      // só repasse interno (ex.: "@AlanC glifosato - link"): a entrega conta no fechamento da task, não no comentário
      const ei = cands.find((c) => c.int && c.ms > r.ms && c.ms < fim), cf = ei && l.find((a) => a.tipo === "completed" && a.ms > ei.ms && a.ms < fim);
      if (cf && motivo(id, r, fim, cf.ms)) { ent.push({ ids: ei.autor && ids.length > 1 ? [ei.autor] : ids, dia: diaSP(new Date(cf.ms)), r: 1 }); nRev++; }
    });
    // Diagnóstico: task concluída hoje que não gerou entrega com a data de hoje (para explicar "entreguei e não contou").
    if (fechada && t.completedAt && diaSP(new Date(t.completedAt)) === diaSP(new Date())) {
      const hj = diaSP(new Date()), f = (ms) => new Date(ms).toISOString().slice(5, 16);
      const temHoje = cands.some((c) => diaSP(new Date(c.ms)) === hj);
      console.log(`concluída hoje ${id} [${ids.join("+")}]: hist ${l.map((a) => a.tipo[0] + f(a.ms)).join(" ")} | respostas do responsável ${cands.map((c) => c.k + f(c.ms)).join(" ") || "nenhuma"} | todas ${(lista[id] || []).length}${temHoje ? "" : " | SEM resposta de hoje"}`);
    }
  }

  marca(null);
  {
    // Só ids de task e dia, do mês corrente e de quem é do sourcing (mesmo filtro da TV), em linhas de 60.
    const m1d = diaSP(hoje).slice(0, 8) + "01", doS = (e) => e.ids.some((i) => SOURCING.has(i));
    for (const [nome, f] of [["novas", (e) => !e.r && !e.a], ["review", (e) => e.r]]) {
      const l = ent.filter((e) => f(e) && e.dia >= m1d && doS(e)).map((e) => `${deQual.get(e)}@${e.dia.slice(8)}`).sort();
      console.log(`DIAG ${nome} do mês (${l.length})`);
      for (let i = 0; i < l.length; i += 60) console.log(`DIAG ${nome} ${l.slice(i, i + 60).join(" ")}`);
    }
    // Números dos cartões do mês como a página mostra (filtro do sourcing), para conferir com o board.
    const nv = ent.filter((e) => !e.r && !e.a && e.dia >= m1d && doS(e)), cp = nv.filter((e) => e.fp !== undefined);
    console.log(`DIAG cartões do mês: no prazo ${cp.filter((e) => !e.fp).length} de ${cp.length} novas com prazo (${nv.length - cp.length} sem prazo); reabertas ${reab.filter((e) => e.dia >= m1d && doS(e)).length}`);
    console.log(`DIAG fora do prazo ${cp.filter((e) => e.fp).map((e) => `${deQual.get(e)}@${e.dia.slice(8)}`).sort().join(" ")}`);
  }

  // Aviso cedo: se a API mudou de formato, falha em vez de publicar uma TV zerada.
  if (ab.tasks.length && !tasks.length) throw new Error(`Li ${ab.tasks.length} tasks mas nenhuma tem coluna do workflow ${WORKFLOW}. Campos da primeira: ${Object.keys(ab.tasks[0]).join(", ")}`);
  if (tasks.length && !tasks.some((t) => t.ids.length)) throw new Error(`Nenhuma task veio com responsável. Campos da primeira: ${Object.keys(ab.tasks[0]).join(", ")}`);

  // Primeiro nome de quem tem task aberta e não está nos times da TV (ex.: outro setor), para a lista de atrasadas.
  // Tolerante: se a leitura falhar, a TV mostra "Outros" como antes.
  const nomes = {};
  try {
    const quer = new Set(tasks.flatMap((t) => t.ids));
    for (let page = 1; page <= 10; page++) {
      const j = await pagina(`/projects/api/v3/projects/${PROJETO}/people.json`, { pageSize: 500, page });
      for (const q of j.people || []) if (quer.has(String(q.id)) && q.firstName) nomes[String(q.id)] = String(q.firstName).trim().split(/\s+/)[0];
      if (!(j.meta && j.meta.page && j.meta.page.hasMore) || process.env.TW_MOCK) break;
    }
    console.log(`Nomes lidos: ${Object.keys(nomes).length}.`);
  } catch (e) {
    console.log(`::warning::Não li os nomes das pessoas (${e.message}); quem não é dos times aparece como "Outros".`);
  }

  await writeFile(new URL("../site/dados.json", import.meta.url), JSON.stringify({ em: Date.now(), v: process.env.GITHUB_SHA || "", desde, evOk, rbOk, tasks, ent, reab, nomes }));
  console.log(`abertas no board: ${tasks.length} (sem coluna: ${semColuna}); entregas desde ${desde}: ${nNova} novas (${nCat} só com catálogo) e ${nRev} review e ${nAm} amostra; reabertas com a 1ª entrega antes do período: ${fora}`);
  // Totais como a TV mostra (hoje, semana desde segunda, mês), para conferir no log.
  const h = diaSP(hoje), dS = new Date(h + "T12:00:00Z"); dS.setUTCDate(dS.getUTCDate() - ((dS.getUTCDay() + 6) % 7));
  const seg = dS.toISOString().slice(0, 10), m1 = h.slice(0, 8) + "01";
  const tot = (l) => [l.filter((x) => x.dia === h).length, l.filter((x) => x.dia >= seg && x.dia <= h).length, l.filter((x) => x.dia >= m1 && x.dia <= h).length].join(" / ");
  console.log(`motivo das reaberturas respondidas: causa A ${mot.A}, B ${mot.B}, C ${mot.C}, D ${mot.D}, E ${mot.E}; sem registro mas com pedido de fora do sourcing ${mot.semRegistro}; sem pedido ${mot.semPedido} (fora); continuidade após catálogo ${mot.continuidade} (viraram entrega nova)${coms ? "" : " | REGRA ANTIGA: comentários não lidos"}`);
  console.log(`fechadas sem evidência: ${unif} contadas por PL unificada do mesmo cliente, ${semEv} fora das entregas`);
  { const nv = ent.filter((e) => e.fp !== undefined); console.log(`no prazo: ${nv.filter((e) => !e.fp).length} de ${nv.length} entregas novas com prazo; tasks com última alteração lida: ${tasks.filter((t) => t.up).length} de ${tasks.length}`); }
  console.log(`hoje / semana / mês: novas ${tot(ent.filter((x) => !x.r && !x.a))}; review ${tot(ent.filter((x) => x.r))}; amostra ${tot(ent.filter((x) => x.a))}; reabertas ${tot(reab)}`);
}
main().catch((e) => { console.error(String(e && e.message || e)); process.exit(1); });
