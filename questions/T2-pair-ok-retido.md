# T2 — pair_ok precisa ser retido (contrato skill x agente)

Origem: fatia T2 (skill), 2026-12-18. Afeta T3 (agente).

## Contexto
A Alexa encerra cada pedido em ~8 s. O pareamento ficou em dois turnos:
1. "parear 123456": a skill acha o pedido, manda `pair_confirm` e fala "Confira no computador o número NN, clique em Sim e depois diga pronto." (microfone aberto).
2. "pronto": a skill conecta de novo e espera o `pair_ok` em `ivy/<deviceId>/ack` por até 5 s.

O dono clica Sim ANTES de dizer "pronto". Se o PC publicar `pair_ok` sem `retain`, a mensagem se perde (a skill não está conectada entre os turnos).

## Pergunta
Como o PC entrega o `pair_ok`?

- **A (recomendada):** PC publica `pair_ok` com `retain: true` no ackTopic. A skill lê, grava e apaga o retido (payload vazio). Validade do pair_ok segue 30 s: o dono tem 30 s entre o Sim e o "pronto".
- B: PC republica `pair_ok` a cada 2 s por 30 s depois do Sim. Sem retido; mais tráfego.
- C: um turno só com resposta progressiva da Alexa (fala o número e espera ~6 s). Pouco tempo para ler e clicar.

A skill (T2) foi feita para A, e também aceita B (espera ao vivo de até 5 s).

Resposta: A (answers/2026_12_18 beta-amigos 004.md)
