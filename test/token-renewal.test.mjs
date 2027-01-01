// When Studio on a machine last renewed its sign-in token, from its logs (hosts/common.js readLocalTokenRenewal), for
// run_playtest's multi-client token turn (playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN).
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readLocalTokenRenewal } from '../src/machines/hosts/common.js';
import { STUDIO_HOST_SIGN_IN_LOG_NAME } from '../src/constants/launches.js';
import { SIGN_IN_TOKEN_RENEWAL_LOOKBACK_MS } from '../src/constants/signIn.js';

const RENEWED = "2026-12-13T14:08:01.045Z,2.045646,ee7fe180,6,Info [FLog::LoginController] AuthTokenRefresh, Retrieved new access token for stage: 'AuthenticateOnStartup'";
const SIGNED_IN = '2026-12-13T14:07:56.248Z,2.248470,ee7fe180,6,Info [FLog::StudioKeyEvents] login [end][success]';

function logs(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-token-'));
  for (const [name, lines] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), `${lines.join('\r\n')}\r\n`);
  return dir;
}
const read = (dir, now) => readLocalTokenRenewal({ files: fs.promises, logs: dir, logName: new RegExp(STUDIO_HOST_SIGN_IN_LOG_NAME), now });

test("the newest renewal: Studio's logs read newest start first (the start in each log's name) until one renewed the token", async () => {
  const dir = logs({
    '0.750.0.7502041_20261213T140754Z_Studio_33be3_last.log': ['start', SIGNED_IN],
    '0.750.0.7502041_20261213T140759Z_Studio_6b2d6_last.log': ['start', RENEWED, 'more'],
    '0.750.0.7502041_20261213T140800Z_Studio_e9979_last.log': ['start', '2026-12-13T14:08:02.231Z,2.231037,ee7fe180,6,Error [FLog::StudioKeyEvents] login [end][failure]'],
    '0.750.0.7502041_20261213T135359Z_Studio_92923_last.log': ['start', RENEWED.replace('14:08:01.045', '13:54:02.100')],
    '0.750.0.7502041_20261213T140800Z_Player_aaaaa_last.log': [RENEWED.replace('14:08:01.045', '14:08:30.000')],
  });
  try {
    assert.equal(await read(dir, Date.parse('2026-12-13T14:10:00Z')), '2026-12-13T14:08:01.045Z');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('no renewal lately: logs that started longer ago than SIGN_IN_TOKEN_RENEWAL_LOOKBACK_MS are not read, and none is null', async () => {
  const dir = logs({ '0.750.0.7502041_20261213T140759Z_Studio_6b2d6_last.log': ['start', RENEWED] });
  try {
    const started = Date.parse('2026-12-13T14:07:59Z');
    assert.equal(await read(dir, started + SIGN_IN_TOKEN_RENEWAL_LOOKBACK_MS - 1), '2026-12-13T14:08:01.045Z');
    assert.equal(await read(dir, started + SIGN_IN_TOKEN_RENEWAL_LOOKBACK_MS + 1), null);
    assert.equal(await read(path.join(dir, 'missing'), started), null, 'no log folder: null');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
