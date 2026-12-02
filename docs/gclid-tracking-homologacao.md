# GCLID Tracking v1.0.0 — auditoria e homologação

## Achados e decisões

| Reproduzido em `9ce2eae` | Correção |
| --- | --- |
| Recarregar com GCLID reiniciava o prazo de 30 minutos. | O primeiro timestamp é preservado e os parâmetros de atribuição são removidos da URL após a decisão de consentimento. |
| Conceder consentimento novamente podia restaurar o GCLID revogado pela URL. | A revogação remove o estado local e cancela o POST. Uma confirmação posterior na mesma página não restaura a atribuição. |
| Dois acionamentos durante o mesmo POST geravam dois eventos GA4. | O acionamento repetido, já sem navegação, é interceptado antes do listener GA4. O primeiro clique e os acionamentos nativos mantêm seus eventos. |

A LP remove registros expirados por temporizador enquanto está ativa e verifica a validade ao retornar. Ao sair, ela descarta a atribuição em memória e cancela pedidos pendentes. A restauração pelo histórico exige que a integração informe novamente o consentimento. O caminho, o fragmento e os parâmetros não relacionados à atribuição permanecem na URL.

Fora da LP, o registro pode permanecer fisicamente na sessão da aba até o retorno à B2B. A integração aprovada deve limpar `sessionStorage['b2b-attribution-v1']` ao revogar em qualquer página da mesma origem e reconciliar a decisão ao restaurar a página ou voltar a uma aba depois de uma decisão em outra. Até receber confirmação, a LP mantém a atribuição desativada. Um POST já recebido pelo banco pode ter gravado antes de uma revogação ou timeout. A política de privacidade deve cobrir esses registros.

### Comprimento da referência

O formato atual permanece `B2B-` mais 32 caracteres hexadecimais de UUID v4, com 122 bits aleatórios. Uma futura alternativa seria `B2B-` mais 20 caracteres Base32 legíveis, com 100 bits uniformes de um CSPRNG. Em um milhão de referências, a probabilidade aproximada de ao menos uma colisão é de `4 × 10⁻¹⁹`, pela aproximação `n(n−1)/(2 × 2^100)`, antes da restrição de unicidade.

Antes de mudar, teste a leitura comercial, confirme o índice único real do D1 e mantenha o lookup dos códigos antigos. Em colisão exclusiva do índice de referência, faça tentativas limitadas com novos valores. Outros erros devem preservar o fallback. Teste colisão forçada e compatibilidade do CRM. A referência é um identificador para consulta administrativa autenticada.

## Proteção na borda

Restrinja o Preview a revisores por identidade, com Cloudflare Access onde disponível. Verifique se o plano suporta os parâmetros abaixo e se a regra cobre o hostname que realmente recebe a API. Se `pages.dev` não suportar a regra, mantenha o Preview restrito e preserve a API pública desativada até haver uma superfície aprovada.

- Escopo proposto: `http.host eq "<host-aprovado>" and http.request.method eq "POST" and http.request.uri.path in {"/api/b2b/attribution" "/api/b2b/attribution/"}`. Confira a normalização de caminhos e variantes aceitas pelo Pages.
- Conte todas as tentativas por IP na borda. Proposta inicial: 10 POSTs por IP em 60 segundos, com bloqueio de 60 segundos e HTTP 429 onde disponível. Se o plano só oferecer períodos de 10 segundos, avalie 3 POSTs por 10 segundos em Preview.
- Evite desafios interativos para esse POST em segundo plano. Monitore 429, 403, 201 e 503 de forma agregada, considere IPs compartilhados e revise retenção dos logs do provedor. A API conserva a cota global de 120 gravações/minuto como segunda camada.
- Teste o limite com autorização, em Preview restrito e com poucas tentativas sintéticas. Exija evidência de bloqueio antes do Worker e ausência de escrita nas tentativas bloqueadas. Confirme que a resposta da borda leva ao link original.

## Referência, D1, CRM e importação offline

1. Registre no CRM a referência recebida junto ao lead canônico. Normalize caixa e espaços externos e valide `^B2B-[A-F0-9]{32}$`. Sem referência ou correspondência, encaminhe para revisão sem inferir GCLID.
2. Consulte o D1 autenticado por igualdade, usando parâmetros vinculados. Confirme uma linha, CTA e data plausíveis. Restrinja o GCLID à operação de exportação e mantenha auditoria de acesso sem identificadores nos logs.
3. Na qualificação, congele data/hora com fuso e vincule a ação aprovada **Lead B2B Qualificado**, proposta como secundária, contagem uma e janela de 90 dias. Confira a janela em relação ao clique quando a data estiver disponível. `created_at` representa a gravação do CTA.
4. Aplique unicidade a `(lead_canônico, ação_de_conversão)` no CRM ou registro de exportação. Use um ID opaco estável e um único canal de importação. Na Google Ads API, envie o ID como `order_id` e preserve ação, GCLID e data/hora nos retries. Novo CTA, nova referência, merge de leads ou reexportação não devem criar outra saída para o mesmo lead. GCLID associado a múltiplos leads requer revisão.
5. Registre estado por linha e reconcilie aceites, erros parciais e resultados incertos antes do retry. Em importação manual sem `order_id`, preserve GCLID, ação e timestamp e só reenvie após reconciliar o lote. Teste localmente clique repetido, merge e retry parcial com artefatos sintéticos. Este roteiro não autoriza envio ao Ads.

## Retenção e limpeza

A proposta é até 90 dias de `created_at` em UTC, sujeita à aprovação de privacidade. Antes de liberar, programe a limpeza com margem para atrasos do agendador. Execute com permissão mínima, banco identificado e cutoff UTC congelado por execução. Confirme o formato do timestamp, inclusive para linhas legadas. Registre ambiente, cutoff, contagens e estado.

