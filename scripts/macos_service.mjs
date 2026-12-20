#!/usr/bin/env node
/**
 * Portable macOS LaunchAgent installer / uninstaller for X Reply Copilot.
 * Keeps `http://127.0.0.1:4310` alive across terminal/IDE restarts and reboots.
 *
 * Usage:
 *   npm run install:macos
 *   npm run uninstall:macos
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const LABEL = 'com.xreplycopilot.server';
const HOME = os.homedir();
const AGENTS_DIR = path.join(HOME, 'Library', 'LaunchAgents');
const PLIST_PATH = path.join(AGENTS_DIR, `${LABEL}.plist`);
const LOG_OUT = path.join(os.tmpdir(), 'x_reply_copilot_4310.log');
const LOG_ERR = path.join(os.tmpdir(), 'x_reply_copilot_4310.err.log');

function xmlEscape(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildRuntimePath() {
  const dirs = [
    path.dirname(process.execPath),
    path.join(HOME, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
    ...String(process.env.PATH || '').split(path.delimiter).filter(Boolean),
  ];
  return Array.from(new Set(dirs.filter(Boolean))).join(':');
}

function getUid() {
  return typeof process.getuid === 'function' ? process.getuid() : '';
}

function runLaunchctl(args, ignoreError = false) {
  try {
    return execFileSync('launchctl', args, { stdio: 'pipe', encoding: 'utf8' });
  } catch (err) {
    if (ignoreError) return '';
    throw new Error(`launchctl ${args.join(' ')} failed: ${err.stderr || err.message}`);
  }
}

function installService() {
  if (process.platform !== 'darwin') {
    console.error('This helper is for macOS only. On Linux/Windows, run `npm start` or use systemd/pm2.');
    process.exit(1);
  }
  fs.mkdirSync(AGENTS_DIR, { recursive: true });
  const serverPath = path.join(ROOT, 'server.mjs');
  const runtimePath = buildRuntimePath();

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(LABEL)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(process.execPath)}</string>
    <string>${xmlEscape(serverPath)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(ROOT)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${xmlEscape(HOME)}</string>
    <key>PATH</key>
    <string>${xmlEscape(runtimePath)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(LOG_OUT)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(LOG_ERR)}</string>
</dict>
</plist>
`;

  fs.writeFileSync(PLIST_PATH, plist, 'utf8');
  const uid = getUid();
  runLaunchctl(['bootout', `gui/${uid}/${LABEL}`], true);
  runLaunchctl(['bootstrap', `gui/${uid}`, PLIST_PATH]);
  console.log(`✅ Installed & started macOS LaunchAgent: ${LABEL}`);
  console.log(`   Plist: ${PLIST_PATH}`);
  console.log(`   Logs : ${LOG_OUT} / ${LOG_ERR}`);
  console.log('   URL  : http://127.0.0.1:4310/health');
}

function uninstallService() {
  if (process.platform !== 'darwin') {
    console.error('This helper is for macOS only.');
    process.exit(1);
  }
  const uid = getUid();
  runLaunchctl(['bootout', `gui/${uid}/${LABEL}`], true);
  if (fs.existsSync(PLIST_PATH)) {
    fs.rmSync(PLIST_PATH, { force: true });
  }
  console.log(`✅ Stopped & removed macOS LaunchAgent: ${LABEL}`);
}

const cmd = process.argv[2] || 'install';
if (cmd === 'install') {
  installService();
} else if (cmd === 'uninstall') {
  uninstallService();
} else {
  console.error('Usage: node scripts/macos_service.mjs <install|uninstall>');
  process.exit(1);
}
