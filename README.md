# Ivy — Alexa → seu PC Windows

"Alexa, pede para a **Ivy** abrir a Netflix." → o PC abre a Netflix e a Alexa responde **"Feito."**

A Ivy é um programa para Windows que deixa a sua Alexa comandar o seu PC. A Alexa **nunca** manda comandos livres:
só o identificador de uma ação de uma lista fechada, que o programa executa no seu computador.

Projeto em **beta por convite**: a skill da Alexa é do dono do projeto (Yago) e só funciona para quem ele convidar.

## Comece aqui

1. **Peça o convite.** Mande ao Yago o e-mail da sua conta Amazon (a da sua Alexa). Aceite o convite de beta que chegar por e-mail e ative a skill **Ivy** no app Alexa.
2. **Baixe o instalador.** Em [Releases](https://github.com/yagoriccomi/ivy-alexa-pc/releases), baixe `Ivy-Setup-<versão>.exe`. As versões são pré-lançamentos.
3. **Instale.** Dê dois cliques. O Windows vai mostrar "Fornecedor desconhecido" (SmartScreen): clique em **Mais informações → Executar assim mesmo**. O instalador pede administrador uma vez e instala na sua pasta de usuário (`%LOCALAPPDATA%\Programs\Ivy`).
4. **Anote o código.** No fim da instalação aparece um código de 6 dígitos, válido por 15 minutos.
5. **Pareie.** Diga: **"Alexa, pede para a Ivy parear 123456"** (com o seu código). A Alexa fala um número de 2 dígitos e a bandeja do Windows pergunta **"Parear com esta Alexa? Número NN"**. Confira o número, clique **Sim** e, em até 30 segundos, diga **"pronto"** para a Alexa.

Pronto: a sua conta Alexa comanda só o seu PC. A Ivy se atualiza sozinha ao ligar o PC (só aceita atualização assinada pelo dono).

## O que dá para pedir

Todas as frases começam com "Alexa, pede para a Ivy …".

| Frase | Observação |
|---|---|
| abrir a Netflix · pesquisar receita de bolo | abre o navegador |
| bloquear a tela | precisa de alguém logado no Windows |
| pausar · mudo · tela cheia · sair da tela cheia · pular anúncio | mídia, precisa de alguém logado |
| aumentar o volume em 10 · abaixar o volume | |
| avançar 30 segundos · voltar 2 minutos | padrão: 10 s |
| abrir o Steam · fechar o Deadlock · destravar o Chrome | programas do seu menu Iniciar e jogos da Steam; se houver dúvida, a Alexa pergunta "qual deles?" |
| desligar o computador em 30 minutos · cancelar o desligamento | pede confirmação |
| reiniciar o computador | pede confirmação |

Lista completa e sinônimos: [lambda/catalog/skill-catalog.json](lambda/catalog/skill-catalog.json).

**Outro nome de chamada?** O nome é sempre "a Ivy". Para chamar de outro jeito, crie uma **Rotina** no app Alexa: quando você disser "Alexa, computador", a ação personalizada é "pede para a Ivy …".

## Claude Code (opcional)

Vem **desligado**. Se você tem o Claude Code instalado e logado, ligue em bandeja → Claude Code e defina um PIN de 6 dígitos. Depois dá para fazer perguntas ("pede para a Ivy perguntar ao Claude …") e dar ordens em projetos seus (exigem o PIN: sessão de 3 h; 5 erros bloqueiam por 15 min).

## Problemas comuns

- **Aviso do Windows ao instalar** ("Fornecedor desconhecido"): esperado, o instalador não tem certificado pago. Use **Mais informações → Executar assim mesmo**.
- **Antivírus alertou:** é falso positivo (o programa conecta à internet e usa tarefas de inicialização). O dono envia cada versão às fabricantes. Se bloquear, crie uma exclusão para `%LOCALAPPDATA%\Programs\Ivy`.
- **A Alexa diz que o PC ainda não está pareado:** refaça o passo 5. O código vale 15 min; se venceu, reinicie a Ivy para gerar outro.
- **"Não consegui executar essa ação":** confira se o PC está ligado, com a Ivy na bandeja e sem estar pausada.
- **Precisa de ajuda:** bandeja → **Copiar log** e cole no WhatsApp para o Yago. O log já esconde seu nome de usuário e fica só no seu PC até você enviar.

## Desinstalar

Configurações → Aplicativos → **Ivy** → Desinstalar. Isso também desfaz o pareamento. Parear de novo em outro PC substitui o anterior.

## Segurança e privacidade

Comandos e respostas viajam cifrados e assinados por PC; a lista de ações é fechada e nada que a Alexa ouve vira comando de terminal. A skill guarda só o hash da sua conta Amazon e as chaves do seu PC. Detalhes em [PRIVACY.md](PRIVACY.md).

## Para desenvolvedores

- Arquitetura e regras do projeto: [CLAUDE.md](CLAUDE.md) · auditoria: [REVIEW.md](REVIEW.md).
- Deploy da skill e release do instalador: [docs/DEPLOY.md](docs/DEPLOY.md).
- Testes: `cd lambda && npm test` e `cd agent && npm test`.
- Licença: GPL-3.0 ([LICENSE](LICENSE)).
