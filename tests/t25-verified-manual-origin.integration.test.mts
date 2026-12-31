import {test} from 'node:test';
import {checkAutomaticRounds,checkDelegatedRounds,checkDirectRounds} from './helpers/manual-round-notifications.mjs';

test('MRD-19 delegated manual notifications follow the original member through two rounds, replay, UNKNOWN and withdrawal',
 {timeout:240000},checkDelegatedRounds);
test('MRD-19 direct App notifications recheck current qualification and original binding without converting app IDs',
 {timeout:240000},checkDirectRounds);

test('automatic directory progress cards recheck the same original member and stop on revocation',{timeout:180000},checkAutomaticRounds);
