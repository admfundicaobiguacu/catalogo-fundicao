# GCLID Tracking v1.0.0 — retomada técnica

## Escopo e proteção
Desenvolver exclusivamente nesta branch, com dados sintéticos no Cloudflare Pages Preview. Não fazer merge, publicar em produção, alterar DNS, orçamento, campanha B2C, metas ou importar conversões reais. Não colocar tokens, GCLIDs reais ou dados pessoais no repositório público. O ambiente Codex catalogo-fundicao já foi publicado; executar testes locais antes do Preview.

## Estado de referência
A página revendedores/index.html tem dez CTAs de WhatsApp identificados por data-cta. O script revendedores/js/main.js envia whatsapp_click e scroll_depth. Preservar o destino atual de cada link, mensagens existentes, navegação nativa e rastreamento GA4. A configuração histórica do D1 Preview é fundicao-b2b-preview com binding B2B_DB. Verificar o schema real antes de escrever; não recriar nem apagar tabela existente.

Tabela b2b_attributions (campos previstos): id, reference_code, gclid, landing_page, cta_source, utm_source, utm_medium, utm_campaign, utm_term, utm_content, created_at. reference_code único; índices por gclid e created_at. Confirmar tipos, defaults e restrições via PRAGMA table_info e index_list no Preview, sem alterações destrutivas.

## Implementação proposta (detalhes novos sujeitos a homologação)
- Capturar gclid e UTMs permitidas na LP B2B; preservar a atribuição na sessão conforme consentimento e política de privacidade aplicável, sem guardar telefone, nome, IP ou texto da conversa.
- Criar função Pages POST /api/b2b/attribution. Validar método, origem, tipo e tamanho de payload, campos permitidos, CTA da lista conhecida; usar prepared statements e binding B2B_DB. Gerar reference_code aleatório opaco no servidor, único, sem derivá-lo do GCLID. Sem endpoints públicos de leitura ou exposição de identificadores de clique. Aplicar contenção de abuso/rate limit antes de liberar Preview publicamente; não confiar apenas no cabeçalho Origin.
- Usar código de referência na mensagem do WhatsApp apenas depois de confirmação de persistência no D1. Não inserir GCLID bruto, UTMs nem dados pessoais na mensagem. Preservar o link original e permitir fallback imediato em falha, timeout, ausência de GCLID ou consentimento. Evitar duplicidade por clique e preservar comportamento de abertura, inclusive mobile, teclado e nova aba. Não bloquear atendimento. Não inventar atribuição de acessos orgânicos.
- Definir e documentar retenção, limpeza e acesso restrito aos registros; nenhum log de identificadores brutos. Verificar política de privacidade e consentimento antes de ativar rastreamento real. Não enviar GCLID em parâmetros personalizados do GA4.
- Preparar lookup administrativo autenticado ou consulta D1 manual por reference_code, sem endpoint público. O CRM comercial associa referência ao GCLID, qualifica manualmente e só então prepara a linha de importação Lead B2B Qualificado (contagem uma, secundária, janela 90 dias). Não importar conversões de teste no Ads nem mudar estratégia de lances.

## Gates de teste
1. Conferir baseline main e branch, scripts existentes, estrutura Pages e D1. Garantir que a B2C e catálogo raiz ficam inalterados.
2. Testes locais automatizados: gclid ausente/válido/inválido, UTMs, consentimento, todos CTAs, caracteres especiais, falha DB, timeout, duplicidade, validação, SQL injection, acesso público de leitura negado, fallback WhatsApp e eventos existentes sem duplicação.
3. Testes Chromium desktop/mobile e navegação por teclado; usar dados sintéticos, sem abrir conversas reais. Não alterar o número de telefone existente.
4. Confirmar binding B2B_DB no Preview e testar schema/insert/lookup com identificadores sintéticos, limpar somente os próprios registros de teste após validação.
5. Reportar commit, diff, testes com evidências, URL Preview confirmada, riscos e rollback. Abrir PR Draft para main, sem merge. Se não houver acesso ao D1/Preview ou se a política de consentimento não estiver definida, declarar bloqueio e deixar funcionalidade desativada até homologação.
