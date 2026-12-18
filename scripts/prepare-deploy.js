'use strict';
/*
 * Prepara a cópia local da skill Alexa-hosted (clone do repositório da Amazon) para o deploy:
 *   1. espelha lambda/ do repositório (sem node_modules e sem testes);
 *   2. gera o modelo de voz com os verbos PADRÃO do catálogo e o nome de chamada fixo "a ivy".
 * A skill é uma só para todos (beta com amigos): nada privado do dono entra no deploy.
 *
 * Uso: node scripts/prepare-deploy.js --clone <pasta do clone>
 */
const fs = require('fs');
const path = require('path');

const REPO_DIR = path.resolve(__dirname, '..');
const LAMBDA_DIR = path.join(REPO_DIR, 'lambda');
const MODEL_FILE = path.join(REPO_DIR, 'interactionModels', 'custom', 'pt-BR.json');
const SKIPPED_ENTRIES = new Set(['node_modules', 'test', '.ask', '.git']);
const INVOCATION_NAME = 'a ivy';

function parseArgs(argv) {
    const args = {};
    for (let index = 0; index < argv.length; index += 2) args[argv[index].replace(/^--/, '')] = argv[index + 1];
    return args;
}

function readJson(filePath) {
    if (!filePath || !fs.existsSync(filePath)) return undefined;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^﻿/, ''));
}

function writeJson(filePath, value, indent) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(value, null, indent)}\n`);
}

/** Espelha src em dst, preservando node_modules do destino (o builder da Amazon instala de novo de qualquer forma). */
function mirrorDirectory(source, target) {
    fs.mkdirSync(target, { recursive: true });
    for (const entry of fs.readdirSync(target)) {
        if (entry !== 'node_modules') fs.rmSync(path.join(target, entry), { recursive: true, force: true });
    }
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
        if (SKIPPED_ENTRIES.has(entry.name)) continue;
        fs.cpSync(path.join(source, entry.name), path.join(target, entry.name), { recursive: true });
    }
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    if (!args.clone || !fs.existsSync(args.clone)) throw new Error('informe --clone com a pasta do clone da skill (ask init)');
    const cloneLambda = path.join(args.clone, 'lambda');
    mirrorDirectory(LAMBDA_DIR, cloneLambda);

    const { buildCatalog } = require(path.join(LAMBDA_DIR, 'domain', 'catalog'));
    const { syncModel } = require(path.join(LAMBDA_DIR, 'scripts', 'sync-catalog'));
    const catalogSource = readJson(path.join(cloneLambda, 'catalog', 'skill-catalog.json'));
    const model = syncModel(readJson(MODEL_FILE), buildCatalog(catalogSource));
    model.interactionModel.languageModel.invocationName = INVOCATION_NAME;
    writeJson(path.join(args.clone, 'skill-package', 'interactionModels', 'custom', 'pt-BR.json'), model, 2);

    console.log(`Código da skill copiado. Nome de chamada: "${INVOCATION_NAME}".`);
}

if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(`Falha ao preparar o deploy: ${error.message}`);
        process.exitCode = 1;
    }
}

module.exports = { mirrorDirectory };
