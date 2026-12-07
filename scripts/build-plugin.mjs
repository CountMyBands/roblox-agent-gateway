// Builds the gateway's one Studio plugin (src/features/rojo/plugin/) with
// the local Rojo: `rojo build plugin.project.json` into
// plugin/build/RobloxAgentGateway.rbxmx, then records the sources' hash and
// the built file's hash in plugin/build/build.json (a test checks the
// checked-in build matches its sources). Local only: no Studio, no network.
//
//   npm run build:plugin            (ROJO=<path> to use another rojo)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PLUGIN_BUILD, PLUGIN_BUILD_INFO, PLUGIN_PROJECT, configSpan, modelHash, sourceHash } from '../src/features/rojo/plugin/model.js';

const rojo = process.env.ROJO || 'rojo';
const version = execFileSync(rojo, ['--version'], { encoding: 'utf8', windowsHide: true }).trim();
fs.mkdirSync(path.dirname(PLUGIN_BUILD), { recursive: true });
const temp = `${PLUGIN_BUILD}.part.rbxmx`;
execFileSync(rojo, ['build', PLUGIN_PROJECT, '-o', temp], { stdio: 'inherit', windowsHide: true });
const xml = fs.readFileSync(temp, 'utf8');
configSpan(xml); // the install must find the one GatewayConfig module to write
fs.renameSync(temp, PLUGIN_BUILD);
const info = {
  file: path.basename(PLUGIN_BUILD),
  rojo: version,
  sourceSha256: sourceHash(),
  modelSha256: modelHash(fs.readFileSync(PLUGIN_BUILD, 'utf8')),
};
fs.writeFileSync(PLUGIN_BUILD_INFO, `${JSON.stringify(info, null, 2)}\n`, 'utf8');
console.log(`built ${PLUGIN_BUILD} (${Math.round(xml.length / 1024)} KB) with ${version}`);
