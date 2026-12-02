# GCLID Tracking — executor operacional privado

## Contrato e limites

O novo Worker privado expõe a entrada RPC `CrmExecutor` ao controlador autorizado. HTTP retorna 404. Não há rota pública, cron ou chamada ao Data Manager. O lookup `CrmLookup` continua em outro Worker, com acesso ao D1 de atribuição. Apenas o executor vincula o D1 operacional, que contém reservas, entregas, auditoria e lock. A configuração versionada mantém todas as operações desativadas.

| Modo | Operação |
| --- | --- |
| `disabled` | Configuração padrão. Nenhuma operação. |
| `diagnostic` | `diagnose()` lê o CRM e retorna somente totais de candidatos, inválidos e leads. Não usa a identidade de escrita, não consulta GCLID, não cria reserva, não escreve no D1 ou no Sheets. Exige `B2B_DIAGNOSTIC_ENABLED=true`. |
| `homologation` | Ensaios com service binding `B2B_SHEETS_FIXTURE`, banco descartável e lookup sintético. Os pedidos do adaptador Sheets são entregues à fixture pelo binding, sem chamada externa ao Google. O executor usa ID de planilha, tokens e HMAC sintéticos e rejeita leads e GCLIDs fora do contrato sintético. |
| `operational` | Habilitação futura, sem cron. `run()` exige confirmação explícita das flags de execução, publicador e fonte pausada. `resolve()` tem os mesmos gates e confirmação explícita do controlador. |

A fila conta até cinco posições por execução, incluindo inelegíveis, e persiste cursor pelo ID canônico. Antes de escrever, revisa todas as entregas ativas. A revisão é limitada a 20 entregas. Ao atingir a capacidade, interrompa novos lotes e trate as entregas conforme a política aprovada, sem apagar reservas. O orçamento de 30 segundos impede iniciar novas verificações ou leads após o prazo. Uma operação já iniciada pode ultrapassá-lo. As requisições HTTP do Sheets e da troca JWT têm timeout de 10 segundos por tentativa.

O lock singleton no D1 é exclusivo para publicação e resolução, inclusive entre instâncias. Ele não expira automaticamente. Assim, um Worker interrompido não perde o lock enquanto uma escrita externa anterior ainda pode completar. Um lock órfão pede intervenção: pause a fonte e o controlador, confirme que a execução e requisições anteriores terminaram, guarde evidências privadas e libere somente o dono observado, preservando o cursor:

```sql
SELECT owner, started_at FROM b2b_executor_lock WHERE singleton = 1;
-- Vincule ?1 ao owner observado; só execute após confirmação autorizada.
UPDATE b2b_executor_lock SET owner = NULL, started_at = NULL
WHERE singleton = 1 AND owner = ?1;
```

Se houver falha durante a publicação, não reenvie o PUT automaticamente. Após comprovar o encerramento do pedido anterior, o controlador autorizado chama `resolve(orderId, "reconcile", true)`. O executor verifica o slot e mantém o mesmo ID. Revogação, inconsistência ou falta de prova de autorização bloqueiam o lote. Com a fonte pausada e mediante confirmação, use `resolve(orderId, "withdraw", true)` para retirar somente a linha identificada. O ID é consultado pelo operador no ledger restrito, sem sair em logs. Uma linha já importada deve ser encaminhada ao processo aprovado de privacidade. O estado `complete` significa que o lote local terminou, sem confirmar importação, aceite ou revisão de todos os candidatos da fila. Revise novamente enquanto a fonte ainda estiver pausada antes de autorizar qualquer ingestão. A flag `B2B_SOURCE_PAUSED` é uma atestação do operador, sem consulta ao Google Ads. Se a fonte voltar a executar, desabilite o executor e revise o procedimento.

## Identidades Google

O provedor implementado obtém tokens separados para leitura (escopo `spreadsheets.readonly`) e escrita de saída (escopo `spreadsheets`), com cache em memória da execução, renovação antecipada e invalidação após 401. Uma falha de autenticação nunca dispara replay do PUT. O writer usa apenas o destino aprovado e não recebe token de leitura do CRM. O Google Sheets não oferece escopo OAuth por aba. Compartilhamento por arquivo e proteções da aba de origem, de outras abas e dos cabeçalhos continuam indispensáveis. Valide as permissões efetivas antes de autorizar escrita.

| Opção | Configuração e condição |
| --- | --- |
| Broker privado sem chaves permanentes | Preferida quando existir uma identidade federável aprovada. O binding `GOOGLE_TOKEN_BROKER` deve expor `getAccessToken(role)`, autorizar o chamador e fixar a conta e o escopo por função. Deve retornar `access_token`, `token_type` Bearer e `expires_in` em segundos. Avalie Workload Identity Federation com emissor OIDC aceito, atributos/audience restritos e impersonação de duas contas de serviço. Um Worker não ganha identidade Google automaticamente. Não há broker nem emissor provisionado nesta entrega. |
| Contas de serviço com chaves em secrets | Alternativa implementada por JWT RS256 com validade de cinco minutos. Se a política permitir, injete e rotacione `GOOGLE_READ_EMAIL`, `GOOGLE_READ_KEY`, `GOOGLE_WRITE_EMAIL` e `GOOGLE_WRITE_KEY` fora do GitHub. Chaves em PKCS#8 PEM. Não misture broker e chaves. |
| OAuth de usuário ou Apps Script | Pode aproveitar conta existente, mas traz dependência do titular, revogação e escopos/propriedades mais difíceis de isolar. Reserve Apps Script para o ingresso de leads sob conta autorizada, após validar o fluxo de criação da planilha. |

