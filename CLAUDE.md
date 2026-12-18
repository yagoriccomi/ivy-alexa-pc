# CLAUDE.md — Ivy (Alexa → PC Windows)

Automação: "Alexa, pede para a Ivy <ação>" executa uma **ação predefinida** no PC Windows de quem pareou.
Beta por convite: uma skill compartilhada (do dono), vários usuários, cada conta Alexa ↔ um PC.
Planos de referência: `docs/planos/PLANO-alexa-agente.md` (base) e `docs/planos/PLANO-beta-amigos.md` (Ivy/v3).

## Arquitetura

```
lambda/        Skill Alexa-hosted (Node 16, CommonJS). O builder usa yarn 1.7 com checagem RÍGIDA de engines:
               toda dependência precisa aceitar Node 16 (yarn.lock versionado). NÃO declarar o SDK da AWS:
               o runtime já traz (v2 no Node 16, v3 no 18+) — ver config/secretsLoader.js
  handlers/    Intents (canHandle/handle do ASK SDK) — sem regra de negócio
  domain/      catálogo público, slot → actionId, validação de params
  messaging/   envia cmd e espera ack pelo broker MQTT
  protocol/    mensagens v:3 cifradas+assinadas (o agente importa daqui via agent/src/shared.js; esbuild embute no bundle)
  config/      segredos lidos de config/secrets.json no bucket S3 da skill (inclui a chave privada X25519 da skill)
  devices/     cadastro multiusuário no armazenamento da skill: sha256(userId) → PC (deviceId + chaves). Parear de novo substitui
  catalog/     skill-catalog.json — FONTE DA VERDADE pública das ações
interactionModels/custom/pt-BR.json   slot types GERADOS por `npm run catalog:sync` (em lambda/)
agent/         Agente Windows: `npm run build:pacote` → dist/Ivy/ (node.exe OFICIAL assinado + ivy.cjs)
               NÃO voltar para .exe único (SEA/postject): quebra a assinatura e o antivírus bloqueia.
  src/core     núcleo: inicia com o Windows (tarefa agendada S4U), conecta ao broker, executa ações sem tela
  src/desktop  sessão do usuário (logon): ícone na bandeja + ações que precisam de tela, via canal local TCP 127.0.0.1
               (porta em core-endpoint.json; NÃO named pipe: a DACL do pipe criado em S4U bloqueia a sessão interativa)
  src/install  instalação/desinstalação/migração (chamada pelo Setup: node.exe ivy.cjs --instalar). Instala em
               %LOCALAPPDATA%\Programs\Ivy (admin só no registro da tarefa); config/logs em %ProgramData%\Ivy;
               dados privados em %LOCALAPPDATA%\Ivy. O Setup migra programas, preferências e PIN das pastas OMonstro
               e remove a instalação antiga do Program Files
  src/update   auto atualização: ao ligar o agente, consulta a última release do GitHub (aceita pré-lançamento);
               manifest.json + manifest.sig (Ed25519; chave pública embutida, privada SÓ no PC do dono); confere sha256
               de cada arquivo; falhou = mantém a versão e registra no log
  src/internal ações INTERNAS (mídia, pesquisa, programas): código fixo do agente; actions.json só liga/desliga
  src/desktop/input-helper.ps1   PowerShell persistente com LISTA FECHADA de verbos (teclas, menu de mídia, processos)
  src/desktop/scan-programs.ps1  detecta programas do menu Iniciar (só leitura)
  src/programs lista PRIVADA %LOCALAPPDATA%\Ivy\programas.json (nunca no Git) + busca aproximada
  src/claude   Claude Code da ASSINATURA (`claude -p`, login de quem usa): DESLIGADO por padrão (liga na bandeja e
               define PIN). Perguntas (Sonnet, só WebSearch/WebFetch) e
               ordens (lista de pastas importada do histórico; "no projeto X"). Ordens ficam VINCULADAS ao mesmo chat
               (--resume <session_id>) enquanto houver uso nas últimas 3 h; depois, a Alexa pergunta continuar/novo.
               "novo chat, …" força chat novo (Opus/medium/auto). Verbos de programa nunca usam palavras das rotinas. Assíncrono:
               a resposta é falada pelo PC (speak.ps1, voz pt-BR) e o resumo volta no ack de "a resposta do Claude".
               Trava das ordens: PIN 6 dígitos (scrypt) → sessão de 3 h; "encerrar sessão" revoga; 5 erros = 15 min.
scripts/deploy.ps1   deploy da skill (testes → ASK CLI/git push na Alexa-hosted). Manual: docs/DEPLOY.md
scripts/release.ps1  release do dono: testes → pacote → Inno Setup → manifesto assinado → release em rascunho (gh)
```

Fluxo: fala → intent → `actionId` do catálogo → confirmação por voz se `requiresConfirmation` →
a Lambda acha o PC por `sha256(userId)` → `cmd` v:3 cifrado e assinado em `ivy/<deviceId>/cmd` → agente valida →
executa → `ack` cifrado e assinado em `.../ack` → Alexa diz "Feito." ou "Não consegui executar essa ação.".
Conta sem PC pareado ouve a frase "ainda não pareado" com a instrução de parear.
Programas: o nome falado vai como TEXTO; o PC compara com a lista privada. Sem vencedor claro, o ack volta
`ambiguous`/`not_found` com até 3 nomes e a Alexa pergunta "qual deles?" (aceita "o segundo", o nome ou "sim").

