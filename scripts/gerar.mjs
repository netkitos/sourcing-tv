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
    if (caminho.includes("comments")) return { comments: (m.comentarios || []).filter((c) => String(c.body || "").includes(params.searchTerm)) };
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

// Evidência de entrega (mesma regra do artefato): comentários do projeto, desde o mês anterior,
// com link de simulação ("app/tasks/") e de PL ("sharepoint"). Devolve { idDaTask: { sim, pl } } em ms.
async function evidencias(desde) {
  const m = {}, de = Date.parse(desde + "T00:00:00Z") || 0;
  for (const [termo, k] of [["app/tasks/", "sim"], ["sharepoint", "pl"]]) {
    let n = 0;
    for (let page = 1; page <= 6; page++) {
      const j = await pagina("/projects/api/v3/comments.json", { searchTerm: termo, updatedAfter: desde + "T00:00:00Z", pageSize: 500, page });
      const cs = j.comments || [];
      if (page === 1 && cs[0]) console.log(`comentários "${termo}": campos ${Object.keys(cs[0]).join(", ")}`);
      for (const c of cs) {
        const tipo = (c.object && c.object.type) || c.objectType, id = (c.object && c.object.id) || c.objectId;
        const proj = (c.project && c.project.id) || c.projectId;
        if (tipo !== "tasks" && tipo !== "task") continue;
        if (proj != null && Number(proj) !== PROJETO) continue;
        const ms = Date.parse(c.postedDateTime || c.postedAt || c.createdAt || c.dateCreated || "") || 0;
        if (!id || ms < de) continue;
        const o = m[String(id)] || (m[String(id)] = {});
        if (!o[k] || ms > o[k]) o[k] = ms;
        n++;
      }
      if (!(j.meta && j.meta.page && j.meta.page.hasMore) || process.env.TW_MOCK) break;
    }
    console.log(`comentários "${termo}" em tasks do projeto: ${n}`);
  }
  return m;
}

// Histórico de conclusões e reaberturas das tasks do projeto (atividades), desde o mês anterior.
// Devolve { idDaTask: [{ tipo: "completed" | "reopened", ms }] } em ordem de data.
async function historico(desde) {
  const m = {}, de = Date.parse(desde + "T00:00:00Z") || 0;
  let n = 0, fim = false;
  for (let page = 1; page <= 40 && !fim; page++) {
    const j = await pagina(`/projects/api/v3/projects/${PROJETO}/latestactivity.json`, { startDate: desde + "T00:00:00Z", logItemTypes: "task", orderBy: "date", orderMode: "desc", pageSize: 500, page });
    const as = j.activities || [];
    if (page === 1 && as[0]) console.log(`atividades: campos ${Object.keys(as[0]).join(", ")}`);
    for (const a of as) {
      const ms = Date.parse(a.dateTime || a.datetime || a.date || "") || 0;
      if (!ms) continue;
      if (ms < de) { fim = true; continue; } // veio em ordem decrescente: daqui para trás não interessa
      const tipo = a.activityType || a.activitytype, it = a.item || {}, id = it.id || a.itemId;
      if ((tipo !== "completed" && tipo !== "reopened") || !id) continue;
      if (it.type && it.type !== "tasks" && it.type !== "task") continue;
      (m[String(id)] || (m[String(id)] = [])).push({ tipo, ms });
      n++;
    }
    if (!as.length || !(j.meta && j.meta.page && j.meta.page.hasMore) || process.env.TW_MOCK) break;
  }
  for (const l of Object.values(m)) l.sort((a, b) => a.ms - b.ms);
  console.log(`atividades de conclusão e reabertura: ${n} em ${Object.keys(m).length} tasks`);
  return m;
}