Ative somente Sheets API no projeto aprovado para a via de chave. Para federação, o proprietário deve confirmar IAM, STS, IAM Credentials, emissor e permissões mínimas. Autorize os destinos Google necessários na rede aprovada. Não copie material de autenticação para comandos compartilhados, README ou logs.

## ID canônico e persistência independente do publicador

Automatize a atribuição no **ingresso** que cria o lead, antes que a linha fique disponível para o executor. O proprietário deve confirmar o canal de entrada com um identificador opaco estável de evento ou registro. Não use número de linha, nome, telefone, hash de dados pessoais ou gatilho genérico `onEdit` como identidade.

1. Um adaptador de ingresso separado, sob identidade autorizada somente para o CRM, recebe a chave estável de intake. Serializa a operação e reserva a relação chave → `issueLeadId()` (UUID) num registro durável privado. Uma repetição encontra o UUID já salvo.
2. Grave a nova linha incluindo esse UUID explicitamente na coluna A e leia de volta. Em falha incerta, procure o UUID em A sob o mesmo controle de concorrência. Se existir uma vez, confirme. Se faltar, só tente novamente depois de confirmar que a requisição anterior terminou. Duplicidade pede revisão. Para registros legados sem ID, atribua sob um fluxo controlado, com linha identificada por chave estável e edição concorrente pausada. Sem referência estável de intake, mantenha o caso em revisão.
3. Proteja A contra edição posterior. Não conceda ao executor/publicador escrita no CRM. O executor apenas lê, usa IDs persistidos e bloqueia registros ausentes ou duplicados. O adaptador de ingresso e seu gatilho dependem do canal real e de autorização; não foram instalados.

## Roteiro de configuração e homologação

1. Execute `tests/run-b2b-local.sh`. O código e as fixtures de homologação são sintéticos. Não reutilize um banco, binding ou D1 de atribuição real no ensaio. O harness injeta uma fixture de Sheets, tokens sintéticos e SQLite descartável. A configuração base fica em `ops/b2b/config/`. Há placeholders explícitos e nenhum gatilho ou identificador real. Use `executor.homologation.jsonc` apenas com um simulador Sheets e lookup sintético, separados do modo operacional.
2. No Cloudflare, o proprietário deve autorizar ambiente, dois D1 distintos e permissões de deploy e service binding. No **operacional**, confira schema e aplique apenas migrações ausentes, em ordem: `ledger.sql`, `sheet-delivery.sql`, `executor.sql`. Confirme a existência do lock singleton e preservação de reservas existentes. Use `lookup.jsonc` para o Worker de lookup e `executor.jsonc` para o executor; substitua os placeholders em cópias privadas. Mantenha `workers_dev=false`, `preview_urls=false`, sem rotas. Conceda a entrada `CrmExecutor` apenas ao controlador privado autorizado. Esse controlador e sua identidade ainda precisam ser definidos pelo proprietário.
3. No Google Cloud/Workspace configure as duas identidades e comprove permissões da planilha sem escrever no CRM real. Injete `B2B_SPREADSHEET_ID` e `B2B_LEDGER_HMAC_KEY` (32 bytes aleatórios ou mais, codificados em Base64, estáveis para os hashes existentes) por configuração privada. Configure `B2B_EXPORT_VALUE` e `B2B_EXPORT_CURRENCY` após aprovação comercial. Com Data Manager em **Não programado**, execute primeiro diagnóstico de leitura, depois ensaio isolado com sintéticos. Verifique credenciais revogadas, acesso negado, tentativas simultâneas, revisão de revogação, falha depois do PUT e HTTP 404 dos Workers privados.
4. Mantenha a API Pages, agendamentos e publicadores reais desativados. O acionamento efetivo pede autorização separada, confirmação da titularidade da ação e mapeamento do Data Manager, e gates de CMP, borda e retenção. Nenhuma chamada do executor importa conversões, e a presença de uma linha na saída não comprova ingestão.

## Capacidade e custos

Nenhum serviço adicional foi contratado. Para planejar o Free, confira os limites exibidos nas contas e a documentação vigente. Como referência, Workers Free costuma oferecer 100.000 requisições/dia, 10 ms de CPU por invocação e limite de subrequests. D1 Free costuma oferecer 5 milhões de linhas lidas/dia, 100.000 escritas/dia e 5 GB totais. A Sheets API geralmente documenta cotas por projeto (300 leituras e 300 escritas/minuto) e por usuário/projeto (60 de cada/minuto). Confirme também tokens, STS/IAM Credentials, armazenamento, retenção e políticas do Workspace. Esses limites não garantem que este código caiba em uma invocação Free.

A carga depende do total de entregas em revisão, das releituras de autorização, das escritas de auditoria, da assinatura JWT e das chamadas externas. Meça CPU, subrequests, linhas D1 e quotas Google primeiro com um lote pequeno no ambiente autorizado. Se exceder, reduza lotes/frequência e reaproveite as capacidades existentes antes de considerar cobrança. Workers Paid, armazenamento excedente, serviços externos de identidade e recursos pagos do Workspace dependeriam de decisão e autorização do proprietário. Interrompa a habilitação se o Free não comportar as proteções e os limites do fluxo.

Referências de capacidade para conferir antes da implantação: [Workers](https://developers.cloudflare.com/workers/platform/limits/), [D1](https://developers.cloudflare.com/d1/platform/pricing/) e [Sheets API](https://developers.google.com/workspace/sheets/api/limits).