Pareamento: o Setup gera `deviceId`, chave de cifra, chave de assinatura e um código de 6 dígitos (15 min). O PC cifra
`{deviceId, chaves}` com a chave pública X25519 da skill (embutida no agente) e publica *retained* em
`ivy/pair/<sha256(código)>`. "Parear <código>" → a Lambda decifra e pede confirmação ao PC; a bandeja pergunta
"Parear com esta Alexa? Número NN" (a Alexa fala o NN) e só o Sim assinado pelo PC grava o cadastro. Desparear = desinstalar.

## Regras inegociáveis

- **Lista fechada.** Nenhum texto vindo da Alexa chega a `exec`, `spawn`, `cmd.exe` ou `powershell.exe`.
  Só `execFile` **sem** `shell`, com executável absoluto e `args` fixos de `actions.json`. Placeholder
  permitido apenas como elemento inteiro (`"{minutos}"`) para params **inteiros** declarados e validados.
- **Texto da Alexa (tipo `text`) só em dois usos:** (1) pesquisa: vira só o `q=` CODIFICADO de
  `https://www.google.com/search`; (2) nome de programa: só é COMPARADO com a lista privada, e o que executa é
  o `abrirCom`/`processos` da lista; (3) pergunta/ordem ao Claude Code: SÓ pelo STDIN do `claude.exe`, com
  argumentos fixos de `agent/src/claude/claudeCli.js` (e PIN válido para ordens). Texto nunca vai para argumentos
  de executável nem para o input-helper. Fala do PC (speak.ps1) também recebe texto só pelo stdin.
- **Processos se identificam por pasta + exe**, nunca só pelo nome (`claude.exe` do app ≠ do Claude Code).
- **Mensagens:** **`v:3`** = cifra AES-GCM com a chave do PC + assinatura (HMAC-SHA256 sobre JSON canônico), validade de
  30 s, `requestId` único (anti-replay). Params inteiros ou texto ≤ 200 sem caracteres de controle; ack com
  `ambiguous`/`not_found` + `choices` ≤ 3 × 60. O `ack` também é cifrado e assinado. O broker (senha MQTT comum,
  embutida no Setup) vê só tráfego cifrado. Mudança incompatível → `v:4` e deploy de skill + agente no MESMO dia.
- **Atualização:** só manifesto assinado pela chave do dono (Ed25519). A chave privada de release fica em
  `%USERPROFILE%\.ivy-release\` no PC do dono, nunca no Git.
- **Catálogo em duas partes sincronizadas:** `lambda/catalog/skill-catalog.json` (público, sem executáveis)
  e `actions.json` local (executáveis). Todo id novo entra primeiro no catálogo público, depois
  `npm run catalog:sync` em `lambda/`, depois no `actions.json`. Testes quebram se divergirem.
- **LGPD:** a Lambda e o broker nunca recebem nome de usuário, caminhos ou saída de comando. A skill guarda só
  `sha256(userId)` e as chaves do PC; o dono opera a skill (ver `PRIVACY.md`). Lambda loga
  só `actionId`, `requestId` e código de resultado. Nunca logar `requestEnvelope`, `userId` bruto, texto de pesquisa,
  nome falado de programa, as opções do "qual deles?", o PIN, a pergunta/ordem nem a resposta do Claude (esses só
  trafegam cifrados). Voice ID: a Lambda só loga o HASH do personId. Log do agente é local
  e mascara `C:\Users\<nome>` e o nome do usuário (bandeja → "Copiar log" entrega o log já mascarado).
- **Lista de programas e preferências** (`%LOCALAPPDATA%\Ivy\`) são privadas: nunca no Git (o repositório
  é PÚBLICO). O deploy NÃO as usa: o modelo de voz leva só os verbos padrão.
- **Segredos:** nada no Git. Lambda: `config/secrets.json` no S3 da skill (chave X25519 da skill, senha MQTT). Agente:
  `%ProgramData%\Ivy\config.json` com ACL restrita. Modelos: `*.example.json`.
- **Erros:** a Alexa só fala as frases de `lambda/speech.js`; sem stack trace. O agente nunca cai por
  mensagem ruim — registra e ignora.

## Convenções

- CommonJS, 4 espaços, aspas simples, nomes descritivos em inglês no código; textos para o usuário em pt-BR.
- Testes com `node:test` (`npm test` em `lambda/` e em `agent/`). Sem dependências de teste externas.
- Conventional Commits (`feat:`, `fix:`, `sec:`, `test:`, `docs:`, `chore:`, `refactor:`). Push só com autorização.
- Nome de chamada: único para todos, "a ivy", versionado em `interactionModels/custom/pt-BR.json`; só o dono troca
  (`preferencias.json` + deploy). Quem quiser outro nome usa Rotina da Alexa. Se a Amazon recusar "a ivy": parar e perguntar.
- Bandeja: "Atualizar" e "Publicar skill…" só aparecem com o repositório local no PC (só o dono). Todos têm "Copiar log".
- Setup: Inno Setup, autoassinado só nas atualizações (Windows mostra "Fornecedor desconhecido" na 1ª instalação).
  Release = pré-lançamento no GitHub (`yagoriccomi/ivy-alexa-pc`), publicada pelo dono com `scripts/release.ps1`.
- Deploy da skill: `scripts/deploy.ps1` (ver `docs/DEPLOY.md`). Avisar o dono antes; o login do ASK CLI é dele.
- Skill única / Casa Inteligente: CANCELADA pelo dono (2026-10-04). Branch `feature/skill-unica-casa-inteligente` arquivada.
- Jira: não utilizado neste projeto (decisão do dono).
