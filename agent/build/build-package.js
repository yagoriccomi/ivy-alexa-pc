'use strict';
/*
 * Gera a pasta de instalação agent/dist/Ivy/:
 *   Instalar Ivy.cmd      dois cliques para instalar
 *   app/node.exe                Node.js OFICIAL, sem nenhuma alteração (assinatura da OpenJS Foundation)
 *   app/ivy.cjs           agente empacotado pelo esbuild (inclui protocolo e catálogo da skill)
 *   app/tray.ps1, app/actions.example.json
 *
 * Por que não um .exe único: injetar o código no node.exe invalida a assinatura digital e antivírus
 * (ex.: Kaspersky) bloqueiam o resultado. O Node oficial assinado é reconhecido como confiável.
 */
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const { loadBrokerConfig, loadSkillPublicKey } = require('../src/install/secretsFactory');
const { DEV_BROKER_FILE, DEV_SKILL_KEY_FILE, DEV_RELEASE_KEY_FILE } = require('../src/config/packageConfig');

const AGENT_DIR = path.resolve(__dirname, '..');
const PACKAGE_DIR = path.join(AGENT_DIR, 'dist', 'Ivy');
const APP_DIR = path.join(PACKAGE_DIR, 'app');
const INSTALLER_SCRIPT = path.join(PACKAGE_DIR, 'Instalar Ivy.cmd');
const MIN_NODE_MAJOR = 22;
const EXPECTED_SIGNER = 'OpenJS Foundation';
const UTF8_BOM = '\uFEFF';
const POWERSHELL_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const INSTALLER_SCRIPT_CONTENT = [
    '@echo off',
    'rem Instalador da Ivy: roda o agente com o Node.js oficial (assinado) que acompanha esta pasta.',
    '"%~dp0app\\node.exe" "%~dp0app\\ivy.cjs" --instalar',
    'if errorlevel 1 pause',
    '',
].join('\r\n');

/** Garante que vamos distribuir o node.exe original, com assinatura válida da OpenJS Foundation. */
function assertOfficialNodeRuntime(nodePath) {
    const command = `$s = Get-AuthenticodeSignature -LiteralPath '${nodePath.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`;
    const [status, subject = ''] = childProcess.execFileSync(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8' })
        .trim().split('|');
    if (status !== 'Valid' || !subject.includes(EXPECTED_SIGNER)) {
        throw new Error(`o node.exe em uso não tem assinatura válida da ${EXPECTED_SIGNER} (${status}). Instale o Node.js oficial.`);
    }
}

async function main() {
    const nodeMajor = Number(process.versions.node.split('.')[0]);
    if (nodeMajor < MIN_NODE_MAJOR) throw new Error(`Node ${MIN_NODE_MAJOR}+ necessário`);
    assertOfficialNodeRuntime(process.execPath);

    // Broker comum (gitignored; modelo broker.example.json) e chave pública da skill vão DENTRO do bundle.
    const broker = loadBrokerConfig(DEV_BROKER_FILE);
    const skillPublicKey = loadSkillPublicKey(DEV_SKILL_KEY_FILE);
    fs.rmSync(PACKAGE_DIR, { recursive: true, force: true });
    fs.mkdirSync(APP_DIR, { recursive: true });

    console.log('1/3 empacotando o agente…');
    await esbuild.build({
        entryPoints: [path.join(AGENT_DIR, 'src', 'main.js')],
        bundle: true,
        platform: 'node',
        target: `node${nodeMajor}`,
        format: 'cjs',
        outfile: path.join(APP_DIR, 'ivy.cjs'),
        external: ['bufferutil', 'utf-8-validate'],
        // O agente instalado precisa saber onde está o repositório para "Publicar atualização".
        define: {
            'process.env.IVY_REPO_DIR': JSON.stringify(path.resolve(AGENT_DIR, '..')),
            'process.env.IVY_EMBEDDED_BROKER': JSON.stringify(JSON.stringify(broker)),
            'process.env.IVY_EMBEDDED_SKILL_PUBLIC_KEY': JSON.stringify(skillPublicKey),
            'process.env.IVY_EMBEDDED_RELEASE_PUBLIC_KEY': JSON.stringify(fs.readFileSync(DEV_RELEASE_KEY_FILE, 'utf8')),
        },
        legalComments: 'none',
        logLevel: 'warning',
    });

    console.log('2/3 copiando o Node.js oficial e os arquivos de apoio…');
    fs.copyFileSync(process.execPath, path.join(APP_DIR, 'node.exe'));
    for (const script of ['tray.ps1', 'input-helper.ps1', 'scan-programs.ps1', 'speak.ps1']) {
        const content = fs.readFileSync(path.join(AGENT_DIR, 'src', 'desktop', script), 'utf8');
        fs.writeFileSync(path.join(APP_DIR, script), content.startsWith(UTF8_BOM) ? content : `${UTF8_BOM}${content}`);
    }
    fs.copyFileSync(path.join(AGENT_DIR, 'config', 'actions.example.json'), path.join(APP_DIR, 'actions.example.json'));
    fs.cpSync(path.join(AGENT_DIR, 'src', 'desktop', 'icones'), path.join(APP_DIR, 'icones'), { recursive: true });

    console.log('3/3 criando o atalho de instalação…');
    fs.writeFileSync(INSTALLER_SCRIPT, INSTALLER_SCRIPT_CONTENT);

    console.log(`\nPronto: ${PACKAGE_DIR}`);
    console.log('Para instalar: dois cliques em "Instalar Ivy.cmd".');
}

main().catch((error) => {
    console.error(`Falha ao gerar o pacote: ${error.message}`);
    process.exitCode = 1;
});