async function main() {
  if (!KEY && !process.env.TW_MOCK) throw new Error("Falta o segredo TEAMWORK_API_KEY no repositório.");
  const hoje = new Date();
  const pm = new Date(hoje); pm.setUTCDate(1); pm.setUTCMonth(pm.getUTCMonth() - 1);
  const desde = pm.toISOString().slice(0, 8) + "01";

  const ab = await todas({});
  const fe = await todas({ includeCompletedTasks: true, completedOnly: true, completedAfter: desde });

  let semColuna = 0;
  const tasks = ab.tasks.map((t) => {
    const st = (t.workflowStages || []).find((w) => w.workflowId === WORKFLOW) || (t.workflowStages || [])[0];
    const col = (st && STG[st.stageId]) || "";
    if (!col) semColuna++;
    const n = nomeTask(t.name);
    // Só o que a TV mostra vai para o arquivo público.
    return { cli: n.cli, prod: n.prod, col, ids: idsDe(t), prazo: data(t.dueDate), rb: t.status === "reopened" ? 1 : 0 };
  }).filter((t) => t.col && t.col !== "Done");

  // Reaberturas: a entrega vale na data em que foi concluída pela PRIMEIRA vez. Fechar de novo uma task
  // que o comercial reabriu não é entrega nova (senão ela contaria como "entrega de hoje").
  let hist = {}, rbOk = true;
  try { hist = await historico(desde); }
  catch (e) { rbOk = false; console.log(`AVISO: não li as atividades (${e.message}); sem contagem de reabertas.`); }
  // null = nunca foi reaberta no período; 0 = a primeira conclusão é anterior ao período; senão, ms da primeira conclusão.
  const primeira = (id) => {
    const l = hist[String(id)] || [];
    if (!l.some((a) => a.tipo === "reopened")) return null;
    return l[0].tipo === "completed" ? l[0].ms : 0;
  };
  const reab = [], porId = new Map([...ab.tasks, ...fe.tasks].map((t) => [String(t.id), t]));
  for (const [id, l] of Object.entries(hist)) {
    const t = porId.get(id), dias = new Set(l.filter((a) => a.tipo === "reopened").map((a) => diaSP(new Date(a.ms))));
    if (t) for (const dia of dias) reab.push({ ids: idsDe(t), dia });
  }
  let corrigidas = 0;
  const ent = [];
  for (const t of fe.tasks) {
    if (!t.completedAt) continue;
    const p = primeira(t.id);
    if (p === 0) { corrigidas++; continue; }
    if (p) corrigidas++;
    ent.push({ ids: idsDe(t), dia: diaSP(new Date(p || t.completedAt)) });
  }
  // Task ainda aberta, mas com PL e simulação nos comentários, também é entrega (data da simulação).
  // Task reaberta e ainda aberta: a entrega original continua valendo, na data dela.
  const jaConta = new Set();
  for (const t of ab.tasks) {
    const p = primeira(t.id);
    if (p == null) continue;
    jaConta.add(String(t.id));
    if (p) ent.push({ ids: idsDe(t), dia: diaSP(new Date(p)) });
  }
  let entAbertas = 0, evOk = true;
  try {
    const ev = await evidencias(desde), fechadas = new Set(fe.tasks.map((t) => String(t.id)));
    for (const t of ab.tasks) {
      const o = ev[String(t.id)];
      if (jaConta.has(String(t.id))) continue;
      if (!o || !o.pl || !o.sim || fechadas.has(String(t.id))) continue;
      ent.push({ ids: idsDe(t), dia: diaSP(new Date(o.sim)) });
      entAbertas++;
    }
  } catch (e) {
    evOk = false;
    console.log(`AVISO: não li os comentários (${e.message}); entregas contam só as tasks concluídas.`);
  }

  // Aviso cedo: se a API mudou de formato, falha em vez de publicar uma TV zerada.
  if (ab.tasks.length && !tasks.length) throw new Error(`Li ${ab.tasks.length} tasks mas nenhuma tem coluna do workflow ${WORKFLOW}. Campos da primeira: ${Object.keys(ab.tasks[0]).join(", ")}`);
  if (tasks.length && !tasks.some((t) => t.ids.length)) throw new Error(`Nenhuma task veio com responsável. Campos da primeira: ${Object.keys(ab.tasks[0]).join(", ")}`);

  await writeFile(new URL("../site/dados.json", import.meta.url), JSON.stringify({ em: Date.now(), v: process.env.GITHUB_SHA || "", desde, evOk, rbOk, tasks, ent, reab }));
  console.log(`abertas no board: ${tasks.length} (sem coluna: ${semColuna}), entregas desde ${desde}: ${ent.length - entAbertas}, abertas com PL e simulação: ${entAbertas}`);
  // Totais como a TV mostra (hoje, semana desde segunda, mês), para conferir no log.
  const h = diaSP(hoje), dS = new Date(h + "T12:00:00Z"); dS.setUTCDate(dS.getUTCDate() - ((dS.getUTCDay() + 6) % 7));
  const seg = dS.toISOString().slice(0, 10), m1 = h.slice(0, 8) + "01";
  const tot = (l) => [l.filter((x) => x.dia === h).length, l.filter((x) => x.dia >= seg && x.dia <= h).length, l.filter((x) => x.dia >= m1 && x.dia <= h).length].join(" / ");
  const antiga = fe.tasks.filter((t) => t.completedAt).map((t) => ({ dia: diaSP(new Date(t.completedAt)) }));
  console.log(`entregas hoje / semana / mês: ${tot(ent)} (só pela data de conclusão, sem olhar reaberturas, as concluídas dariam ${tot(antiga)}); reabertas: ${tot(reab)}`);
  console.log(`reaberturas no período: ${reab.length}; entregas com data corrigida para a primeira conclusão: ${corrigidas}; reabertas ainda abertas: ${jaConta.size}`);
}
main().catch((e) => { console.error(String(e && e.message || e)); process.exit(1); });
