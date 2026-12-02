# GCLID Tracking v1.0.0 — CRM V2 e Data Manager

O contrato de saída vigente está na [Fase 6A](gclid-tracking-fase6a.md). As etapas abaixo preservam o histórico da migração e o procedimento de rollback.

## Contrato do CRM

O proprietário confirmou a localidade `pt_BR` e o fuso `America/Sao_Paulo` da planilha **Fundicao_Biguacu_CRM_B2B_V2**. O Worker lê somente `'Controle Comercial'!A1:U1000`, com valores não formatados e datas seriais. A fixture tem as 21 posições e os oito cabeçalhos fornecidos. Os nomes das outras 13 colunas são placeholders sintéticos, pois não foram informados e não são lidos pelo adaptador.

| Coluna | Campo | Contrato |
| --- | --- | --- |
| A | ID do Lead | ID canônico persistente, único e independente da ordenação. |
| J | Campanha | Aceita `B2B V2` exatamente. |
| K | GCLID | Coluna legada preservada e ignorada pelo Worker. |
| M | Lead qualificado? | `Sim` qualifica, independentemente do estágio em L. |
| N | Data e hora da qualificação | Serial Sheets convertido de São Paulo para UTC ISO 8601. |
| S | Referência comercial | Referência validada e resolvida pelo lookup privado do D1. |
| T | Exportação autorizada? | Somente `Sim` autoriza. `Não` e vazio bloqueiam. |
| U | Data e hora da autorização | Serial válido, igual ou posterior à qualificação e sem data futura. |

`issueLeadId()` gera `LEAD-<UUID v4>` com CSPRNG. No cadastramento autorizado, o responsável deve gravar o valor **uma única vez em A**, em texto, antes de exportar. Serialize a atribuição de IDs, leia novamente a célula vazia antes de gravar e confirme a persistência. Preserve IDs válidos existentes, inclusive ao ordenar ou mover linhas. Um lead sem ID ou com ID duplicado interrompe a leitura para revisão. O publicador nunca inventa um ID ao ler a planilha nem escreve na aba de origem.

A conversão usa o calendário do Sheets com origem em 1899-12-30 e o histórico IANA de São Paulo. A saída tem precisão de segundos. Seriais fora de 2000–2100, texto formatado, horas ambíguas de fim de horário de verão e horas inexistentes são rejeitados. O fluxo local também exclui qualificações com 90 dias ou mais. A elegibilidade real deve respeitar a janela entre clique e conversão do Ads. A data de gravação do D1 não comprova a hora do clique.

## Saída e estados

A aba existente **Conversões Google Ads** usa os seis cabeçalhos PT-BR definidos na [Fase 6A](gclid-tracking-fase6a.md). O adaptador os exige em A1:F1 na ordem indicada. A data exportada é UTC ISO 8601 com `Z`. Valor numérico e moeda precisam de configuração aprovada. Os valores sintéticos de teste não são uma decisão comercial.

A ação alvo é **Lead B2B Qualificado**, ID `7895065089`, inicialmente secundária. A conta consultada é `9080776492`. Confirme no Ads qual conta é proprietária da ação, inclusive se houver acompanhamento de conversões entre contas. Se a propriedade divergir, revise a configuração antes de habilitar. O único canal proposto é Data Manager integrado ao Sheets. Nenhum cliente `UploadClickConversions` ou importador API foi implementado. Se futuramente aprovado outro canal, a referência fornecida orienta novas implementações offline via API à Data Manager API desde 15/06/2026.

A tabela complementar `sheet-delivery.sql` deve ficar no mesmo **ledger privado**, separada do banco de atribuição. O ledger preserva a reserva por lead, referência e impressão HMAC do clique, com `Order ID` opaco estável. A entrega acrescenta um slot fixo de saída por pedido, hash autenticado da linha e do destino e histórico de estados sem GCLID. O publicador relê autorização e conteúdo antes do PUT, grava com `RAW` e compara a leitura posterior ao hash. Ele não usa append nem sobrescreve fórmulas, dados desconhecidos ou slots de outros pedidos. O limite atual é 999 slots. Proteja a aba de ordenação, inserção, exclusão e edições paralelas. Monitore capacidade e planeje expansão autorizada antes de atingir o limite, sem reciclar slots ou perder deduplicação.

| Estado | Evidência exigida |
| --- | --- |
| Preparada | Reserva persistida, sem inferir que a saída existe. |
| Publicando ou incerta | Pode haver operação em curso ou escrita com resposta perdida. Suspenda reenvios. |
| Publicada | Escrita e leitura de retorno confirmam a linha no Sheets. |
| Importada | Evidência da execução do Data Manager associada ao pedido. |
| Aceita ou rejeitada | Resultado verificável do Google Ads para a conversão. Quando o relatório só trouxer agregados, mantenha pedidos individuais incertos. |
| Retirada | A linha exata saiu da origem após pausa, com leitura de confirmação. O histórico de Ads é preservado. |

Um timeout após PUT não dispara novo envio. Confirme que o processo anterior e a requisição já terminaram, verifique cabeçalhos e destino e reconcilie o slot. Linha idêntica confirma publicação; slot vazio permite nova tentativa com o mesmo ID, após revalidar autorização; conteúdo divergente exige revisão. Resultado incerto do Ads exige reconciliação no próprio conector, com o mesmo `Order ID`. Nunca crie outra linha para reenviar.

