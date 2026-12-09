import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readBeforeTransient} from '../app/server/src/platform/transient-storage-failure.mjs';
import {WorkbenchError} from '../app/server/src/platform/workbench-error.mjs';
import {cursorOrdinalP2016,cursorTimestampP2016,decodeCursorP2016,limitP2016} from '../app/server/src/p2-016-domain-contracts.mjs';
import {cursor,decodeCursor} from '../app/server/src/p2-012-domain-contracts.mjs';
import {conversationSequence,decodeConversationCursor} from '../app/server/src/p2-006-workbench-query.mjs';
import {conversationInboxCriteria} from '../app/server/src/workbench-conversation-inbox.mjs';
import {searchCursorFields} from '../app/server/src/workbench-search.mjs';
import {supplementCursorSource} from '../app/server/src/workbench-supplement-follow-up.mjs';
import {notificationCursorTimestamp} from '../app/server/src/workbench-notification-exceptions.mjs';
import {parseRealtimeLastEventId} from '../app/server/src/p2-003-realtime-sse.mjs';
import {parseSearchBody,parseSearchRequest} from '../shared/workbench-search-contracts.mjs';

const uuid='00000000-0000-4000-8000-000000000001';
const at='2024-02-29 23:59:59';
const badTimes=['bad','0000-12-31 00:00:00','2025-02-29 00:00:00','10000-01-01 00:00:00','2024-02-29 24:00:00',{},12,null];
const maxBigint='9223372036854775807';
const invalidBigints=['9223372036854775808','-1','01','1.5','1e1','8'.repeat(2049)];

test('board, ticket list/detail and timeline cursors use civil timestamps and integer event ordinals',()=>{
  assert.equal(cursorTimestampP2016(at),at);
  for(const value of badTimes)assert.throws(()=>cursorTimestampP2016(value),{status:400,code:'P2_016_CURSOR_INVALID'});
  for(const value of [2147483648,-1,1.2,'1',[],true,null,Number.MAX_SAFE_INTEGER])
    assert.throws(()=>cursorOrdinalP2016(value,0),{status:400,code:'P2_016_CURSOR_INVALID'});
  assert.equal(cursorOrdinalP2016(2147483647,1),2147483647);
  assert.equal(cursorOrdinalP2016(0,0),0);
  assert.throws(()=>cursorOrdinalP2016(0,1),{status:400,code:'P2_016_CURSOR_INVALID'});
  for(const value of ['','a'.repeat(2049),{},false])assert.throws(()=>decodeCursorP2016(value,['ordinal']),{status:400,code:'P2_016_CURSOR_INVALID'});
  for(const value of [true,[1],1n])assert.equal(limitP2016(value),1);
  for(const value of [[],{},'1.2','',101])assert.throws(()=>limitP2016(value),{status:400,code:'P2_016_LIMIT_INVALID'});
});

test('incident cursor fields preserve the BIGINT decimal contract and reject invalid timestamps before SQL',()=>{
  const keys=['at','id','ordinal'];
  const good={at,id:uuid,ordinal:maxBigint};
  assert.equal(decodeCursor(cursor(good),keys).ordinal,maxBigint);
  assert.equal(decodeCursor(cursor({...good,ordinal:'2147483648'}),keys).ordinal,'2147483648');
  for(const fields of [...badTimes.map(at=>({at})),...[...invalidBigints,1,0,null].map(ordinal=>({ordinal})),{id:[]}])
    assert.throws(()=>decodeCursor(cursor({...good,...fields}),keys),{status:400,code:'P2_012_CURSOR_INVALID'});
});

test('conversation keysets, chat sequences and inbox filters reject malformed values',()=>{
  const encode=(t:unknown)=>Buffer.from(JSON.stringify({v:1,s:uuid,t})).toString('base64url');
  assert.deepEqual(decodeConversationCursor(encode(at)),{session_id:uuid,last_activity_at:at});
  for(const time of badTimes)assert.throws(()=>decodeConversationCursor(encode(time)),{status:400,code:'WORKBENCH_CURSOR_INVALID'});
  assert.equal(conversationSequence(maxBigint),maxBigint);
  assert.equal(conversationSequence(2**53),String(2**53));
  for(const value of [...invalidBigints,{},true])
    assert.throws(()=>conversationSequence(value),{status:400,code:'WORKBENCH_REQUEST_INVALID'});
  for(const parameters of ['limit=1.5','limit=1&limit=2','q='+'x'.repeat(129),'include_waiting_since=1'])
    assert.throws(()=>conversationInboxCriteria(new URL('http://localhost/?'+parameters)),{status:400,code:'WORKBENCH_REQUEST_INVALID'});
});

