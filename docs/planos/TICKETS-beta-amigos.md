# TICKETS — beta-amigos

Plano: `docs/planos/PLANO-beta-amigos.md`. Decisões: `answers/2026_12_18 beta-amigos 001.md`, `002.md`, `003.md`.
Branch de integração: `feature/beta-amigos`. Só o coordenador grava `Status`.

Nomes fixos (valem para todos os tickets):
- Produto: **Ivy**. Nome de chamada: **"a ivy"**. Repositório: `yagoriccomi/ivy-alexa-pc`.
- Pasta do app: `%LOCALAPPDATA%\Programs\Ivy`. Dados do usuário: `%LOCALAPPDATA%\Ivy`. Config protegida: `%ProgramData%\Ivy`.
- Bundle: `ivy.cjs`. Tarefas agendadas: pasta `\Ivy\`. Prefixo de tópico MQTT: `ivy`.

---

## T0 — Rebranding para Ivy
Status: ready-for-agent · Nível: medio · Blocked by: —
- Todo texto para o usuário, nome de arquivo, pasta, tarefa agendada, constante e teste que diz "O Monstro"/"o monstro"/`OMonstro`/`o-monstro` passa a Ivy (nomes fixos acima).
- Nome de chamada versionado no modelo de voz: "a ivy". Frases de ajuda e de `speech.js` falam "a Ivy".
- Fora: `lambda/protocol/` (T1), `README.md`, `docs/`, `CLAUDE.md` (T6), migração de pastas antigas (T3).
- Pronto: `npm test` verde em `lambda/` e `agent/`; `grep -ri "monstro"` fora das exceções vazio.

## T1 — Protocolo v3 com cifra por PC e pareamento
Status: ready-for-agent · Nível: alto · Blocked by: —
- Cada PC tem chave própria de cifra e de assinatura. Comando e ack vão cifrados (ninguém que vê o broker lê o conteúdo) e assinados; validade de 30 s e anti-replay seguem.
- Pareamento: o PC publica, retido, num tópico aleatório, os dados de pareamento cifrados para a chave pública da skill (só a skill lê). Os dados trazem o código de 6 dígitos, o `deviceId` e as chaves do PC. A skill acha o pareamento pelo código, sem que quem vê o broker consiga descobrir o código.
- Confirmação: a skill manda ao PC um número de confirmação de 2 dígitos que a Alexa também fala; o PC só responde "confirmado" (assinado) depois do Sim na bandeja.
- Chave pública da skill versionada no protocolo; script para o dono gerar o par de chaves (privada só fora do Git).
- Pronto: testes do protocolo (cifra, adulteração, replay, validade, pareamento, confirmação) verdes.

## T2 — Skill: cadastro de PCs, parear e roteamento por conta
Status: ready-for-agent · Nível: alto · Blocked by: T0, T1
- A skill guarda, no próprio armazenamento, o PC de cada conta (identificada só pelo hash). Conta sem PC ouve como parear.
- Frase "parear <código>": acha o pareamento, manda a confirmação ao PC, fala o número e espera "pronto"; grava o PC só com a confirmação assinada. Parear de novo substitui o PC anterior.
- Lista de contas permitidas deixa de existir. Voice ID segue opcional.
- Só verbos padrão; o deploy deixa de aplicar verbos e nome de chamada privados.
- LGPD: nada novo no log além de códigos.
- Pronto: testes da skill verdes, incluindo conta sem PC, código errado, confirmação ausente e substituição.

## T3 — Agente: instalação na pasta do usuário, pareamento e bandeja
Status: ready-for-agent · Nível: alto · Blocked by: T0, T1
- Instala em pasta do usuário; admin só para registrar as tarefas. Broker vem embutido no pacote (senha comum); nada de perguntas de broker na instalação.
- Gera chaves e `deviceId`; mostra o código de pareamento; bandeja tem "Mostrar código de pareamento", confirmação "Parear com esta Alexa? Número NN" e balão "Pareado".
- Claude Code desligado por padrão; bandeja liga/desliga.
- "Copiar log" na bandeja (log já mascarado, últimas linhas, para a área de transferência).
- "Atualizar" e "Publicar skill" só aparecem com o repositório no PC.
- Migração: remove a instalação antiga do Program Files e as tarefas antigas; copia lista de programas, preferências e PIN das pastas antigas.
- Tarefa do núcleo também repete a cada 5 min se não estiver rodando (volta sozinha depois de atualizar).
- Pronto: testes do agente verdes; instalação real numa pasta de teste.

## T4 — Agente: auto atualização
Status: ready-for-agent · Nível: medio · Blocked by: —
- Módulo novo, sem ligar no `main.js` (o coordenador liga depois).
- Ao ligar: consulta as releases do repositório (inclui pré-lançamento), escolhe a maior versão acima da atual, baixa `manifest.json` + `manifest.sig`, confere a assinatura Ed25519 com a chave pública embutida, baixa o Setup e confere o `sha256` do manifesto. Tudo certo: roda o Setup silencioso em modo de atualização e encerra. Qualquer falha: mantém a versão atual e registra.
- Sem dependência nova. HTTPS só para `api.github.com` e `github.com`/`objects.githubusercontent.com`.
- Pronto: testes com rede falsa (versão igual, maior, assinatura errada, hash errado, falha de rede).

## T5 — Release: Setup e publicação
Status: ready-for-agent · Nível: medio · Blocked by: T0
- Script do Inno Setup: instala na pasta do usuário, desinstalar em "Aplicativos", chama o assistente do agente; modo de atualização silencioso sem admin.
- Comando único no PC do dono: testes → pacote → Setup → manifesto assinado (chave privada fora do Git) → release em pré-lançamento no GitHub, em **rascunho** até o dono publicar. Lembra de enviar o Setup como falso positivo à Microsoft e à Kaspersky.
- Gerador do par de chaves de assinatura de release.
- Pronto: teste do gerador/assinador de manifesto; Setup gerado localmente.

## T6 — Documentação
Status: ready-for-agent · Nível: medio · Blocked by: T0
- README para amigos: o que é, convite do beta, baixar e instalar (aviso "Fornecedor desconhecido" e antivírus), parear, frases, Rotina para outro nome, Claude Code opcional, "Copiar log" para pedir ajuda, desinstalar.
- `PRIVACY.md` (contato yago.riccomi.s@gmail.com), `docs/DEPLOY.md` (fluxo novo do dono), `CLAUDE.md` (regras novas: v3, cadastro de PCs, pastas, atualização), descrição do GitHub proposta.
- Pronto: leitura; nenhum caminho ou frase contradiz o código.

## T7 — Integração e entrega
Status: ready-for-agent · Nível: coordenador · Blocked by: T1–T6
- Ligar a atualização no núcleo, bateria completa, verificação, chaves geradas no PC do dono, Setup e manifesto prontos, PR em rascunho local.
- Com o "sim" do dono: push, PR, renomear repositório, deploy da skill, publicar release.
