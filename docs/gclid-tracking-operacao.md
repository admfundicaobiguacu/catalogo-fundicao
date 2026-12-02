# Operação do GCLID Tracking v1.0.0

## Funcionamento e consentimento

A landing page de revendedores inicia sem consentimento para esta finalidade. A integração aprovada de consentimento deve chamar `window.setB2BAttributionConsent(true)` após o carregamento do módulo e em cada visita em que a autorização estiver vigente. A revogação chama a mesma função com `false`, remove a atribuição da sessão e cancela requisições em andamento no navegador. Um POST já concluído pode ter gravado um registro antes da revogação. O procedimento de privacidade precisa cobrir essa situação.

A atribuição leva o último GCLID válido recebido com consentimento e cinco UTMs permitidas. Ela fica em `sessionStorage` por até 30 minutos, sem extensão em navegações sem GCLID. Um parâmetro GCLID inválido ou repetido descarta a atribuição naquela visita. O POST leva apenas a atribuição, o caminho fixo da LP e o identificador de um dos dez CTAs. Campanhas devem usar uma taxonomia controlada e evitar nomes, e-mails, telefones e texto livre em UTMs. A API não coleta IP, número de WhatsApp, identidade de contato ou texto da conversa.

Um clique normal, toque ou Enter reserva uma nova aba durante o gesto. Apenas uma resposta de persistência bem-sucedida acrescenta o código opaco à mensagem. Erro, limite de tráfego, resposta inesperada, revogação ou prazo de 650 ms levam ao link original. Se a abertura programática estiver bloqueada, o link segue de forma nativa. Cliques modificados, botão do meio e menu de contexto seguem o link nativo. Enquanto houver um POST pendente para o CTA, um segundo acionamento do mesmo CTA não cria outro POST ou aba. Um acionamento posterior é um novo contato. Uma requisição que já chegou ao D1 pode concluir após um timeout e gerar uma referência que nunca será usada.

Os eventos e o script de GA4 existentes permanecem intactos. A atribuição não adiciona GCLID, UTMs ou referência aos parâmetros personalizados do GA4. A revisão de privacidade também deve confirmar o comportamento da configuração existente do GA4 e dos logs de infraestrutura para URLs de entrada.

## Testes locais

Execute `tests/run-b2b-local.sh` a partir do checkout. O runner requer Node.js 24, npm, Python 3 com Playwright, Chromium em `/usr/bin/chromium`, curl e Linux com `setsid`. Ele executa os testes Node com SQLite, cria uma instância temporária do Pages com Wrangler 4.170.0 e D1 local, roda Chromium sem enviar tráfego aos destinos externos e confere o resultado da escrita no D1. O processo e o banco temporário são removidos ao final. Se a porta 8788 estiver em uso, defina `B2B_TEST_PORT` com uma porta local disponível.

## Homologação Preview

1. Confirme o projeto Pages e a implantação da branch no check do GitHub. Pelo painel autenticado, confira se a implantação usa o binding **de Preview** `B2B_DB` para `fundicao-b2b-preview`. Use acesso restrito ao Preview. Antes de ativar um endpoint público em qualquer ambiente, configure limitação de requisições na borda para o caminho da API e valide a regra. A função também limita a 120 gravações globais em uma janela móvel de aproximadamente um minuto por banco, de forma atômica. Esse teto protege o volume de escrita e pode causar fallback para todos os visitantes quando atingido.
2. Com credenciais de acesso ao projeto e ao banco Preview, rode as consultas abaixo **antes de habilitar qualquer escrita**. Confira tipos, restrições, defaults de `id`, aceitação de NULL nas UTMs opcionais, armazenamento de `created_at` como data/hora UTC em texto compatível com SQLite, unicidade da referência e índices por `gclid` e `created_at`. A API depende dessas características. O SQL de fixture em `tests/` é para uso local. Preserve a tabela existente.
3. Em Preview restrito, defina `B2B_ATTRIBUTION_ORIGIN` para a origem HTTPS exata da implantação testada, sem barra final, e `B2B_ATTRIBUTION_ENABLED=true` na configuração de Preview. Use somente dados sintéticos controlados e conceda consentimento pelo console de teste ou pela integração homologada. Intercepte WhatsApp e Analytics no navegador. Valide resposta 201, associação do código ao CTA e lookup por código. Teste também origens não permitidas, GET 405, regra de borda, fallback sem o binding e timeout conforme o plano local. Registre apenas evidência mascarada, sem copiar identificadores de visita para PRs, tickets ou logs.
4. Limpe somente as linhas sintéticas da execução usando o código exato que a API devolveu **e** o GCLID sintético exato de teste. Confira o número de linhas antes e depois. Retire a flag de Preview ao finalizar a rodada, até a aprovação de consentimento, privacidade e segurança. Mantenha a configuração de produção desativada até autorização específica.

```sql
PRAGMA table_info('b2b_attributions');
PRAGMA index_list('b2b_attributions');
-- Execute também PRAGMA index_info para cada índice retornado.

-- Use parâmetros vinculados na ferramenta administrativa autenticada.
SELECT reference_code, gclid, cta_source, created_at
FROM b2b_attributions WHERE reference_code = ?1;

DELETE FROM b2b_attributions WHERE reference_code = ?1 AND gclid = ?2;
```

## Acesso e retenção

Restrinja o lookup ao painel D1 autenticado ou à ferramenta administrativa autorizada, com acesso mínimo para operação comercial e auditoria. Nenhum endpoint público recupera registros. Mantenha identificadores e payloads fora de logs e exportações de diagnóstico.

A proposta de retenção é de até 90 dias a partir da criação, sujeita à aprovação de privacidade. Antes da ativação real, configure uma rotina diária restrita no ambiente correto, com contagem prévia e monitoramento da purga. Para o formato UTC confirmado no Preview, use o mesmo critério na contagem e na exclusão por lotes de até mil linhas:

```sql
SELECT COUNT(*) FROM b2b_attributions WHERE created_at < datetime('now', '-90 days');

DELETE FROM b2b_attributions WHERE reference_code IN (
  SELECT reference_code FROM b2b_attributions
  WHERE created_at < datetime('now', '-90 days') ORDER BY created_at LIMIT 1000
);
```

No CRM, a equipe registra a referência recebida no WhatsApp, consulta o GCLID pelo código e qualifica manualmente o lead. Só após a qualificação e as aprovações aplicáveis, prepara a linha de **Lead B2B Qualificado** com GCLID, ação e data/hora da qualificação com fuso. A ação é secundária, contagem uma e janela de 90 dias. Nesta entrega não há importação, mudança de lances ou automação no Ads.

## Rollback

1. Remova `B2B_ATTRIBUTION_ENABLED` ou defina `false` no ambiente afetado e confirme que o POST retorna 503. Retire a chamada de consentimento para que todo CTA volte imediatamente ao fluxo nativo. Confira um CTA B2B, um CTA B2C e os eventos existentes do GA4.
2. Se houver necessidade de reverter o código, reverta o commit de implementação na branch afetada ou restaure a última implantação estável do mesmo ambiente. Quando o trabalho estiver apenas no Preview, faça a reversão apenas na branch de Preview.
3. Preserve a tabela e os registros existentes. Mantenha a retenção aprovada e limpe somente os registros sintéticos identificados, conforme o procedimento acima.