test('search GET and POST enforce date, cursor and limit boundaries',()=>{
  const valid=parseSearchRequest(new URLSearchParams('range=custom&handled_from=2024-02-29&handled_to=2024-02-29'));
  assert.deepEqual(parseSearchBody(valid),valid);
  for(const parameters of ['range=custom&handled_from=2025-02-29&handled_to=2025-03-01','range=custom&handled_from=0000-01-01&handled_to=9999-12-31','q='+'x'.repeat(129)])
    assert.throws(()=>parseSearchRequest(new URLSearchParams(parameters)),{code:'INPUT_INVALID'});
  for(const value of ['a'.repeat(2049),false,{}])assert.throws(()=>parseSearchBody({...valid,cursor:value}),{code:'CURSOR_INVALID'});
  assert.throws(()=>parseSearchBody({...valid,limit:'1'}),{code:'LIMIT_INVALID'});
});

test('Last-Event-ID accepts canonical bigint text through the maximum, including zero',()=>{
  for(const id of ['0','2147483648',maxBigint])assert.equal(parseRealtimeLastEventId(id),id);
  for(const value of [...invalidBigints,'',0,{},['1']])assert.throws(()=>parseRealtimeLastEventId(value),{code:'CONVERSATION_REALTIME_CURSOR_INVALID'});
});

test('signed search and incident notification keysets validate dates without truncating valid positions',()=>{
  const search={v:1,binding:'0'.repeat(64),criteria:'1'.repeat(64),from:at,until:at,at,order_group:0,kind:'ticket',id:uuid};
  assert.deepEqual(searchCursorFields(search),search);
  for(const field of ['at','from','until']){
    for(const value of badTimes)assert.throws(()=>searchCursorFields({...search,[field]:value}),{status:400,code:'P2_016_CURSOR_INVALID'});
  }
  assert.throws(()=>searchCursorFields({...search,order_group:2147483648}),{status:400,code:'P2_016_CURSOR_INVALID'});
  assert.equal(notificationCursorTimestamp('2024-02-29T23:59:59.123456'),'2024-02-29T23:59:59.123456');
  for(const value of ['2024-02-29T24:00:00','2024-02-29T24:00:00.000000','2024-02-29T01:59:60.1','2024-02-29T23:59:60'])assert.equal(notificationCursorTimestamp(value),value);
  for(const value of ['0000-01-01T00:00:00','2026-02-29T00:00:00','2024-02-29T24:00:01','2024-02-29T23:59:60.000001','2024-02-29T00:60:00',true])
    assert.throws(()=>notificationCursorTimestamp(value),{status:400,code:'P2_016_CURSOR_INVALID'});
});

test('a required READ rechecks once and preserves the final denial or canonical storage error',async()=>{
  const storage={status:503,code:'WORKBENCH_STORAGE_FAILED'};
  const timeout=async()=>{throw Object.assign(new Error('（合成）'),{code:'57014'});};
  for(const [status,code] of [[401,'WORKBENCH_UNAUTHENTICATED'],[403,'P2_016_FORBIDDEN'],[404,'P2_016_NOT_FOUND']] as const){
    let calls=0;
    await assert.rejects(readBeforeTransient(async()=>{calls++;throw new WorkbenchError(code,status);},timeout),{status,code});
    assert.equal(calls,1);
  }
  let checks=0;
  await assert.rejects(readBeforeTransient(async()=>{checks++;return timeout();},timeout),storage);
  assert.equal(checks,1);
  const denial=Object.assign(new WorkbenchError('P2_016_FORBIDDEN',403),{cause:{code:'57014'}});
  await assert.rejects(readBeforeTransient(async()=>{checks++;},async()=>{throw denial;}),error=>error===denial);
  assert.equal(checks,1);
});

test('supplement source positions preserve legacy text bindings and reject a PostgreSQL NUL',()=>{
  for(const value of [null,'','x'.repeat(100),'\uD800',42,true,['abc'],{key:'\0'}])
    assert.deepEqual(supplementCursorSource(value),value);
  for(const value of ['x\0y',['x',['y\0z']]])
    assert.throws(()=>supplementCursorSource(value),{status:400,code:'P2_016_CURSOR_INVALID'});
});
