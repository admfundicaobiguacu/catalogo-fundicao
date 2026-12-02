# GCLID Tracking v1.0.0 — integração comercial e segurança

A [Fase 5](gclid-tracking-fase5.md) atualiza o contrato da planilha e define o Data Manager com Sheets como canal único. Esta página registra o desenho e as evidências da Fase 4.

## Fase 3 — evidência manual informada pelo proprietário

Homologação do Preview da Fase 2, com referência no commit `eaf15c0`. Os resultados abaixo foram reportados pelo proprietário. Os testes automatizados desta branch são locais e independentes dessa validação.

| Verificação manual | Resultado informado |
| --- | --- |
| Cloudflare Access | Ativo e restrito a dois e-mails administrativos. |
| Banco Preview | `B2B_DB` vinculado a `fundicao-b2b-preview`; schema compatível, 11 colunas e três índices. |
| API | Flag desligada, POST HTTP 503; GET HTTP 405; payload inválido com flag ligada, HTTP 400; válido, HTTP 201. |
| Persistência e lookup | Duas gravações sintéticas, recuperadas corretamente pela referência comercial. |
| Navegador | CTA hero, referência na mensagem simulada de WhatsApp e um evento `whatsapp_click` interceptado localmente. Tempo total observado de 342 ms. |
| Encerramento | Remoção controlada dos dois registros, tabela novamente vazia e `B2B_ATTRIBUTION_ENABLED=false` com HTTP 503 confirmado após novo deploy. |

A Fase 3 cobre o endpoint de gravação e o fluxo sintético observado. A integração da planilha, o lookup privado, a política de consentimento definitiva, a retenção agendada e a borda de produção ainda exigem as verificações a seguir.

## Arquitetura recomendada

Use um Worker comercial confiável que leia a planilha existente **Fundicao_Biguacu_CRM_B2B_V2**, mapeie as linhas confirmadas e invoque o Worker de lookup pelo service binding privado. O lookup recebe somente a referência. O runtime Cloudflare autoriza a chamada pelo binding concedido ao Worker comercial. A entrada RPC `CrmLookup.lookup` valida a referência e consulta o D1 com parâmetros vinculados. O handler HTTP retorna 404. Use `workers_dev=false`, `preview_urls=false` e nenhuma rota no Worker privado. Restrinja quem pode implantar Workers e conceder bindings na conta, pois esse poder permite delegar acesso. Habilite `B2B_CRM_LOOKUP_ENABLED` apenas em um ambiente privado autorizado. Preserve o banco de atribuições e o endpoint Pages existentes.

| Alternativa | Segurança, custo e operação |
| --- | --- |
| Worker privado + leitor da Sheets API | Opção recomendada. Lookup sem endpoint HTTP e sem token D1 no Google. Use identidade Google dedicada, compartilhamento somente de leitura apenas da planilha existente e escopo `spreadsheets.readonly`, conforme as políticas da conta. Mantenha o material de autenticação fora do repositório, em secret do ambiente aprovado. Confira quotas gratuitas antes de agendar. |
| Google Apps Script vinculado à planilha | Adequado para ler a origem sob identidade Google, mas não chama service binding privado diretamente. Um trigger instalável executa como seu criador; editores com acesso ao projeto podem executar ou alterar o código e alcançar propriedades do script. Um intermediário HTTP exigiria autenticação de máquina validada, autorização por serviço e administração de segredos. Evite guardar token Cloudflare no script ou na planilha. |
| Operação manual autenticada | Consulta no D1 pelos administradores e preparação interna de um lote. Menor esforço inicial e baixo volume suportável, com maior risco de erro operacional. Use como contingência enquanto o schema e as identidades estiverem pendentes. |

Não foi criado conector remoto nem agendamento comercial. O código isolado em `ops/b2b/` contém lookup, leitor autenticado e mapeador de valores da Sheets API, preparação de exportação e registro durável para reserva e reconciliação. O leitor usa um provedor de token do ambiente aprovado. A configuração desse provedor e a autorização da leitura real dependem de confirmar a identidade e a estrutura da planilha. O leitor deve solicitar apenas o intervalo e os campos autorizados. O mapeador exige cabeçalhos únicos, valores confirmados para qualificação e autorização, ID canônico estável e timestamp de qualificação convertido explicitamente a UTC. Datas seriais ou locais sem fuso exigem conversão validada na fronteira de leitura. A estrutura real, permissões, conta Google, aba, intervalo, cabeçalhos, semântica dos estados, fuso e ID estável ainda precisam ser confirmados pelo responsável. Não acrescente colunas nem crie outra planilha.

## Preparação e deduplicação da exportação

