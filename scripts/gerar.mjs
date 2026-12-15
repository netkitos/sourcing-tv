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
    return params.completedOnly ? m.concluidas : m.abertas;
  }
  const u = new URL(BASE + caminho);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  const r = await fetch(u, { headers: { Authorization: "Basic " + Buffer.from(KEY + ":x").toString("base64"), Accept: "application/json" } });
  if (!r.ok) throw new Error(`Teamwork respondeu ${r.status} em ${caminho}`);
  return r.json();
}

async function todas(params) {
  const tasks = [];
  for (let page = 1; page <= 10; page++) {
    const j = await pagina("/projects/api/v3/tasks.json", { projectIds: PROJETO, pageSize: 500, page, ...params });
    tasks.push(...(j.tasks || []));
    if (!(j.meta && j.meta.page && j.meta.page.hasMore) || process.env.TW_MOCK) break;
  }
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

  const ent = fe.tasks.filter((t) => t.completedAt).map((t) => ({ ids: idsDe(t), dia: diaSP(new Date(t.completedAt)) }));

  // Aviso cedo: se a API mudou de formato, falha em vez de publicar uma TV zerada.
  if (ab.tasks.length && !tasks.length) throw new Error(`Li ${ab.tasks.length} tasks mas nenhuma tem coluna do workflow ${WORKFLOW}. Campos da primeira: ${Object.keys(ab.tasks[0]).join(", ")}`);
  if (tasks.length && !tasks.some((t) => t.ids.length)) throw new Error(`Nenhuma task veio com responsável. Campos da primeira: ${Object.keys(ab.tasks[0]).join(", ")}`);

  await writeFile(new URL("../site/dados.json", import.meta.url), JSON.stringify({ em: Date.now(), v: process.env.GITHUB_SHA || "", desde, tasks, ent }));
  console.log(`abertas no board: ${tasks.length} (sem coluna: ${semColuna}), concluídas desde ${desde}: ${ent.length}`);
}
main().catch((e) => { console.error(String(e && e.message || e)); process.exit(1); });
