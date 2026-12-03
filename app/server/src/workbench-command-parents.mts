import {failP2016} from './p2-016-domain-contracts.mjs';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';

export async function lockCommandTicket(tx:PostgresTransaction,ticketId:string){
  await tx.query('SELECT id FROM pilot_ticket.ticket WHERE id=$1::uuid FOR NO KEY UPDATE',[ticketId]);
}

const orderedIds=(ids:readonly string[])=>[...new Set(ids)].sort();
export function requireSameParentIds(expected:readonly string[],actual:readonly string[]){
  if(JSON.stringify(orderedIds(expected))!==JSON.stringify(orderedIds(actual)))failP2016('VERSION_CONFLICT',409);
}

export async function lockIntakeCommandParents(tx:PostgresTransaction,intakeIds:readonly string[],ticketIds:readonly string[]=[],journeyIds:readonly string[]=[],parentLocks=tx){
  async function discover(){
    const journeys=await tx.query<{id:string}>(`SELECT j.id FROM intake.contact_journey j WHERE j.id=ANY($2::uuid[]) OR j.origin_intake_id=ANY($1::uuid[])
      OR EXISTS(SELECT 1 FROM intake.channel_leg l WHERE l.journey_id=j.id AND l.source_intake_id=ANY($1::uuid[]))
      OR EXISTS(SELECT 1 FROM intake.manual_review_item r WHERE r.journey_id=j.id AND r.service_intake_id=ANY($1::uuid[]))`,[intakeIds,journeyIds]);
    const reviews=await tx.query<{id:string}>('SELECT id FROM intake.manual_review_item WHERE service_intake_id=ANY($1::uuid[])',[intakeIds]);
    return {journeys:journeys.rows.map(row=>row.id),reviews:reviews.rows.map(row=>row.id)};
  }
  const lock=async(sql:string,ids:readonly string[])=>{
    if(ids.length)requireSameParentIds(ids,(await parentLocks.query<{id:string}>(sql,[ids])).rows.map(row=>row.id));
  };
  await lock('SELECT id FROM intake.service_intake WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',intakeIds);
  const selected=await discover();
  await lock('SELECT id FROM intake.contact_journey WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',selected.journeys);
  await lock('SELECT id FROM intake.manual_review_item WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',selected.reviews);
  await lock('SELECT id FROM pilot_ticket.ticket WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',ticketIds);
  const current=await discover();
  requireSameParentIds(selected.journeys,current.journeys);requireSameParentIds(selected.reviews,current.reviews);
  return {intakes:orderedIds(intakeIds),journeys:orderedIds(selected.journeys),tickets:orderedIds(ticketIds)};
}

export async function lockReviewCommandParents(tx:PostgresTransaction,reviewId:string,parentLocks:PostgresTransaction){
  const discover=async()=>{
    const parents=await tx.query<{intake:string;source:string|null;ticket:string|null;journey:string}>(`SELECT r.service_intake_id::text AS intake,t.source_intake_id::text AS source,t.id::text AS ticket,r.journey_id::text AS journey
      FROM intake.manual_review_item r JOIN intake.contact_journey j ON j.id=r.journey_id
      LEFT JOIN pilot_ticket.ticket t ON t.id IN (r.linked_ticket_id,j.linked_ticket_id) OR t.source_intake_id=r.service_intake_id
      WHERE r.id=$1::uuid`,[reviewId]);
    return {intakes:parents.rows.flatMap(row=>row.source?[row.intake,row.source]:[row.intake]),tickets:parents.rows.flatMap(row=>row.ticket?[row.ticket]:[]),journeys:parents.rows.map(row=>row.journey)};
  };
  const selected=await discover();
  await lockIntakeCommandParents(tx,selected.intakes,selected.tickets,selected.journeys,parentLocks);
  const current=await discover();
  for(const kind of ['intakes','tickets','journeys'] as const)requireSameParentIds(selected[kind],current[kind]);
}
