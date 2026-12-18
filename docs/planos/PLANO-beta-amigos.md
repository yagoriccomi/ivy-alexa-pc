# PLANO DE EXECUÇÃO — beta-amigos

| Campo | Valor |
|---|---|
| **Tarefa** | `beta-amigos` |
| **Origem** | conversa com o dono, 2026-12-18 |
| **Tipo** | História (várias frentes, mudança de protocolo) |
| **Decisões** | `answers/2026_12_18 beta-amigos 001.md`, `002.md`, `003.md` |
| **Branch** | `feature/beta-amigos` |
| **Alcance** | até a release publicada; merge, deploy da skill e publicação da release pedem o "sim" do dono |

## 1. Enunciado

- **Problema:** hoje O Monstro serve um dono e um PC. No beta, o projeto passa a se chamar **Ivy**. O dono quer que amigos baixem e testem.
- **Resultado esperado:**
  1. O amigo aceita o convite de beta da skill do dono, baixa o `Setup.exe` da release do GitHub e instala.
  2. O instalador mostra um código de 6 dígitos. O amigo diz "Alexa, pede para a Ivy parear 123456". A bandeja do PC pergunta "Parear com esta Alexa?" e ele clica Sim. A partir daí, a conta Alexa dele comanda só o PC dele.
  3. A cada vez que o agente liga, ele confere se há release nova. Se houver, baixa, confere a assinatura do dono e se atualiza sozinho.
  4. O README explica tudo isso para quem chega de fora, inclusive o aviso de "Fornecedor desconhecido" do Windows e o uso de Rotina da Alexa para ter outro nome de chamada.
- **Como validar:** `npm test` em `lambda/` e `agent/`; instalação limpa numa conta Windows de teste; pareamento real; atualização de uma versão beta para a seguinte.

## 2. Escopo e escopo negativo

**Faz:**
- Uma skill única, com o mapeamento de cada conta Alexa para o PC dela. O PC do dono também passa a ser pareado.
- Protocolo `v:3`: o comando e o ack vão cifrados com a chave de cada PC. Continuam assinados, com validade de 30 s e anti-replay.
- Uma senha MQTT comum para todos os PCs, embutida no Setup.
- O Claude Code vem desligado por padrão. O amigo liga pela bandeja e define o PIN.
- Instalação na pasta do usuário. O Setup é feito com Inno Setup e o desinstalador aparece em "Aplicativos".
- Auto atualização ao ligar o agente, só com o manifesto assinado pela chave do dono.
- Um comando no PC do dono que testa, monta, assina e publica a release.
- Rebranding completo para **Ivy**: nome de chamada "a ivy", textos, Setup, bandeja, pastas internas (`Ivy` em AppData/ProgramData), tópicos do broker e repositório `ivy-alexa-pc`. O Setup migra lista de programas, preferências e PIN da pasta antiga e remove a instalação antiga do Program Files.
- Só os verbos padrão no modelo de voz (o deploy deixa de aplicar os verbos privados do dono).
- Item "Copiar log" na bandeja (log já mascarado), para o amigo mandar no WhatsApp.
- Os itens "Atualizar" e "Publicar skill…" do menu só aparecem quando o repositório existe no PC.
- README, `docs/DEPLOY.md`, `CLAUDE.md`, descrição do GitHub e uma política de privacidade (exigida pelo beta da Alexa).

**Não faz:**
- Assinatura Authenticode do Setup reconhecida pelo Windows. Fica o aviso na primeira instalação.
- Credencial MQTT por amigo nem broker próprio.
- Frase "desparear": basta desinstalar; parear de novo substitui o PC anterior.
- Nome de chamada por amigo. Quem quiser outro nome usa uma Rotina da Alexa.
- Publicação da skill na loja: fica só no beta, por convite.

## 3. Desenho

### 3.1 Pareamento
- Na instalação, o agente gera `deviceId`, uma chave de cifra e uma chave de assinatura, além de um código de 6 dígitos válido por 15 min.
- A skill tem um par de chaves X25519. A chave pública vai versionada e embutida no agente; a privada fica no `secrets.json` do S3.
- O PC cifra `{deviceId, chaves}` com a chave pública da skill. Ele publica o resultado *retained* em `omonstro/pair/<sha256(código)>`.
- A Lambda recebe "parear 123456", lê esse tópico e decifra. Ela grava `devices/<sha256(userId)>.json` no S3 da skill e limpa o tópico.
- Em seguida, a Lambda manda um comando `pareado` ao PC, e a bandeja mostra "Pareado com a sua Alexa".
- Um código já usado ou vencido é recusado. Parear de novo substitui o PC anterior daquela conta.
- **Confirmação no PC:** antes de gravar, a Lambda manda ao PC um pedido de confirmação; a bandeja pergunta "Parear com esta Alexa?" e só o "Sim" assinado pelo PC conclui. Isso fecha o risco de alguém que vê o broker se adiantar com o mesmo código.