Antes de cada atualização e após uma mudança de autorização, reavalie as linhas publicadas. Se faltar autorização ou prova de elegibilidade, pause o conector e o publicador, aguarde operações pendentes, confirme o pedido e retire somente a linha correspondente. Uma retirada não desfaz importações anteriores. Trate solicitações de privacidade sobre dados já aceitos pelo processo aprovado e documente o resultado. A releitura de até 90 dias implica que a planilha é fonte de ingestão, e não um arquivo de histórico. Combine a menor janela operacional aprovada, a remoção imediata em revogação e a retenção independente do ledger para impedir reprocessamento. Aprove também a retenção de backups e histórico de versões. Não configure retenção ou cron com esta entrega.

## Identidades e limites do Google Sheets

Use uma identidade dedicada de leitura e outra de escrita, com token fornecido pelo runtime autorizado. O endpoint da Sheets API usa escopos no nível de arquivo ou operação da API, sem uma concessão OAuth restrita a uma aba. Um escopo amplo de planilhas ou um escopo por arquivo, quando aplicável, **não** restringe a escrita a `Conversões Google Ads`. Conceder edição no arquivo à identidade de escrita torna a proteção de intervalos, as permissões do Workspace e a restrição do adaptador camadas necessárias, sem equivaler a isolamento por aba.

Antes de habilitar, confirme que a identidade de escrita pode atuar no arquivo existente sem alterar a origem: proteja toda a aba **Controle Comercial**, outras abas e cabeçalhos; permita edição somente no intervalo de saída aprovado; mantenha a propriedade da planilha com o administrador; restrinja os segredos ao Worker. Valide permissões efetivas com fixtures ou outro ambiente de aprovação específico, sem enviar mutações de teste à planilha real. Confirme o mesmo ID de planilha nas configurações privadas de leitura e escrita e o entendimento do risco residual. Se essa proteção não atender à política, deixe desativado e use operação manual aprovada. Nenhum ID privado das planilhas vai para GitHub.

## Migração reversível das 1.500 fórmulas

O diagnóstico informado é de 1.500 fórmulas entre as linhas 2 e 501, com 1.497 contendo textos fixos incrementados, além de não verificarem autorização e deduplicação. As fórmulas foram preservadas durante esta fase.

1. Com autorização específica para a migração, mantenha fonte Data Manager e publicador desativados. Confirme a planilha, aba, colunas de fórmula, cinco cabeçalhos existentes e F vazia. Faça snapshot versionado do intervalo de destino, incluindo fórmulas exatas, valores, cabeçalhos, formatação e proteções necessárias para recuperação. Guarde cópia privada cifrada e checksum fora do GitHub. Não crie outra planilha.
2. Teste restauração em fixture local antes do corte. Bloqueie alterações concorrentes e salve a versão de corte. Limpe somente o intervalo de fórmulas previamente inventariado e aprovado, preservando os cabeçalhos existentes. Na migração histórica, F1 foi acrescentada como `ID da conversão`. Se encontrar fórmulas, valores ou cabeçalhos fora do inventário, interrompa.
3. Confirme os seis cabeçalhos esperados e slots vazios. Homologue com fonte desconectada, dados sintéticos e destino de teste aprovado. Em produção futura, habilite separadamente o publicador isolado, revise as linhas efetivas com autorização atual e só então autorize a fonte. Preserve identificadores, fingerprints, reservas e histórico do ledger.
4. **Rollback:** pause Data Manager e publicador e aguarde trabalhos pendentes. Reconcilie pedidos publicados ou já importados. Retire apenas linhas do Worker identificadas por `Order ID` e hash, restaure o intervalo original e os cabeçalhos a partir do snapshot e confira fórmulas, dimensões e checksum. Remova F1 somente se a migração o acrescentou e estiver autorizado. Mantenha a conexão preservada em Não programado e sem execução manual, pois as fórmulas antigas continuam inadequadas. O rollback da planilha não desfaz conversões aceitas. Não apague o ledger para recomeçar.

## Homologação do Data Manager

1. Execute `tests/run-b2b-local.sh`. Com a identidade autorizada e em modo somente leitura, confirme localidade, fuso, cabeçalhos de origem, abas e saída. Confirme a titularidade da ação no Google Ads, sua condição secundária e a política de valor/moeda. Nenhuma conexão ativa é necessária para a revisão do schema.
2. Em configuração futura autorizada, selecione o Google Sheets como única fonte e a aba **Conversões Google Ads** como origem. No mapeamento do Data Manager, associe os seis cabeçalhos aos conceitos correspondentes de click ID, nome da conversão, timestamp, valor, moeda e ID do pedido/transação. Confirme que o conector dessa conta aceita o timestamp ISO 8601 com `Z` e o `Order ID` de ponta a ponta. Se esses campos ou a ação não puderem ser mapeados, mantenha a fonte desconectada.
3. Com fixture e sem importar, valide campanha incorreta, campos vazios, horário inválido, referência sem match, clique duplicado, escrita interrompida, revogação, retirada e restauração. Confirme que uma linha presente não altera o estado Ads. Planeje acompanhamento por execução e reconciliação por pedido, incluindo resultados parciais ou incertos.
4. Antes de autorização final, comprove CMP e revogação entre páginas, proteção de borda no hostname de produção, política de retenção aprovada, permissões efetivas da planilha e revisão da janela de releitura. Não ative a API remota nem altere Google Ads para executar a homologação local.

Referências fornecidas para verificação na configuração autorizada: [Google Ads – importação offline](https://developers.google.com/google-ads/api/docs/conversions/upload-offline), [Google Ads Data Manager](https://support.google.com/google-ads-data-manager/answer/14184381) e [mapeamento de campos da Data Manager API](https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/upgrade/field-mappings).
