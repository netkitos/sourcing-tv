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

## Agenda de reuniões

`site/reunioes.json` guarda a agenda do dia (`dia` em AAAA-MM-DD, `em`, `itens` com `h`, `tipo`, `cli`, `det`, `src`, `cs`, `com`, `obs`). A TV mostra o bloco "Reuniões de hoje" acima das atrasadas (reuniões que ainda vão acontecer ou começaram há menos de 1 h) somente quando `dia` é a data de hoje; agenda de outro dia não aparece. Para atualizar, basta trocar o arquivo e enviar para `main`.

## Recado da gestão

`site/recado.json` (`rec`, `por`) aparece no rodapé da TV. É uma cópia do recado do artefato; texto vazio esconde o rodapé.

## Visão do CS

`site/cs-tv/index.html` é a página das reuniões do CS: usa a mesma agenda do dia (`site/reunioes.json`), mostra só as reuniões que têm CS e agrupa por pessoa do CS. Endereço: `https://netkitos.github.io/sourcing-tv/cs-tv/`.