### 3.2 Roteamento
- A Lambda descobre o PC pelo `sha256(userId)`. Conta sem PC pareado ouve a frase de "ainda não pareado", com a instrução de parear.
- `allowedUserIdHashes` deixa de existir. O Voice ID continua opcional, por PC.

### 3.3 Atualização
- A release traz `manifest.json` (versão + `sha256` de cada arquivo) e `manifest.sig` (Ed25519). A chave pública vai versionada e embutida no agente; a privada fica só no PC do dono.
- Ao ligar, o agente consulta a última release do GitHub. Versão maior e assinatura válida: ele baixa, confere cada `sha256` e troca os arquivos. Depois reinicia o núcleo e a bandeja.
- Se qualquer passo falhar, ele mantém a versão atual e registra no log local.

### 3.4 LGPD
- A Lambda continua logando só `actionId`, `requestId` e códigos. O S3 guarda apenas o hash da conta e as chaves do PC.
- O README avisa os amigos de que o dono opera a skill e tem as chaves. Isso entra na política de privacidade.

## 4. Premissas

| # | Premissa | Se errada |
|---|---|---|
| P1 | A Lambda Alexa-hosted pode gravar no próprio bucket S3 (`S3_PERSISTENCE_BUCKET`) | Usar o DynamoDB da Alexa-hosted |
| P2 | A tarefa S4U continua exigindo administrador só no registro; depois, roda da pasta do usuário | Setup pede admin também na atualização |
| P3 | Primeira release: `v2.0.0-beta.1`, marcada como pré-lançamento | Trocar a tag |
| P5 | A Amazon aceita o nome de chamada "a ivy" | Parar e perguntar ao dono |
| P4 | O beta da Alexa aceita o link do `PRIVACY.md` no GitHub como política de privacidade | Publicar a página em outro lugar |

## 5. Passos

| # | Frente | Mudança | Nível | Verificação |
|---|---|---|---|---|
| 1 | protocolo | `v:3` com cifra por PC; mensagens de pareamento | alto | testes |
| 2 | Lambda | cadastro de PCs no S3, intent de parear, roteamento por conta, frases novas, formato novo do `secrets.json` | alto | testes da skill |
| 3 | agente: instalação | pasta do usuário, geração das chaves, código de pareamento, Claude Code desligado, menu sem repositório | medio | testes + instalação limpa |
| 4 | agente: atualização | checagem ao ligar, manifesto assinado, troca e reinício | alto | testes com release falsa |
| 5 | release | script Inno Setup + `scripts/release.ps1` (testes → pacote → assinar → Setup → `gh release`) | medio | gerar a release em rascunho |
| 6 | docs | rebranding Ivy nos textos; README para amigos, `PRIVACY.md` (contato: yago.riccomi.s@gmail.com), `DEPLOY.md`, `CLAUDE.md`, descrição do GitHub | medio | leitura |
| 7 | entrega | PR, verificação, merge, renomear o repositório para `ivy-alexa-pc` (com "sim" do dono), deploy da skill, migração do PC do dono, release publicada | coordenador | pareamento real + atualização real |

Os passos 1 e 2 vêm antes do 3 e do 4. O 5 e o 6 andam em paralelo com o 4.

## 6. Passos manuais do dono
1. Instalar o Inno Setup (`winget install JRSoftware.InnoSetup`).
2. No console da Alexa: preencher a distribuição, apontar a política de privacidade e ligar o beta.
3. Convidar os amigos pelo e-mail da conta Amazon de cada um.
4. A cada release: enviar o Setup como falso positivo à Microsoft e à Kaspersky (o script lembra).
5. Deploy da skill (ASK CLI com o login do dono) e reinstalação no PC dele, seguida de um novo pareamento.

## 7. Riscos e rollback
- **Alguém enche o broker de lixo (DoS):** trocar a senha comum e publicar uma release nova.
- **Atualização quebrada:** a release seguinte corrige; se nem a checagem funcionar, o amigo reinstala pelo Setup.
- **Rollback:** `git revert` do merge e deploy da `main` anterior. Os PCs pareados precisam do Setup antigo.
