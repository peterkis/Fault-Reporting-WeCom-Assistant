import { registerHooks } from 'node:module';

const observe = `async (phase, error) => {
  const state = cluster.status();
  const response = await fetch(origin + '/health/ready', {signal: AbortSignal.timeout(2000)}).then(r => r.json()).catch(() => ({}));
  const read = sql => pool.query(sql).then(r => r.rows).catch(() => []);
  const observation = {
    phase,
    error: error?.message,
    worker: state.worker_ready,
    lastError: state.worker_last_error_code,
    failures: state.worker_failure_count,
    gateway: state.gateway_authenticated,
    processes: state.process_count,
    unhealthy: Object.entries(response.checks ?? {}).filter(([, value]) => value === false).map(([name]) => name),
    postgres: await read("SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()"),
    waiting: await read("SELECT application_name,state,wait_event_type,wait_event,count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND application_name IN ('p2_g1_worker','p2_g1_app','p2_g1_gateway') GROUP BY 1,2,3,4"),
    deliveries: await read("SELECT status,count(*)::int AS n FROM communication.delivery GROUP BY status"),
    attempts: await read("SELECT outcome,error_code,count(*)::int AS n FROM communication.delivery_attempt GROUP BY outcome,error_code"),
    deliveryTimes: await read("SELECT d.status,d.attempt_count,d.updated_at::text AS delivery_time,m.created_at::text AS message_time,tail.item_type AS tail_type,tail.occurred_at::text AS tail_time FROM communication.delivery d JOIN communication.outbox o ON o.id=d.outbox_id JOIN communication.message m ON m.id=o.message_id LEFT JOIN LATERAL (SELECT item_type,occurred_at FROM conversation.item WHERE session_id=m.session_id ORDER BY sequence_no DESC LIMIT 1) tail ON true WHERE m.session_id IS NOT NULL ORDER BY d.updated_at LIMIT 12"),
  };
  console.log('G2_CLUSTER_CHECK',JSON.stringify(observation));
}`;
registerHooks({load(url, context, next) {
  const result = next(url, context);
  const cluster = url.endsWith('/app/server/src/p2-g1-process-cluster.mjs');
  const projector = url.endsWith('/app/server/src/p2-g1-inbound-projection-coordinator.mjs');
  const runtime = url.endsWith('/app/server/src/p2-016-runtime.mjs');
  const role = url.endsWith('/app/server/scripts/p2-g1-process-role.mjs');
  const timeline = url.endsWith('/app/server/src/p2-002-timeline-projector.mjs');
  if (!cluster && !projector && !runtime && !role && !timeline && !url.endsWith('/tests/p2-g2-process-assembly.integration.test.mjs')) return result;
  let source = typeof result.source === 'string' ? result.source : new TextDecoder().decode(result.source);
  const change = (needle, replacement) => {
    if (source.split(needle).length !== 2) throw Error('G2 observation anchor mismatch: ' + needle);
    source=source.replace(needle,replacement);
  };
  function event(phase) {
    return `{const code=e=>{const c=e?.code??e?.message;return typeof c==='string'&&/^[A-Z0-9_]{3,120}$/.test(c)?c:null;};process.send?.({type:'g2-observed',phase:${phase},code:code(error),causeCode:code(error?.cause)});}`;
  }
  if(cluster){
    change('execArgv: [', "execArgv: ['--import',"+JSON.stringify(import.meta.url)+",");
    const handler='function onMessage(role, message) {';
    change(handler,handler+"if(message?.type==='g2-observed'){console.log('G2_ROLE_EVENT', JSON.stringify({role,phase:message.phase,code:message.code,causeCode:message.causeCode,detail:message.detail}));return;}");
    return {...result,source};
  }
  if(timeline){
    const key='if (tailOccurredAt !== null && record.occurred_at < tailOccurredAt) {';
    change(key,key+`process.send?.({type:'g2-observed',phase:'late-source',detail:{source:record.source_type,variant:record.projection_variant,occurred:record.occurred_at,tailTime:tailOccurredAt,tailSource:Buffer.from(tailKey.split('|')[3],'hex').toString('utf8'),tailVariant:Buffer.from(tailKey.split('|')[5],'hex').toString('utf8')}});`);
    return {...result,source};
  }
  if(projector||runtime||role){
    if(projector){
      const key='function publicFailure(stream, error, sessionId = null) {';
      change(key,key+event("'projection-'+stream"));
    }else if(runtime){
      const key='runtime.observability.recordProjection({ failures: 1 });';
      change(key,event("'followup-due'")+key);
    }else{
      change('failureCount++;',event("'worker-cycle'")+'failureCount++;');
    }
    return {...result,source};
  }
  const sent = 'await until(async () => (await pool.query("SELECT count(*)::integer AS n FROM communication.delivery WHERE status=\'SENT\'")).rows[0].n >= 1);';
  const restart = "await cluster.restartRoleForFault('WORKER', 'G2-F02');";
  if (source.split(sent).length !== 2 || source.split(restart).length !== 3) throw Error('G2 probe source mismatch');
  source = source.replace(sent, "const observeCluster = " + observe + "; try {" + sent + "} catch(e) {await observeCluster('first-send',e);throw e;}");
  let attempt = 0;
  source = source.replaceAll(restart, () => {
    const phase = 'restart-' + ++attempt;
    return "try {" + restart + "} catch(e) {await observeCluster('" + phase + "',e);throw e;}";
  });
  return {...result, source};
}});
