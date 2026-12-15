# Sourcing TV

Painel do setor de Sourcing para a TV. A página (`site/index.html`) mostra o que o robô
(`scripts/gerar.mjs`, rodado pelo GitHub Actions) lê do projeto SOURCING TASK no Teamwork.

## Como ligar

1. **Settings → Secrets and variables → Actions → New repository secret**
   nome `TEAMWORK_API_KEY`, valor a chave de API do Teamwork. A chave fica só no segredo, nunca na página.
2. **Settings → Pages → Source: GitHub Actions**.
3. **Actions → Atualizar a TV → Run workflow** para a primeira publicação.

Depois disso o robô roda sozinho a cada 10 minutos, das 7h às 21h, em dias úteis.
O link da página aparece em Settings → Pages.

## O que fica público

A página e o `dados.json` publicados ficam abertos para quem tiver o link: nomes de clientes,
produto, coluna, prazo e o primeiro nome do responsável. Nada de comentários, valores ou links.

## Regras

- Atrasada = task aberta com prazo vencido. Purchase/Projeto Fechado não conta (é de outro setor).
- Entregas = tasks concluídas no Teamwork (hoje, semana, mês).
- Times e nomes ficam no topo do `<script>` de `site/index.html`.