1. Valide o ID canônico, a referência `B2B-` com 32 hexadecimais e a qualificação em UTC. Exija autorização explícita para esta finalidade, separada do estado comercial. Referência ausente, inválida ou sem correspondência vai para revisão sem inventar atribuição.
2. Mantenha `ledger.sql` em uma base privada aprovada separada da tabela de atribuições. A reserva atômica é única por ação e lead, por ação e referência e por ação e impressão HMAC do GCLID. Um mesmo clique associado a leads diferentes exige revisão. Use chave HMAC com pelo menos 32 bytes, gerada e armazenada pelo ambiente autorizado. Mantenha-a estável durante a janela de deduplicação e planeje a rotação antes de substituir a chave. O registro guarda ID opaco e impressão, sem GCLID bruto.
3. A carga isolada segue o formato de `ClickConversion`: `gclid`, `conversionAction=customers/<ID da conta proprietária>/conversionActions/7895065089`, `conversionDateTime` com fuso e `orderId` estável. Confirme a conta proprietária e **Lead B2B Qualificado**, ação secundária, antes de habilitar qualquer envio. Confirme janela, moeda/valor se exigidos pelo canal e a política de consentimento para Google Ads. O código apenas prepara a carga. Não há upload, endpoint de envio ou job de importação.
4. O operador deve verificar consentimento e elegibilidade também antes de cada tentativa, inclusive após uma rejeição. Depois de recuperar a carga, faça a transição atômica para `submitted` **antes** de enviar. Somente o processo que ganhou essa transição pode enviar. Registre `accepted`, `rejected` ou `uncertain` por linha. Após resposta ambígua ou queda do processo, faça reconciliação com o canal antes de marcar como rejeitada e recuperar a mesma carga. A recuperação exige a linha atual qualificada e autorizada, confere o lead, a referência e o timestamp e verifica novamente a impressão do clique e preserva o `orderId`; se o D1 já removeu o GCLID, o caso requer revisão. A resposta aceita é terminal. Audite estados e horários sem incluir payload bruto. Para lote manual, confirme o modelo exato da conta e o suporte ao ID do pedido antes de adotar um canal de importação.
5. Resolva merges de leads na origem antes da leitura. Se um lead já exportado for mesclado, vincule o novo ID à decisão anterior e encaminhe divergências para revisão. A chave do ledger só representa o ID canônico recebido.

## Consentimento e retenção

A ponte `installConsentBridge(browser, cmp)` está preparada, sem ativação nos HTML públicos. Ligue-a após carregar o hook na B2B, e na B2C e raiz somente após aprovação da finalidade, interface e cobertura de todas as páginas relevantes da mesma origem. O adaptador do CMP aprovado deve fornecer `current()` com decisão confiável da finalidade e timestamp da decisão em milissegundos, além de `subscribe(listener)` com função de cancelamento. Uma decisão pendente suspende a captura; somente `granted === true` vigente autoriza. Revogação limpa a sessão na página corrente, cancela a atribuição da LP e propaga um timestamp sem GCLID em `localStorage`. Teste outras abas, visibilidade, histórico e comportamento sem armazenamento. A ponte não envia eventos de GA4 e sua ativação ainda requer aprovação do comportamento do CMP e das tags atuais.

O Worker de retenção isolado não tem cron configurado. Exige `B2B_RETENTION_ENABLED=true`, `B2B_RETENTION_POLICY_APPROVED=true`, `B2B_RETENTION_DAYS` explícito de 1 a 90 e binding separado `B2B_RETENTION_DB`. Confirme conta, banco, timestamps legados UTC, política, cobertura de backups, CRM e exportações antes de agendar. Configure uma identidade com privilégio mínimo e apenas uma execução agendada por banco. Use margem no cron para cumprir o prazo aprovado. O cutoff fica fixo por execução, com 100 linhas por lote, até 10 lotes. Mais de 1.000 elegíveis no início bloqueiam a purga e pedem revisão. Logs contêm totais e estado. Aprove separadamente prazos e remoção do ledger e histórico de estados. Para parar, desabilite o job e a flag; preserve o banco para verificação.

## Proteção de borda no plano gratuito

Confirme os recursos visíveis na zona do hostname futuro. A regra de limitação proposta para o Free deve caber em uma única regra, com atributos de contagem e janelas efetivamente oferecidos pelo plano. Se o painel oferecer somente 10 segundos, comece a homologação com **3 POSTs por IP por 10 segundos**, bloqueio temporário e teste falsos positivos em NAT compartilhado. Use host exato, método POST e os caminhos da função com e sem barra final conforme roteamento comprovado. O domínio futuro precisa passar pelo proxy da zona Cloudflare que aplica a regra; Access no Preview não comprova cobertura do domínio público. Verifique que aliases ou hosts alternativos não aceitam o mesmo POST habilitado, inclusive pelo controle de origem exata da função. Preserve o teto global do D1 como segunda camada. Se os recursos gratuitos ou o hostname não comportarem a proteção, mantenha a atribuição pública desativada. Não houve alteração de regra, DNS, plano ou configuração externa.

## Homologação da Fase 4

1. Rode `tests/run-b2b-local.sh` no commit de revisão. O runner usa fixture de planilha e SQLite para regras comerciais e retenção, Pages e D1 locais, Chromium com WhatsApp e analytics interceptados e dois Workers locais para validar RPC privado. A fixture HTTP intermediária existe só no teste local.
2. Após autorização, revise a planilha real exclusivamente em leitura e confirme o mapeamento. Exercite os casos sintéticos em um ambiente aprovado e isolado, sem escrever na planilha comercial. Valide que somente o chamador autorizado recebe o GCLID e que HTTP rejeita acesso. Comprove reserva concorrente única, ausência de GCLID no ledger, recuperação idêntica após rejeição e bloqueio após aceite ou resultado incerto.
3. Valide o contrato de exportação localmente com a identidade da ação confirmada no painel e sem importar conversões. Valide consentimento pendente, aceito, negado e revogado em B2B, B2C, raiz e outras abas. Valide a retenção em fixture com cutoff limítrofe e backlog e a regra de borda em ambiente aprovado, sem volume abusivo.
4. Mantenha as flags remotas desligadas até autorização específica. Para rollback da integração, desabilite o lookup privado e qualquer job aprovado, remova o binding do chamador e retire a ponte do CMP se implantada. Preserve registros conforme a política vigente. O [guia de operação](gclid-tracking-operacao.md) cobre o rollback da atribuição original.
