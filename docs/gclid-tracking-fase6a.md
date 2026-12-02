# GCLID Tracking v1.0.0 — compatibilidade PT-BR

O executor privado e suas instruções de configuração estão na [Fase 6B.1](gclid-tracking-fase6b1.md).

## Evidências operacionais informadas

O proprietário alterou a frequência do Google Ads Data Manager de Diário para Não programado e preservou a conexão. A execução prevista para 03/12/2026 desapareceu do histórico. As sete execuções anteriores apresentavam zero linhas importadas e zero erros.

A migração autorizada relatada preservou a planilha original. As 1.500 fórmulas de A2:C501 foram copiadas para um backup criptografado, com integridade SHA-256 e restauração validada em fixture local. Somente as fórmulas inventariadas foram removidas. Os seis cabeçalhos PT-BR foram validados e a aba de conversões ficou vazia. Controle Comercial, seus 21 cabeçalhos, as validações e o fuso foram preservados. Essas evidências são da operação anterior. A Fase 6A valida o contrato com dados sintéticos e não acessa o backup.

## Contrato de saída

A aba existente **Conversões Google Ads** usa A1:F1000. O publicador exige a primeira linha exatamente como abaixo, incluindo caixa, acentos e ordem. Cabeçalhos em inglês, incompletos, fora de ordem ou duplicados bloqueiam a escrita.

| Coluna | Cabeçalho PT-BR | Campo técnico no Data Manager |
| --- | --- | --- |
| A | GCLID | Google Click ID, resolvido pelo lookup privado. |
| B | Nome da conversão | Nome usado no mapeamento da ação de conversão, Lead B2B Qualificado. Confirme o vínculo com a ação 7895065089 na conta proprietária. |
| C | Data e hora da conversão | Timestamp do evento, em UTC ISO 8601 com Z. |
| D | Valor da conversão | Valor numérico da conversão, conforme política aprovada. |
| E | Moeda da conversão | Código ISO 4217 da moeda. |
| F | ID da conversão | Order ID, ou ID da transação no mapeamento técnico. Use o mesmo ID opaco em novas tentativas. |

O rótulo da coluna F não altera o campo interno de Order ID, as chaves de deduplicação ou o registro de entrega. Valide os rótulos oferecidos pela interface da conta e a vinculação de timestamp e Order ID antes de programar a fonte. Mantenha a mesma conexão preservada como canal único.

## Próxima homologação operacional

1. **Confirmar identidades e acessos.** O responsável pelo Google Workspace deve autorizar identidades distintas para leitura e escrita na planilha atual. Confirme o acesso somente de leitura do leitor e as proteções para que o escritor só possa editar o intervalo de saída aprovado. Preserve cabeçalhos, Controle Comercial, outras abas e a propriedade. A API do Sheets não oferece escopo OAuth por aba. Guarde IDs privados e configuração de identidade no ambiente autorizado, fora do repositório.
2. **Preparar ledger e Workers privados.** O administrador do Cloudflare deve identificar o ambiente aprovado, o D1 de atribuição e um D1 operacional separado. No operacional, inventarie o schema e aplique somente o que falta, primeiro o SQL de `ledger.sql` e depois `sheet-delivery.sql`. Preserve reservas, slots e trilha existentes. Implante o Worker de lookup sem rotas, com `workers_dev=false` e `preview_urls=false`, e conceda um service binding para a entrada RPC `CrmLookup` apenas ao Worker chamador autorizado. Confirme que HTTP retorna 404. Configure no chamador o binding do ledger, os provedores de identidade Google, o destino exato, a chave HMAC estável e valor/moeda aprovados. O chamador operacional e seu agendamento dependem dessa autorização e configuração. Deixe lookup, publicador, retenção e API Pages desativados até as autorizações específicas de cada etapa. Não configure gatilho de produção neste ensaio.
3. **Ensaiar sem ingestão.** Rode `tests/run-b2b-local.sh`. Após aprovação do ambiente isolado, use apenas fixtures sintéticas para ensaiar lookup privado, preparação, publicação, leitura de retorno, revogação e reconciliação. Confirme um único slot por Order ID e estado Ads inicial sem importação observada. No ambiente real, faça apenas as verificações de leitura autorizadas do schema, das permissões e da aba vazia enquanto o Data Manager estiver Não programado. Não execute a conexão manualmente, não escreva na planilha real e não importe conversões durante este ensaio.
4. **Autorizar separadamente a ativação.** Confirme titularidade e condição secundária da ação 7895065089, na conta consultada 9080776492 ou na conta proprietária efetiva. Confirme o mapeamento dos seis campos, consentimento e revogação, proteção na borda no hostname final e retenção aprovada. Qualquer agendamento, habilitação do publicador ou ingestão exige autorização posterior. Para interromper, mantenha a fonte Não programado, desligue o publicador e o lookup privado e preserve o ledger para reconciliação. Para restaurar fórmulas, siga o rollback da [Fase 5](gclid-tracking-fase5.md) com o backup privado sob custódia do proprietário.