```sql
-- ?1: cutoff fixo UTC, no formato YYYY-MM-DD HH:MM:SS.
SELECT COUNT(*) AS elegiveis
FROM b2b_attributions WHERE created_at <= ?1;

-- Rotina autorizada. Valide primeiro o banco e a contagem.
DELETE FROM b2b_attributions
WHERE reference_code IN (
  SELECT reference_code FROM b2b_attributions
  WHERE created_at <= ?1
  ORDER BY created_at, reference_code LIMIT 1000
);
```

Use o mesmo cutoff em todos os lotes, limite o total e alerte se a contagem for inesperada ou houver backlog. Confira a contagem final. A política também deve cobrir CRM, exportações e histórico ou backups do provedor. O histórico de deduplicação pode usar chave opaca e estado, com prazo aprovado e sem depender do GCLID. Nenhuma exclusão remota foi executada.

## Homologação remota do Cloudflare Preview

### Identidade, schema e teste sem escrita

Use acesso corporativo autorizado, com escopo mínimo para Pages e D1 Preview. Confirme o commit do PR, o projeto, o ambiente Preview e o binding `B2B_DB` para `fundicao-b2b-preview`. Mantenha a flag desligada. Use uma configuração Wrangler temporária aprovada, fora do checkout, com a identidade do banco Preview verificada.

```bash
set -euo pipefail
gh pr view 8 --json isDraft,baseRefName,headRefName,headRefOid,statusCheckRollup
npx --yes wrangler@4.170.0 pages deployment list --project-name catalogo-fundicao --environment preview
d1_preview() {
  npx --yes wrangler@4.170.0 d1 execute fundicao-b2b-preview --remote \
    --config "$PREVIEW_WRANGLER_CONFIG" --json --command "$1"
}
d1_preview "PRAGMA table_info('b2b_attributions');"
d1_preview "PRAGMA index_list('b2b_attributions');"
# Rode PRAGMA index_info para cada índice retornado.
```

Esperado: `id` preenchido pelo banco, UTMs opcionais, timestamp textual UTC compatível, referência única e índices de GCLID e data. Qualquer divergência bloqueia a primeira escrita. A fixture do repositório serve somente para testes locais.

Aponte `PREVIEW_ORIGIN` à origem HTTPS exata, sem barra final. Os exemplos pressupõem acesso autorizado e não seguem redirecionamentos. Uma tela de login ou bloqueio não conta como êxito.

```bash
api="$PREVIEW_ORIGIN/api/b2b/attribution"
status() { curl -sS --max-time 15 -o /dev/null -w '%{http_code}\n' "$@"; }
status "$PREVIEW_ORIGIN/revendedores/"  # 200
status "$api"                          # 405
status -H "Origin: $PREVIEW_ORIGIN" -H 'Content-Type: application/json' --data '{}' "$api"  # 503
```

### Escrita sintética autorizada e critérios

Com o Preview restrito e somente após autorização, configure a flag `B2B_ATTRIBUTION_ENABLED=true` no Preview e `B2B_ATTRIBUTION_ORIGIN` igual à origem exata. Antes de qualquer escrita, confira estes resultados:

```bash
status -H 'Origin: https://synthetic.example.test' -H 'Content-Type: application/json' --data '{}' "$api"  # 403
status -H "Origin: $PREVIEW_ORIGIN" -H 'Content-Type: application/json' --data '{}' "$api"                # 400

gclid="SYNTHETIC_F2_$(node -p 'crypto.randomUUID().replaceAll("-", "")')"
[[ "$gclid" =~ ^SYNTHETIC_F2_[a-f0-9]{32}$ ]]
response="$(mktemp)"
trap 'rm -f -- "$response"' EXIT
http="$(curl -sS --max-time 15 -o "$response" -w '%{http_code}' \
  -H "Origin: $PREVIEW_ORIGIN" -H 'Content-Type: application/json' \
  --data "$(jq -nc --arg gclid "$gclid" '{gclid:$gclid,landing_page:"/revendedores/",cta_source:"hero"}')" "$api")"
test "$http" = 201
reference="$(jq -er 'select(keys == ["reference_code"]) | .reference_code' "$response")"
[[ "$reference" =~ ^B2B-[A-F0-9]{32}$ ]]
d1_preview "SELECT COUNT(*) AS correspondencias FROM b2b_attributions
WHERE reference_code = '$reference' AND gclid = '$gclid' AND cta_source = 'hero';" \
  | jq -e '.[0].results == [{"correspondencias":1}]'
```

A consulta de exemplo interpola somente valores sintéticos que passaram pelas expressões estritas. Use parâmetros vinculados para valores obtidos de pessoas. Anote em área restrita os pares sintéticos exatos de código e GCLID dessa execução, inclusive dos testes de navegador. Com a autorização específica de limpeza, use os dois parâmetros do [guia de operação](gclid-tracking-operacao.md) e confira contagem 1 antes e 0 depois por par. Retire a flag do Preview ao terminar e confirme HTTP 503.

Aprovação requer deploy do SHA revisado, todos os status acima e lookup único após resposta 201. Em Chromium desktop e mobile, intercepte WhatsApp e Analytics e confira referência após escrita, fallback por falha/429/timeout, expiração, revogação, teclado/toque e um evento GA4 por acionamento aceito. Valide B2C, catálogo raiz, limite na borda e limpeza dos próprios sintéticos. A política de consentimento, o acesso restrito e a retenção precisam de aprovação documentada. Guarde resultados e evidências mascaradas. Até a conclusão dos testes críticos, preserve a flag desativada e o PR em Draft.
