import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { migrateCurrentBaseline } from '../app/server/scripts/migrate-current-baseline.mjs';
import { migrateServiceClosure } from '../app/server/scripts/service-closure-migrate.mjs';
import { migrateCompletionDismissal } from '../app/server/scripts/completion-dismissal-migrate.mjs';
import { migrateNotificationVocabulary } from '../app/server/scripts/notification-vocabulary-migrate.mjs';
import { migrateSystemClosureRestore } from '../app/server/scripts/system-closure-restore-migrate.mjs';
import { migrateTicketTerminalAt } from '../app/server/scripts/ticket-terminal-at-migrate.mjs';
import { assertLoopbackDatabaseUrl, loopbackFixtureUrl } from '../app/server/src/platform/loopback-database.mjs';
import { createPostgresPool } from '../app/server/src/platform/postgres-pool.mjs';
import { formatEpochMsToShanghaiLocal } from '../app/server/src/platform/time-contract.mjs';
import { adaptWeComSdkFrame } from '../app/server/src/p1-002-wecom-sdk-adapter.mjs';
import {
  applyChannelMessageInboxMigration,
  createChannelMessageInbox,
} from '../app/server/src/p1-003-channel-message-inbox.mjs';
import {
  applyServiceIntakeMigration,
  createServiceIntakeProcessor,
} from '../app/server/src/p1-004-service-intake.mjs';
import {
  createPilotTicketCore,
  createPilotTicketProcessor,
} from '../app/server/src/p1-005-pilot-ticket-core.mjs';
import { appendTicketEvent } from '../app/server/src/p1-006-ticket-state-actions.mjs';
import {
  createNotificationDeliveryWorker,
  createNotificationOutbox,
} from '../app/server/src/p1-007-notification-outbox.mjs';
import { createFirstAcknowledgementService } from '../app/server/src/p1-008-first-acknowledgement.mjs';

const databaseUrl = process.env.PILOT_DATABASE_URL && loopbackFixtureUrl(process.env.PILOT_DATABASE_URL);
const integrationTest = databaseUrl ? test : test.skip;
let admin;
let pool;
let isolatedName;

function normalizedMessage(msgId, text) {
  const adapted = adaptWeComSdkFrame({
    cmd: 'aibot_msg_callback',
    headers: { req_id: `req-${msgId}` },
    body: {
      msgid: msgId,
      aibotid: 'bot-p1-008-test',
      chattype: 'group',
      chatid: `group-${msgId}`,
      from: { userid: `reporter-${msgId}` },
      msgtype: 'text',
      text: { content: text },
    },
  }, { receivedAt: new Date().toISOString() });
  assert.equal(adapted.ok, true);
  return adapted.message;
}

function request(message) {
  const retentionUntilEpochMs = String(BigInt(message.received_epoch_ms) + 86_400_000n);
  return {
    message,
    traceId: `trace-${message.msg_id}`,
    privacyClass: 'INTERNAL',
    retentionUntil: formatEpochMsToShanghaiLocal(retentionUntilEpochMs),
    retentionUntilEpochMs,
  };
}

function makeAcknowledgement({ sender, clock = () => new Date() }) {
  const outbox = createNotificationOutbox({
    targetsForEvent: () => [{ channel: 'WECOM_DIRECT', targetKey: 'reporter-p1-008' }],
  });
  const ticketProcessor = createPilotTicketProcessor({
    serviceIntakeProcessor: createServiceIntakeProcessor(),
    ticketCore: createPilotTicketCore({ pool }),
    onTicketCreated: async ({ transaction, ticket, message }) => {
      const event = await appendTicketEvent({
        transaction,
        ticket,
        eventType: 'ticket.created',
        actor: { type: 'SYSTEM', id: null },
        traceId: `created:${message.idempotency_key}`,
      });
      return outbox.enqueueTicketEvent({ transaction, ticket, event });
    },
  });
  const rawInbox = createChannelMessageInbox({ pool });
  let commitObserved = false;
  const inbox = {
    accept: async (...args) => {
      const result = await rawInbox.accept(...args);
      commitObserved = true;
      return result;
    },
  };
  const deliveryWorker = createNotificationDeliveryWorker({
    pool,
    sender: async (payload) => sender({ ...payload, commitObserved }),
    now: clock,
    retryBaseMs: 20,
  });
  return createFirstAcknowledgementService({
    inbox,
    processor: ticketProcessor,
    deliveryWorker,
    now: clock,
  });
}

