// The port census the app logs when this PC runs out of ephemeral ports (app/portCensus.js), from sample output only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { censusLine } from '../app/portCensus.js';

const NETSTAT = [
  '',
  'Active Connections',
  '',
  '  Proto  Local Address          Foreign Address        State           PID',
  '  TCP    127.0.0.1:4747         0.0.0.0:0              LISTENING       10',
  '  TCP    127.0.0.1:50001        127.0.0.1:4748         TIME_WAIT       0',
  '  TCP    127.0.0.1:50002        127.0.0.1:4748         TIME_WAIT       0',
  '  TCP    10.0.0.2:50003         192.0.2.7:443          TIME_WAIT       0',
  '  TCP    127.0.0.1:50004        127.0.0.1:4747         ESTABLISHED     20',
  '  TCP    127.0.0.1:50005        127.0.0.1:4747         ESTABLISHED     20',
  '  TCP    127.0.0.1:50006        127.0.0.1:34911        ESTABLISHED     30',
].join('\r\n');
const TASKLIST = ['"node.exe","10","Console","1","40,000 K"', '"Studio.exe","20","Console","1","900,000 K"'].join('\r\n');

test('NETWORK_PORT_CENSUS_TOP: the census counts states, TIME_WAIT by remote port, and open connections by process', () => {
  assert.equal(censusLine(NETSTAT, TASKLIST, 2),
    'Port census: 7 TCP sockets (3 TIME_WAIT, 3 ESTABLISHED, 1 LISTENING); most TIME_WAIT to ports 4748 (2), 443 (1); most open connections: Studio.exe pid 20 (2), ? pid 30 (1).');
  assert.match(censusLine('', ''), /0 TCP sockets \(none\)/);
});
