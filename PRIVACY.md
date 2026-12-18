# Política de privacidade — Ivy

Última atualização: 2026-12-18

A Ivy é uma skill da Alexa (em beta, por convite) mais um programa para Windows que executa, no seu PC, ações de uma lista fechada. Esta política diz o que é tratado e por quem.

## Quem opera

O dono do projeto, Yago Riccomi, opera a skill (código na Alexa-hosted, armazenamento da skill e conta do broker). Contato: yago.riccomi.s@gmail.com.

## O que a skill guarda

- O **hash** do identificador da sua conta Amazon (não o identificador em si).
- As **chaves do seu PC** (identificador do PC e chaves de cifra e assinatura), geradas no pareamento.

Como o dono opera o armazenamento, ele tem acesso técnico a esses dados. Eles servem só para ligar a sua conta ao seu PC.

## O que a skill NÃO guarda

Falas, nomes de programas, pesquisas, perguntas ou ordens ao Claude Code, PIN e respostas. Esses conteúdos passam em memória e não são gravados.

## Broker (HiveMQ Cloud)

As mensagens entre a skill e o seu PC passam por um broker MQTT (HiveMQ Cloud). Ele vê só tráfego cifrado e assinado: não consegue ler nem forjar o conteúdo.

## Logs

- **Lambda:** só `actionId`, `requestId` e códigos de resultado. Nunca o conteúdo das falas nem identificadores de conta.
- **Seu PC:** o log é local, com nome de usuário e caminhos mascarados. Só sai do PC se você usar "Copiar log" e enviar.

## Seus direitos

Para remover seus dados (hash da conta e chaves do PC), desinstale a Ivy (Configurações → Aplicativos) e peça a exclusão pelo e-mail acima. Também é possível pedir informação sobre os dados tratados, nos termos da LGPD.

## Terceiros

Amazon (Alexa e hospedagem da skill), HiveMQ (broker) e GitHub (download e atualizações do programa) têm suas próprias políticas.