before(async () => {
  if (!databaseUrl) {
    return;
  }
  admin = createPostgresPool({ ...assertLoopbackDatabaseUrl(databaseUrl), max: 1 });
  isolatedName = `p1_008_${randomUUID().replaceAll('-', '_')}`;
  await admin.query(`CREATE DATABASE "${isolatedName}" TEMPLATE template0`);
  const isolated = new URL(databaseUrl);
  isolated.pathname = `/${isolatedName}`;
  const migrationDatabase = assertLoopbackDatabaseUrl(isolated.toString());
  pool = createPostgresPool({ ...migrationDatabase, max: 8, connectionTimeoutMillis: 2_000 });

  await applyChannelMessageInboxMigration({ pool });
  await applyServiceIntakeMigration({ pool });
  await migrateCurrentBaseline({ databaseUrl: migrationDatabase });
  await migrateServiceClosure({ databaseUrl: migrationDatabase, mode: 'apply' });
  await migrateCompletionDismissal({ databaseUrl: migrationDatabase, mode: 'apply' });
  await migrateNotificationVocabulary({ databaseUrl: migrationDatabase, mode: 'apply' });
  await migrateSystemClosureRestore({ databaseUrl: migrationDatabase, mode: 'apply' });
  await migrateTicketTerminalAt({ databaseUrl: migrationDatabase, mode: 'apply' });
});

after(async () => {
  try {
    await pool?.end();
    if (isolatedName) {
      await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()', [isolatedName]);
      await admin.query(`DROP DATABASE IF EXISTS "${isolatedName}"`);
    }
  } finally {
    await admin?.end();
  }
});

integrationTest('first acknowledgement is sent only after commit and a reconnect replay does not create or send twice', async () => {
  const deliveries = [];
  const acknowledgement = makeAcknowledgement({
    sender: async ({ commitObserved, ...payload }) => {
      assert.equal(commitObserved, true);
      deliveries.push(payload.idempotencyKey);
      return { ok: true, providerMessageId: 'provider-first-ack' };
    },
  });
  const message = normalizedMessage(`p1-008-success-${randomUUID()}`, 'HIS 登录失败');

  const first = await acknowledgement.accept(request(message));
  const replay = await acknowledgement.accept(request(message));

  assert.equal(first.ok, true);
  assert.equal(first.duplicate, false);
  assert.equal(first.acknowledgement.state, 'SENT');
  assert.equal(first.reply.template_code, 'TICKET_CREATED');
  assert.equal(first.reply.ticket_no, first.result.ticket.ticket_no);
  assert.equal(first.reply.external_status, '等待受理');
  assert.equal(first.metrics.first_ack_delivery_latency_ms >= 0, true);
  assert.equal(replay.ok, true);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.acknowledgement.state, 'ALREADY_DELIVERED');
  assert.equal(deliveries.length, 1);
});

integrationTest('temporary delivery failure preserves a real Ticket for retry, while a non-report never fabricates a Ticket number', async () => {
  let clockValue = Date.now() + 1_000;
  let attempts = 0;
  const acknowledgement = makeAcknowledgement({
    clock: () => new Date(clockValue),
    sender: async () => {
      attempts += 1;
      if (attempts === 1) {
        const error = new Error('synthetic reconnect');
        error.code = 'WECOM_DISCONNECTED';
        throw error;
      }
      return { ok: true, providerMessageId: 'provider-retry-ack' };
    },
  });
  const report = normalizedMessage(`p1-008-retry-${randomUUID()}`, 'HIS 登录失败');

  const first = await acknowledgement.accept(request(report));
  assert.equal(first.acknowledgement.state, 'PENDING');
  assert.deepEqual(first.reply, {
    template_code: 'TICKET_CREATED_DELIVERY_PENDING',
    ticket_no: first.result.ticket.ticket_no,
    external_status: '等待受理',
    temporary: true,
  });
  assert.equal(first.result.ticket.status, 'QUEUED');
  assert.equal(JSON.stringify(first.acknowledgement).includes('处理中'), false);

  clockValue += 100;
  const replay = await acknowledgement.accept(request(report));
  assert.equal(replay.duplicate, true);
  assert.equal(replay.acknowledgement.state, 'SENT');
  assert.equal(attempts, 2);

  const question = normalizedMessage(`p1-008-question-${randomUUID()}`, '谢谢');
  const noTicket = await acknowledgement.accept(request(question));
  assert.equal(noTicket.ok, true);
  assert.equal(noTicket.result.intake.status, 'DISMISSED');
  const { rows: closures } = await pool.query(
    `SELECT subject_type, before_status, reason_code, secondary_reason_code, source, ended_by
       FROM pilot_ticket.closure_record WHERE intake_id=$1::uuid`,
    [noTicket.result.intake.id],
  );
  assert.deepEqual(closures, [{
    subject_type: 'INTAKE', before_status: 'WAITING_DESCRIPTION', reason_code: 'NOT_IT_SCOPE',
    secondary_reason_code: 'ACKNOWLEDGED', source: 'SYSTEM', ended_by: null,
  }]);
  assert.equal(noTicket.result.ticket, null);
  assert.equal(noTicket.reply, null);
  assert.equal(noTicket.acknowledgement.state, 'NO_TICKET');
});
